use super::engine::lock_documents;
use super::text::TextSegment;
use pdfium_render::prelude::*;

#[derive(serde::Serialize)]
pub struct SearchMatch {
    pub page: u16,
    pub bounds: Vec<TextSegment>,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct PdfLinkItem {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub kind: String,
    pub target_page: Option<u16>,
    pub uri: Option<String>,
}

pub fn is_safe_external_uri(uri: &str) -> bool {
    if uri.chars().any(|c| c.is_control()) {
        return false;
    }

    let trimmed = uri.trim();
    if trimmed.is_empty() {
        return false;
    }

    let lower = trimmed.to_ascii_lowercase();
    if let Some(rest) = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
    {
        return !rest.is_empty()
            && !rest.starts_with('/')
            && !rest.starts_with('\\')
            && !rest.chars().any(|c| c.is_whitespace());
    }

    if let Some(rest) = lower.strip_prefix("mailto:") {
        return !rest.is_empty()
            && !rest.starts_with(char::is_whitespace)
            && !rest.starts_with('/')
            && !rest.starts_with('\\');
    }

    false
}

pub(crate) fn extract_page_links(page: &PdfPage<'_>) -> Vec<PdfLinkItem> {
    let mut items = Vec::new();

    for link in page.links().iter() {
        let Ok(rect) = link.rect() else {
            continue;
        };
        let x = rect.left().value;
        let y = rect.bottom().value;
        let width = rect.width().value.abs();
        let height = rect.height().value.abs();
        if !x.is_finite()
            || !y.is_finite()
            || !width.is_finite()
            || !height.is_finite()
            || width <= 0.0
            || height <= 0.0
        {
            continue;
        }

        if let Some(action) = link.action() {
            match action {
                PdfAction::Uri(u) => {
                    if let Ok(raw_uri) = u.uri() {
                        let trimmed = raw_uri.trim();
                        if is_safe_external_uri(trimmed) {
                            items.push(PdfLinkItem {
                                x,
                                y,
                                width,
                                height,
                                kind: "uri".to_string(),
                                target_page: None,
                                uri: Some(trimmed.to_string()),
                            });
                        }
                    }
                    continue;
                }
                PdfAction::LocalDestination(local) => {
                    if let Ok(dest) = local.destination() {
                        if let Ok(p_idx) = dest.page_index() {
                            if let Some(target_page) =
                                u16::try_from(p_idx).ok().and_then(|idx| idx.checked_add(1))
                            {
                                items.push(PdfLinkItem {
                                    x,
                                    y,
                                    width,
                                    height,
                                    kind: "page".to_string(),
                                    target_page: Some(target_page),
                                    uri: None,
                                });
                            }
                        }
                    }
                    continue;
                }
                _ => continue,
            }
        }

        if let Some(dest) = link.destination() {
            if let Ok(p_idx) = dest.page_index() {
                if let Some(target_page) =
                    u16::try_from(p_idx).ok().and_then(|idx| idx.checked_add(1))
                {
                    items.push(PdfLinkItem {
                        x,
                        y,
                        width,
                        height,
                        kind: "page".to_string(),
                        target_page: Some(target_page),
                        uri: None,
                    });
                }
            }
        }
    }

    items
}

pub(crate) fn search_document_sync(id: String, query: String) -> Result<Vec<SearchMatch>, String> {
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }

    let num_pages = {
        let docs = lock_documents();
        let doc = docs.get(&id).ok_or("Document not found")?;
        doc.pages().len()
    };

    let mut results = Vec::new();

    // Process page-by-page and release the lock between pages so viewport renders are never starved
    for page_idx in 0..num_pages {
        let docs = lock_documents();
        let Some(doc) = docs.get(&id) else {
            break;
        };
        if let Ok(page) = doc.pages().get(page_idx) {
            if let Ok(text) = page.text() {
                let mut page_matches = Vec::new();
                if let Ok(search) = text.search(&query, &PdfSearchOptions::default()) {
                    for match_item in
                        search.iter(pdfium_render::prelude::PdfSearchDirection::SearchForward)
                    {
                        for segment in match_item.iter() {
                            let bounds = segment.bounds();
                            page_matches.push(TextSegment {
                                text: segment.text(),
                                x: bounds.left().value,
                                y: bounds.bottom().value,
                                width: bounds.width().value,
                                height: bounds.height().value,
                            });
                        }
                    }
                }
                if !page_matches.is_empty() {
                    results.push(SearchMatch {
                        page: page_idx as u16,
                        bounds: page_matches,
                    });
                }
            }
        }
        drop(docs);
        std::thread::yield_now();
    }

    Ok(results)
}

pub(crate) fn get_page_links_sync(id: String, page_index: u16) -> Result<Vec<PdfLinkItem>, String> {
    let docs = lock_documents();
    let doc = docs.get(&id).ok_or("Document not found")?;
    let page = doc
        .pages()
        .get(page_index.into())
        .map_err(|e| format!("Failed to load page {page_index}: {e}"))?;
    Ok(extract_page_links(&page))
}

pub(crate) fn open_external_uri_sync(uri: String) -> Result<(), String> {
    if !is_safe_external_uri(&uri) {
        return Err("Blocked unsafe external URI scheme or malformed URI".to_string());
    }
    let trimmed = uri.trim();

    #[cfg(target_os = "windows")]
    {
        crate::win_assoc::shell_open_uri(trimmed)
            .map_err(|e| format!("Failed to open external URI: {e}"))
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = trimmed;
        Err("Opening external URIs is only supported on Windows".to_string())
    }
}
