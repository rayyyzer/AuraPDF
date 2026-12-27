use pdfium_render::prelude::*;
use super::*;
use super::engine::*;
use super::render::*;
use super::search::extract_page_links;
use super::text::split_text_segment_into_words;
use std::sync::{Mutex, MutexGuard, OnceLock};

pub(crate) fn shared_test_pdfium() -> MutexGuard<'static, Pdfium> {
    static TEST_PDFIUM: OnceLock<Mutex<Pdfium>> = OnceLock::new();
    let mutex = TEST_PDFIUM.get_or_init(|| {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("bin");
        let path_string = path.to_string_lossy().to_string();
        let bindings = Pdfium::bind_to_library(
            Pdfium::pdfium_platform_library_name_at_path(&path_string),
        )
        .expect("pdfium.dll must be available in src-tauri/bin");
        Mutex::new(Pdfium::new(bindings))
    });
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

#[test]
fn test_render_page_scale_validation() {
    tauri::async_runtime::block_on(async {
        // Non-finite scale (NaN) should be rejected
        let res_nan = pdf_render_page("non_existent".into(), 0, f32::NAN, 0).await;
        match res_nan {
            Err(e) => assert!(e.contains("Invalid scale factor")),
            Ok(_) => panic!("Expected error for NaN scale"),
        }

        // Negative scale should be rejected
        let res_neg = pdf_render_page("non_existent".into(), 0, -1.0, 0).await;
        match res_neg {
            Err(e) => assert!(e.contains("Invalid scale factor")),
            Ok(_) => panic!("Expected error for negative scale"),
        }

        // Excessively large scale (> 10.0) should be rejected
        let res_huge = pdf_render_page("non_existent".into(), 0, 100.0, 0).await;
        match res_huge {
            Err(e) => assert!(e.contains("Invalid scale factor")),
            Ok(_) => panic!("Expected error for oversized scale"),
        }
    });
}

#[test]
fn render_preserves_rgb_channels_and_flattens_transparency() {
    let pdfium = shared_test_pdfium();
    let mut doc = pdfium.create_new_pdf().expect("create new pdf");
    let mut page = doc
        .pages_mut()
        .create_page_at_start(PdfPagePaperSize::Custom(
            PdfPoints::new(300.0),
            PdfPoints::new(300.0),
        ))
        .expect("create page");

    // Solid Red square on the left (x: 20..80, y: 180..240)
    page.objects_mut()
        .create_path_object_rect(
            PdfRect::new_from_values(180.0, 20.0, 240.0, 80.0),
            None,
            None,
            Some(PdfColor::new(255, 0, 0, 255)),
        )
        .expect("red rect");

    // Solid Blue square in the middle (x: 110..170, y: 180..240)
    page.objects_mut()
        .create_path_object_rect(
            PdfRect::new_from_values(180.0, 110.0, 240.0, 170.0),
            None,
            None,
            Some(PdfColor::new(0, 0, 255, 255)),
        )
        .expect("blue rect");

    // Semi-transparent Blue square on the right (x: 200..260, y: 180..240)
    page.objects_mut()
        .create_path_object_rect(
            PdfRect::new_from_values(180.0, 200.0, 240.0, 260.0),
            None,
            None,
            Some(PdfColor::new(0, 80, 255, 128)),
        )
        .expect("semi-transparent blue rect");

    // Regenerate content stream and re-load saved PDF so PDFium renders exact saved graphics
    let pdf_bytes = doc.save_to_bytes().expect("save test pdf");
    let loaded = pdfium
        .load_pdf_from_byte_vec(pdf_bytes, None)
        .expect("reload test pdf");
    let rendered_page = loaded.pages().get(0).expect("page 0");

    let config = build_page_render_config(1.0, 0);
    let bitmap = rendered_page
        .render_with_config(&config)
        .expect("render bitmap");
    let mut payload = copy_bitmap_to_payload(&bitmap);
    finalize_rgba_payload(&mut payload);

    let w = u32::from_le_bytes(payload[0..4].try_into().unwrap()) as usize;
    let h = u32::from_le_bytes(payload[4..8].try_into().unwrap()) as usize;
    assert_eq!((w, h), (300, 300));
    let pixels = &payload[8..];

    let pixel_at = |px: usize, py_from_top: usize| -> [u8; 4] {
        let idx = (py_from_top * w + px) * 4;
        [pixels[idx], pixels[idx + 1], pixels[idx + 2], pixels[idx + 3]]
    };

    // PDF Y=180..240 on 300pt page maps to top-down Y=60..120
    let red = pixel_at(50, 90);
    assert_eq!(red, [255, 0, 0, 255], "Red square must stay pure Red in RGBA");

    let blue = pixel_at(140, 90);
    assert_eq!(blue, [0, 0, 255, 255], "Blue square must stay pure Blue in RGBA");

    let semi = pixel_at(230, 90);
    assert_eq!(semi[3], 255, "Semi-transparent graphic must have opaque white-composited alpha");
    assert!(
        semi[2] > 230 && semi[0] > 90 && semi[0] < 160,
        "Semi-transparent blue over white should blend cleanly without channel swap: got {semi:?}"
    );

    let bg = pixel_at(10, 10);
    assert_eq!(bg, [255, 255, 255, 255], "Background must be solid white");
}

pub(crate) fn build_raw_pdf(objects: &[&str]) -> Vec<u8> {
    let mut pdf = Vec::from(b"%PDF-1.4\n".as_slice());
    let mut offsets = Vec::with_capacity(objects.len());
    for (idx, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", idx + 1, body).as_bytes());
    }
    let xref_offset = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
    for off in offsets {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

#[test]
fn test_safe_uri_validation() {
    assert!(is_safe_external_uri("https://example.com/path?a=1#frag"));
    assert!(is_safe_external_uri("HTTP://EXAMPLE.ORG"));
    assert!(is_safe_external_uri("  https://velapdf.dev/docs  "));
    assert!(is_safe_external_uri("mailto:support@example.com"));
    assert!(is_safe_external_uri("MAILTO:user@example.org?subject=Hi"));

    assert!(!is_safe_external_uri(""));
    assert!(!is_safe_external_uri("   "));
    assert!(!is_safe_external_uri("javascript:alert(1)"));
    assert!(!is_safe_external_uri("JaVaScRiPt:alert(1)"));
    assert!(!is_safe_external_uri("file:///C:/Windows/System32/calc.exe"));
    assert!(!is_safe_external_uri("data:text/html,<script>alert(1)</script>"));
    assert!(!is_safe_external_uri("vbscript:msgbox(1)"));
    assert!(!is_safe_external_uri("ms-msdt:/id"));
    assert!(!is_safe_external_uri("\\\\server\\share\\file.pdf"));
    assert!(!is_safe_external_uri("//server/share"));
    assert!(!is_safe_external_uri("http://"));
    assert!(!is_safe_external_uri("https:///path"));
    assert!(!is_safe_external_uri("https://example.com\ncmd"));
    assert!(!is_safe_external_uri("https://example.com\0"));
    assert!(!is_safe_external_uri("mailto:\\\\evil\\share"));
}

#[test]
fn test_password_error_classification() {
    let path = std::path::Path::new("secret.pdf");
    let pw_err = PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError);
    let sec_err = PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::SecurityError);
    let fmt_err = PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::FormatError);

    assert_eq!(
        describe_open_error_with_password(path, &pw_err, &fmt_err, None),
        "PASSWORD_PROTECTED"
    );
    assert_eq!(
        describe_open_error_with_password(path, &fmt_err, &sec_err, Some("")),
        "PASSWORD_PROTECTED"
    );
    assert_eq!(
        describe_open_error_with_password(path, &pw_err, &pw_err, Some("wrong")),
        "INCORRECT_PASSWORD"
    );

    let generic = describe_open_error_with_password(path, &fmt_err, &fmt_err, Some("pw"));
    assert!(generic.contains("Failed to load PDF"));
    assert!(!generic.contains("pw"));
}

#[test]
fn test_password_nul_byte_does_not_panic() {
    let pdfium = shared_test_pdfium();
    let res = load_pdf_with_password(
        &pdfium,
        std::path::Path::new("nonexistent.pdf"),
        Some("bad\0pw"),
    );
    assert!(matches!(
        res,
        Err(PdfiumError::PdfiumLibraryInternalError(
            PdfiumInternalError::PasswordError
        ))
    ));
}

#[test]
fn test_open_external_uri_rejects_unsafe() {
    tauri::async_runtime::block_on(async {
        assert!(pdf_open_external_uri("javascript:alert(1)".to_string())
            .await
            .is_err());
        assert!(pdf_open_external_uri("file:///etc/passwd".to_string())
            .await
            .is_err());
    });
}

#[test]
fn test_extract_links_from_pdf() {
    let pdfium = shared_test_pdfium();
    let raw = build_raw_pdf(&[
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Annots [5 0 R 6 0 R 7 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
        "<< /Type /Annot /Subtype /Link /Rect [50 700 220 730] /A << /S /URI /URI (https://example.com/safe) >> >>",
        "<< /Type /Annot /Subtype /Link /Rect [50 650 220 680] /A << /S /URI /URI (javascript:alert\\(1\\)) >> >>",
        "<< /Type /Annot /Subtype /Link /Rect [50 600 220 630] /A << /S /GoTo /D [4 0 R /Fit] >> >>",
    ]);

    let mut doc = pdfium
        .load_pdf_from_byte_vec(raw, None)
        .expect("synthetic link PDF should load");
    // Also verify pdfium-render's create_link_annotation API works cleanly on mutable pages
    {
        let mut page1 = doc.pages_mut().get(1).expect("page 1");
        let mut link_annot = page1
            .annotations_mut()
            .create_link_annotation("mailto:docs@example.com")
            .expect("create link annotation");
        link_annot
            .set_bounds(PdfRect::new_from_values(100.0, 40.0, 125.0, 260.0))
            .expect("set bounds");
    }
    let saved = doc.save_to_bytes().expect("save synthetic links");
    let reloaded = pdfium
        .load_pdf_from_byte_vec(saved, None)
        .expect("reload synthetic links");

    let p0_links = extract_page_links(&reloaded.pages().get(0).expect("page 0"));
    assert_eq!(p0_links.len(), 2, "unsafe javascript URI must be filtered out: {p0_links:?}");

    let uri_link = p0_links
        .iter()
        .find(|l| l.kind == "uri")
        .expect("safe URI link expected");
    assert_eq!(uri_link.uri.as_deref(), Some("https://example.com/safe"));
    assert_eq!(uri_link.target_page, None);
    assert!((uri_link.x - 50.0).abs() < 0.5 && (uri_link.width - 170.0).abs() < 0.5);

    let page_link = p0_links
        .iter()
        .find(|l| l.kind == "page")
        .expect("internal GoTo link expected");
    assert_eq!(page_link.target_page, Some(2));
    assert_eq!(page_link.uri, None);

    let p1_links = extract_page_links(&reloaded.pages().get(1).expect("page 1"));
    assert_eq!(p1_links.len(), 1);
    assert_eq!(p1_links[0].kind, "uri");
    assert_eq!(p1_links[0].uri.as_deref(), Some("mailto:docs@example.com"));
}

#[test]
fn test_split_text_segment_into_words() {
    let words = split_text_segment_into_words("  Procedural vs Object-Oriented  ", 100.0, 200.0, 330.0, 14.0);
    assert_eq!(words.len(), 3);
    assert_eq!(words[0].text, "Procedural");
    assert_eq!(words[1].text, "vs");
    assert_eq!(words[2].text, "Object-Oriented");
    assert!(words[0].x > 100.0 && words[0].x < words[1].x && words[1].x < words[2].x);
    assert!(words[2].x + words[2].width <= 430.5);

    let single = split_text_segment_into_words("Classes,", 50.0, 60.0, 48.0, 12.0);
    assert_eq!(single.len(), 1);
    assert_eq!(single[0].text, "Classes,");
    assert!((single[0].width - 48.0).abs() < 0.01);

    assert!(split_text_segment_into_words("   \t\n ", 0.0, 0.0, 100.0, 12.0).is_empty());
}

fn test_md5(input: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
        0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
        0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
        0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
        0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
        0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
        0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
    ];
    let mut msg = input.to_vec();
    let bit_len = (input.len() as u64) * 8;
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let (mut a0, mut b0, mut c0, mut d0) = (0x67452301u32, 0xefcdab89u32, 0x98badcfeu32, 0x10325476u32);
    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (idx, word) in chunk.chunks_exact(4).enumerate() {
            m[idx] = u32::from_le_bytes([word[0], word[1], word[2], word[3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            b = b.wrapping_add(a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]).rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }
    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

fn test_rc4(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut s: [u8; 256] = core::array::from_fn(|i| i as u8);
    let mut j = 0u8;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let (mut i, mut j) = (0u8, 0u8);
    let mut out = Vec::with_capacity(data.len());
    for &byte in data {
        i = i.wrapping_add(1);
        j = j.wrapping_add(s[i as usize]);
        s.swap(i as usize, j as usize);
        let k = s[(s[i as usize].wrapping_add(s[j as usize])) as usize];
        out.push(byte ^ k);
    }
    out
}

fn pad_pdf_password(pw: &str) -> [u8; 32] {
    const PADDING: [u8; 32] = [
        0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41,
        0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08,
        0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80,
        0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
    ];
    let mut out = [0u8; 32];
    let raw = pw.as_bytes();
    let copy_len = raw.len().min(32);
    out[..copy_len].copy_from_slice(&raw[..copy_len]);
    if copy_len < 32 {
        out[copy_len..].copy_from_slice(&PADDING[..32 - copy_len]);
    }
    out
}

fn pdf_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2 + 2);
    out.push('<');
    for &b in bytes {
        out.push_str(&format!("{b:02X}"));
    }
    out.push('>');
    out
}

fn build_encrypted_test_pdf(user_pw: &str, owner_pw: &str) -> Vec<u8> {
    let file_id: [u8; 16] = *b"VELAPDFTESTID001";
    let perm_bits: i32 = -4; // All print/modify/copy bits enabled (0xFFFFFFFC)

    // Algorithm 3.3 (R=2, 40-bit)
    let o_key = &test_md5(&pad_pdf_password(owner_pw))[..5];
    let o_entry = test_rc4(o_key, &pad_pdf_password(user_pw));

    // Algorithm 3.2 (R=2, 40-bit)
    let mut key_seed = Vec::with_capacity(32 + 32 + 4 + 16);
    key_seed.extend_from_slice(&pad_pdf_password(user_pw));
    key_seed.extend_from_slice(&o_entry);
    key_seed.extend_from_slice(&perm_bits.to_le_bytes());
    key_seed.extend_from_slice(&file_id);
    let file_key = &test_md5(&key_seed)[..5];

    // Algorithm 3.4 (R=2, 40-bit)
    let u_entry = test_rc4(file_key, &pad_pdf_password(""));

    let encrypt_string = |obj_num: u32, plain: &[u8]| -> Vec<u8> {
        let mut input = Vec::with_capacity(10);
        input.extend_from_slice(file_key);
        input.extend_from_slice(&obj_num.to_le_bytes()[..3]);
        input.extend_from_slice(&0u16.to_le_bytes());
        let obj_key = &test_md5(&input)[..10];
        test_rc4(obj_key, plain)
    };

    let content_plain = b"BT /F1 14 Tf 72 720 Td (Confidential Secret Page) Tj ET";
    let content_enc = encrypt_string(5, content_plain);
    let field_name_enc = pdf_hex(&encrypt_string(7, b"secret_field"));
    let field_val_enc = pdf_hex(&encrypt_string(7, b"Initial"));

    let mut s5 = format!("<< /Length {} >>\nstream\n", content_enc.len()).into_bytes();
    s5.extend_from_slice(&content_enc);
    s5.extend_from_slice(b"\nendstream");

    let bodies: Vec<Vec<u8>> = vec![
        // 1: Catalog
        b"<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [7 0 R] /NeedAppearances true /DA (/F1 12 Tf 0 g) /DR << /Font << /F1 4 0 R >> >> >> >>".to_vec(),
        // 2: Pages
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        // 3: Page
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /Annots [7 0 R] >>".to_vec(),
        // 4: Font
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
        // 5: Encrypted page content stream
        s5,
        // 6: Standard RC4-40 Encrypt dictionary (V=1, R=2)
        format!(
            "<< /Filter /Standard /V 1 /R 2 /Length 40 /P {perm_bits} /O {} /U {} >>",
            pdf_hex(&o_entry),
            pdf_hex(&u_entry),
        )
        .into_bytes(),
        // 7: AcroForm Text field with encrypted strings
        format!(
            "<< /Type /Annot /Subtype /Widget /Rect [50 650 250 675] /FT /Tx /T {field_name_enc} /V {field_val_enc} /DA (/F1 12 Tf 0 g) /F 4 >>"
        )
        .into_bytes(),
    ];

    let mut pdf = Vec::from(b"%PDF-1.4\n".as_slice());
    let mut offsets = Vec::with_capacity(bodies.len());
    for (idx, body) in bodies.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n", idx + 1).as_bytes());
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref_offset = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", bodies.len() + 1).as_bytes());
    for off in offsets {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    let id_hex = pdf_hex(&file_id);
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R /Encrypt 6 0 R /ID [{id_hex} {id_hex}] >>\nstartxref\n{xref_offset}\n%%EOF\n",
            bodies.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

#[test]
fn test_encrypted_pdf_end_to_end_unlock_forms_export_and_cleanup() {
    let pdfium = shared_test_pdfium();
    let temp_dir = std::env::temp_dir().join(format!(
        "velapdf_encrypted_e2e_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::create_dir_all(&temp_dir).expect("create temp test dir");
    let enc_path = temp_dir.join("Protected_Test.pdf");
    let bytes = build_encrypted_test_pdf("secret123", "owner456");
    std::fs::write(&enc_path, &bytes).expect("write encrypted PDF");

    // 1. Opening without password classifies cleanly as PASSWORD_PROTECTED
    let err_none = load_pdf_with_password(&pdfium, &enc_path, None)
        .expect_err("missing password must fail");
    assert_eq!(
        describe_open_error_with_password(&enc_path, &err_none, &err_none, None),
        "PASSWORD_PROTECTED"
    );

    // 2. Wrong password retry classifies cleanly as INCORRECT_PASSWORD
    let err_wrong = load_pdf_with_password(&pdfium, &enc_path, Some("wrongpw"))
        .expect_err("wrong password must fail");
    assert_eq!(
        describe_open_error_with_password(&enc_path, &err_wrong, &err_wrong, Some("wrongpw")),
        "INCORRECT_PASSWORD"
    );

    // 3. Correct password unlocks, reads pages & extracts confidential text
    let mut unlocked_for_forms = load_pdf_with_password(&pdfium, &enc_path, Some("secret123"))
        .expect("correct password must unlock PDF");
    assert_eq!(unlocked_for_forms.pages().len(), 1);
    let page0 = unlocked_for_forms.pages().get(0).expect("page 0");
    let extracted = page0.text().expect("text").all();
    assert!(
        extracted.contains("Confidential Secret Page"),
        "unlocked page text should contain decrypted string, got: {extracted:?}"
    );

    // 4. Case-insensitive Windows password lookup + clear_document_password
    let doc_key = crate::launch::normalize_windows_path_string(&enc_path);
    lock_document_passwords().insert(doc_key.clone(), "secret123".to_string());
    assert_eq!(
        get_document_password(&doc_key.to_ascii_uppercase()).as_deref(),
        Some("secret123")
    );

    // 5. Save filled AcroForm copy from unlocked encrypted PDF using atomic save
    let fields = crate::forms::extract_page_form_fields(&page0);
    assert_eq!(fields.len(), 1);
    assert_eq!(fields[0].name, "secret_field");
    let updates = vec![crate::forms::FormFieldUpdate {
        page_index: 0,
        annotation_index: fields[0].annotation_index,
        name: "secret_field".to_string(),
        value: "Filled Value".to_string(),
        checked: false,
    }];
    let skipped = crate::forms::apply_form_updates_to_doc(&mut unlocked_for_forms, &updates, false)
        .expect("apply form updates");
    assert!(skipped.is_empty(), "expected no skipped fields, got {skipped:?}");

    let form_out = temp_dir.join("Protected_Form_Copy.pdf");
    let form_pages = crate::organize::atomic_save_verified_pdf(
        &pdfium,
        unlocked_for_forms,
        &form_out,
        Some("secret123"),
    )
    .expect("atomic save filled form copy");
    assert_eq!(form_pages, 1);

    let reopened_form = load_pdf_with_password(&pdfium, &form_out, None)
        .or_else(|_| load_pdf_with_password(&pdfium, &form_out, Some("secret123")))
        .expect("reopen form copy");
    let reopened_fields =
        crate::forms::extract_page_form_fields(&reopened_form.pages().get(0).expect("page 0"));
    assert_eq!(reopened_fields[0].value.as_deref(), Some("Filled Value"));

    // 6. Export annotated copy from unlocked encrypted PDF using atomic save
    let mut unlocked_for_export = load_pdf_with_password(&pdfium, &enc_path, Some("secret123"))
        .expect("unlock for export");
    let export_annots = vec![crate::export::ExportAnnotation {
        page: 1,
        kind: "highlight".to_string(),
        color: Some("#F6D860".to_string()),
        rects: vec![[72.0, 710.0, 140.0, 16.0]],
        strokes: vec![],
        text: Some("Unlocked Note".to_string()),
        stroke_width: None,
    }];
    let applied = crate::export::apply_annotations(&mut unlocked_for_export, &export_annots)
        .expect("apply annotations");
    assert_eq!(applied, 1);

    let export_out = temp_dir.join("Protected_Annotated.pdf");
    let exported_pages = crate::organize::atomic_save_verified_pdf(
        &pdfium,
        unlocked_for_export,
        &export_out,
        Some("secret123"),
    )
    .expect("atomic save exported copy");
    assert_eq!(exported_pages, 1);

    // 7. Clear password from memory on close
    clear_document_password(&doc_key.to_ascii_uppercase());
    assert_eq!(get_document_password(&doc_key), None);

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_thumbnail_cache_key_and_corruption_rejection() {
    let base = thumbnail_cache_key(r"C:\Docs\Sample.pdf", 1024, 1700000000000, 0, 256);
    let same_ci = thumbnail_cache_key(r"c:\docs\sample.pdf", 1024, 1700000000000, 0, 256);
    assert_eq!(base, same_ci);
    assert_eq!(base.len(), 32);

    assert_ne!(base, thumbnail_cache_key(r"C:\Docs\Other.pdf", 1024, 1700000000000, 0, 256));
    assert_ne!(base, thumbnail_cache_key(r"C:\Docs\Sample.pdf", 2048, 1700000000000, 0, 256));
    assert_ne!(base, thumbnail_cache_key(r"C:\Docs\Sample.pdf", 1024, 1700000000001, 0, 256));
    assert_ne!(base, thumbnail_cache_key(r"C:\Docs\Sample.pdf", 1024, 1700000000000, 1, 256));
    assert_ne!(base, thumbnail_cache_key(r"C:\Docs\Sample.pdf", 1024, 1700000000000, 0, 320));

    let temp_dir = std::env::temp_dir().join(format!(
        "velapdf_thumb_cache_test_{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&temp_dir);
    let cache_file = temp_dir.join("sample.rgba");

    // Valid 2x2 RGBA payload
    let mut valid = Vec::with_capacity(8 + 2 * 2 * 4);
    valid.extend_from_slice(&2u32.to_le_bytes());
    valid.extend_from_slice(&2u32.to_le_bytes());
    valid.extend_from_slice(&[255u8; 16]);
    write_cached_thumbnail(&cache_file, &valid).expect("write valid cache");
    assert_eq!(read_valid_cached_thumbnail(&cache_file), Some(valid.clone()));

    // Truncated cache must be rejected
    std::fs::write(&cache_file, &valid[..valid.len() - 1]).expect("write truncated cache");
    assert_eq!(read_valid_cached_thumbnail(&cache_file), None);

    // Zero dimension header must be rejected
    let zero_header = [0u8; 8];
    std::fs::write(&cache_file, zero_header).expect("write zero header");
    assert_eq!(read_valid_cached_thumbnail(&cache_file), None);

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn test_render_thumbnail_uses_disk_cache_without_retaining_handle() {
    let temp_dir = std::env::temp_dir().join(format!(
        "velapdf_thumb_e2e_test_{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&temp_dir);
    std::fs::create_dir_all(&temp_dir).expect("create temp dir");

    let pdf_path = temp_dir.join("cover.pdf");
    let cache_path = temp_dir.join("cache").join("cover.rgba");

    let pdfium = shared_test_pdfium();
    let mut doc = pdfium.create_new_pdf().expect("create new pdf");
    let mut page = doc
        .pages_mut()
        .create_page_at_start(PdfPagePaperSize::a4())
        .expect("create page");
    page.objects_mut()
        .create_path_object_rect(
            PdfRect::new_from_values(500.0, 60.0, 680.0, 300.0),
            None,
            None,
            Some(PdfColor::new(2, 132, 199, 255)),
        )
        .expect("accent rect");
    doc.save_to_file(&pdf_path).expect("save sample pdf");
    drop(page);
    drop(doc);

    let docs_before = lock_documents().len();

    let first = render_thumbnail_with_pdfium(&pdfium, &pdf_path, 0, 180, Some(&cache_path))
        .expect("first thumbnail render");
    assert!(cache_path.exists(), "thumbnail cache file should be written");
    assert_eq!(
        lock_documents().len(),
        docs_before,
        "thumbnail render must not insert document into DOCUMENTS map"
    );

    let w = u32::from_le_bytes(first[0..4].try_into().unwrap());
    let h = u32::from_le_bytes(first[4..8].try_into().unwrap());
    assert!(w > 0 && w <= 180, "expected width <= 180, got {w}");
    assert!(h > w, "expected portrait A4 thumbnail, got {w}x{h}");
    assert_eq!(first.len(), 8 + (w as usize) * (h as usize) * 4);
    assert!(first[8..].chunks_exact(4).all(|px| px[3] == 255));

    // Confirm file is not locked: overwriting/deleting the source PDF must succeed.
    let second = render_thumbnail_with_pdfium(&pdfium, &pdf_path, 0, 180, Some(&cache_path))
        .expect("second cached thumbnail read");
    assert_eq!(first, second);
    std::fs::remove_file(&pdf_path).expect("source PDF must not stay locked");

    let _ = std::fs::remove_dir_all(&temp_dir);
}
