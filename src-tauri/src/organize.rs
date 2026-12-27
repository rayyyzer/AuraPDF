use crate::pdf::{
    describe_open_error_with_password, get_document_password, load_pdf_with_password,
    lock_documents, pdfium_handle, DocumentMeta,
};
use pdfium_render::prelude::*;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(serde::Deserialize, serde::Serialize, Clone, Debug)]
pub struct PageSourceSpec {
    pub source_path: String,
    pub source_id: Option<String>,
    pub password: Option<String>,
    pub page_number: u16,
    pub rotation_delta: i32,
}

fn build_sibling_temp_path(output_path: &Path) -> PathBuf {
    let parent = output_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = output_path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.is_empty())
        .unwrap_or("document.pdf");
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    parent.join(format!("{file_name}.{}.{nanos}.{seq}.tmp", std::process::id()))
}

/// Saves a `PdfDocument` to a sibling `.tmp` file, reloads it with PDFium to confirm
/// structural validity (`pages().len() > 0`), and returns `(tmp_path, num_pages)`.
/// The temporary file is removed automatically if saving or verification fails.
pub(crate) fn save_temp_verified_pdf(
    pdfium: &Pdfium,
    document: PdfDocument<'_>,
    output_path: &Path,
    verify_password: Option<&str>,
) -> Result<(PathBuf, u16), String> {
    if output_path.file_name().is_none() {
        return Err(format!(
            "Invalid output PDF path '{}': missing file name",
            output_path.display()
        ));
    }

    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| {
                format!(
                    "Failed to create output directory '{}': {e}",
                    parent.display()
                )
            })?;
        }
    }

    let tmp_path = build_sibling_temp_path(output_path);

    let save_res = document.save_to_file(&tmp_path);
    drop(document);
    if let Err(e) = save_res {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!(
            "Failed to save temporary PDF '{}': {e:?}",
            tmp_path.display()
        ));
    }

    let verify_result = (|| -> Result<u16, String> {
        let clean_pw = verify_password.filter(|pw| !pw.is_empty());
        let verified = match load_pdf_with_password(pdfium, &tmp_path, clean_pw) {
            Ok(doc) => doc,
            Err(err) => {
                // FPDF_SaveAsCopy writes an unencrypted copy; fall back once if a password
                // was only associated with the original encrypted source.
                if clean_pw.is_some() {
                    load_pdf_with_password(pdfium, &tmp_path, None).map_err(|fallback_err| {
                        format!("Saved PDF verification failed: {fallback_err:?}")
                    })?
                } else {
                    return Err(format!("Saved PDF verification failed: {err:?}"));
                }
            }
        };

        let page_count = verified.pages().len();
        if page_count <= 0 {
            return Err("Saved PDF verification failed: document contains 0 pages".to_string());
        }
        u16::try_from(page_count)
            .map_err(|_| "Saved PDF verification failed: page count overflow".to_string())
    })();

    match verify_result {
        Ok(num_pages) => Ok((tmp_path, num_pages)),
        Err(err) => {
            let _ = std::fs::remove_file(&tmp_path);
            Err(err)
        }
    }
}

/// Atomically moves a verified temporary PDF file into its final destination path,
/// cleaning up the temporary file if moving fails.
pub(crate) fn commit_temp_pdf(tmp_path: &Path, output_path: &Path) -> Result<(), String> {
    match std::fs::rename(tmp_path, output_path) {
        Ok(()) => Ok(()),
        Err(rename_err) => {
            // Fallback copy + remove in case Windows prevents rename across volumes or transient locks.
            if let Err(copy_err) = std::fs::copy(tmp_path, output_path) {
                let _ = std::fs::remove_file(tmp_path);
                return Err(format!(
                    "Failed to replace destination PDF '{}' (rename: {rename_err}; copy: {copy_err})",
                    output_path.display()
                ));
            }
            let _ = std::fs::remove_file(tmp_path);
            Ok(())
        }
    }
}

pub(crate) fn atomic_save_verified_pdf(
    pdfium: &Pdfium,
    document: PdfDocument<'_>,
    output_path: &Path,
    verify_password: Option<&str>,
) -> Result<u16, String> {
    let (tmp_path, num_pages) =
        save_temp_verified_pdf(pdfium, document, output_path, verify_password)?;
    commit_temp_pdf(&tmp_path, output_path)?;
    Ok(num_pages)
}

fn map_rotation_degrees(degrees: i32) -> PdfPageRenderRotation {
    match degrees.rem_euclid(360) {
        90 => PdfPageRenderRotation::Degrees90,
        180 => PdfPageRenderRotation::Degrees180,
        270 => PdfPageRenderRotation::Degrees270,
        _ => PdfPageRenderRotation::None,
    }
}

fn canonical_path_key(raw_path: &str) -> String {
    let p = Path::new(raw_path);
    let resolved = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    crate::launch::normalize_windows_path_string(&resolved)
}

pub(crate) fn build_organized_pdf<'a>(
    pdfium: &'a Pdfium,
    specs: &[PageSourceSpec],
) -> Result<PdfDocument<'a>, String> {
    if specs.is_empty() {
        return Err("Cannot assemble a PDF with zero pages".to_string());
    }

    for spec in specs {
        if spec.page_number == 0 {
            return Err("Page numbers must be 1-based (>= 1)".to_string());
        }
        if spec.rotation_delta % 90 != 0 {
            return Err(format!(
                "Invalid rotation delta {} for page {}: must be a multiple of 90",
                spec.rotation_delta, spec.page_number
            ));
        }
    }

    let mut source_docs: HashMap<String, PdfDocument<'a>> = HashMap::new();
    for spec in specs {
        let key = canonical_path_key(&spec.source_path);
        if source_docs.contains_key(&key) {
            continue;
        }

        let pw = spec
            .password
            .as_deref()
            .filter(|p| !p.is_empty())
            .map(str::to_string)
            .or_else(|| spec.source_id.as_deref().and_then(get_document_password));

        let path = PathBuf::from(&key);
        let doc = load_pdf_with_password(pdfium, &path, pw.as_deref()).map_err(|err| {
            describe_open_error_with_password(&path, &err, &err, pw.as_deref())
        })?;
        source_docs.insert(key, doc);
    }

    let mut new_doc = pdfium
        .create_new_pdf()
        .map_err(|e| format!("Failed to create output PDF document: {e:?}"))?;

    for (idx, spec) in specs.iter().enumerate() {
        let key = canonical_path_key(&spec.source_path);
        let src_doc = source_docs
            .get(&key)
            .ok_or_else(|| format!("Missing loaded source document '{}'", spec.source_path))?;

        let total_pages = src_doc.pages().len();
        if total_pages <= 0 || i32::from(spec.page_number) > total_pages {
            return Err(format!(
                "Requested page {} out of bounds for '{}' (1..={})",
                spec.page_number, spec.source_path, total_pages
            ));
        }

        let src_idx = PdfPageIndex::from(spec.page_number - 1);
        let dest_idx = PdfPageIndex::try_from(idx)
            .map_err(|_| "Output PDF page count overflow".to_string())?;

        new_doc
            .pages_mut()
            .copy_page_from_document(src_doc, src_idx, dest_idx)
            .map_err(|e| {
                format!(
                    "Failed to copy page {} from '{}': {e:?}",
                    spec.page_number, spec.source_path
                )
            })?;

        if spec.rotation_delta.rem_euclid(360) != 0 {
            let mut copied_page = new_doc
                .pages_mut()
                .get(dest_idx)
                .map_err(|e| format!("Failed to inspect copied page {}: {e:?}", idx + 1))?;
            let current_deg = copied_page
                .rotation()
                .map(|r| r.as_degrees() as i32)
                .unwrap_or(0);
            let next_deg = (current_deg + spec.rotation_delta).rem_euclid(360);
            copied_page.set_rotation(map_rotation_degrees(next_deg));
        }
    }

    drop(source_docs);
    Ok(new_doc)
}

#[tauri::command]
pub async fn pdf_organize_apply(
    app: tauri::AppHandle,
    specs: Vec<PageSourceSpec>,
    output_path: String,
    replace_doc_id: Option<String>,
) -> Result<DocumentMeta, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let pdfium = pdfium_handle(&app)?;
        let out_path = PathBuf::from(crate::launch::normalize_windows_path_string(Path::new(
            &output_path,
        )));

        let new_doc = build_organized_pdf(pdfium, &specs)?;
        let (tmp_path, num_pages) = save_temp_verified_pdf(pdfium, new_doc, &out_path, None)?;

        if let Some(doc_id) = replace_doc_id {
            // Release any Windows file handle held by the open PDFium document before replacing it.
            let removed_prev = lock_documents().remove(&doc_id);
            drop(removed_prev);

            if let Err(err) = commit_temp_pdf(&tmp_path, &out_path) {
                if out_path.exists() {
                    let prev_pw = get_document_password(&doc_id);
                    if let Ok(restored) = load_pdf_with_password(pdfium, &out_path, prev_pw.as_deref()) {
                        lock_documents().insert(doc_id, restored);
                    }
                }
                return Err(err);
            }

            let reopened = load_pdf_with_password(pdfium, &out_path, None).map_err(|err| {
                format!(
                    "Replaced '{}' successfully, but failed to reopen it: {err:?}",
                    out_path.display()
                )
            })?;
            let verified_pages = u16::try_from(reopened.pages().len()).unwrap_or(num_pages);
            lock_documents().insert(doc_id.clone(), reopened);
            crate::pdf::clear_document_password(&doc_id);

            Ok(DocumentMeta {
                id: doc_id,
                num_pages: verified_pages,
            })
        } else {
            commit_temp_pdf(&tmp_path, &out_path)?;
            Ok(DocumentMeta {
                id: crate::launch::normalize_windows_path_string(&out_path),
                num_pages,
            })
        }
    })
    .await
    .unwrap_or_else(|e| Err(format!("Task failed: {e}")))
}

pub fn parse_page_ranges(range_str: &str, total_pages: u16) -> Result<Vec<u16>, String> {
    if total_pages == 0 {
        return Err("Document has zero pages".to_string());
    }

    let trimmed = range_str.trim();
    if trimmed.is_empty() {
        return Err("Page range cannot be empty".to_string());
    }

    let mut pages = Vec::new();
    for raw_part in trimmed.split(',') {
        let part = raw_part.trim();
        if part.is_empty() {
            return Err(format!("Invalid empty segment in page range '{range_str}'"));
        }

        if let Some((start_str, end_str)) = part.split_once('-') {
            let start = start_str
                .trim()
                .parse::<u16>()
                .map_err(|_| format!("Invalid start page in range '{part}'"))?;
            let end = end_str
                .trim()
                .parse::<u16>()
                .map_err(|_| format!("Invalid end page in range '{part}'"))?;

            if start == 0 || end == 0 {
                return Err(format!("Page numbers must be >= 1 in range '{part}'"));
            }
            if start > end {
                return Err(format!(
                    "Invalid reversed page range '{part}': start {start} > end {end}"
                ));
            }
            if end > total_pages {
                return Err(format!(
                    "Page {end} in range '{part}' exceeds total pages ({total_pages})"
                ));
            }

            for p in start..=end {
                pages.push(p);
            }
        } else {
            let page = part
                .parse::<u16>()
                .map_err(|_| format!("Invalid page number '{part}'"))?;
            if page == 0 || page > total_pages {
                return Err(format!(
                    "Page {page} out of range (1..={total_pages})"
                ));
            }
            pages.push(page);
        }
    }

    if pages.is_empty() {
        return Err("Page range resolved to zero pages".to_string());
    }

    Ok(pages)
}

pub(crate) fn sanitize_split_base_name(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_ext = if trimmed.len() >= 4 && trimmed[trimmed.len() - 4..].eq_ignore_ascii_case(".pdf") {
        &trimmed[..trimmed.len() - 4]
    } else {
        trimmed
    };

    let sanitized: String = without_ext
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();

    let cleaned = sanitized.trim().trim_matches('.');
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "document".to_string()
    } else {
        cleaned.to_string()
    }
}

pub(crate) fn split_pdf_by_ranges_with_pdfium(
    pdfium: &Pdfium,
    src_path: &Path,
    password: Option<&str>,
    ranges: &[String],
    output_dir: &Path,
    base_name: &str,
) -> Result<Vec<String>, String> {
    if ranges.is_empty() {
        return Err("At least one page range must be provided".to_string());
    }

    let src_doc = load_pdf_with_password(pdfium, src_path, password).map_err(|err| {
        describe_open_error_with_password(src_path, &err, &err, password)
    })?;
    let total_pages = u16::try_from(src_doc.pages().len())
        .map_err(|_| "Source PDF page count overflow".to_string())?;

    let mut parsed_parts = Vec::with_capacity(ranges.len());
    for range in ranges {
        parsed_parts.push(parse_page_ranges(range, total_pages)?);
    }

    std::fs::create_dir_all(output_dir).map_err(|e| {
        format!(
            "Failed to create output directory '{}': {e}",
            output_dir.display()
        )
    })?;

    let clean_base = sanitize_split_base_name(base_name);
    let mut written_paths = Vec::with_capacity(parsed_parts.len());

    for (part_idx, pages) in parsed_parts.iter().enumerate() {
        let mut part_doc = pdfium
            .create_new_pdf()
            .map_err(|e| format!("Failed to create split PDF part: {e:?}"))?;

        for (dest_pos, &page_num) in pages.iter().enumerate() {
            let src_idx = PdfPageIndex::from(page_num - 1);
            let dest_idx = PdfPageIndex::try_from(dest_pos)
                .map_err(|_| "Split PDF page count overflow".to_string())?;
            part_doc
                .pages_mut()
                .copy_page_from_document(&src_doc, src_idx, dest_idx)
                .map_err(|e| {
                    format!(
                        "Failed to copy page {page_num} into part {}: {e:?}",
                        part_idx + 1
                    )
                })?;
        }

        let part_path = output_dir.join(format!("{clean_base}_part_{}.pdf", part_idx + 1));
        atomic_save_verified_pdf(pdfium, part_doc, &part_path, None)?;
        written_paths.push(crate::launch::normalize_windows_path_string(&part_path));
    }

    Ok(written_paths)
}

#[tauri::command]
pub async fn pdf_split_by_ranges(
    app: tauri::AppHandle,
    id: String,
    path: String,
    ranges: Vec<String>,
    output_dir: String,
    base_name: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let pdfium = pdfium_handle(&app)?;
        let pw = get_document_password(&id);
        let src_path = PathBuf::from(canonical_path_key(&path));
        let out_dir = PathBuf::from(crate::launch::normalize_windows_path_string(Path::new(
            &output_dir,
        )));

        split_pdf_by_ranges_with_pdfium(
            pdfium,
            &src_path,
            pw.as_deref(),
            &ranges,
            &out_dir,
            &base_name,
        )
    })
    .await
    .unwrap_or_else(|e| Err(format!("Task failed: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::tests::shared_test_pdfium;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "velapdf_organize_{tag}_{}_{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    fn create_sample_pdf_file(pdfium: &Pdfium, path: &Path, num_pages: u16, tag: &str) {
        let mut doc = pdfium.create_new_pdf().expect("create sample pdf");
        for i in 0..num_pages {
            let mut page = doc
                .pages_mut()
                .create_page_at_end(PdfPagePaperSize::a4())
                .expect("create page");
            let font = doc.fonts_mut().helvetica();
            let mut text = PdfPageTextObject::new(
                &doc,
                format!("{tag}-page-{}", i + 1),
                font,
                PdfPoints::new(14.0),
            )
            .expect("create text object");
            text.translate(PdfPoints::new(72.0), PdfPoints::new(200.0))
                .expect("translate text");
            page.objects_mut()
                .add_text_object(text)
                .expect("add text object");
        }
        doc.save_to_file(path).expect("save sample pdf");
    }

    #[test]
    fn test_parse_page_ranges_valid_and_invalid() {
        assert_eq!(parse_page_ranges("1-3, 5", 6).unwrap(), vec![1, 2, 3, 5]);
        assert_eq!(parse_page_ranges("4, 2-3, 1", 4).unwrap(), vec![4, 2, 3, 1]);
        assert_eq!(parse_page_ranges("2-2", 3).unwrap(), vec![2]);

        assert!(parse_page_ranges("", 5).is_err());
        assert!(parse_page_ranges("   ", 5).is_err());
        assert!(parse_page_ranges("0-2", 5).is_err());
        assert!(parse_page_ranges("0", 5).is_err());
        assert!(parse_page_ranges("1-6", 5).is_err());
        assert!(parse_page_ranges("4-2", 5).is_err());
        assert!(parse_page_ranges("1,,3", 5).is_err());
        assert!(parse_page_ranges("1,abc", 5).is_err());
        assert!(parse_page_ranges("1", 0).is_err());
    }

    #[test]
    fn test_sanitize_split_base_name() {
        assert_eq!(sanitize_split_base_name("Report.PDF"), "Report");
        assert_eq!(sanitize_split_base_name("my:bad/file*name?.pdf"), "my_bad_file_name_");
        assert_eq!(sanitize_split_base_name("..."), "document");
        assert_eq!(sanitize_split_base_name("   "), "document");
    }

    #[test]
    fn test_merge_reorder_delete_and_permanent_rotate() {
        let dir = temp_test_dir("merge_rotate");
        let src_a = dir.join("a.pdf");
        let src_b = dir.join("b.pdf");
        let out = dir.join("merged.pdf");

        let pdfium = shared_test_pdfium();
        create_sample_pdf_file(&pdfium, &src_a, 3, "DocA");
        create_sample_pdf_file(&pdfium, &src_b, 2, "DocB");

        // Reorder & delete pages from A (drop page 2, swap 3 before 1) and merge page 2 from B with +90 deg rotation.
        let specs = vec![
            PageSourceSpec {
                source_path: src_a.to_string_lossy().to_string(),
                source_id: None,
                password: None,
                page_number: 3,
                rotation_delta: 90,
            },
            PageSourceSpec {
                source_path: src_b.to_string_lossy().to_string(),
                source_id: None,
                password: None,
                page_number: 2,
                rotation_delta: 180,
            },
            PageSourceSpec {
                source_path: src_a.to_string_lossy().to_string(),
                source_id: None,
                password: None,
                page_number: 1,
                rotation_delta: -90,
            },
        ];

        let assembled = build_organized_pdf(&pdfium, &specs).expect("build organized pdf");
        let saved_pages =
            atomic_save_verified_pdf(&pdfium, assembled, &out, None).expect("atomic save");
        assert_eq!(saved_pages, 3);

        let reopened = load_pdf_with_password(&pdfium, &out, None).expect("reopen merged pdf");
        assert_eq!(reopened.pages().len(), 3);

        let p0 = reopened.pages().get(0).unwrap();
        let t0 = p0.text().unwrap().all();
        assert_eq!(p0.rotation().unwrap(), PdfPageRenderRotation::Degrees90);
        assert!(t0.contains("DocA-page-3"), "p0 text was: {t0:?}");

        let p1 = reopened.pages().get(1).unwrap();
        let t1 = p1.text().unwrap().all();
        assert_eq!(p1.rotation().unwrap(), PdfPageRenderRotation::Degrees180);
        assert!(t1.contains("DocB-page-2"), "p1 text was: {t1:?}");

        let p2 = reopened.pages().get(2).unwrap();
        let t2 = p2.text().unwrap().all();
        assert_eq!(p2.rotation().unwrap(), PdfPageRenderRotation::Degrees270);
        assert!(t2.contains("DocA-page-1"), "p2 text was: {t2:?}");

        // Confirm no stray .tmp files were left in dir.
        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "stray tmp files found: {leftovers:?}");

        drop(reopened);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_split_by_ranges_creates_verified_parts() {
        let dir = temp_test_dir("split");
        let src = dir.join("source.pdf");
        let out_dir = dir.join("parts");

        let pdfium = shared_test_pdfium();
        create_sample_pdf_file(&pdfium, &src, 5, "SplitSrc");

        let written = split_pdf_by_ranges_with_pdfium(
            &pdfium,
            &src,
            None,
            &["1-2".to_string(), "3,5".to_string()],
            &out_dir,
            "Sample:Report.pdf",
        )
        .expect("split pdf");

        assert_eq!(written.len(), 2);

        let part1 = load_pdf_with_password(&pdfium, Path::new(&written[0]), None).unwrap();
        assert_eq!(part1.pages().len(), 2);
        assert!(part1.pages().get(0).unwrap().text().unwrap().all().contains("SplitSrc-page-1"));
        assert!(part1.pages().get(1).unwrap().text().unwrap().all().contains("SplitSrc-page-2"));

        let part2 = load_pdf_with_password(&pdfium, Path::new(&written[1]), None).unwrap();
        assert_eq!(part2.pages().len(), 2);
        assert!(part2.pages().get(0).unwrap().text().unwrap().all().contains("SplitSrc-page-3"));
        assert!(part2.pages().get(1).unwrap().text().unwrap().all().contains("SplitSrc-page-5"));

        drop(part1);
        drop(part2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_atomic_save_cleans_temp_file_on_empty_doc_error() {
        let dir = temp_test_dir("empty_err");
        let out = dir.join("bad.pdf");
        let pdfium = shared_test_pdfium();
        let empty_doc = pdfium.create_new_pdf().expect("create empty pdf");

        let res = atomic_save_verified_pdf(&pdfium, empty_doc, &out, None);
        assert!(res.is_err());
        assert!(!out.exists(), "destination file must not exist on failed save");

        let leftovers: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "temp file must be cleaned up on verification failure");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
