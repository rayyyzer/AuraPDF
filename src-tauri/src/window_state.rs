use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{Manager, Monitor, PhysicalPosition, PhysicalSize, Position, Size, WebviewWindow, Window};

const STATE_FILE_NAME: &str = "window-state.json";
const DEFAULT_WIDTH: u32 = 1200;
const DEFAULT_HEIGHT: u32 = 800;
const MIN_WIDTH: u32 = 640;
const MIN_HEIGHT: u32 = 480;
const MIN_VISIBLE_X: i64 = 120;
const MIN_VISIBLE_Y: i64 = 80;
const TITLEBAR_BAND: i64 = 40;
const MAX_FRAME_WIDTH: u32 = 64;
const MAX_FRAME_HEIGHT: u32 = 96;

#[cfg(target_os = "windows")]
const FALLBACK_FRAME_INSETS: (u32, u32) = (16, 40);
#[cfg(not(target_os = "windows"))]
const FALLBACK_FRAME_INSETS: (u32, u32) = (0, 0);

lazy_static::lazy_static! {
    static ref CURRENT_WINDOW_STATE: Mutex<Option<SavedWindowState>> = Mutex::new(None);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SavedWindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

fn rect_from_monitor(monitor: &Monitor) -> Rect {
    let area = monitor.work_area();
    Rect {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width.max(1),
        height: area.size.height.max(1),
    }
}

fn intersection_dims(a: Rect, b: Rect) -> (i64, i64) {
    let a_right = i64::from(a.x) + i64::from(a.width);
    let a_bottom = i64::from(a.y) + i64::from(a.height);
    let b_right = i64::from(b.x) + i64::from(b.width);
    let b_bottom = i64::from(b.y) + i64::from(b.height);

    let w = (a_right.min(b_right) - i64::from(a.x).max(i64::from(b.x))).max(0);
    let h = (a_bottom.min(b_bottom) - i64::from(a.y).max(i64::from(b.y))).max(0);
    (w, h)
}

fn titlebar_overlaps_monitor(window: Rect, monitor: Rect) -> bool {
    let win_right = i64::from(window.x) + i64::from(window.width);
    let mon_right = i64::from(monitor.x) + i64::from(monitor.width);
    let x_overlap = win_right.min(mon_right) - i64::from(window.x).max(i64::from(monitor.x));

    let bar_bottom = i64::from(window.y) + TITLEBAR_BAND;
    let mon_bottom = i64::from(monitor.y) + i64::from(monitor.height);
    let y_overlap = bar_bottom.min(mon_bottom) - i64::from(window.y).max(i64::from(monitor.y));

    x_overlap >= MIN_VISIBLE_X && y_overlap > 0
}

#[derive(Clone, Copy)]
struct FrameInsets {
    width: u32,
    height: u32,
}

fn clamp_to_monitor(
    window: Rect,
    monitor: Rect,
    maximized: bool,
    insets: FrameInsets,
) -> SavedWindowState {
    let max_inner_w = monitor.width.saturating_sub(insets.width).max(MIN_WIDTH.min(monitor.width));
    let max_inner_h = monitor.height.saturating_sub(insets.height).max(MIN_HEIGHT.min(monitor.height));
    let clamped_w = window.width.min(max_inner_w).max(MIN_WIDTH.min(max_inner_w));
    let clamped_h = window.height.min(max_inner_h).max(MIN_HEIGHT.min(max_inner_h));

    let outer_w = clamped_w.saturating_add(insets.width).min(monitor.width);
    let outer_h = clamped_h.saturating_add(insets.height).min(monitor.height);

    let min_x = i64::from(monitor.x);
    let min_y = i64::from(monitor.y);
    let max_x = i64::from(monitor.x) + i64::from(monitor.width) - i64::from(outer_w);
    let max_y = i64::from(monitor.y) + i64::from(monitor.height) - i64::from(outer_h);

    let clamped_x = i64::from(window.x).clamp(min_x, max_x.max(min_x)) as i32;
    let clamped_y = i64::from(window.y).clamp(min_y, max_y.max(min_y)) as i32;

    SavedWindowState {
        x: clamped_x,
        y: clamped_y,
        width: clamped_w,
        height: clamped_h,
        maximized,
    }
}

fn center_on_monitor(
    width: u32,
    height: u32,
    monitor: Rect,
    maximized: bool,
    frame_w: u32,
    frame_h: u32,
) -> SavedWindowState {
    let max_inner_w = monitor.width.saturating_sub(frame_w).max(MIN_WIDTH.min(monitor.width));
    let max_inner_h = monitor.height.saturating_sub(frame_h).max(MIN_HEIGHT.min(monitor.height));
    let clamped_w = width.min(max_inner_w).max(MIN_WIDTH.min(max_inner_w));
    let clamped_h = height.min(max_inner_h).max(MIN_HEIGHT.min(max_inner_h));

    let outer_w = clamped_w.saturating_add(frame_w).min(monitor.width);
    let outer_h = clamped_h.saturating_add(frame_h).min(monitor.height);

    let x = i64::from(monitor.x) + (i64::from(monitor.width) - i64::from(outer_w)) / 2;
    let y = i64::from(monitor.y) + (i64::from(monitor.height) - i64::from(outer_h)) / 2;
    SavedWindowState {
        x: x as i32,
        y: y as i32,
        width: clamped_w,
        height: clamped_h,
        maximized,
    }
}

/// Validates and clamps a persisted window rectangle against currently connected monitors
/// while accounting for non-client window frame insets (`frame_w`, `frame_h`).
pub(crate) fn sanitize_window_state_with_frame(
    saved: SavedWindowState,
    monitors: &[Rect],
    primary: Option<Rect>,
    frame_w: u32,
    frame_h: u32,
) -> Option<SavedWindowState> {
    let requested_w = saved.width.max(MIN_WIDTH);
    let requested_h = saved.height.max(MIN_HEIGHT);
    let candidate_rect = Rect {
        x: saved.x,
        y: saved.y,
        width: requested_w.saturating_add(frame_w),
        height: requested_h.saturating_add(frame_h),
    };

    let best_monitor = monitors
        .iter()
        .copied()
        .filter_map(|monitor| {
            let (iw, ih) = intersection_dims(candidate_rect, monitor);
            if iw >= MIN_VISIBLE_X
                && ih >= MIN_VISIBLE_Y
                && titlebar_overlaps_monitor(candidate_rect, monitor)
            {
                Some((iw * ih, monitor))
            } else {
                None
            }
        })
        .max_by_key(|(area, _)| *area)
        .map(|(_, monitor)| monitor);

    if let Some(target_monitor) = best_monitor {
        return Some(clamp_to_monitor(
            Rect {
                x: saved.x,
                y: saved.y,
                width: requested_w,
                height: requested_h,
            },
            target_monitor,
            saved.maximized,
            FrameInsets {
                width: frame_w,
                height: frame_h,
            },
        ));
    }

    let fallback_monitor = primary.or_else(|| monitors.first().copied())?;
    Some(center_on_monitor(
        requested_w,
        requested_h,
        fallback_monitor,
        saved.maximized,
        frame_w,
        frame_h,
    ))
}

/// Validates and clamps a persisted window rectangle against currently connected monitors.
/// Returns `None` if monitor geometry is unavailable.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn sanitize_window_state(
    saved: SavedWindowState,
    monitors: &[Rect],
    primary: Option<Rect>,
) -> Option<SavedWindowState> {
    sanitize_window_state_with_frame(saved, monitors, primary, 0, 0)
}

pub(crate) fn state_file_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(STATE_FILE_NAME))
}

pub(crate) fn load_from_path(path: &Path) -> Option<SavedWindowState> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<SavedWindowState>(&raw).ok()
}

pub(crate) fn save_to_path(path: &Path, state: &SavedWindowState) {
    let Some(parent) = path.parent() else {
        return;
    };
    if std::fs::create_dir_all(parent).is_err() {
        return;
    }
    let Ok(payload) = serde_json::to_string_pretty(state) else {
        return;
    };

    let tmp_path = path.with_extension("json.tmp");
    if std::fs::write(&tmp_path, payload).is_err() {
        return;
    }
    if std::fs::rename(&tmp_path, path).is_err() {
        let _ = std::fs::remove_file(path);
        if std::fs::rename(&tmp_path, path).is_err() {
            let _ = std::fs::remove_file(&tmp_path);
        }
    }
}

pub(crate) fn capture_window_state(window: &Window) {
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }

    let is_maximized = window.is_maximized().unwrap_or(false);
    let mut guard = CURRENT_WINDOW_STATE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    if is_maximized {
        if let Some(monitor) = window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| window.primary_monitor().ok().flatten())
        {
            let monitor_rect = rect_from_monitor(&monitor);
            if let Some(prev) = guard.as_mut() {
                prev.maximized = true;
                let prev_rect = Rect {
                    x: prev.x,
                    y: prev.y,
                    width: prev.width.max(MIN_WIDTH),
                    height: prev.height.max(MIN_HEIGHT),
                };
                let (iw, ih) = intersection_dims(prev_rect, monitor_rect);
                if iw < MIN_VISIBLE_X || ih < MIN_VISIBLE_Y {
                    *prev = center_on_monitor(
                        prev.width,
                        prev.height,
                        monitor_rect,
                        true,
                        0,
                        0,
                    );
                }
                return;
            }
            *guard = Some(center_on_monitor(
                DEFAULT_WIDTH,
                DEFAULT_HEIGHT,
                monitor_rect,
                true,
                0,
                0,
            ));
            return;
        }
        if let Some(prev) = guard.as_mut() {
            prev.maximized = true;
        }
        return;
    }

    let (Ok(pos), Ok(size)) = (window.outer_position(), window.inner_size()) else {
        return;
    };
    if size.width < 320 || size.height < 240 {
        return;
    }

    *guard = Some(SavedWindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        maximized: false,
    });
}

pub(crate) fn restore_main_window(
    window: &WebviewWindow,
    app: &tauri::AppHandle,
    isolated_profile: bool,
) {
    if isolated_profile {
        let _ = window.maximize();
        let _ = window.show();
        return;
    }

    let saved = state_file_path(app).and_then(|path| load_from_path(&path));
    if let Some(saved_state) = saved {
        let monitors: Vec<Rect> = window
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(rect_from_monitor)
            .collect();
        let primary = window
            .primary_monitor()
            .ok()
            .flatten()
            .map(|m| rect_from_monitor(&m));

        let (frame_w, frame_h) = match (window.outer_size(), window.inner_size()) {
            (Ok(outer), Ok(inner)) if outer.width >= inner.width && outer.height >= inner.height => {
                let dw = (outer.width - inner.width).min(MAX_FRAME_WIDTH);
                let dh = (outer.height - inner.height).min(MAX_FRAME_HEIGHT);
                if dw > 0 || dh > 0 {
                    (dw, dh)
                } else {
                    FALLBACK_FRAME_INSETS
                }
            }
            _ => FALLBACK_FRAME_INSETS,
        };

        if let Some(restored) =
            sanitize_window_state_with_frame(saved_state, &monitors, primary, frame_w, frame_h)
        {
            {
                let mut guard = CURRENT_WINDOW_STATE
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                *guard = Some(restored);
            }
            let initial_scale = window.scale_factor().ok();
            let _ = window.set_position(Position::Physical(PhysicalPosition::new(
                restored.x,
                restored.y,
            )));
            let _ = window.set_size(Size::Physical(PhysicalSize::new(
                restored.width,
                restored.height,
            )));
            // Moving across mixed-DPI monitors triggers WM_DPICHANGED; re-apply size if DPI
            // changed and re-assert final physical position so OS scaling never shifts bounds.
            if window.scale_factor().ok() != initial_scale {
                let _ = window.set_size(Size::Physical(PhysicalSize::new(
                    restored.width,
                    restored.height,
                )));
            }
            let _ = window.set_position(Position::Physical(PhysicalPosition::new(
                restored.x,
                restored.y,
            )));
            if restored.maximized {
                let _ = window.maximize();
            }
            let _ = window.show();
            let _ = window.set_focus();
            return;
        }
    }

    let _ = window.maximize();
    let _ = window.show();
    let _ = window.set_focus();
}

pub(crate) fn persist_current_state(app: &tauri::AppHandle, isolated_profile: bool) {
    if isolated_profile {
        return;
    }
    let state = {
        let guard = CURRENT_WINDOW_STATE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard
    };
    if let (Some(state), Some(path)) = (state, state_file_path(app)) {
        save_to_path(&path, &state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn load_returns_none_for_missing_or_corrupt_files() {
        let temp_dir = std::env::temp_dir().join(format!("velapdf_ws_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&temp_dir);

        let missing = temp_dir.join("does_not_exist.json");
        assert_eq!(load_from_path(&missing), None);

        let corrupt = temp_dir.join("corrupt.json");
        std::fs::write(&corrupt, "{not valid json").expect("write corrupt json");
        assert_eq!(load_from_path(&corrupt), None);

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn save_and_load_roundtrip_atomically() {
        let temp_dir =
            std::env::temp_dir().join(format!("velapdf_ws_roundtrip_{}", std::process::id()));
        let path = temp_dir.join("window-state.json");
        let _ = std::fs::remove_dir_all(&temp_dir);

        let expected = SavedWindowState {
            x: 960,
            y: 0,
            width: 960,
            height: 1040,
            maximized: false,
        };
        save_to_path(&path, &expected);
        assert_eq!(load_from_path(&path), Some(expected));
        assert!(!path.with_extension("json.tmp").exists());

        let updated = SavedWindowState {
            x: 100,
            y: 80,
            width: 1100,
            height: 760,
            maximized: true,
        };
        save_to_path(&path, &updated);
        assert_eq!(load_from_path(&path), Some(updated));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn preserves_half_screen_snapped_bounds() {
        let primary = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let snapped = SavedWindowState {
            x: 960,
            y: 0,
            width: 960,
            height: 1040,
            maximized: false,
        };

        let restored = sanitize_window_state(snapped, &[primary], Some(primary));
        assert_eq!(restored, Some(snapped));
    }

    #[test]
    fn restores_valid_secondary_monitor_including_negative_coordinates() {
        let left_monitor = Rect {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let primary = Rect {
            x: 0,
            y: 0,
            width: 2560,
            height: 1400,
        };
        let saved = SavedWindowState {
            x: -1800,
            y: 100,
            width: 1200,
            height: 900,
            maximized: false,
        };

        let restored = sanitize_window_state(saved, &[left_monitor, primary], Some(primary));
        assert_eq!(restored, Some(saved));
    }

    #[test]
    fn resets_offscreen_or_disconnected_monitor_safely_to_primary() {
        let primary = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let disconnected_right = SavedWindowState {
            x: 2560,
            y: 120,
            width: 1400,
            height: 900,
            maximized: false,
        };

        let restored = sanitize_window_state(disconnected_right, &[primary], Some(primary))
            .expect("should recenter on primary monitor");
        assert_eq!(restored.width, 1400);
        assert_eq!(restored.height, 900);
        assert_eq!(restored.x, 260);
        assert_eq!(restored.y, 70);
        assert!(!restored.maximized);
    }

    #[test]
    fn clamps_oversized_or_partially_offscreen_window_and_preserves_maximized() {
        let primary = Rect {
            x: 0,
            y: 0,
            width: 1366,
            height: 728,
        };
        let oversized = SavedWindowState {
            x: 1100,
            y: -20,
            width: 1800,
            height: 1000,
            maximized: true,
        };

        let restored = sanitize_window_state(oversized, &[primary], Some(primary))
            .expect("should clamp into primary monitor");
        assert_eq!(restored.x, 0);
        assert_eq!(restored.y, 0);
        assert_eq!(restored.width, 1366);
        assert_eq!(restored.height, 728);
        assert!(restored.maximized);
    }

    #[test]
    fn frame_insets_keep_outer_window_within_work_area() {
        let primary = Rect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        };
        let saved = SavedWindowState {
            x: 960,
            y: 0,
            width: 960,
            height: 1040,
            maximized: false,
        };

        let restored = sanitize_window_state_with_frame(saved, &[primary], Some(primary), 16, 40)
            .expect("should account for frame insets");
        assert_eq!(restored.width, 960);
        assert_eq!(restored.height, 1000);
        assert_eq!(restored.x, 944);
        assert_eq!(restored.y, 0);
    }
}
