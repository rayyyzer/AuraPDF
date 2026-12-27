use super::runtime::{OcrSegment, QUALITY_OK, QUALITY_UNCERTAIN, QUALITY_UNREADABLE};

/// Tesseract confidence below this is treated as unreadable rather than guessed at.
const CONFIDENCE_UNREADABLE: f32 = 40.0;
/// Tesseract confidence below this needs corroboration to count as readable.
const CONFIDENCE_UNCERTAIN: f32 = 60.0;
/// Normalized text similarity at which two engines are considered to agree.
const AGREEMENT_THRESHOLD: f32 = 0.75;

fn segments_overlap(a: &OcrSegment, b: &OcrSegment) -> bool {
    let x_overlap = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
    let y_overlap = (a.y + a.height).min(b.y + b.height) - a.y.max(b.y);
    if x_overlap <= 0.0 || y_overlap <= 0.0 {
        return false;
    }
    let overlap_area = x_overlap * y_overlap;
    let min_area = (a.width * a.height).min(b.width * b.height).max(1.0);
    overlap_area / min_area > 0.35
}

/// Lowercased alphanumerics only, so `Hello,` and `hello` compare equal.
pub(crate) fn normalized_word(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn levenshtein(a: &[char], b: &[char]) -> usize {
    if a.is_empty() {
        return b.len();
    }
    if b.is_empty() {
        return a.len();
    }
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    let mut current = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        current[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let cost = if ca == cb { 0 } else { 1 };
            current[j + 1] = (previous[j + 1] + 1)
                .min(current[j] + 1)
                .min(previous[j] + cost);
        }
        std::mem::swap(&mut previous, &mut current);
    }
    previous[b.len()]
}

/// 0.0..=1.0 similarity on alphanumeric content. Used to decide whether two engines
/// are describing the same word or two different readings of the same ink.
pub(crate) fn similarity(a: &str, b: &str) -> f32 {
    let left = normalized_word(a);
    let right = normalized_word(b);
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    if left == right {
        return 1.0;
    }
    let a_chars: Vec<char> = left.chars().collect();
    let b_chars: Vec<char> = right.chars().collect();
    let longest = a_chars.len().max(b_chars.len()) as f32;
    1.0 - (levenshtein(&a_chars, &b_chars) as f32 / longest)
}

/// Rejects strings that no printed word can look like. Everything failing this is
/// surfaced as `unreadable` so the UI can show "couldn't read this" instead of
/// Trims outer whitespace and spurious border/pipe glyphs captured from table gridlines.
pub(crate) fn clean_ocr_token(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let border_glyphs: &[char] = &['|', '¦', '│', '║', '┃', '┆', '┇', '┊', '┋'];
    let cleaned = trimmed.trim_matches(border_glyphs).trim();
    if cleaned.len() > 1 {
        cleaned.trim_matches('_').trim().to_string()
    } else {
        cleaned.to_string()
    }
}

/// Checks if a segment looks like a plausible word or technical token rather than OCR noise,
/// feeding mojibake into the search index.
pub(crate) fn is_plausible_word(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    let char_count = trimmed.chars().count();
    if char_count > 30 {
        return false;
    }
    let alnum_count = trimmed.chars().filter(|c| c.is_alphanumeric()).count();
    if alnum_count == 0 {
        return false;
    }

    // Reject runs of >= 4 identical non-alphanumeric glyphs (e.g. "a..........", "----").
    let mut prev_sym: Option<char> = None;
    let mut sym_run = 0usize;
    for ch in trimmed.chars() {
        if !ch.is_alphanumeric() {
            if prev_sym == Some(ch) {
                sym_run += 1;
                if sym_run >= 4 {
                    return false;
                }
            } else {
                prev_sym = Some(ch);
                sym_run = 1;
            }
        } else {
            prev_sym = None;
            sym_run = 0;
        }
    }

    let symbol_count = char_count - alnum_count;
    // Allow short code/technical tokens like "C++,", "(A)", "VB.NET", "'Functions'", "obj.show();"
    // while filtering long punctuation-heavy mojibake.
    if char_count >= 5 && symbol_count > alnum_count * 2 {
        return false;
    }
    true
}

fn is_oversized_border_noise(segment: &OcrSegment) -> bool {
    segment.height > 120.0 && segment.text.trim().chars().count() <= 2
}

pub(crate) fn classify(segment: &OcrSegment, agreement: Option<f32>) -> &'static str {
    // A single glyph filling a 120pt-tall box is a diagram border, not a word.
    if is_oversized_border_noise(segment) {
        return QUALITY_UNREADABLE;
    }
    if !is_plausible_word(&segment.text) {
        return QUALITY_UNREADABLE;
    }

    let corroborated = agreement
        .map(|value| value >= AGREEMENT_THRESHOLD)
        .unwrap_or(false);

    match segment.confidence {
        Some(value) if value < CONFIDENCE_UNREADABLE => QUALITY_UNREADABLE,
        Some(value) if value < CONFIDENCE_UNCERTAIN && !corroborated => QUALITY_UNCERTAIN,
        Some(_) => QUALITY_OK,
        // No score available (Windows OCR). Only a second engine agreeing makes it
        // trustworthy enough to treat as ordinary text.
        None if corroborated => QUALITY_OK,
        None => QUALITY_UNCERTAIN,
    }
}

/// Merges per-engine candidate lists into one reading-order layer and assigns a quality
/// verdict to each survivor. Keeps unreadable segments (with their boxes) because the
/// bounding box is the only evidence that ink existed where text was not recognised.
pub(crate) fn merge_engines(winrt: Vec<OcrSegment>, tesseract: Vec<OcrSegment>) -> Vec<OcrSegment> {
    let mut merged: Vec<OcrSegment> = Vec::new();
    let mut agreement: Vec<Option<f32>> = Vec::new();

    // Tesseract first: it reports per-word confidence, so confident Tesseract tokens take
    // precedence, while plausible WinRT tokens rescue weak (<48) Tesseract hypotheses.
    for mut candidate in tesseract.into_iter().chain(winrt) {
        candidate.text = clean_ocr_token(&candidate.text);
        if candidate.text.is_empty() || is_oversized_border_noise(&candidate) {
            continue;
        }
        let existing_index = merged
            .iter()
            .position(|existing| segments_overlap(&candidate, existing));

        match existing_index {
            Some(index) => {
                let score = similarity(&merged[index].text, &candidate.text);
                let cross_engine = merged[index].engine != candidate.engine;
                let curr_plausible = is_plausible_word(&merged[index].text);
                let next_plausible = is_plausible_word(&candidate.text);

                let replace = if next_plausible != curr_plausible {
                    next_plausible
                } else {
                    match (merged[index].confidence, candidate.confidence) {
                        (Some(current), Some(next)) => next > current,
                        (None, Some(next)) => next >= 48.0 || score >= AGREEMENT_THRESHOLD,
                        (Some(current), None) => current < 48.0,
                        (None, None) => {
                            candidate.text.chars().count() > merged[index].text.chars().count()
                        }
                    }
                };
                if replace {
                    merged[index] = candidate;
                }
                if cross_engine {
                    agreement[index] = Some(match agreement[index] {
                        Some(previous) => previous.max(score),
                        None => score,
                    });
                }
            }
            None => {
                merged.push(candidate);
                agreement.push(None);
            }
        }
    }

    for (index, segment) in merged.iter_mut().enumerate() {
        segment.quality = classify(segment, agreement[index]).to_string();
    }

    merged
}

pub(crate) fn sort_ocr_segments_reading_order(segments: &mut [OcrSegment]) {
    segments.sort_by(|a, b| {
        let line_a = (a.y / 8.0).round() as i64;
        let line_b = (b.y / 8.0).round() as i64;
        let ord = line_b.cmp(&line_a);
        if ord != std::cmp::Ordering::Equal {
            ord
        } else {
            a.x.total_cmp(&b.x)
        }
    });
}
