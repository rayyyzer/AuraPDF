use std::path::Path;
use super::merge::{
    clean_ocr_token, classify, is_plausible_word, merge_engines, normalized_word, similarity,
};
use super::preprocess::crop_bgra;
use super::runtime::{*, TesseractEngine};

fn segment(text: &str, confidence: Option<f32>, x: f32, y: f32) -> OcrSegment {
    OcrSegment {
        id: "test".to_string(),
        text: text.to_string(),
        x,
        y,
        width: 40.0,
        height: 12.0,
        source: "ocr".to_string(),
        engine: if confidence.is_some() {
            "tesseract".to_string()
        } else {
            "winocr".to_string()
        },
        confidence,
        quality: QUALITY_UNCERTAIN.to_string(),
        line: 0,
        word: 0,
    }
}

#[test]
fn similarity_ignores_case_and_punctuation() {
    assert_eq!(similarity("Hello,", "hello"), 1.0);
    assert!(similarity("hello", "world") < 0.4);
    assert!(similarity("invoice", "invoise") > 0.8);
    assert_eq!(similarity("", "hello"), 0.0);
}

#[test]
fn implausible_strings_are_rejected() {
    assert!(is_plausible_word("Word"));
    assert!(is_plausible_word("A1"));
    assert!(!is_plausible_word(""));
    assert!(!is_plausible_word("   "));
    assert!(!is_plausible_word("--..::"));
    assert!(!is_plausible_word(&"x".repeat(31)));
    // A long run of symbols padded with one letter is OCR noise, not a word.
    assert!(!is_plausible_word("a.........."));
}

#[test]
fn low_confidence_is_unreadable_regardless_of_corroboration() {
    let subject = segment("noise?", Some(12.0), 0.0, 0.0);
    assert_eq!(classify(&subject, Some(1.0)), QUALITY_UNREADABLE);
}

#[test]
fn confident_tesseract_word_is_ok() {
    let subject = segment("Invoice", Some(91.0), 0.0, 0.0);
    assert_eq!(classify(&subject, None), QUALITY_OK);
}

#[test]
fn uncertain_tesseract_word_needs_corroboration() {
    let subject = segment("Invoice", Some(50.0), 0.0, 0.0);
    assert_eq!(classify(&subject, None), QUALITY_UNCERTAIN);
    assert_eq!(classify(&subject, Some(0.9)), QUALITY_OK);
}

#[test]
fn unscored_winrt_word_needs_corroboration() {
    let subject = segment("Invoice", None, 0.0, 0.0);
    assert_eq!(classify(&subject, None), QUALITY_UNCERTAIN);
    assert_eq!(classify(&subject, Some(0.95)), QUALITY_OK);
}

#[test]
fn oversized_single_glyph_is_unreadable() {
    let mut subject = segment("l", Some(95.0), 0.0, 0.0);
    subject.height = 200.0;
    assert_eq!(classify(&subject, Some(1.0)), QUALITY_UNREADABLE);
}

#[test]
fn merging_engines_keeps_one_segment_and_records_agreement() {
    let winrt = vec![segment("Invoice", None, 10.0, 700.0)];
    let tesseract = vec![segment("invoice", Some(88.0), 10.0, 700.0)];
    let merged = merge_engines(winrt, tesseract);
    assert_eq!(merged.len(), 1);
    assert_eq!(merged[0].quality, QUALITY_OK);
    // The confident engine wins the text.
    assert_eq!(merged[0].engine, "tesseract");
}

#[test]
fn merging_engines_keeps_disjoint_words() {
    let winrt = vec![segment("Alpha", None, 10.0, 700.0)];
    let tesseract = vec![segment("Beta", Some(88.0), 200.0, 700.0)];
    let merged = merge_engines(winrt, tesseract);
    assert_eq!(merged.len(), 2);
    let alpha = merged.iter().find(|s| s.text == "Alpha").unwrap();
    // No second engine agreed on it, and Windows OCR reports no score.
    assert_eq!(alpha.quality, QUALITY_UNCERTAIN);
}

#[test]
fn crop_clamps_to_image_bounds() {
    let width = 4u32;
    let height = 2u32;
    let bgra = vec![9u8; (width * height * 4) as usize];
    // Source is 4x2; crop from (2,1) sized 4x4, so only 2 columns and 1 row exist.
    let crop = crop_bgra(&bgra, width, height, 2, 1, 4, 4);
    assert_eq!(crop.len(), (4 * 4 * 4) as usize);
    // First crop pixel maps to source (2,1), which is inside the image.
    assert_eq!(&crop[0..4], &[9, 9, 9, 9]);
    // Third crop column maps to source x=4, past the right edge: stays white.
    assert_eq!(&crop[8..12], &[255, 255, 255, 255]);
    // Third crop row maps to source y=3, past the bottom edge: stays white.
    assert_eq!(&crop[(2 * 4) * 4..(2 * 4) * 4 + 4], &[255, 255, 255, 255]);
}

#[test]
fn winrt_word_replaces_low_confidence_tesseract_garbage() {
    let winrt = vec![segment("Procedural", None, 100.0, 500.0)];
    let tesseract = vec![segment("Pr0c#d", Some(15.0), 100.0, 500.0)];
    let merged = merge_engines(winrt, tesseract);
    assert_eq!(merged.len(), 1);
    assert_eq!(merged[0].text, "Procedural");
    assert_eq!(merged[0].engine, "winocr");
    assert_ne!(merged[0].quality, QUALITY_UNREADABLE);
}

#[test]
fn technical_and_slide_tokens_are_plausible() {
    assert!(is_plausible_word("C++,"));
    assert!(is_plausible_word("'Functions'"));
    assert!(is_plausible_word("VB.NET"));
    assert!(is_plausible_word("obj.show();"));
    assert!(is_plausible_word("(A)"));
    assert_eq!(clean_ocr_token("  |Method|  "), "Method");
}


/// Builds the engine handle for the Tesseract copy bundled in `src-tauri/bin`.
fn bundled_engine() -> TesseractEngine {
    let bin = Path::new(env!("CARGO_MANIFEST_DIR")).join("bin");
    TesseractEngine {
        exe: bin.join(if cfg!(windows) {
            "tesseract.exe"
        } else {
            "tesseract"
        }),
        tessdata: Some(bin.join("tessdata")),
        version: "test".to_string(),
    }
}

/// A real, font-rendered 24-bit BMP fixture. Hand-drawn glyphs were not legible to
/// Tesseract (it read "AURA" as "hufa"), which only proved the font was bad, not the
/// pipeline. A real render makes the assertion mean something.
fn fixture_bmp() -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("ocr_sample.bmp");
    std::fs::read(&path).unwrap_or_else(|error| {
        panic!("missing OCR fixture {}: {error}", path.display())
    })
}

#[test]
fn tesseract_reads_the_committed_fixture() {
    let engine = bundled_engine();
    if !engine.exe.exists() {
        return;
    }
    let bmp = fixture_bmp();
    let width = i32::from_le_bytes([bmp[18], bmp[19], bmp[20], bmp[21]]).unsigned_abs();
    let height = i32::from_le_bytes([bmp[22], bmp[23], bmp[24], bmp[25]]).unsigned_abs();

    let segments = run_tesseract_single_pass(
        &engine,
        &bmp,
        "6",
        OcrRegion {
            image_width: width,
            image_height: height,
            page_width: width as f32,
            page_height: height as f32,
            offset_x: 0.0,
            offset_y: 0.0,
        },
    )
    .expect("tesseract pass failed");

    let recognised: String = segments
        .iter()
        .map(|segment| normalized_word(&segment.text))
        .collect::<Vec<_>>()
        .join(" ");
    assert!(
        recognised.contains("aurapdf"),
        "expected AURAPDF in {recognised:?}"
    );

    let best_confidence = segments
        .iter()
        .filter_map(|segment| segment.confidence)
        .fold(0.0_f32, f32::max);
    assert!(
        best_confidence > 50.0,
        "expected a real confidence score, got {best_confidence}"
    );

    // Coordinates must land inside the page, not in some unscaled pixel space.
    for segment in &segments {
        assert!(
            segment.x >= -1.0 && segment.x <= width as f32,
            "x out of page: {}",
            segment.x
        );
        assert!(
            segment.y >= -1.0 && segment.y <= height as f32,
            "y out of page: {}",
            segment.y
        );
    }
}

#[test]
fn region_offsets_shift_segments_into_page_space() {
    let bmp = include_bytes!("../../tests/fixtures/ocr_sample.bmp").to_vec();
    let width = i32::from_le_bytes([bmp[18], bmp[19], bmp[20], bmp[21]]).unsigned_abs();
    let height = i32::from_le_bytes([bmp[22], bmp[23], bmp[24], bmp[25]]).unsigned_abs();

    let baseline = run_tesseract_single_pass(
        &bundled_engine(),
        &bmp,
        "6",
        OcrRegion {
            image_width: width,
            image_height: height,
            page_width: width as f32,
            page_height: height as f32,
            offset_x: 0.0,
            offset_y: 0.0,
        },
    )
    .expect("tesseract pass failed");
    let shifted = run_tesseract_single_pass(
        &bundled_engine(),
        &bmp,
        "6",
        OcrRegion {
            image_width: width,
            image_height: height,
            page_width: width as f32,
            page_height: height as f32,
            offset_x: 100.0,
            offset_y: 50.0,
        },
    )
    .expect("tesseract pass failed");

    assert_eq!(baseline.len(), shifted.len());
    if let (Some(first), Some(second)) = (baseline.first(), shifted.first()) {
        assert!((second.x - first.x - 100.0).abs() < 0.01);
        assert!((second.y - first.y - 50.0).abs() < 0.01);
    }
}
