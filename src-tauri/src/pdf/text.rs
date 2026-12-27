use super::engine::lock_documents;
use pdfium_render::prelude::*;

#[derive(serde::Serialize, Clone, Debug)]
pub struct TextSegment {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Clone, Copy)]
struct Affine2D {
    a: f32,
    b: f32,
    c: f32,
    d: f32,
    e: f32,
    f: f32,
}

impl Affine2D {
    const IDENTITY: Self = Self {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };

    fn from_pdf_matrix(m: PdfMatrix) -> Self {
        Self {
            a: m.a(),
            b: m.b(),
            c: m.c(),
            d: m.d(),
            e: m.e(),
            f: m.f(),
        }
    }

    fn apply_point(self, x: f32, y: f32) -> (f32, f32) {
        (
            self.a * x + self.c * y + self.e,
            self.b * x + self.d * y + self.f,
        )
    }

    fn compose_parent(self, parent: Self) -> Self {
        // Apply `self` (child local -> child parent) first, then `parent`.
        Self {
            a: parent.a * self.a + parent.c * self.b,
            b: parent.b * self.a + parent.d * self.b,
            c: parent.a * self.c + parent.c * self.d,
            d: parent.b * self.c + parent.d * self.d,
            e: parent.a * self.e + parent.c * self.f + parent.e,
            f: parent.b * self.e + parent.d * self.f + parent.f,
        }
    }

    fn transform_quad(self, quad: &PdfQuadPoints) -> (f32, f32, f32, f32) {
        let l = quad.left().value;
        let r = quad.right().value;
        let b = quad.bottom().value;
        let t = quad.top().value;
        let corners = [
            self.apply_point(l, b),
            self.apply_point(r, b),
            self.apply_point(l, t),
            self.apply_point(r, t),
        ];
        let mut min_x = f32::INFINITY;
        let mut min_y = f32::INFINITY;
        let mut max_x = f32::NEG_INFINITY;
        let mut max_y = f32::NEG_INFINITY;
        for (px, py) in corners {
            min_x = min_x.min(px);
            min_y = min_y.min(py);
            max_x = max_x.max(px);
            max_y = max_y.max(py);
        }
        (min_x, min_y, (max_x - min_x).max(0.0), (max_y - min_y).max(0.0))
    }
}

/// Split a multi-word PDFium text segment into word-level segments using linear
/// character-index interpolation as a fallback when per-char glyph bounds are unavailable.
pub(crate) fn split_text_segment_into_words(
    raw_text: &str,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
) -> Vec<TextSegment> {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if !trimmed.chars().any(char::is_whitespace) {
        return vec![TextSegment {
            text: trimmed.to_string(),
            x,
            y,
            width: width.max(0.5),
            height: height.max(0.5),
        }];
    }

    let chars: Vec<char> = raw_text.chars().collect();
    let total_chars = chars.len().max(1) as f32;
    let safe_w = width.max(0.5);
    let safe_h = height.max(0.5);
    let mut words = Vec::new();
    let mut i = 0usize;

    while i < chars.len() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        let start = i;
        while i < chars.len() && !chars[i].is_whitespace() {
            i += 1;
        }
        let end = i;
        let word: String = chars[start..end].iter().collect();
        let wx = x + safe_w * (start as f32 / total_chars);
        let ww = (safe_w * ((end - start) as f32 / total_chars)).max(0.5);
        words.push(TextSegment {
            text: word,
            x: wx,
            y,
            width: ww,
            height: safe_h,
        });
    }

    words
}

pub(crate) fn segment_to_word_segments(segment: &PdfPageTextSegment) -> Vec<TextSegment> {
    let raw_text = segment.text();
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let bounds = segment.bounds();
    let seg_x = bounds.left().value;
    let seg_y = bounds.bottom().value;
    let seg_w = bounds.width().value;
    let seg_h = bounds.height().value;

    // Fast path for isolated single-word runs whose box isn't abnormally wide.
    if !trimmed.chars().any(char::is_whitespace) && seg_w <= seg_h.max(1.0) * 14.0 {
        return vec![TextSegment {
            text: trimmed.to_string(),
            x: seg_x,
            y: seg_y,
            width: seg_w.max(0.5),
            height: seg_h.max(0.5),
        }];
    }

    if let Ok(chars) = segment.chars() {
        let mut words: Vec<TextSegment> = Vec::new();
        let mut cur_word = String::new();
        let mut cur_left = f32::INFINITY;
        let mut cur_bottom = f32::INFINITY;
        let mut cur_right = f32::NEG_INFINITY;
        let mut cur_top = f32::NEG_INFINITY;
        let mut prev_right: Option<f32> = None;

        let flush_word = |words: &mut Vec<TextSegment>,
                          cur_word: &mut String,
                          cur_left: &mut f32,
                          cur_bottom: &mut f32,
                          cur_right: &mut f32,
                          cur_top: &mut f32,
                          prev_right: &mut Option<f32>| {
            let token = cur_word.trim();
            if !token.is_empty() && cur_left.is_finite() && cur_right.is_finite() {
                words.push(TextSegment {
                    text: token.to_string(),
                    x: *cur_left,
                    y: *cur_bottom,
                    width: (*cur_right - *cur_left).max(1.0),
                    height: (*cur_top - *cur_bottom).max(seg_h.clamp(1.0, 6.0)),
                });
            }
            cur_word.clear();
            *cur_left = f32::INFINITY;
            *cur_bottom = f32::INFINITY;
            *cur_right = f32::NEG_INFINITY;
            *cur_top = f32::NEG_INFINITY;
            *prev_right = None;
        };

        for ch in chars.iter() {
            let Some(c) = ch.unicode_char() else {
                continue;
            };
            if c == '\0' {
                continue;
            }
            if c.is_whitespace() {
                flush_word(
                    &mut words,
                    &mut cur_word,
                    &mut cur_left,
                    &mut cur_bottom,
                    &mut cur_right,
                    &mut cur_top,
                    &mut prev_right,
                );
                continue;
            }

            let char_rect = ch.loose_bounds().or_else(|_| ch.tight_bounds()).ok();
            if let Some(r) = char_rect {
                let l = r.left().value;
                let b = r.bottom().value;
                let ri = r.right().value.max(l);
                let t = r.top().value.max(b);
                if l.is_finite() && b.is_finite() && ri.is_finite() && t.is_finite() {
                    // Break if this character jumped onto a different line or across a wide column gap.
                    if cur_left.is_finite() {
                        let line_h = (cur_top - cur_bottom).max(t - b).max(6.0);
                        let vertical_jump = ((b + t) * 0.5 - (cur_bottom + cur_top) * 0.5).abs();
                        let gap = prev_right.map(|pr| l - pr).unwrap_or(0.0);
                        if vertical_jump > line_h * 0.7 || gap > line_h * 0.75 {
                            flush_word(
                                &mut words,
                                &mut cur_word,
                                &mut cur_left,
                                &mut cur_bottom,
                                &mut cur_right,
                                &mut cur_top,
                                &mut prev_right,
                            );
                        }
                    }

                    cur_left = cur_left.min(l);
                    cur_bottom = cur_bottom.min(b);
                    cur_right = cur_right.max(ri);
                    cur_top = cur_top.max(t);
                    prev_right = Some(ri);
                }
            }
            cur_word.push(c);
        }

        flush_word(
            &mut words,
            &mut cur_word,
            &mut cur_left,
            &mut cur_bottom,
            &mut cur_right,
            &mut cur_top,
            &mut prev_right,
        );

        if !words.is_empty() {
            return words;
        }
    }

    split_text_segment_into_words(&raw_text, seg_x, seg_y, seg_w, seg_h)
}

fn collect_image_boxes_recursive<'a>(
    objects: impl Iterator<Item = PdfPageObject<'a>>,
    parent_transform: Affine2D,
    depth: u8,
    out: &mut Vec<(f32, f32, f32, f32)>,
) {
    if depth > 4 {
        return;
    }
    for obj in objects {
        if obj.object_type() == PdfPageObjectType::Image {
            if let Ok(bounds) = obj.bounds() {
                let rect = parent_transform.transform_quad(&bounds);
                if rect.2.is_finite() && rect.3.is_finite() && rect.2 > 0.0 && rect.3 > 0.0 {
                    out.push(rect);
                }
            }
        } else if let Some(form) = obj.as_x_object_form_object() {
            let child_matrix = form
                .matrix()
                .map(Affine2D::from_pdf_matrix)
                .unwrap_or(Affine2D::IDENTITY);
            let combined = child_matrix.compose_parent(parent_transform);
            collect_image_boxes_recursive(form.iter(), combined, depth + 1, out);
        }
    }
}

type PageImageTextBoxes = (
    f32,
    Vec<(f32, f32, f32, f32)>,
    Vec<(f32, f32, f32, f32, usize)>,
);

pub(crate) fn extract_page_image_and_text_boxes(page: &PdfPage) -> PageImageTextBoxes {
    let page_w = page.width().value.abs();
    let page_h = page.height().value.abs();
    let page_area = (page_w * page_h).max(1.0);

    let mut image_boxes: Vec<(f32, f32, f32, f32)> = Vec::new();
    collect_image_boxes_recursive(page.objects().iter(), Affine2D::IDENTITY, 0, &mut image_boxes);
    if image_boxes.is_empty() {
        return (page_area, image_boxes, Vec::new());
    }

    // Collect native text segments (in PDF bottom-left coordinate space) and character counts.
    let mut native_segments: Vec<(f32, f32, f32, f32, usize)> = Vec::new();
    if let Ok(text) = page.text() {
        for segment in text.segments().iter() {
            let chars_non_ws = segment
                .text()
                .chars()
                .filter(|c| !c.is_whitespace())
                .count();
            if chars_non_ws == 0 {
                continue;
            }
            let b = segment.bounds();
            native_segments.push((
                b.left().value,
                b.bottom().value,
                b.width().value.max(0.0),
                b.height().value.max(0.0),
                chars_non_ws,
            ));
        }
    }

    (page_area, image_boxes, native_segments)
}

pub(crate) fn has_unindexed_image_boxes(
    page_area: f32,
    image_boxes: &[(f32, f32, f32, f32)],
    native_segments: &[(f32, f32, f32, f32, usize)],
) -> bool {
    for &(ox, oy, ow, oh) in image_boxes {
        if ow < 72.0 || oh < 36.0 {
            continue;
        }
        if ow * oh < page_area * 0.04 {
            continue;
        }
        let mut chars_inside = 0usize;
        for (sx, sy, sw, sh, ch_count) in native_segments {
            let cx = sx + sw * 0.5;
            let cy = sy + sh * 0.5;
            if cx >= ox - 4.0 && cx <= ox + ow + 4.0 && cy >= oy - 4.0 && cy <= oy + oh + 4.0 {
                chars_inside += *ch_count;
            }
        }
        if chars_inside < 20 {
            return true;
        }
    }

    false
}

pub(crate) fn get_text_layer_sync(id: String, page_index: u16) -> Result<Vec<TextSegment>, String> {
    let docs = lock_documents();
    let doc = docs.get(&id).ok_or("Document not found")?;

    let mut items = Vec::new();
    if let Ok(page) = doc.pages().get(page_index.into()) {
        if let Ok(text) = page.text() {
            for segment in text.segments().iter() {
                items.extend(segment_to_word_segments(&segment));
            }
        }
    }

    Ok(items)
}

pub(crate) fn page_needs_ocr_sync(id: String, page_index: u16) -> Result<bool, String> {
    let extracted = {
        let docs = lock_documents();
        let doc = docs.get(&id).ok_or("Document not found")?;
        doc.pages()
            .get(page_index.into())
            .ok()
            .map(|page| extract_page_image_and_text_boxes(&page))
    };

    Ok(match extracted {
        Some((page_area, image_boxes, native_segments)) => {
            has_unindexed_image_boxes(page_area, &image_boxes, &native_segments)
        }
        None => false,
    })
}
