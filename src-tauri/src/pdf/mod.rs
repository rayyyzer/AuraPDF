pub(crate) mod engine;
pub(crate) mod render;
pub(crate) mod search;
pub(crate) mod text;

#[cfg(test)]
pub(crate) mod tests;

pub use crate::ocr::OcrSegment;
pub use engine::{DocumentMeta, OutlineItem, PageMeta};
pub(crate) use engine::{
    clear_document_password, describe_open_error_with_password, get_document_password,
    load_pdf_with_password, lock_documents, pdfium_handle,
};
#[cfg(test)]
pub(crate) use engine::DOCUMENT_PASSWORDS;
pub use search::{is_safe_external_uri, PdfLinkItem, SearchMatch};
pub use text::TextSegment;

#[tauri::command]
pub async fn pdf_open(
    app: tauri::AppHandle,
    id: String,
    path: String,
    password: Option<String>,
) -> Result<DocumentMeta, String> {
    tauri::async_runtime::spawn_blocking(move || engine::open_document_sync(&app, id, path, password))
        .await
        .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn pdf_close(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || engine::close_document_sync(id))
        .await
        .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn pdf_get_page_meta(id: String, page_index: u16) -> Result<PageMeta, String> {
    tauri::async_runtime::spawn_blocking(move || engine::get_page_meta_sync(id, page_index))
        .await
        .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn pdf_render_page(
    id: String,
    page_index: u16,
    scale: f32,
    rotation: i32,
) -> Result<tauri::ipc::Response, String> {
    if !scale.is_finite() || scale < 0.05 || scale > 10.0 {
        return Err(
            "Invalid scale factor: must be a finite number between 0.05 and 10.0".to_string(),
        );
    }

    tauri::async_runtime::spawn_blocking(move || {
        let bytes = render::render_page_sync(id, page_index, scale, rotation)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn pdf_render_thumbnail(
    app: tauri::AppHandle,
    path: String,
    max_width: u32,
    page_index: Option<u16>,
) -> Result<tauri::ipc::Response, String> {
    let idx = page_index.unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = render::render_thumbnail_sync(&app, path, max_width, idx)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn pdf_get_outline(id: String) -> Result<Vec<OutlineItem>, String> {
    tauri::async_runtime::spawn_blocking(move || engine::get_outline_sync(id))
        .await
        .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn pdf_get_text_layer(id: String, page_index: u16) -> Result<Vec<TextSegment>, String> {
    tauri::async_runtime::spawn_blocking(move || text::get_text_layer_sync(id, page_index))
        .await
        .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn pdf_page_needs_ocr(id: String, page_index: u16) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || text::page_needs_ocr_sync(id, page_index))
        .await
        .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn pdf_get_page_links(id: String, page_index: u16) -> Result<Vec<PdfLinkItem>, String> {
    tauri::async_runtime::spawn_blocking(move || search::get_page_links_sync(id, page_index))
        .await
        .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}

#[tauri::command]
pub async fn pdf_open_external_uri(uri: String) -> Result<(), String> {
    search::open_external_uri_sync(uri)
}

#[tauri::command]
pub async fn pdf_search_document(id: String, query: String) -> Result<Vec<SearchMatch>, String> {
    tauri::async_runtime::spawn_blocking(move || search::search_document_sync(id, query))
        .await
        .unwrap_or_else(|e| Err(format!("Task failed: {}", e)))
}
