use super::engine::{is_password_error, load_pdf_with_password, lock_documents, pdfium_handle};
use pdfium_render::prelude::*;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;
use tauri::Manager;

static THUMB_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

const MIN_THUMB_WIDTH: u32 = 32;
const MAX_THUMB_WIDTH: u32 = 1024;

pub(crate) fn build_page_render_config(scale: f32, rotation: i32) -> PdfRenderConfig {
    let render_config = PdfRenderConfig::new()
        // Render into opaque BGRx so semi-transparent logos and soft masks composite
        // cleanly onto white paper without leaving partial destination alpha, while
        // keeping PDFium's default FPDF_REVERSE_BYTE_ORDER enabled for native RGBA output.
        .set_format(PdfBitmapFormat::BGRx)
        .scale_page_by_factor(scale)
        .render_form_data(true)
        .set_clear_color(PdfColor::WHITE);

    match rotation {
        90 => render_config.rotate(PdfPageRenderRotation::Degrees90, true),
        180 => render_config.rotate(PdfPageRenderRotation::Degrees180, true),
        270 => render_config.rotate(PdfPageRenderRotation::Degrees270, true),
        _ => render_config,
    }
}

pub(crate) fn copy_bitmap_to_payload(bitmap: &PdfBitmap<'_>) -> Vec<u8> {
    let bmp_width = bitmap.width() as u32;
    let bmp_height = bitmap.height() as u32;
    let expected_len = (bmp_width as usize) * (bmp_height as usize) * 4;
    let raw = bitmap.as_raw_bytes();

    if raw.len() == expected_len {
        let mut bytes = Vec::with_capacity(8 + raw.len());
        bytes.extend_from_slice(&bmp_width.to_le_bytes());
        bytes.extend_from_slice(&bmp_height.to_le_bytes());
        bytes.extend_from_slice(&raw);
        bytes
    } else {
        // Fallback when row stride differs from width * 4; as_rgba_bytes normalizes
        // both stride padding and reverse byte order into packed RGBA.
        let rgba = bitmap.as_rgba_bytes();
        let mut bytes = Vec::with_capacity(8 + rgba.len());
        bytes.extend_from_slice(&bmp_width.to_le_bytes());
        bytes.extend_from_slice(&bmp_height.to_le_bytes());
        bytes.extend_from_slice(&rgba);
        bytes
    }
}

pub(crate) fn finalize_rgba_payload(bytes: &mut [u8]) {
    // Enforce opaque paper alpha so semi-transparent logos and soft masks never
    // bleed dark backdrop colors into 2D canvases or JPEG print exports.
    for chunk in bytes[8..].chunks_exact_mut(4) {
        chunk[3] = 255;
    }
}


pub(crate) fn render_page_sync(
    id: String,
    page_index: u16,
    scale: f32,
    rotation: i32,
) -> Result<Vec<u8>, String> {
    let t_start = std::time::Instant::now();
    let docs = lock_documents();
    let t_mutex = t_start.elapsed();
    let doc = docs.get(&id).ok_or("Document not found")?;
    let page = doc
        .pages()
        .get(page_index.into())
        .map_err(|e| e.to_string())?;

    // Guard against excessive pixel allocation from corrupt or malformed PDF point sizes
    let page_w = page.width().value;
    let page_h = page.height().value;
    if !page_w.is_finite() || !page_h.is_finite() || page_w <= 0.0 || page_h <= 0.0 {
        return Err(format!(
            "Invalid PDF page dimensions ({page_w}x{page_h})"
        ));
    }
    let est_w = page_w * scale;
    let est_h = page_h * scale;
    if !est_w.is_finite()
        || !est_h.is_finite()
        || est_w > 16384.0
        || est_h > 16384.0
        || (est_w * est_h) > 16_000_000.0
    {
        return Err(format!(
            "Requested render dimensions ({:.0}x{:.0}) exceed safe maximum limits",
            est_w, est_h
        ));
    }

    let config_with_rot = build_page_render_config(scale, rotation);

    let t_pre_render = std::time::Instant::now();
    let bitmap = page
        .render_with_config(&config_with_rot)
        .map_err(|e| e.to_string())?;
    let t_render = t_pre_render.elapsed();

    let t_pre_conv = std::time::Instant::now();
    let mut bytes = copy_bitmap_to_payload(&bitmap);

    // Drop PDFium handles and the lock immediately so other threads can render concurrently
    drop(bitmap);
    drop(page);
    drop(docs);

    finalize_rgba_payload(&mut bytes);
    let t_conv = t_pre_conv.elapsed();

    log::debug!(
        "[PDF_RENDER] page={} scale={} rotation={} mutex={:?} render={:?} conv={:?} total={:?}",
        page_index,
        scale,
        rotation,
        t_mutex,
        t_render,
        t_conv,
        t_start.elapsed()
    );

    Ok(bytes)
}

fn fnv1a_64_with_seed(data: &[u8], offset_basis: u64, prime: u64) -> u64 {
    let mut hash = offset_basis;
    for &byte in data {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(prime);
    }
    hash
}

pub(crate) fn thumbnail_cache_key(
    normalized_path: &str,
    file_len: u64,
    mtime_ms: u128,
    page_index: u16,
    max_width: u32,
) -> String {
    let lower = normalized_path.to_ascii_lowercase();
    let material = format!("v1|{lower}|{file_len}|{mtime_ms}|{page_index}|{max_width}");
    let bytes = material.as_bytes();
    let h1 = fnv1a_64_with_seed(bytes, 0xcbf2_9ce4_8422_2325, 0x0000_0100_0000_01b3);
    let h2 = fnv1a_64_with_seed(bytes, 0x8422_2325_cbf2_9ce4, 0x0000_0100_0000_01b9);
    format!("{h1:016x}{h2:016x}")
}

pub(crate) fn read_valid_cached_thumbnail(cache_path: &Path) -> Option<Vec<u8>> {
    let bytes = std::fs::read(cache_path).ok()?;
    if bytes.len() < 8 {
        return None;
    }
    let w = u32::from_le_bytes(bytes[0..4].try_into().ok()?) as usize;
    let h = u32::from_le_bytes(bytes[4..8].try_into().ok()?) as usize;
    if w == 0 || h == 0 {
        return None;
    }
    let expected = w.checked_mul(h)?.checked_mul(4)?.checked_add(8)?;
    if bytes.len() != expected {
        return None;
    }
    Some(bytes)
}

pub(crate) fn write_cached_thumbnail(cache_path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = cache_path
        .parent()
        .ok_or_else(|| "Thumbnail cache path missing parent directory".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| format!("Create thumbnail cache dir: {e}"))?;

    let seq = THUMB_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let stem = cache_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("thumb");
    let tmp_path = parent.join(format!("{stem}.{}.{seq}.tmp", std::process::id()));

    if let Err(e) = std::fs::write(&tmp_path, bytes) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Write temp thumbnail: {e}"));
    }

    if let Err(e) = std::fs::rename(&tmp_path, cache_path) {
        // On Windows rename fails if destination already exists; remove and retry once.
        let _ = std::fs::remove_file(cache_path);
        if let Err(retry_err) = std::fs::rename(&tmp_path, cache_path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("Commit temp thumbnail ({e}; retry: {retry_err})"));
        }
    }
    Ok(())
}

pub(crate) fn render_thumbnail_with_pdfium(
    pdfium: &Pdfium,
    canonical_path: &Path,
    page_index: u16,
    max_width: u32,
    cache_path: Option<&Path>,
) -> Result<Vec<u8>, String> {
    let clamped_width = max_width.clamp(MIN_THUMB_WIDTH, MAX_THUMB_WIDTH);

    if let Some(cp) = cache_path {
        if let Some(cached) = read_valid_cached_thumbnail(cp) {
            return Ok(cached);
        }
    }

    // Hold the documents mutex strictly around PDFium open+render to serialize C library calls.
    // The PdfDocument stays local and is NEVER inserted into DOCUMENTS so no file lock lingers.
    let mut payload = {
        let _docs_guard = lock_documents();
        let doc = load_pdf_with_password(pdfium, canonical_path, None).map_err(|err| {
            if is_password_error(&err) {
                "PASSWORD_PROTECTED".to_string()
            } else {
                format!("Failed to open PDF for thumbnail: {err}")
            }
        })?;

        let page_count = doc.pages().len();
        if page_count == 0 {
            return Err("PDF contains no pages".to_string());
        }
        let last_idx = u16::try_from(page_count.saturating_sub(1)).unwrap_or(u16::MAX);
        let target_idx = page_index.min(last_idx);
        let page = doc
            .pages()
            .get(target_idx.into())
            .map_err(|e| format!("Failed to load page {target_idx}: {e}"))?;

        let page_w = page.width().value.max(1.0);
        let page_h = page.height().value.max(1.0);
        let max_height = (clamped_width as f32) * 2.0;
        let width_scale = (clamped_width as f32) / page_w;
        let height_scale = max_height / page_h;
        let scale = width_scale.min(height_scale).clamp(0.05, 4.0);

        let config = build_page_render_config(scale, 0);
        let bitmap = page
            .render_with_config(&config)
            .map_err(|e| format!("Failed to render thumbnail: {e}"))?;
        let bytes = copy_bitmap_to_payload(&bitmap);

        drop(bitmap);
        drop(page);
        drop(doc);
        bytes
    };

    finalize_rgba_payload(&mut payload);

    if let Some(cp) = cache_path {
        if let Err(e) = write_cached_thumbnail(cp, &payload) {
            log::debug!("[PDF_THUMB] Failed to write cache {}: {e}", cp.display());
        }
    }

    Ok(payload)
}

pub(crate) fn render_thumbnail_sync(
    app: &tauri::AppHandle,
    path: String,
    max_width: u32,
    page_index: u16,
) -> Result<Vec<u8>, String> {
    let clamped_width = max_width.clamp(MIN_THUMB_WIDTH, MAX_THUMB_WIDTH);
    let raw_path = PathBuf::from(&path);
    let canonical = std::fs::canonicalize(&raw_path).unwrap_or_else(|_| raw_path.clone());
    let normalized = crate::launch::normalize_windows_path_string(&canonical);

    let meta = std::fs::metadata(&canonical)
        .map_err(|e| format!("Cannot read PDF metadata: {e}"))?;
    let file_len = meta.len();
    let mtime_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);

    let key = thumbnail_cache_key(&normalized, file_len, mtime_ms, page_index, clamped_width);
    let cache_path = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join("thumbnails").join(format!("{key}.rgba")));

    // Fast path: disk cache hit without touching PDFium or holding any mutex.
    if let Some(ref cp) = cache_path {
        if let Some(cached) = read_valid_cached_thumbnail(cp) {
            return Ok(cached);
        }
    }

    let pdfium = pdfium_handle(app)?;
    render_thumbnail_with_pdfium(
        pdfium,
        &canonical,
        page_index,
        clamped_width,
        cache_path.as_deref(),
    )
}
