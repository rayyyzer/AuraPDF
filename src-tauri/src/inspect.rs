use crate::pdf::lock_documents;
use pdfium_render::prelude::*;

pub const SIGNATURE_STATUS_METADATA_ONLY: &str =
    "Signature metadata present — cryptographic X.509 certificate verification is not performed.";
pub const SIGNATURE_STATUS_UNSIGNED_FIELD: &str =
    "Unsigned signature field — no embedded cryptographic signature payload.";

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct EmbeddedAnnotationItem {
    pub page_number: u16,
    pub annotation_index: usize,
    pub annotation_type: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub contents: Option<String>,
    pub creator: Option<String>,
    pub creation_date: Option<String>,
    pub modification_date: Option<String>,
    pub color_hex: Option<String>,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub struct SignatureMetadataItem {
    pub signature_index: Option<usize>,
    pub page_number: Option<u16>,
    pub field_name: Option<String>,
    pub has_appearance: bool,
    pub modified_date: Option<String>,
    pub reason: Option<String>,
    pub signing_date: Option<String>,
    pub mdp_permission: Option<String>,
    pub byte_length: usize,
    pub status_label: String,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct DocumentInspectionReport {
    pub annotation_count: usize,
    pub signature_count: usize,
    pub annotations: Vec<EmbeddedAnnotationItem>,
    pub signatures: Vec<SignatureMetadataItem>,
}

#[derive(Clone, Debug)]
struct DocSignatureSnapshot {
    signature_index: usize,
    reason: Option<String>,
    signing_date: Option<String>,
    mdp_permission: Option<String>,
    byte_length: usize,
}

#[derive(Clone, Debug)]
struct PageSignatureWidgetSnapshot {
    page_number: u16,
    field_name: Option<String>,
    has_appearance: bool,
    modified_date: Option<String>,
}

fn annotation_type_label(ty: PdfPageAnnotationType) -> &'static str {
    match ty {
        PdfPageAnnotationType::Text => "Text",
        PdfPageAnnotationType::FreeText => "FreeText",
        PdfPageAnnotationType::Line => "Line",
        PdfPageAnnotationType::Square => "Square",
        PdfPageAnnotationType::Circle => "Circle",
        PdfPageAnnotationType::Polygon => "Polygon",
        PdfPageAnnotationType::Polyline => "Polyline",
        PdfPageAnnotationType::Highlight => "Highlight",
        PdfPageAnnotationType::Underline => "Underline",
        PdfPageAnnotationType::Squiggly => "Squiggly",
        PdfPageAnnotationType::Strikeout => "Strikeout",
        PdfPageAnnotationType::Stamp => "Stamp",
        PdfPageAnnotationType::Caret => "Caret",
        PdfPageAnnotationType::Ink => "Ink",
        PdfPageAnnotationType::Popup => "Popup",
        PdfPageAnnotationType::FileAttachment => "FileAttachment",
        PdfPageAnnotationType::Sound => "Sound",
        PdfPageAnnotationType::Movie => "Movie",
        PdfPageAnnotationType::Screen => "Screen",
        PdfPageAnnotationType::PrinterMark => "PrinterMark",
        PdfPageAnnotationType::TrapNet => "TrapNet",
        PdfPageAnnotationType::Watermark => "Watermark",
        PdfPageAnnotationType::ThreeD => "ThreeD",
        PdfPageAnnotationType::RichMedia => "RichMedia",
        PdfPageAnnotationType::Redacted => "Redacted",
        PdfPageAnnotationType::Link => "Link",
        PdfPageAnnotationType::Widget => "Widget",
        PdfPageAnnotationType::XfaWidget => "XfaWidget",
        PdfPageAnnotationType::Unknown => "Unknown",
    }
}

fn mdp_permission_label(
    perm: Result<PdfSignatureModificationDetectionPermission, PdfiumError>,
) -> Option<String> {
    match perm {
        Ok(PdfSignatureModificationDetectionPermission::Mdp1) => {
            Some("MDP1 (No changes permitted)".to_string())
        }
        Ok(PdfSignatureModificationDetectionPermission::Mdp2) => {
            Some("MDP2 (Form filling & signing permitted)".to_string())
        }
        Ok(PdfSignatureModificationDetectionPermission::Mdp3) => {
            Some("MDP3 (Forms, signing & annotations permitted)".to_string())
        }
        Err(_) => None,
    }
}

fn is_non_black(color: &PdfColor) -> bool {
    color.red() != 0 || color.green() != 0 || color.blue() != 0
}

fn extract_annotation_color_hex(annot: &PdfPageAnnotation<'_>) -> Option<String> {
    let fill = annot.fill_color().ok().filter(|c| c.alpha() > 0);
    let stroke = annot.stroke_color().ok().filter(|c| c.alpha() > 0);

    // Prefer explicit non-black /IC or /C because pdfium-render's annotation color fallback
    // returns opaque black when a dictionary key is absent.
    let chosen = fill
        .filter(is_non_black)
        .or_else(|| stroke.filter(is_non_black))
        .or(stroke)
        .or(fill);

    chosen.map(|c| format!("#{:02X}{:02X}{:02X}", c.red(), c.green(), c.blue()))
}

fn non_empty_string(opt: Option<String>) -> Option<String> {
    opt.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn collect_document_signatures(doc: &PdfDocument<'_>) -> Vec<DocSignatureSnapshot> {
    doc.signatures()
        .iter()
        .enumerate()
        .map(|(signature_index, sig)| DocSignatureSnapshot {
            signature_index,
            reason: non_empty_string(sig.reason()),
            signing_date: non_empty_string(sig.signing_date()),
            mdp_permission: mdp_permission_label(sig.modification_detection_permission()),
            byte_length: sig.bytes().len(),
        })
        .collect()
}

fn inspect_single_page(
    page: &PdfPage<'_>,
    page_number: u16,
) -> (Vec<EmbeddedAnnotationItem>, Vec<PageSignatureWidgetSnapshot>) {
    let mut annotations = Vec::new();
    let mut sig_widgets = Vec::new();

    for (annotation_index, annot) in page.annotations().iter().enumerate() {
        let ann_type = annot.annotation_type();

        if matches!(
            ann_type,
            PdfPageAnnotationType::Widget | PdfPageAnnotationType::XfaWidget
        ) {
            if let Some(widget) = annot.as_widget_annotation() {
                if let Some(PdfFormField::Signature(sig_field)) = widget.form_field() {
                    let has_appearance =
                        !annot.objects().is_empty() || sig_field.appearance_stream().is_some();
                    sig_widgets.push(PageSignatureWidgetSnapshot {
                        page_number,
                        field_name: non_empty_string(sig_field.name()),
                        has_appearance,
                        modified_date: non_empty_string(annot.modification_date()),
                    });
                }
            }
            continue;
        }

        if ann_type == PdfPageAnnotationType::Link {
            continue;
        }

        let (x, y, width, height) = match annot.bounds() {
            Ok(rect) => {
                let x = rect.left().value;
                let y = rect.bottom().value;
                let w = rect.width().value.abs();
                let h = rect.height().value.abs();
                (
                    if x.is_finite() { x } else { 0.0 },
                    if y.is_finite() { y } else { 0.0 },
                    if w.is_finite() { w } else { 0.0 },
                    if h.is_finite() { h } else { 0.0 },
                )
            }
            Err(_) => (0.0, 0.0, 0.0, 0.0),
        };

        let color_hex = extract_annotation_color_hex(&annot);

        annotations.push(EmbeddedAnnotationItem {
            page_number,
            annotation_index,
            annotation_type: annotation_type_label(ann_type).to_string(),
            x,
            y,
            width,
            height,
            contents: non_empty_string(annot.contents()),
            creator: non_empty_string(annot.creator()),
            creation_date: non_empty_string(annot.creation_date()),
            modification_date: non_empty_string(annot.modification_date()),
            color_hex,
        });
    }

    (annotations, sig_widgets)
}

fn merge_signature_snapshots(
    doc_sigs: Vec<DocSignatureSnapshot>,
    widgets: Vec<PageSignatureWidgetSnapshot>,
) -> Vec<SignatureMetadataItem> {
    let mut items = Vec::new();
    let mut widget_idx = 0;

    for sig in doc_sigs {
        let matched_widget = if widget_idx < widgets.len() {
            let w = &widgets[widget_idx];
            widget_idx += 1;
            Some(w)
        } else {
            None
        };

        items.push(SignatureMetadataItem {
            signature_index: Some(sig.signature_index),
            page_number: matched_widget.map(|w| w.page_number),
            field_name: matched_widget.and_then(|w| w.field_name.clone()),
            has_appearance: matched_widget.map(|w| w.has_appearance).unwrap_or(false),
            modified_date: matched_widget.and_then(|w| w.modified_date.clone()),
            reason: sig.reason,
            signing_date: sig.signing_date,
            mdp_permission: sig.mdp_permission,
            byte_length: sig.byte_length,
            status_label: SIGNATURE_STATUS_METADATA_ONLY.to_string(),
        });
    }

    for leftover in widgets.into_iter().skip(widget_idx) {
        let status_label = if leftover.has_appearance {
            SIGNATURE_STATUS_METADATA_ONLY
        } else {
            SIGNATURE_STATUS_UNSIGNED_FIELD
        };
        items.push(SignatureMetadataItem {
            signature_index: None,
            page_number: Some(leftover.page_number),
            field_name: leftover.field_name,
            has_appearance: leftover.has_appearance,
            modified_date: leftover.modified_date,
            reason: None,
            signing_date: None,
            mdp_permission: None,
            byte_length: 0,
            status_label: status_label.to_string(),
        });
    }

    items
}

#[cfg(test)]
pub(crate) fn inspect_pdf_document(doc: &PdfDocument<'_>) -> DocumentInspectionReport {
    let total_pages = usize::try_from(doc.pages().len().max(0)).unwrap_or(0);
    let doc_sigs = collect_document_signatures(doc);
    let mut annotations = Vec::new();
    let mut sig_widgets = Vec::new();

    for page_idx in 0..total_pages {
        if let Ok(idx) = PdfPageIndex::try_from(page_idx) {
            if let Ok(page) = doc.pages().get(idx) {
                let (mut page_annots, mut page_sigs) =
                    inspect_single_page(&page, (page_idx + 1) as u16);
                annotations.append(&mut page_annots);
                sig_widgets.append(&mut page_sigs);
            }
        }
    }

    let signatures = merge_signature_snapshots(doc_sigs, sig_widgets);
    DocumentInspectionReport {
        annotation_count: annotations.len(),
        signature_count: signatures.len(),
        annotations,
        signatures,
    }
}

#[tauri::command]
pub async fn pdf_inspect_document(id: String) -> Result<DocumentInspectionReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (total_pages, doc_sigs) = {
            let docs = lock_documents();
            let doc = docs.get(&id).ok_or("Document not found")?;
            let count = usize::try_from(doc.pages().len().max(0)).unwrap_or(0);
            let sigs = collect_document_signatures(doc);
            (count, sigs)
        };

        let mut annotations = Vec::new();
        let mut sig_widgets = Vec::new();

        for page_idx in 0..total_pages {
            let Ok(idx) = PdfPageIndex::try_from(page_idx) else {
                break;
            };
            let page_number = u16::try_from(page_idx + 1).unwrap_or(u16::MAX);
            // Re-acquire lock per page so long documents do not starve page rendering requests.
            let (mut page_annots, mut page_sigs) = {
                let docs = lock_documents();
                let doc = docs
                    .get(&id)
                    .ok_or("Document was closed while inspecting metadata")?;
                let page = doc
                    .pages()
                    .get(idx)
                    .map_err(|e| format!("Failed to inspect page {page_number}: {e:?}"))?;
                inspect_single_page(&page, page_number)
            };
            std::thread::yield_now();
            annotations.append(&mut page_annots);
            sig_widgets.append(&mut page_sigs);
        }

        let signatures = merge_signature_snapshots(doc_sigs, sig_widgets);
        Ok(DocumentInspectionReport {
            annotation_count: annotations.len(),
            signature_count: signatures.len(),
            annotations,
            signatures,
        })
    })
    .await
    .unwrap_or_else(|e| Err(format!("Task failed: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::tests::{build_raw_pdf, shared_test_pdfium};

    fn synthetic_inspect_pdf_bytes() -> Vec<u8> {
        // Objects:
        // 1: Catalog with AcroForm referencing signature widget 8
        // 2: Pages (1 page)
        // 3: Page 1 with Link (ignored), Text sticky note, Highlight, Widget signature
        // 4: Link annotation (must NOT appear in EmbeddedAnnotationItem list)
        // 5: Text annotation (sticky note) with author, contents, color
        // 6: Highlight annotation
        // 7: Signature dictionary (/Type /Sig /Reason /M /Contents)
        // 8: Signature Widget annotation referencing /V 7 0 R
        build_raw_pdf(&[
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [8 0 R] /SigFlags 3 >> >>",
            "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [4 0 R 5 0 R 6 0 R 8 0 R] >>",
            "<< /Type /Annot /Subtype /Link /Rect [20 740 120 760] /A << /S /URI /URI (https://example.com) >> >>",
            "<< /Type /Annot /Subtype /Text /Rect [100 600 124 624] /T (Alice Reviewer) /Contents (Check clause 4.2) /C [1.0 0.8 0.0] /M (D:20260102120000Z) /CreationDate (D:20260101100000Z) >>",
            "<< /Type /Annot /Subtype /Highlight /Rect [100 500 260 518] /QuadPoints [100 518 260 518 100 500 260 500] /T (Bob) /Contents (Key figure) /C [0.0 1.0 0.5] >>",
            "<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 100 200 50] /Contents <AABBCCDD> /Reason (Approved for release) /M (D:20260215093000Z) >>",
            "<< /Type /Annot /Subtype /Widget /FT /Sig /T (ApprovalSignature) /Rect [50 100 250 150] /M (D:20260215093000Z) /V 7 0 R /F 4 >>",
        ])
    }

    #[test]
    fn test_inspect_extracts_embedded_annotations_and_excludes_links_and_widgets() {
        let pdfium = shared_test_pdfium();
        let doc = pdfium
            .load_pdf_from_byte_vec(synthetic_inspect_pdf_bytes(), None)
            .expect("synthetic inspect PDF should load");

        let report = inspect_pdf_document(&doc);

        assert_eq!(report.annotation_count, 2);
        assert_eq!(report.annotations.len(), 2);

        let text = &report.annotations[0];
        assert_eq!(text.page_number, 1);
        assert_eq!(text.annotation_type, "Text");
        assert_eq!(text.creator.as_deref(), Some("Alice Reviewer"));
        assert_eq!(text.contents.as_deref(), Some("Check clause 4.2"));
        assert_eq!(text.color_hex.as_deref(), Some("#FFCC00"));
        assert_eq!(text.modification_date.as_deref(), Some("D:20260102120000Z"));
        assert_eq!(text.creation_date.as_deref(), Some("D:20260101100000Z"));

        let highlight = &report.annotations[1];
        assert_eq!(highlight.annotation_type, "Highlight");
        assert_eq!(highlight.creator.as_deref(), Some("Bob"));
        assert_eq!(highlight.contents.as_deref(), Some("Key figure"));
    }

    #[test]
    fn test_inspect_extracts_signature_metadata_with_explicit_disclaimer() {
        let pdfium = shared_test_pdfium();
        let doc = pdfium
            .load_pdf_from_byte_vec(synthetic_inspect_pdf_bytes(), None)
            .expect("synthetic inspect PDF should load");

        let report = inspect_pdf_document(&doc);

        assert_eq!(report.signature_count, 1);
        assert_eq!(report.signatures.len(), 1);
        let sig = &report.signatures[0];
        assert_eq!(sig.page_number, Some(1));
        assert_eq!(sig.field_name.as_deref(), Some("ApprovalSignature"));
        assert_eq!(sig.reason.as_deref(), Some("Approved for release"));
        assert_eq!(sig.signing_date.as_deref(), Some("D:20260215093000Z"));
        assert_eq!(sig.modified_date.as_deref(), Some("D:20260215093000Z"));
        assert_eq!(sig.status_label, SIGNATURE_STATUS_METADATA_ONLY);
    }

    #[test]
    fn test_merge_signature_snapshots_handles_unsigned_and_unmatched_widgets() {
        let doc_sigs = vec![DocSignatureSnapshot {
            signature_index: 0,
            reason: Some("Signed".to_string()),
            signing_date: None,
            mdp_permission: None,
            byte_length: 128,
        }];
        let widgets = vec![
            PageSignatureWidgetSnapshot {
                page_number: 1,
                field_name: Some("Sig1".to_string()),
                has_appearance: true,
                modified_date: None,
            },
            PageSignatureWidgetSnapshot {
                page_number: 2,
                field_name: Some("Sig2_Empty".to_string()),
                has_appearance: false,
                modified_date: None,
            },
        ];

        let merged = merge_signature_snapshots(doc_sigs, widgets);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].field_name.as_deref(), Some("Sig1"));
        assert_eq!(merged[0].byte_length, 128);
        assert_eq!(merged[0].status_label, SIGNATURE_STATUS_METADATA_ONLY);

        assert_eq!(merged[1].field_name.as_deref(), Some("Sig2_Empty"));
        assert_eq!(merged[1].page_number, Some(2));
        assert_eq!(merged[1].byte_length, 0);
        assert_eq!(merged[1].status_label, SIGNATURE_STATUS_UNSIGNED_FIELD);
    }
}
