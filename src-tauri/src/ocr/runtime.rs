use pdfium_render::prelude::*;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, MutexGuard, OnceLock};
use tauri::{AppHandle, Manager};

/// Bumped whenever the OCR pipeline changes in a way that invalidates cached page
/// text. The frontend stamps cached segment ids with this value and refuses to trust
/// caches written by an older pipeline, so stale or garbage caches self-heal instead
/// of being patched over with sentinel heuristics.
pub const PIPELINE_VERSION: &str = "v8";

pub const QUALITY_OK: &str = "ok";
pub const QUALITY_UNCERTAIN: &str = "uncertain";
pub const QUALITY_UNREADABLE: &str = "unreadable";
lazy_static::lazy_static! {
    static ref OCR_MUTEX: Mutex<()> = Mutex::new(());
    static ref OCR_ENGINE_WARNING: Mutex<bool> = Mutex::new(false);
}

pub fn lock_ocr() -> MutexGuard<'static, ()> {
    OCR_MUTEX.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(serde::Serialize, Clone, Debug)]
pub struct OcrSegment {
    pub id: String,
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub source: String,
    /// Which engine produced this segment: "tesseract" or "winocr".
    pub engine: String,
    /// Real per-word score in 0..=100, or `None` when the engine does not expose one.
    /// Never synthesized: a fabricated score is worse than no score.
    pub confidence: Option<f32>,
    /// "ok" | "uncertain" | "unreadable". Assigned after cross-engine merging.
    pub quality: String,
    pub line: u32,
    pub word: u32,
}

#[derive(Clone, Debug)]
pub(crate) struct TesseractEngine {
    pub(crate) exe: PathBuf,
    pub(crate) tessdata: Option<PathBuf>,
    pub(crate) version: String,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct EngineProbe {
    pub(crate) tesseract: Option<TesseractEngine>,
    pub(crate) tesseract_error: Option<String>,
}

static ENGINE_PROBE: OnceLock<EngineProbe> = OnceLock::new();

/// Engine location is resolved exactly once per process. Re-probing the filesystem on
/// every OCR pass made every page pay a handful of `stat` calls and, worse, hid the
/// reason Tesseract was unavailable because each call site swallowed its own error.
pub(crate) fn engine_probe(app: &AppHandle) -> &'static EngineProbe {
    ENGINE_PROBE.get_or_init(|| probe_engines(app))
}

fn probe_engines(app: &AppHandle) -> EngineProbe {
    let resource_dir = app.path().resource_dir().unwrap_or_default();
    let current_exe_bin = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|parent| parent.join("bin")));

    let candidate_dirs = [
        resource_dir.join("bin"),
        current_exe_bin.unwrap_or_default(),
        PathBuf::from("src-tauri/bin"),
        PathBuf::from("bin"),
        PathBuf::from(r"C:\Program Files\Tesseract-OCR"),
        PathBuf::from(r"C:\Program Files (x86)\Tesseract-OCR"),
    ];

    let exe_name = if cfg!(windows) {
        "tesseract.exe"
    } else {
        "tesseract"
    };

    let mut last_error = String::from("Tesseract executable not found in any known location");

    for dir in candidate_dirs
        .iter()
        .filter(|dir| !dir.as_os_str().is_empty())
    {
        let candidate_exe = dir.join(exe_name);
        if !candidate_exe.exists() {
            continue;
        }
        let exe = PathBuf::from(crate::launch::normalize_windows_path_string(&candidate_exe));
        let candidate_tessdata = dir.join("tessdata");
        let tessdata = candidate_tessdata.exists().then(|| {
            PathBuf::from(crate::launch::normalize_windows_path_string(&candidate_tessdata))
        });

        // `exists()` only proves the file is there. Running the binary is what proves the
        // whole runtime is present, which catches a half-copied directory or a missing DLL.
        match read_tesseract_version(&exe) {
            Ok(version) => {
                return EngineProbe {
                    tesseract: Some(TesseractEngine {
                        exe,
                        tessdata,
                        version,
                    }),
                    tesseract_error: None,
                };
            }
            Err(error) => {
                last_error = format!("{}: {error}", exe.display());
            }
        }
    }

    EngineProbe {
        tesseract: None,
        tesseract_error: Some(last_error),
    }
}

fn read_tesseract_version(exe: &Path) -> Result<String, String> {
    let mut command = Command::new(exe);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }

    let output = command
        .output()
        .map_err(|error| format!("could not be launched: {error}"))?;
    if !output.status.success() {
        return Err(format!("exited with {:?}", output.status.code()));
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "produced no version output".to_string())
}

/// Logs the OCR engine situation once per session instead of silently degrading.
pub(crate) fn warn_if_tesseract_missing(probe: &EngineProbe) {
    if probe.tesseract.is_some() {
        return;
    }
    let mut warned = OCR_ENGINE_WARNING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if *warned {
        return;
    }
    *warned = true;
    log::warn!(
        "[OCR] Tesseract unavailable ({}); falling back to Windows OCR only. \
         Sparse text, scanned diagrams and multi-column pages will be recognised less reliably.",
        probe
            .tesseract_error
            .as_deref()
            .unwrap_or("unknown reason")
    );
}

#[cfg(windows)]
#[link(name = "ole32")]
extern "system" {
    fn CoInitializeEx(pv_reserved: *mut std::ffi::c_void, dw_co_init: u32) -> i32;
    fn CoUninitialize();
}

/// Initializes MTA (COINIT_MULTITHREADED = 0) on the current worker thread and balances
/// the uninitialized count on drop. WinRT calls fail outside an apartment.
#[cfg(windows)]
struct ComGuard(bool);

#[cfg(windows)]
impl ComGuard {
    fn new() -> Self {
        let hr = unsafe { CoInitializeEx(std::ptr::null_mut(), 0) };
        // S_OK = 0 means this call newly initialized the apartment.
        ComGuard(hr == 0)
    }
}

#[cfg(windows)]
impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

#[cfg(windows)]
fn winrt_ocr_engine() -> Result<windows::Media::Ocr::OcrEngine, String> {
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Media::Ocr::OcrEngine;

    OcrEngine::TryCreateFromUserProfileLanguages()
        .or_else(|_| {
            let lang = Language::CreateLanguage(&HSTRING::from("en-US"))?;
            OcrEngine::TryCreateFromLanguage(&lang)
        })
        .map_err(|error| format!("Windows OCR engine init failed: {error}"))
}

#[derive(Clone, Copy)]
pub(crate) struct OcrRegion {
    pub image_width: u32,
    pub image_height: u32,
    pub page_width: f32,
    pub page_height: f32,
    pub offset_x: f32,
    pub offset_y: f32,
}

#[cfg(windows)]
pub(crate) fn run_windows_native_ocr(
    bgra: &[u8],
    region: OcrRegion,
    pass_tag: &str,
) -> Result<Vec<OcrSegment>, String> {
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Security::Cryptography::CryptographicBuffer;

    let _com_guard = ComGuard::new();

    let ibuffer = CryptographicBuffer::CreateFromByteArray(bgra)
        .map_err(|e| format!("WinRT buffer creation failed: {e}"))?;
    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &ibuffer,
        BitmapPixelFormat::Bgra8,
        region.image_width as i32,
        region.image_height as i32,
    )
    .map_err(|e| format!("SoftwareBitmap creation failed: {e}"))?;

    let engine = winrt_ocr_engine()?;

    let ocr_result = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| format!("RecognizeAsync start failed: {e}"))?
        .get()
        .map_err(|e| format!("RecognizeAsync failed: {e}"))?;

    let lines = ocr_result
        .Lines()
        .map_err(|e| format!("Failed to read OCR lines: {e}"))?;

    let scale_x = region.page_width / region.image_width as f32;
    let scale_y = region.page_height / region.image_height as f32;
    let mut segments = Vec::new();
    let mut global_idx = 0usize;

    for (line_idx, line) in lines.into_iter().enumerate() {
        let words = match line.Words() {
            Ok(w) => w,
            Err(_) => continue,
        };
        for (word_idx, word) in words.into_iter().enumerate() {
            let text = match word.Text() {
                Ok(t) => t.to_string(),
                Err(_) => continue,
            };
            let cleaned = super::merge::clean_ocr_token(&text);
            if cleaned.is_empty() {
                continue;
            }
            let rect = match word.BoundingRect() {
                Ok(r) => r,
                Err(_) => continue,
            };
            if rect.Width <= 0.0 || rect.Height <= 0.0 {
                continue;
            }
            global_idx += 1;
            segments.push(OcrSegment {
                id: format!("winocr-{pass_tag}-{global_idx}"),
                text: cleaned,
                x: region.offset_x + rect.X * scale_x,
                y: region.offset_y + region.page_height - (rect.Y + rect.Height) * scale_y,
                width: rect.Width * scale_x,
                height: rect.Height * scale_y,
                source: "ocr".to_string(),
                engine: "winocr".to_string(),
                // Windows.Media.Ocr exposes no per-word score. Reporting a number here
                // would be an invention; the quality pass relies on cross-engine agreement
                // plus the plausibility rules instead.
                confidence: None,
                quality: QUALITY_UNCERTAIN.to_string(),
                line: (line_idx as u32) + 1,
                word: (word_idx as u32) + 1,
            });
        }
    }

    Ok(segments)
}

pub(crate) fn create_bmp(width: u32, height: u32, bgra: &[u8]) -> Vec<u8> {
    let file_size = (54 + bgra.len()) as u32;
    let mut bmp = Vec::with_capacity(54 + bgra.len());
    // BITMAPFILEHEADER (14 bytes)
    bmp.extend_from_slice(b"BM");
    bmp.extend_from_slice(&file_size.to_le_bytes());
    bmp.extend_from_slice(&[0u8; 4]); // reserved
    bmp.extend_from_slice(&54u32.to_le_bytes()); // offset to pixel data
    // BITMAPINFOHEADER (40 bytes)
    bmp.extend_from_slice(&40u32.to_le_bytes()); // biSize
    bmp.extend_from_slice(&(width as i32).to_le_bytes()); // biWidth
    bmp.extend_from_slice(&(-(height as i32)).to_le_bytes()); // biHeight (top-down)
    bmp.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
    bmp.extend_from_slice(&32u16.to_le_bytes()); // biBitCount
    bmp.extend_from_slice(&0u32.to_le_bytes()); // biCompression (BI_RGB)
    bmp.extend_from_slice(&(bgra.len() as u32).to_le_bytes()); // biSizeImage
    bmp.extend_from_slice(&11811i32.to_le_bytes()); // biXPelsPerMeter (300 DPI)
    bmp.extend_from_slice(&11811i32.to_le_bytes()); // biYPelsPerMeter (300 DPI)
    bmp.extend_from_slice(&0u32.to_le_bytes()); // biClrUsed
    bmp.extend_from_slice(&0u32.to_le_bytes()); // biClrImportant
    bmp.extend_from_slice(bgra);
    bmp
}

pub(crate) fn run_tesseract_single_pass(
    engine: &TesseractEngine,
    image_bytes: &[u8],
    psm: &str,
    region: OcrRegion,
) -> Result<Vec<OcrSegment>, String> {
    let executable = engine.exe.as_path();
    let mut command = Command::new(executable);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }

    if let Some(bin_dir) = executable.parent() {
        if !bin_dir.as_os_str().is_empty() && bin_dir.exists() {
            command.current_dir(bin_dir);
            if let Some(existing_path) = std::env::var_os("PATH") {
                let mut paths = vec![bin_dir.to_path_buf()];
                paths.extend(std::env::split_paths(&existing_path));
                if let Ok(joined) = std::env::join_paths(paths) {
                    command.env("PATH", joined);
                }
            }
        }
    }

    command
        .args(["stdin", "stdout", "--psm", psm, "tsv"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if let Some(tessdata_dir) = &engine.tessdata {
        command.env("TESSDATA_PREFIX", tessdata_dir);
    }

    let mut child = command.spawn().map_err(|e| {
        format!("Local OCR engine unavailable. Bundle tesseract.exe and tessdata under src-tauri/bin: {e}")
    })?;

    let mut stdin = child.stdin.take().ok_or("Unable to open OCR input")?;
    let output = std::thread::scope(|s| {
        let writer = s.spawn(move || stdin.write_all(image_bytes));
        let out = child
            .wait_with_output()
            .map_err(|e| format!("OCR process failed: {e}"))?;
        let _ = writer.join();
        Ok::<std::process::Output, String>(out)
    })?;

    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }

    let scale_x = region.page_width / region.image_width as f32;
    let scale_y = region.page_height / region.image_height as f32;
    let mut segments = Vec::new();

    for (row, line) in String::from_utf8_lossy(&output.stdout)
        .lines()
        .enumerate()
        .skip(1)
    {
        let fields: Vec<&str> = line.split('\t').collect();
        if fields.len() < 12 {
            continue;
        }
        let text = super::merge::clean_ocr_token(fields[11]);
        if text.is_empty() {
            continue;
        }
        let left: f32 = fields[6].parse().unwrap_or(0.0);
        let top: f32 = fields[7].parse().unwrap_or(0.0);
        let width: f32 = fields[8].parse().unwrap_or(0.0);
        let height: f32 = fields[9].parse().unwrap_or(0.0);
        if width <= 0.0 || height <= 0.0 {
            continue;
        }
        let confidence = fields[10].parse::<f32>().ok().filter(|value| *value >= 0.0);
        let line_number = fields[4].parse::<u32>().unwrap_or(0);
        let word_number = fields[5].parse::<u32>().unwrap_or(row as u32);
        segments.push(OcrSegment {
            id: format!("tess-{psm}-{row}"),
            text,
            x: region.offset_x + left * scale_x,
            y: region.offset_y + region.page_height - (top + height) * scale_y,
            width: width * scale_x,
            height: height * scale_y,
            source: "ocr".to_string(),
            engine: "tesseract".to_string(),
            confidence,
            quality: QUALITY_UNCERTAIN.to_string(),
            line: line_number,
            word: word_number,
        });
    }

    Ok(segments)
}

/// Renders a whole page to BGRA, dropping the global `DOCUMENTS` lock immediately after pixel copy.
/// When `scale_override` is `None`, scales so the longest edge stays near 2600px (capped at 2800px).
pub(crate) fn render_page_bgra(
    id: &str,
    page_index: u16,
    scale_override: Option<f32>,
) -> Result<(Vec<u8>, u32, u32, f32, f32), String> {
    let docs = crate::pdf::lock_documents();
    let doc = docs.get(id).ok_or("Document not found")?;
    let page = doc
        .pages()
        .get(page_index.into())
        .map_err(|error| error.to_string())?;
    let page_width = page.width().value;
    let page_height = page.height().value;
    let scale = scale_override.unwrap_or_else(|| {
        let max_pt = page_width.max(page_height).max(1.0);
        (2600.0 / max_pt).clamp(1.0, 3.5).min(2800.0 / max_pt)
    });
    let render_config = PdfRenderConfig::new()
        .set_format(PdfBitmapFormat::BGRA)
        .set_reverse_byte_order(false)
        .scale_page_by_factor(scale)
        .set_clear_color(PdfColor::WHITE);
    let bitmap = page
        .render_with_config(&render_config)
        .map_err(|error| error.to_string())?;
    let bitmap_width = bitmap.width() as u32;
    let bitmap_height = bitmap.height() as u32;
    let raw = bitmap.as_raw_bytes().to_vec();
    // Release the PDFium document lock before doing expensive image work.
    drop(docs);
    Ok((raw, bitmap_width, bitmap_height, page_width, page_height))
}

#[derive(serde::Serialize)]
pub struct OcrDiagnostics {
    pub pipeline_version: String,
    pub winrt_available: bool,
    pub winrt_error: Option<String>,
    pub tesseract_path: Option<String>,
    pub tesseract_version: Option<String>,
    pub tessdata_path: Option<String>,
    pub tesseract_error: Option<String>,
}

#[cfg(windows)]
pub(crate) fn winrt_status() -> (bool, Option<String>) {
    let _com_guard = ComGuard::new();
    match winrt_ocr_engine() {
        Ok(_) => (true, None),
        Err(error) => (false, Some(error)),
    }
}

#[cfg(not(windows))]
pub(crate) fn winrt_status() -> (bool, Option<String>) {
    (
        false,
        Some("Windows OCR is only available on Windows".to_string()),
    )
}
