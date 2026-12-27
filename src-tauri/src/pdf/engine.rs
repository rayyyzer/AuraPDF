use pdfium_render::prelude::*;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use tauri::Manager;

lazy_static::lazy_static! {
    static ref PDFIUM: Mutex<Option<Pdfium>> = Mutex::new(None);
    static ref DOCUMENTS: Mutex<HashMap<String, PdfDocument<'static>>> = Mutex::new(HashMap::new());
    pub(crate) static ref DOCUMENT_PASSWORDS: Mutex<HashMap<String, String>> = Mutex::new(HashMap::new());
}

fn lock_pdfium() -> MutexGuard<'static, Option<Pdfium>> {
    PDFIUM.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn lock_documents() -> MutexGuard<'static, HashMap<String, PdfDocument<'static>>> {
    DOCUMENTS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn lock_document_passwords() -> MutexGuard<'static, HashMap<String, String>> {
    DOCUMENT_PASSWORDS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub(crate) fn get_document_password(id: &str) -> Option<String> {
    let guard = lock_document_passwords();
    if let Some(exact) = guard.get(id) {
        return Some(exact.clone());
    }
    let normalized =
        crate::launch::normalize_windows_path_string(std::path::Path::new(id))
            .to_ascii_lowercase();
    guard.iter().find_map(|(key, value)| {
        let key_norm = crate::launch::normalize_windows_path_string(std::path::Path::new(key))
            .to_ascii_lowercase();
        (key_norm == normalized).then(|| value.clone())
    })
}

pub(crate) fn clear_document_password(id: &str) {
    let mut guard = lock_document_passwords();
    guard.remove(id);
    let normalized =
        crate::launch::normalize_windows_path_string(std::path::Path::new(id))
            .to_ascii_lowercase();
    guard.retain(|key, _| {
        crate::launch::normalize_windows_path_string(std::path::Path::new(key))
            .to_ascii_lowercase()
            != normalized
    });
}

/// Borrows the process-wide PDFium instance as `'static`.
///
/// Safety: `PDFIUM` is a `lazy_static` that is initialised once and never dropped, so a
/// reference derived from its contents never dangles. This mirrors the borrow taken by
/// `pdf_open`.
pub(crate) fn pdfium_handle(app: &tauri::AppHandle) -> Result<&'static Pdfium, String> {
    init_pdfium(app)?;
    unsafe {
        let guard = lock_pdfium();
        let pointer = guard.as_ref().ok_or("PDFium not initialized")? as *const Pdfium;
        Ok(&*pointer)
    }
}

pub(crate) fn is_password_error(error: &PdfiumError) -> bool {
    matches!(
        error,
        PdfiumError::PdfiumLibraryInternalError(
            PdfiumInternalError::PasswordError | PdfiumInternalError::SecurityError
        )
    )
}

/// Loads a PDF from disk with optional password support and Windows Unicode path fallback.
pub(crate) fn load_pdf_with_password<'a>(
    pdfium: &'a Pdfium,
    path: &std::path::Path,
    password: Option<&str>,
) -> Result<PdfDocument<'a>, PdfiumError> {
    // Reject embedded NUL bytes up front because pdfium-render passes passwords via CString::new().unwrap().
    if password.is_some_and(|pw| pw.contains('\0')) {
        return Err(PdfiumError::PdfiumLibraryInternalError(
            PdfiumInternalError::PasswordError,
        ));
    }

    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let clean_path =
        std::path::PathBuf::from(crate::launch::normalize_windows_path_string(&canonical));

    match pdfium.load_pdf_from_file(&clean_path, password) {
        Ok(doc) => Ok(doc),
        Err(first_error) => {
            if is_password_error(&first_error) {
                return Err(first_error);
            }
            // Fallback for Windows Unicode paths where C's ANSI fopen() inside pdfium.dll
            // cannot open UTF-16 paths directly.
            let bytes = std::fs::read(&canonical).map_err(PdfiumError::IoError)?;
            pdfium.load_pdf_from_byte_vec(bytes, password)
        }
    }
}

/// Turns a PDFium load failure into a structured message the reader UI can react to.
pub(crate) fn describe_open_error_with_password(
    path: &std::path::Path,
    first: &PdfiumError,
    fallback: &PdfiumError,
    supplied_password: Option<&str>,
) -> String {
    if is_password_error(first) || is_password_error(fallback) {
        return if supplied_password.is_some_and(|p| !p.is_empty()) {
            "INCORRECT_PASSWORD".to_string()
        } else {
            "PASSWORD_PROTECTED".to_string()
        };
    }

    format!("Failed to load PDF '{}': {fallback:?}", path.display())
}

fn init_pdfium(app: &tauri::AppHandle) -> Result<(), String> {
    let mut pdfium_guard = lock_pdfium();
    if pdfium_guard.is_none() {
        let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
        let current_exe_bin = std::env::current_exe()
            .ok()
            .and_then(|path| path.parent().map(|parent| parent.join("bin")));
        let candidates = [
            resource_dir.join("bin"),
            current_exe_bin.unwrap_or_default(),
            std::path::PathBuf::from("src-tauri/bin"),
            std::path::PathBuf::from("bin"),
        ];

        let mut bind_error = String::new();
        let bind = candidates
            .iter()
            .filter(|path| !path.as_os_str().is_empty())
            .find_map(|bin_path| {
                let path = bin_path.to_string_lossy();
                match Pdfium::bind_to_library(
                    Pdfium::pdfium_platform_library_name_at_path(path.as_ref()),
                ) {
                    Ok(bind) => Some(bind),
                    Err(error) => {
                        bind_error = format!("{bin_path:?}: {error:?}");
                        None
                    }
                }
            })
            .or_else(|| Pdfium::bind_to_system_library().ok())
            .ok_or_else(|| {
                format!(
                    "Failed to bind to PDFium. Checked resource and local bin directories. Last error: {bind_error}"
                )
            })?;
        *pdfium_guard = Some(Pdfium::new(bind));
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct DocumentMeta {
    pub id: String,
    pub num_pages: u16,
}


#[derive(serde::Serialize)]
pub struct PageMeta {
    pub width: f64,
    pub height: f64,
}


#[derive(serde::Serialize)]
pub struct OutlineItem {
    pub title: String,
    pub page: u16,
    pub level: u32,
}

fn traverse_bookmarks(
    bookmark: &pdfium_render::prelude::PdfBookmark,
    level: u32,
    items: &mut Vec<OutlineItem>,
) {
    let title = bookmark.title().unwrap_or_default();
    let mut page = 0;

    if let Some(dest) = bookmark.destination() {
        if let Ok(p) = dest.page_index() {
            page = (p as u16) + 1; // 1-indexed for frontend
        }
    }

    if page > 0 {
        items.push(OutlineItem { title, page, level });
    }

    for kid in bookmark.iter_direct_children() {
        traverse_bookmarks(&kid, level + 1, items);
    }
}

pub(crate) fn open_document_sync(
    app: &tauri::AppHandle,
    id: String,
    path: String,
    password: Option<String>,
) -> Result<DocumentMeta, String> {
    let original_path = path.clone();
    let canonical = std::fs::canonicalize(&path)
        .map_err(|e| format!("PDF file is unavailable at '{}': {}", original_path, e))?;
    std::fs::metadata(&canonical)
        .map_err(|e| format!("PDF file is unavailable at '{}': {}", canonical.display(), e))?;
    let clean_path =
        std::path::PathBuf::from(crate::launch::normalize_windows_path_string(&canonical));
    if let Some(document) = lock_documents().get(&id) {
        return Ok(DocumentMeta {
            id,
            num_pages: u16::try_from(document.pages().len()).unwrap_or(u16::MAX),
        });
    }

    let pdfium_ref = pdfium_handle(app)?;
    let normalized_pw = password.filter(|pw| !pw.is_empty());

    let document = match load_pdf_with_password(pdfium_ref, &canonical, normalized_pw.as_deref()) {
        Ok(doc) => doc,
        Err(err) => {
            if !lock_documents().contains_key(&id) {
                lock_document_passwords().remove(&id);
            }
            return Err(describe_open_error_with_password(
                &clean_path,
                &err,
                &err,
                normalized_pw.as_deref(),
            ));
        }
    };

    let num_pages = u16::try_from(document.pages().len()).unwrap_or(u16::MAX);

    lock_documents().insert(id.clone(), document);
    {
        let mut passwords = lock_document_passwords();
        match normalized_pw {
            Some(pw) => {
                passwords.insert(id.clone(), pw);
            }
            None => {
                passwords.remove(&id);
            }
        }
    }

    Ok(DocumentMeta { id, num_pages })
}

pub(crate) fn close_document_sync(id: String) -> Result<(), String> {
    lock_documents().remove(&id);
    clear_document_password(&id);
    Ok(())
}

pub(crate) fn get_page_meta_sync(id: String, page_index: u16) -> Result<PageMeta, String> {
    let docs = lock_documents();
    let doc = docs.get(&id).ok_or("Document not found")?;
    let page = doc
        .pages()
        .get(page_index.into())
        .map_err(|e| e.to_string())?;

    Ok(PageMeta {
        width: page.width().value as f64,
        height: page.height().value as f64,
    })
}

pub(crate) fn get_outline_sync(id: String) -> Result<Vec<OutlineItem>, String> {
    let docs = lock_documents();
    let doc = docs.get(&id).ok_or("Document not found")?;

    let mut items = Vec::new();
    let bookmarks = doc.bookmarks();
    for bookmark in bookmarks.iter() {
        traverse_bookmarks(&bookmark, 0, &mut items);
    }
    Ok(items)
}
