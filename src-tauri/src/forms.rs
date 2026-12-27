use crate::organize::{commit_temp_pdf, save_temp_verified_pdf};
use crate::pdf::{
    describe_open_error_with_password, get_document_password, load_pdf_with_password,
    lock_documents, pdfium_handle,
};
use pdfium_render::prelude::*;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct FormFieldOptionDto {
    pub index: usize,
    pub label: Option<String>,
    pub selected: bool,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct FormFieldDto {
    pub annotation_index: usize,
    pub name: String,
    pub field_type: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub value: Option<String>,
    pub checked: bool,
    pub multiline: bool,
    pub read_only: bool,
    pub required: bool,
    pub group_value: Option<String>,
    pub options: Vec<FormFieldOptionDto>,
}

#[derive(serde::Deserialize, serde::Serialize, Clone, Debug)]
pub struct FormFieldUpdate {
    pub page_index: u16,
    pub annotation_index: usize,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub checked: bool,
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
pub struct FormSaveResult {
    pub id: String,
    pub num_pages: u16,
    pub skipped_fields: Vec<String>,
}

fn collect_options(options: &PdfFormFieldOptions<'_>) -> Vec<FormFieldOptionDto> {
    options
        .iter()
        .map(|opt| FormFieldOptionDto {
            index: opt.index(),
            label: opt.label().cloned(),
            selected: opt.is_set(),
        })
        .collect()
}

pub(crate) fn extract_page_form_fields(page: &PdfPage<'_>) -> Vec<FormFieldDto> {
    let mut fields = Vec::new();

    for (annotation_index, annot) in page.annotations().iter().enumerate() {
        let Some(widget) = annot.as_widget_annotation() else {
            continue;
        };
        let Ok(bounds) = annot.bounds() else {
            continue;
        };

        let x = bounds.left().value;
        let y = bounds.bottom().value;
        let width = bounds.width().value.abs();
        let height = bounds.height().value.abs();
        if !x.is_finite()
            || !y.is_finite()
            || !width.is_finite()
            || !height.is_finite()
            || width <= 0.0
            || height <= 0.0
        {
            continue;
        }

        let Some(field) = widget.form_field() else {
            continue;
        };

        let annot_read_only = annot.is_read_only();
        let (field_type, name, value, checked, multiline, field_read_only, required, group_value, options) =
            match field {
                PdfFormField::Text(t) => (
                    "text".to_string(),
                    t.name().unwrap_or_default(),
                    t.value(),
                    false,
                    t.is_multiline(),
                    t.is_read_only(),
                    t.is_required(),
                    None,
                    Vec::new(),
                ),
                PdfFormField::Checkbox(c) => (
                    "checkbox".to_string(),
                    c.name().unwrap_or_default(),
                    None,
                    c.is_checked().unwrap_or(false),
                    false,
                    c.is_read_only(),
                    c.is_required(),
                    c.group_value(),
                    Vec::new(),
                ),
                PdfFormField::RadioButton(r) => (
                    "radio".to_string(),
                    r.name().unwrap_or_default(),
                    r.appearance_stream(),
                    r.is_checked().unwrap_or(false),
                    false,
                    r.is_read_only(),
                    r.is_required(),
                    r.group_value(),
                    Vec::new(),
                ),
                PdfFormField::ComboBox(cb) => (
                    "combobox".to_string(),
                    cb.name().unwrap_or_default(),
                    cb.value(),
                    false,
                    false,
                    cb.is_read_only(),
                    cb.is_required(),
                    None,
                    collect_options(cb.options()),
                ),
                PdfFormField::ListBox(lb) => (
                    "listbox".to_string(),
                    lb.name().unwrap_or_default(),
                    lb.value(),
                    false,
                    false,
                    lb.is_read_only(),
                    lb.is_required(),
                    None,
                    collect_options(lb.options()),
                ),
                PdfFormField::Signature(sig) => (
                    "signature".to_string(),
                    sig.name().unwrap_or_default(),
                    None,
                    false,
                    false,
                    sig.is_read_only(),
                    sig.is_required(),
                    None,
                    Vec::new(),
                ),
                PdfFormField::PushButton(btn) => (
                    "button".to_string(),
                    btn.name().unwrap_or_default(),
                    None,
                    false,
                    false,
                    btn.is_read_only(),
                    btn.is_required(),
                    None,
                    Vec::new(),
                ),
                PdfFormField::Unknown(u) => (
                    "unknown".to_string(),
                    u.name().unwrap_or_default(),
                    None,
                    false,
                    false,
                    u.is_read_only(),
                    u.is_required(),
                    None,
                    Vec::new(),
                ),
            };

        fields.push(FormFieldDto {
            annotation_index,
            name,
            field_type,
            x,
            y,
            width,
            height,
            value,
            checked,
            multiline,
            read_only: annot_read_only || field_read_only,
            required,
            group_value,
            options,
        });
    }

    fields
}

#[tauri::command]
pub async fn pdf_get_page_form_fields(
    id: String,
    page_index: u16,
) -> Result<Vec<FormFieldDto>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let docs = lock_documents();
        let doc = docs.get(&id).ok_or("Document not found")?;
        let page = doc
            .pages()
            .get(page_index.into())
            .map_err(|e| format!("Failed to read page {page_index}: {e}"))?;
        Ok(extract_page_form_fields(&page))
    })
    .await
    .unwrap_or_else(|e| Err(format!("Task failed: {e}")))
}

fn skipped_label(update: &FormFieldUpdate, field_name: Option<&str>, reason: &str) -> String {
    let base = if !update.name.trim().is_empty() {
        update.name.trim()
    } else {
        field_name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("unnamed_field")
    };
    format!("{base}: {reason}")
}

pub(crate) fn apply_form_updates_to_doc(
    document: &mut PdfDocument<'_>,
    updates: &[FormFieldUpdate],
    flatten: bool,
) -> Result<Vec<String>, String> {
    let total_pages = document.pages().len();
    let mut grouped: BTreeMap<u16, Vec<&FormFieldUpdate>> = BTreeMap::new();
    for update in updates {
        grouped.entry(update.page_index).or_default().push(update);
    }

    let mut skipped_fields = Vec::new();

    for (page_index, page_updates) in grouped {
        if i32::from(page_index) >= total_pages {
            for update in page_updates {
                skipped_fields.push(skipped_label(
                    update,
                    None,
                    &format!("page index {page_index} out of bounds"),
                ));
            }
            continue;
        }

        let mut page = document
            .pages_mut()
            .get(page_index.into())
            .map_err(|e| format!("Failed to open page {page_index}: {e:?}"))?;

        for update in page_updates {
            let mut annot = match page.annotations_mut().get(update.annotation_index) {
                Ok(a) => a,
                Err(_) => {
                    skipped_fields.push(skipped_label(
                        update,
                        None,
                        &format!(
                            "annotation index {} out of bounds on page {page_index}",
                            update.annotation_index
                        ),
                    ));
                    continue;
                }
            };

            let annot_read_only = annot.is_read_only();
            let Some(widget) = annot.as_widget_annotation_mut() else {
                skipped_fields.push(skipped_label(
                    update,
                    None,
                    "target annotation is not a form widget",
                ));
                continue;
            };

            let Some(field) = widget.form_field_mut() else {
                skipped_fields.push(skipped_label(
                    update,
                    None,
                    "widget annotation has no bound form field",
                ));
                continue;
            };

            let actual_name = field.name().unwrap_or_default();
            if !update.name.trim().is_empty()
                && !actual_name.trim().is_empty()
                && actual_name.trim() != update.name.trim()
            {
                skipped_fields.push(skipped_label(
                    update,
                    Some(&actual_name),
                    &format!(
                        "widget at index {} resolved to '{actual_name}' instead of '{}'",
                        update.annotation_index, update.name
                    ),
                ));
                continue;
            }

            if annot_read_only || field.is_read_only() {
                skipped_fields.push(skipped_label(
                    update,
                    Some(&actual_name),
                    "field is read-only",
                ));
                continue;
            }

            match field {
                PdfFormField::Text(t) => {
                    if let Err(err) = t.set_value(&update.value) {
                        skipped_fields.push(skipped_label(
                            update,
                            Some(&actual_name),
                            &format!("failed to set text value ({err:?})"),
                        ));
                    }
                }
                PdfFormField::Checkbox(c) => {
                    if let Err(err) = c.set_checked(update.checked) {
                        skipped_fields.push(skipped_label(
                            update,
                            Some(&actual_name),
                            &format!("failed to update checkbox ({err:?})"),
                        ));
                    }
                }
                PdfFormField::RadioButton(r) => {
                    if update.checked {
                        if let Err(err) = r.set_checked() {
                            skipped_fields.push(skipped_label(
                                update,
                                Some(&actual_name),
                                &format!("failed to select radio option ({err:?})"),
                            ));
                        }
                    }
                }
                PdfFormField::ComboBox(_) | PdfFormField::ListBox(_) => {
                    // Verified in pdfium-render 0.9.4 source: PdfFormComboBoxField and
                    // PdfFormListBoxField have no mutable setter methods, and annotation_handle()
                    // is pub(crate), so ComboBox/ListBox are inspect-only without unsafe handle access.
                    skipped_fields.push(skipped_label(
                        update,
                        Some(&actual_name),
                        "ComboBox/ListBox mutation requires PDFium raw handle (unsupported in pdfium-render 0.9.4); inspect-only",
                    ));
                }
                PdfFormField::Signature(_)
                | PdfFormField::PushButton(_)
                | PdfFormField::Unknown(_) => {
                    skipped_fields.push(skipped_label(
                        update,
                        Some(&actual_name),
                        "field type is not editable",
                    ));
                }
            }
        }
    }

    if flatten && total_pages > 0 {
        for page_idx in 0..total_pages {
            if let Ok(mut page) = document.pages_mut().get(page_idx) {
                let _ = page.flatten();
            }
        }
    }

    Ok(skipped_fields)
}

fn normalized_path_buf(raw: &str) -> PathBuf {
    let p = Path::new(raw);
    let resolved = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    PathBuf::from(crate::launch::normalize_windows_path_string(&resolved))
}

#[tauri::command]
pub async fn pdf_save_form_fields(
    app: tauri::AppHandle,
    id: String,
    source_path: String,
    output_path: String,
    updates: Vec<FormFieldUpdate>,
    flatten: bool,
    replace_current: bool,
) -> Result<FormSaveResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let pdfium = pdfium_handle(&app)?;
        let src_path = normalized_path_buf(&source_path);
        let out_path = normalized_path_buf(&output_path);
        let pw = get_document_password(&id);

        let mut document =
            load_pdf_with_password(pdfium, &src_path, pw.as_deref()).map_err(|err| {
                describe_open_error_with_password(&src_path, &err, &err, pw.as_deref())
            })?;

        let skipped_fields = apply_form_updates_to_doc(&mut document, &updates, flatten)?;

        let same_path = src_path
            .to_string_lossy()
            .eq_ignore_ascii_case(&out_path.to_string_lossy());
        let should_replace_open = replace_current || same_path;

        let (tmp_path, num_pages) =
            save_temp_verified_pdf(pdfium, document, &out_path, pw.as_deref())?;

        if should_replace_open {
            // Drop any open file handle for `id` before replacing `output_path` on Windows.
            let prev_doc = lock_documents().remove(&id);
            drop(prev_doc);

            if let Err(err) = commit_temp_pdf(&tmp_path, &out_path) {
                if out_path.exists() {
                    if let Ok(restored) = load_pdf_with_password(pdfium, &out_path, pw.as_deref()) {
                        lock_documents().insert(id, restored);
                    }
                }
                return Err(err);
            }

            let (reopened, still_needs_pw) =
                match load_pdf_with_password(pdfium, &out_path, None) {
                    Ok(doc) => (doc, false),
                    Err(_) if pw.is_some() => (
                        load_pdf_with_password(pdfium, &out_path, pw.as_deref()).map_err(|e| {
                            format!(
                                "Saved '{}' successfully, but failed to reopen it: {e:?}",
                                out_path.display()
                            )
                        })?,
                        true,
                    ),
                    Err(err) => {
                        return Err(format!(
                            "Saved '{}' successfully, but failed to reopen it: {err:?}",
                            out_path.display()
                        ));
                    }
                };

            let verified_pages = u16::try_from(reopened.pages().len()).unwrap_or(num_pages);
            lock_documents().insert(id.clone(), reopened);
            if !still_needs_pw {
                crate::pdf::clear_document_password(&id);
            }

            Ok(FormSaveResult {
                id,
                num_pages: verified_pages,
                skipped_fields,
            })
        } else {
            commit_temp_pdf(&tmp_path, &out_path)?;
            Ok(FormSaveResult {
                id: crate::launch::normalize_windows_path_string(&out_path),
                num_pages,
                skipped_fields,
            })
        }
    })
    .await
    .unwrap_or_else(|e| Err(format!("Task failed: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::organize::atomic_save_verified_pdf;
    use crate::pdf::tests::{build_raw_pdf, shared_test_pdfium};

    fn sample_acroform_pdf_bytes() -> Vec<u8> {
        // Objects:
        // 1: Catalog with AcroForm (NeedAppearances true for visible form rendering)
        // 2: Pages
        // 3: Page 1 with 6 widget annotations
        // 4: Helvetica font
        // 5: Text field (editable)
        // 6: Read-only text field (Ff = 1)
        // 7: Checkbox (initially Off)
        // 8: Radio parent field (Ff = 49152 -> Radio | NoToggleToOff)
        // 9: Radio kid A (/AS /OptA, selected)
        // 10: Radio kid B (/AS /Off)
        // 11: ComboBox field (Ff = 131072 -> Combo)
        // 12: Radio On appearance XObject
        // 13: Radio Off appearance XObject
        build_raw_pdf(&[
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R 6 0 R 7 0 R 8 0 R 11 0 R] /NeedAppearances true /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 4 0 R >> >> >> >>",
            "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R 6 0 R 7 0 R 9 0 R 10 0 R 11 0 R] >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
            "<< /Type /Annot /Subtype /Widget /Rect [50 700 250 725] /FT /Tx /T (full_name) /V (Alice) /DA (/Helv 12 Tf 0 g) /F 4 >>",
            "<< /Type /Annot /Subtype /Widget /Rect [50 660 250 685] /FT /Tx /Ff 1 /T (locked_id) /V (ID-001) /DA (/Helv 12 Tf 0 g) /F 4 >>",
            "<< /Type /Annot /Subtype /Widget /Rect [50 620 70 640] /FT /Btn /T (agree_terms) /V /Off /AS /Off /F 4 >>",
            "<< /FT /Btn /Ff 49152 /T (plan_tier) /V /OptA /Kids [9 0 R 10 0 R] >>",
            "<< /Type /Annot /Subtype /Widget /Parent 8 0 R /Rect [50 570 70 590] /AP << /N << /OptA 12 0 R /Off 13 0 R >> >> /AS /OptA /F 4 >>",
            "<< /Type /Annot /Subtype /Widget /Parent 8 0 R /Rect [90 570 110 590] /AP << /N << /OptB 12 0 R /Off 13 0 R >> >> /AS /Off /F 4 >>",
            "<< /Type /Annot /Subtype /Widget /Rect [50 520 200 545] /FT /Ch /Ff 131072 /T (country) /Opt [(USA) (Canada) (Japan)] /V (USA) /F 4 >>",
            "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 0 >>\nstream\n\nendstream",
            "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 0 >>\nstream\n\nendstream",
        ])
    }

    #[test]
    fn test_extract_page_form_fields_metadata() {
        let pdfium = shared_test_pdfium();
        let doc = pdfium
            .load_pdf_from_byte_vec(sample_acroform_pdf_bytes(), None)
            .expect("acroform pdf should load");
        let page = doc.pages().get(0).expect("page 0");
        let fields = extract_page_form_fields(&page);

        assert_eq!(fields.len(), 6);

        let text = fields.iter().find(|f| f.name == "full_name").unwrap();
        assert_eq!(text.field_type, "text");
        assert_eq!(text.value.as_deref(), Some("Alice"));
        assert!(!text.read_only);
        assert!((text.x - 50.0).abs() < 0.5 && (text.width - 200.0).abs() < 0.5);

        let locked = fields.iter().find(|f| f.name == "locked_id").unwrap();
        assert_eq!(locked.field_type, "text");
        assert!(locked.read_only);

        let cb = fields.iter().find(|f| f.name == "agree_terms").unwrap();
        assert_eq!(cb.field_type, "checkbox");
        assert!(!cb.checked);

        let radios: Vec<_> = fields.iter().filter(|f| f.field_type == "radio").collect();
        assert_eq!(radios.len(), 2);
        assert!(radios[0].checked, "expected radio 0 checked, got: {radios:?}");
        assert!(!radios[1].checked, "expected radio 1 unchecked, got: {radios:?}");
        assert_eq!(radios[0].group_value.as_deref(), Some("OptA"));

        let combo = fields.iter().find(|f| f.name == "country").unwrap();
        assert_eq!(combo.field_type, "combobox");
        assert_eq!(combo.value.as_deref(), Some("USA"));
        assert_eq!(combo.options.len(), 3);
        assert_eq!(combo.options[1].label.as_deref(), Some("Canada"));
    }

    #[test]
    fn test_apply_form_updates_and_skipped_reporting() {
        let pdfium = shared_test_pdfium();
        let mut doc = pdfium
            .load_pdf_from_byte_vec(sample_acroform_pdf_bytes(), None)
            .expect("acroform pdf should load");

        let fields = {
            let page = doc.pages().get(0).unwrap();
            extract_page_form_fields(&page)
        };

        let text_idx = fields.iter().find(|f| f.name == "full_name").unwrap().annotation_index;
        let locked_idx = fields.iter().find(|f| f.name == "locked_id").unwrap().annotation_index;
        let cb_idx = fields.iter().find(|f| f.name == "agree_terms").unwrap().annotation_index;
        let combo_idx = fields.iter().find(|f| f.name == "country").unwrap().annotation_index;

        let updates = vec![
            FormFieldUpdate {
                page_index: 0,
                annotation_index: text_idx,
                name: "full_name".to_string(),
                value: "Bob Updated".to_string(),
                checked: false,
            },
            FormFieldUpdate {
                page_index: 0,
                annotation_index: cb_idx,
                name: "agree_terms".to_string(),
                value: String::new(),
                checked: true,
            },
            FormFieldUpdate {
                page_index: 0,
                annotation_index: locked_idx,
                name: "locked_id".to_string(),
                value: "TAMPER".to_string(),
                checked: false,
            },
            FormFieldUpdate {
                page_index: 0,
                annotation_index: combo_idx,
                name: "country".to_string(),
                value: "Canada".to_string(),
                checked: false,
            },
        ];

        let skipped = apply_form_updates_to_doc(&mut doc, &updates, false).expect("apply updates");
        assert_eq!(skipped.len(), 2, "expected read-only & combo in skipped: {skipped:?}");
        assert!(skipped.iter().any(|s| s.contains("locked_id")));
        assert!(skipped.iter().any(|s| s.contains("country")));

        let saved = doc.save_to_bytes().expect("save updated form");
        let reloaded = pdfium.load_pdf_from_byte_vec(saved, None).expect("reload updated");
        let updated_fields = extract_page_form_fields(&reloaded.pages().get(0).unwrap());

        let text = updated_fields.iter().find(|f| f.name == "full_name").unwrap();
        assert_eq!(text.value.as_deref(), Some("Bob Updated"));

        let locked = updated_fields.iter().find(|f| f.name == "locked_id").unwrap();
        assert_eq!(locked.value.as_deref(), Some("ID-001"));

        let cb = updated_fields.iter().find(|f| f.name == "agree_terms").unwrap();
        assert!(cb.checked);
    }

    #[test]
    fn test_flatten_form_fields_atomic_save_removes_interactive_widgets() {
        let dir = std::env::temp_dir().join(format!(
            "aurapdf_forms_flatten_{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("flattened.pdf");

        let pdfium = shared_test_pdfium();
        let mut doc = pdfium
            .load_pdf_from_byte_vec(sample_acroform_pdf_bytes(), None)
            .expect("acroform pdf should load");

        let text_idx = {
            let page = doc.pages().get(0).unwrap();
            extract_page_form_fields(&page)
                .iter()
                .find(|f| f.name == "full_name")
                .unwrap()
                .annotation_index
        };

        let updates = vec![FormFieldUpdate {
            page_index: 0,
            annotation_index: text_idx,
            name: "full_name".to_string(),
            value: "Flattened Name".to_string(),
            checked: false,
        }];

        let skipped = apply_form_updates_to_doc(&mut doc, &updates, true).expect("flatten apply");
        assert!(skipped.is_empty());

        let num_pages = atomic_save_verified_pdf(&pdfium, doc, &out, None).expect("atomic save");
        assert_eq!(num_pages, 1);

        let reopened = load_pdf_with_password(&pdfium, &out, None).unwrap();
        let remaining = extract_page_form_fields(&reopened.pages().get(0).unwrap());
        assert!(
            remaining.is_empty(),
            "flattened form should remove interactive widget fields: {remaining:?}"
        );

        drop(reopened);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
