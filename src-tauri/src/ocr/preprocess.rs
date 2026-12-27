/// Performs adaptive integral-image illumination normalization, removes long thin horizontal/vertical
/// diagram box borders and underlines while preserving character junctions, filters out reverse-page
/// bleed-through speckles and hollow frames via connected-component analysis, and returns:
/// 1) `clean_bgra`: illumination-normalized grayscale BGRA
/// 2) `deboxed_bgra`: connected-component character-only BGRA with box borders & underlines removed
pub(crate) fn preprocess_and_debox_for_ocr(
    width: u32,
    height: u32,
    bgra: &[u8],
) -> (Vec<u8>, Vec<u8>) {
    let w = width as usize;
    let h = height as usize;
    if w < 32 || h < 32 || bgra.len() < w * h * 4 {
        return (bgra.to_vec(), bgra.to_vec());
    }

    let mut gray = vec![0u8; w * h];
    for (pixel, chunk) in gray.iter_mut().zip(bgra.chunks_exact(4)) {
        let b = chunk[0] as u32;
        let g = chunk[1] as u32;
        let r = chunk[2] as u32;
        *pixel = ((r * 77 + g * 150 + b * 29) >> 8) as u8;
    }

    let stride = w + 1;
    let mut integral = vec![0u64; stride * (h + 1)];
    for y in 1..=h {
        let mut row_sum = 0u64;
        for x in 1..=w {
            row_sum += gray[(y - 1) * w + (x - 1)] as u64;
            integral[y * stride + x] = integral[(y - 1) * stride + x] + row_sum;
        }
    }

    let radius = (w.min(h) / 28).clamp(32, 56);
    let mut clean_bgra = vec![255u8; w * h * 4];
    let mut fg = vec![0u8; w * h];
    let mut norm_gray = vec![255u8; w * h];

    for y in 0..h {
        let y0 = y.saturating_sub(radius);
        let y1 = (y + radius + 1).min(h);
        for x in 0..w {
            let x0 = x.saturating_sub(radius);
            let x1 = (x + radius + 1).min(w);
            let count = ((x1 - x0) * (y1 - y0)) as u64;
            let sum = integral[y1 * stride + x1]
                + integral[y0 * stride + x0]
                - integral[y0 * stride + x1]
                - integral[y1 * stride + x0];
            let local_mean = ((sum / count.max(1)) as f32).max(52.0);
            let idx = y * w + x;
            let idx4 = idx * 4;
            let b = bgra[idx4];
            let g = bgra[idx4 + 1];
            let r = bgra[idx4 + 2];
            let max_ch = b.max(g).max(r);
            let min_ch = b.min(g).min(r);
            let chroma = max_ch.saturating_sub(min_ch);
            let val = gray[idx] as f32;
            let ratio = val / local_mean;

            // Detect white/cream headings printed inside dark table headers or banners.
            let is_light_on_dark_text =
                local_mean < 140.0 && val > local_mean * 1.15 && val > 145.0 && chroma < 85;
            // Suppress red pen scribbles and colored highlighters in the deboxed foreground
            // so hand-drawn circles do not fuse with table text and drop entire regions.
            let is_red_pen = chroma >= 52
                && r >= g.saturating_add(40)
                && r >= b.saturating_add(35)
                && val >= 55.0;
            let is_colored_overlay = is_red_pen
                || (chroma >= 48
                    && val >= 95.0
                    && (min_ch >= 38 || g >= b.saturating_add(35)));
            let is_dark_colored_banner = local_mean < 140.0 && chroma >= 45;

            let clean_val = if is_light_on_dark_text {
                ((255.0 - val) * 1.25).round().clamp(0.0, 120.0) as u8
            } else if is_dark_colored_banner || is_red_pen || ratio >= 0.90 {
                255u8
            } else {
                (((ratio - 0.45) / (0.90 - 0.45)) * 255.0)
                    .round()
                    .clamp(0.0, 255.0) as u8
            };
            clean_bgra[idx4] = clean_val;
            clean_bgra[idx4 + 1] = clean_val;
            clean_bgra[idx4 + 2] = clean_val;
            clean_bgra[idx4 + 3] = 255;

            if is_light_on_dark_text {
                fg[idx] = 1;
                norm_gray[idx] = ((255.0 - val) * 1.35).round().clamp(0.0, 190.0) as u8;
            } else if ratio < 0.85
                && val < 196.0
                && !is_colored_overlay
                && !is_dark_colored_banner
            {
                fg[idx] = 1;
                norm_gray[idx] = (((ratio - 0.50) / 0.35) * 165.0)
                    .round()
                    .clamp(0.0, 240.0) as u8;
            }
        }
    }

    // Step 1: Peel long thin horizontal underlines & vertical diagram box borders without cutting thick letter junctions
    let max_thin = ((w.min(h)) / 145).clamp(6, 10);
    let mut thin_h = vec![0u8; w * h];
    let mut thin_v = vec![0u8; w * h];

    for y in 6..(h.saturating_sub(6)) {
        for x in 6..(w.saturating_sub(6)) {
            if fg[y * w + x] == 0 {
                continue;
            }
            let mut vt = 1usize;
            for d in 1..=(max_thin + 2) {
                if y >= d && fg[(y - d) * w + x] == 1 {
                    vt += 1;
                } else {
                    break;
                }
            }
            for d in 1..=(max_thin + 2) {
                if y + d < h && fg[(y + d) * w + x] == 1 {
                    vt += 1;
                } else {
                    break;
                }
            }
            if vt <= max_thin {
                thin_h[y * w + x] = 1;
            }

            let mut ht = 1usize;
            for d in 1..=(max_thin + 2) {
                if x >= d && fg[y * w + (x - d)] == 1 {
                    ht += 1;
                } else {
                    break;
                }
            }
            for d in 1..=(max_thin + 2) {
                if x + d < w && fg[y * w + (x + d)] == 1 {
                    ht += 1;
                } else {
                    break;
                }
            }
            if ht <= max_thin {
                thin_v[y * w + x] = 1;
            }
        }
    }

    let mut remove_line = vec![false; w * h];
    let min_h_len = (w / 20).max(56);
    let min_v_len = (h / 34).max(44);

    for y in 3..(h.saturating_sub(3)) {
        let mut run_start: Option<usize> = None;
        let mut gap = 0usize;
        for x in 0..w {
            let has_h = thin_h[(y - 1) * w + x] == 1
                || thin_h[y * w + x] == 1
                || thin_h[(y + 1) * w + x] == 1;
            if has_h {
                if run_start.is_none() {
                    run_start = Some(x);
                }
                gap = 0;
            } else if let Some(start_x) = run_start {
                gap += 1;
                if gap > 3 {
                    let end_x = x.saturating_sub(gap);
                    if end_x > start_x && (end_x - start_x) >= min_h_len {
                        for rx in start_x..=end_x {
                            for dy in -1i32..=1i32 {
                                let ny = (y as i32 + dy) as usize;
                                if thin_h[ny * w + rx] == 1 {
                                    remove_line[ny * w + rx] = true;
                                }
                            }
                        }
                    }
                    run_start = None;
                    gap = 0;
                }
            }
        }
    }

    for x in 3..(w.saturating_sub(3)) {
        let mut run_start: Option<usize> = None;
        let mut gap = 0usize;
        for y in 0..h {
            let has_v = thin_v[y * w + (x - 1)] == 1
                || thin_v[y * w + x] == 1
                || thin_v[y * w + (x + 1)] == 1;
            if has_v {
                if run_start.is_none() {
                    run_start = Some(y);
                }
                gap = 0;
            } else if let Some(start_y) = run_start {
                gap += 1;
                if gap > 3 {
                    let end_y = y.saturating_sub(gap);
                    if end_y > start_y && (end_y - start_y) >= min_v_len {
                        for ry in start_y..=end_y {
                            for dx in -1i32..=1i32 {
                                let nx = (x as i32 + dx) as usize;
                                if thin_v[ry * w + nx] == 1 {
                                    remove_line[ry * w + nx] = true;
                                }
                            }
                        }
                    }
                    run_start = None;
                    gap = 0;
                }
            }
        }
    }

    for i in 0..(w * h) {
        if remove_line[i] {
            fg[i] = 0;
        }
    }

    // Step 2: Connected-Component filtering & word-box clustering
    let mut visited = vec![0u8; w * h];
    let mut keep_mask = vec![0u8; w * h];
    let mut comp_boxes: Vec<(usize, usize, usize, usize, usize)> = Vec::new();
    let mut queue: Vec<usize> = Vec::with_capacity(4096);

    let max_char_h = (h / 5).clamp(180, 380);
    let max_word_w = (w * 4 / 5).max(700);

    for y in 4..(h.saturating_sub(4)) {
        for x in 4..(w.saturating_sub(4)) {
            let idx = y * w + x;
            if fg[idx] == 1 && visited[idx] == 0 {
                queue.clear();
                queue.push(idx);
                visited[idx] = 1;
                let mut min_x = x;
                let mut max_x = x;
                let mut min_y = y;
                let mut max_y = y;
                let mut head = 0usize;

                while head < queue.len() {
                    let curr = queue[head];
                    head += 1;
                    let cy = curr / w;
                    let cx = curr % w;
                    if cx < min_x {
                        min_x = cx;
                    }
                    if cx > max_x {
                        max_x = cx;
                    }
                    if cy < min_y {
                        min_y = cy;
                    }
                    if cy > max_y {
                        max_y = cy;
                    }
                    for dy in -1i32..=1i32 {
                        let ny = (cy as i32 + dy) as usize;
                        if ny < h {
                            for dx in -1i32..=1i32 {
                                let nx = (cx as i32 + dx) as usize;
                                if nx < w {
                                    let nidx = ny * w + nx;
                                    if fg[nidx] == 1 && visited[nidx] == 0 {
                                        visited[nidx] = 1;
                                        if queue.len() < 25000 {
                                            queue.push(nidx);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                let area = queue.len();
                let bw = max_x - min_x + 1;
                let bh = max_y - min_y + 1;
                let fill = (area as f32) / ((bw * bh).max(1) as f32);
                let is_hollow_box = bw > 80 && bh > 40 && fill < 0.14;
                let is_line_frag =
                    (bw > bh * 5 && bh < 14) || (bh > bw * 5 && bw < 14 && bh > 40);

                if area >= 5
                    && bh >= 4
                    && bh <= max_char_h
                    && bw <= max_word_w
                    && !is_hollow_box
                    && !is_line_frag
                {
                    comp_boxes.push((min_x, min_y, max_x, max_y, area));
                    for &p_idx in &queue {
                        keep_mask[p_idx] = 1;
                        let py = p_idx / w;
                        let px = p_idx % w;
                        for dy in -1i32..=1i32 {
                            for dx in -1i32..=1i32 {
                                let ny = (py as i32 + dy) as usize;
                                if ny < h {
                                    let nx = (px as i32 + dx) as usize;
                                    if nx < w && keep_mask[ny * w + nx] == 0 {
                                        keep_mask[ny * w + nx] = 2;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let mut deboxed_bgra = vec![255u8; w * h * 4];
    for i in 0..(w * h) {
        let v = if keep_mask[i] == 1 {
            norm_gray[i]
        } else if keep_mask[i] == 2 {
            ((norm_gray[i] as u32 + 255) / 2) as u8
        } else {
            255u8
        };
        let idx4 = i * 4;
        deboxed_bgra[idx4] = v;
        deboxed_bgra[idx4 + 1] = v;
        deboxed_bgra[idx4 + 2] = v;
        deboxed_bgra[idx4 + 3] = 255;
    }

    (clean_bgra, deboxed_bgra)
}

pub(crate) fn crop_bgra(
    bgra: &[u8],
    width: u32,
    height: u32,
    left: u32,
    top: u32,
    crop_width: u32,
    crop_height: u32,
) -> Vec<u8> {
    let mut out = vec![255u8; (crop_width * crop_height * 4) as usize];
    for row in 0..crop_height {
        let source_y = top + row;
        if source_y >= height {
            break;
        }
        let copy_width = crop_width.min(width.saturating_sub(left));
        if copy_width == 0 {
            break;
        }
        let source_start = ((source_y * width + left) * 4) as usize;
        let source_end = source_start + (copy_width * 4) as usize;
        let target_start = (row * crop_width * 4) as usize;
        if source_end <= bgra.len() {
            out[target_start..target_start + (copy_width * 4) as usize]
                .copy_from_slice(&bgra[source_start..source_end]);
        }
    }
    out
}
