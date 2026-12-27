pub(crate) mod merge;
pub(crate) mod preprocess;
pub(crate) mod runtime;

#[cfg(test)]
mod tests;

use tauri::AppHandle;

pub use runtime::{
    lock_ocr, OcrDiagnostics, OcrSegment, PIPELINE_VERSION, QUALITY_OK, QUALITY_UNCERTAIN,
    QUALITY_UNREADABLE,
};

#[tauri::command]
pub async fn pdf_ocr_page_direct(
    app: AppHandle,
    id: String,
    page_index: u16,
) -> Result<Vec<OcrSegment>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // WinRT OcrEngine must never be entered concurrently from several worker threads.
        let _ocr_lock = lock_ocr();

        let (raw, bitmap_width, bitmap_height, page_width, page_height) =
            runtime::render_page_bgra(&id, page_index, None)?;

        let (clean, deboxed) = preprocess::preprocess_and_debox_for_ocr(bitmap_width, bitmap_height, &raw);

        let probe = runtime::engine_probe(&app);
        runtime::warn_if_tesseract_missing(probe);

        let mut winrt: Vec<OcrSegment> = Vec::new();
        let mut tesseract: Vec<OcrSegment> = Vec::new();

        let page_region = runtime::OcrRegion {
            image_width: bitmap_width,
            image_height: bitmap_height,
            page_width,
            page_height,
            offset_x: 0.0,
            offset_y: 0.0,
        };

        #[cfg(windows)]
        {
            // Raw color preserves blue/colored hyperlinks and subtle antialiasing, while deboxed
            // strips red pen overlays, table boxes, and inverts white-on-dark headers.
            if let Ok(Ok(mut segments)) =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    runtime::run_windows_native_ocr(&raw, page_region, "raw")
                }))
            {
                winrt.append(&mut segments);
            }

            if let Ok(Ok(mut segments)) =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    runtime::run_windows_native_ocr(&deboxed, page_region, "debox")
                }))
            {
                winrt.append(&mut segments);
            }

            if winrt.len() < 90 {
                if let Ok(Ok(mut segments)) =
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        runtime::run_windows_native_ocr(&clean, page_region, "clean")
                    }))
                {
                    winrt.append(&mut segments);
                }
            }
        }

        if let Some(engine) = &probe.tesseract {
            if winrt.len() < 260 {
                let clean_bmp = runtime::create_bmp(bitmap_width, bitmap_height, &clean);
                let deboxed_bmp = runtime::create_bmp(bitmap_width, bitmap_height, &deboxed);

                if let Ok(segments) =
                    runtime::run_tesseract_single_pass(engine, &clean_bmp, "6", page_region)
                {
                    tesseract.extend(segments);
                }

                // PSM 4 assumes a single column of variable-size text, which suits textbook
                // and slide layouts better than PSM 6 once the page has any vertical structure.
                if let Ok(segments) =
                    runtime::run_tesseract_single_pass(engine, &deboxed_bmp, "4", page_region)
                {
                    tesseract.extend(segments);
                }

                if tesseract.len() < 160 {
                    if let Ok(segments) =
                        runtime::run_tesseract_single_pass(engine, &deboxed_bmp, "11", page_region)
                    {
                        tesseract.extend(segments);
                    }
                }
            }
        }

        let mut merged = merge::merge_engines(winrt, tesseract);
        merge::sort_ocr_segments_reading_order(&mut merged);
        Ok(merged)
    })
    .await
    .unwrap_or_else(|error| Err(format!("Task failed: {error}")))
}

/// Re-reads a single user-selected region at high resolution.
///
/// This is a retry mechanism for text the page pass could not read (small print, rotated
/// labels, dense tables). It does not add handwriting or formula recognition: if the crop
/// is genuinely unrecognisable the result comes back empty or marked `unreadable`, and the
/// UI says so rather than inventing text.
#[tauri::command]
pub async fn pdf_ocr_region(
    app: AppHandle,
    id: String,
    page_index: u16,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
) -> Result<Vec<OcrSegment>, String> {
    if width < 8.0 || height < 8.0 {
        return Err("Select a larger region to re-read".to_string());
    }

    tauri::async_runtime::spawn_blocking(move || {
        let _ocr_lock = lock_ocr();

        let (raw, bitmap_width, bitmap_height, page_width, page_height) =
            runtime::render_page_bgra(&id, page_index, Some(3.0))?;

        let scale_x = bitmap_width as f32 / page_width;
        let scale_y = bitmap_height as f32 / page_height;

        // Region rectangles arrive in PDF space (origin bottom-left, y up).
        let padding = 6.0;
        let left = ((x - padding) * scale_x).max(0.0) as u32;
        let top = ((page_height - (y + height) - padding) * scale_y).max(0.0) as u32;
        let right = (((x + width + padding) * scale_x) as u32).min(bitmap_width);
        let bottom = (((page_height - y + padding) * scale_y) as u32).min(bitmap_height);

        let crop_width = right.saturating_sub(left);
        let crop_height = bottom.saturating_sub(top);
        if crop_width < 8 || crop_height < 8 {
            return Err("Selected region is too small".to_string());
        }

        let crop = preprocess::crop_bgra(&raw, bitmap_width, bitmap_height, left, top, crop_width, crop_height);
        let (clean, _) = preprocess::preprocess_and_debox_for_ocr(crop_width, crop_height, &crop);

        // Report everything relative to the page, not to the crop.
        let origin_x = left as f32 / scale_x;
        let origin_y = page_height - (top + crop_height) as f32 / scale_y;
        let crop_page_width = crop_width as f32 / scale_x;
        let crop_page_height = crop_height as f32 / scale_y;

        let probe = runtime::engine_probe(&app);
        runtime::warn_if_tesseract_missing(probe);

        let mut winrt: Vec<OcrSegment> = Vec::new();
        let mut tesseract: Vec<OcrSegment> = Vec::new();

        let crop_region = runtime::OcrRegion {
            image_width: crop_width,
            image_height: crop_height,
            page_width: crop_page_width,
            page_height: crop_page_height,
            offset_x: origin_x,
            offset_y: origin_y,
        };

        #[cfg(windows)]
        {
            for (buffer, tag) in [(&crop, "region-raw"), (&clean, "region-clean")] {
                if let Ok(Ok(mut segments)) =
                    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        runtime::run_windows_native_ocr(buffer, crop_region, tag)
                    }))
                {
                    winrt.append(&mut segments);
                }
            }
        }

        if let Some(engine) = &probe.tesseract {
            let bmp = runtime::create_bmp(crop_width, crop_height, &clean);
            // Sparse text needs a different page-segmentation mode than a dense block, and
            // a single line needs another. Running all three on a small crop is cheap.
            for psm in ["6", "7", "11"] {
                if let Ok(segments) =
                    runtime::run_tesseract_single_pass(engine, &bmp, psm, crop_region)
                {
                    tesseract.extend(segments);
                }
            }
        } else if winrt.is_empty() {
            return Err(probe
                .tesseract_error
                .clone()
                .unwrap_or_else(|| "No OCR engine is available".to_string()));
        }

        let mut merged = merge::merge_engines(winrt, tesseract);
        merge::sort_ocr_segments_reading_order(&mut merged);
        Ok(merged)
    })
    .await
    .unwrap_or_else(|error| Err(format!("Task failed: {error}")))
}

/// Reports what OCR can actually do on this machine. Exists so a degraded install is
/// visible instead of silently producing worse results.
#[tauri::command]
pub fn ocr_diagnostics(app: AppHandle) -> OcrDiagnostics {
    let probe = runtime::engine_probe(&app);
    let (winrt_available, winrt_error) = runtime::winrt_status();
    OcrDiagnostics {
        pipeline_version: PIPELINE_VERSION.to_string(),
        winrt_available,
        winrt_error,
        tesseract_path: probe
            .tesseract
            .as_ref()
            .map(|engine| engine.exe.display().to_string()),
        tesseract_version: probe
            .tesseract
            .as_ref()
            .map(|engine| engine.version.clone()),
        tessdata_path: probe
            .tesseract
            .as_ref()
            .and_then(|engine| engine.tessdata.as_ref())
            .map(|path| path.display().to_string()),
        tesseract_error: probe.tesseract_error.clone(),
    }
}
