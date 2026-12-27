pub mod export;
pub mod forms;
pub mod inspect;
pub mod launch;
pub mod ocr;
pub mod organize;
pub mod pdf;
pub mod single_instance;
pub mod win_assoc;
pub mod window_state;

use tauri::{Manager, WindowEvent};
use tauri_plugin_log::{Target, TargetKind};

/// One-time migration from legacy AuraPDF (`com.aurapdf.desktop/aurapdf.db`) to
/// Vela PDF (`com.velapdf.desktop/velapdf.db`) so existing libraries and folders carry over.
fn migrate_legacy_database_from_dirs(legacy_dir: &std::path::Path, new_dir: &std::path::Path) -> bool {
    let new_db = new_dir.join("velapdf.db");
    if new_db.exists() {
        return false;
    }
    let legacy_db = legacy_dir.join("aurapdf.db");
    if !legacy_db.exists() {
        return false;
    }
    if let Err(err) = std::fs::create_dir_all(new_dir) {
        log::warn!("[DB] Failed to create config dir for legacy migration: {err}");
        return false;
    }

    let tmp_db = new_dir.join("velapdf.db.migrating");
    if let Err(err) = std::fs::copy(&legacy_db, &tmp_db) {
        log::warn!("[DB] Failed to copy legacy database: {err}");
        return false;
    }

    let legacy_wal = legacy_dir.join("aurapdf.db-wal");
    let new_wal = new_dir.join("velapdf.db-wal");
    if legacy_wal.exists() {
        let _ = std::fs::copy(&legacy_wal, &new_wal);
    }

    let legacy_shm = legacy_dir.join("aurapdf.db-shm");
    let new_shm = new_dir.join("velapdf.db-shm");
    if legacy_shm.exists() {
        let _ = std::fs::copy(&legacy_shm, &new_shm);
    }

    if let Err(err) = std::fs::rename(&tmp_db, &new_db) {
        let _ = std::fs::remove_file(&tmp_db);
        log::warn!("[DB] Failed to finalize legacy database migration: {err}");
        return false;
    }

    log::info!(
        "[DB] Migrated legacy database from {} to {}",
        legacy_db.display(),
        new_db.display()
    );
    true
}

fn migrate_legacy_database(app: &tauri::AppHandle) {
    let Ok(config_dir) = app.path().app_config_dir() else {
        return;
    };
    let Some(parent) = config_dir.parent() else {
        return;
    };
    let legacy_dir = parent.join("com.aurapdf.desktop");
    migrate_legacy_database_from_dirs(&legacy_dir, &config_dir);
}

/// Keeps one copy of the database from before the current launch.
///
/// Migrations run on every start and are the only operation that can lose user data
/// (annotations, reading state, library rows). A copy taken before the frontend connects
/// turns a bad migration from "everything is gone" into "delete one file to roll back".
fn backup_database(app: &tauri::AppHandle) {
    let Ok(config_dir) = app.path().app_config_dir() else {
        return;
    };
    let database = config_dir.join("velapdf.db");
    if !database.exists() {
        return;
    }
    let backup = config_dir.join("velapdf.db.bak");
    let wal = config_dir.join("velapdf.db-wal");
    let backup_wal = config_dir.join("velapdf.db.bak-wal");

    let effective_db_time = [
        std::fs::metadata(&database).and_then(|m| m.modified()).ok(),
        if wal.exists() {
            std::fs::metadata(&wal).and_then(|m| m.modified()).ok()
        } else {
            None
        },
    ]
    .into_iter()
    .flatten()
    .max();

    // One backup per launch: skip if the existing backup is already newer than both .db and .db-wal.
    if let (Some(database_time), Ok(backup_meta)) =
        (effective_db_time, std::fs::metadata(&backup))
    {
        if let Ok(backup_time) = backup_meta.modified() {
            if database_time <= backup_time {
                return;
            }
        }
    }

    match std::fs::copy(&database, &backup) {
        Ok(_) => log::info!("[DB] Backup written to {}", backup.display()),
        Err(error) => log::warn!("[DB] Could not write backup: {error}"),
    }

    // WAL contents are only durable together with the main file; copy it alongside when
    // present, or remove any stale .bak-wal when the DB is cleanly checkpointed.
    if wal.exists() {
        let _ = std::fs::copy(&wal, &backup_wal);
    } else if backup_wal.exists() {
        let _ = std::fs::remove_file(&backup_wal);
    }
}

#[tauri::command]
fn get_db_url() -> Option<String> {
    std::env::var("VELAPDF_DB_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    win_assoc::set_process_aumid();
    let args: Vec<String> = std::env::args().collect();
    let cwd = std::env::current_dir().ok();

    // 1. Single-instance check: if an existing Vela PDF instance is running, forward CLI args & exit immediately
    if single_instance::try_forward_to_running_instance(&args, cwd.as_deref()) {
        std::process::exit(0);
    }

    // 2. Parse initial CLI arguments (e.g. `VelaPDF.exe "C:\path\to\file.pdf"`) and enqueue for React startup
    let initial_items = launch::extract_launch_items_from_args(&args, cwd.as_deref());
    launch::enqueue_launch_items(initial_items);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        // Registered but never invoked from the UI yet: enabling updates needs a signing
        // keypair, which is generated per project and must not live in the repository.
        // See docs/RELEASING.md section 6.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            pdf::pdf_open,
            pdf::pdf_close,
            pdf::pdf_get_page_meta,
            pdf::pdf_render_page,
            pdf::pdf_render_thumbnail,
            pdf::pdf_get_outline,
            pdf::pdf_get_text_layer,
            pdf::pdf_page_needs_ocr,
            pdf::pdf_get_page_links,
            pdf::pdf_open_external_uri,
            ocr::pdf_ocr_page_direct,
            export::pdf_export_annotated,
            ocr::pdf_ocr_region,
            ocr::ocr_diagnostics,
            pdf::pdf_search_document,
            organize::pdf_organize_apply,
            organize::pdf_split_by_ranges,
            forms::pdf_get_page_form_fields,
            forms::pdf_save_form_fields,
            inspect::pdf_inspect_document,
            launch::pdf_take_launch_queue,
            launch::pdf_inspect_path,
            win_assoc::pdf_register_file_association,
            win_assoc::pdf_open_default_apps_settings,
            get_db_url,
        ])
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            let isolated_profile = get_db_url().is_some();
            match event {
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    if !isolated_profile {
                        window_state::capture_window_state(window);
                    }
                }
                WindowEvent::CloseRequested { .. } => {
                    if !isolated_profile {
                        window_state::capture_window_state(window);
                        window_state::persist_current_state(window.app_handle(), false);
                    }
                }
                WindowEvent::Destroyed => {
                    if !isolated_profile {
                        window_state::persist_current_state(window.app_handle(), false);
                    }
                    single_instance::cleanup_endpoint_file();
                }
                _ => {}
            }
        })
        .setup(|app| {
            // Logging is initialised before anything else. It used to be registered at the
            // end of setup, which meant every message emitted during startup — including the
            // file-association warning and the startup banner — was written to no target at
            // all. Writes to %LOCALAPPDATA%/com.velapdf.desktop/logs on Windows.
            app.handle().plugin(
                tauri_plugin_log::Builder::default()
                    .targets([
                        Target::new(TargetKind::LogDir {
                            file_name: Some("velapdf".into()),
                        }),
                        Target::new(TargetKind::Stdout),
                    ])
                    .level(if cfg!(debug_assertions) {
                        log::LevelFilter::Debug
                    } else {
                        log::LevelFilter::Info
                    })
                    .max_file_size(2_000_000)
                    .build(),
            )?;

            log::info!(
                "[STARTUP] Vela PDF {} on {}",
                env!("CARGO_PKG_VERSION"),
                std::env::consts::OS
            );

            // Start single-instance IPC listener so subsequent PDF launches reuse this window
            single_instance::start_primary_instance_listener(app.handle().clone());

            let isolated_profile = get_db_url().is_some();

            // Ensure non-intrusive per-user Windows Open With & Default Apps registration
            if !isolated_profile {
                if let Err(err) = win_assoc::ensure_current_exe_registered() {
                    log::warn!("[WIN_ASSOC] Could not register file association: {}", err);
                }
            }

            if let Some(window) = app.get_webview_window("main") {
                window_state::restore_main_window(&window, app.handle(), isolated_profile);
                if let Some(icon) = app.default_window_icon() {
                    let _ = window.set_icon(icon.clone());
                }

                #[cfg(target_os = "windows")]
                {
                    // Keep WebView2 zoom control enabled so Windows trackpad/touchpad pinch
                    // gestures reach JS as Ctrl+Wheel, while locking ZoomFactor to 1.0 so
                    // zooming a PDF never scales or shifts the application UI chrome.
                    let _ = window.with_webview(|wv| unsafe {
                        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
                        use webview2_com::ZoomFactorChangedEventHandler;

                        let controller: ICoreWebView2Controller = wv.controller();
                        let _ = controller.SetZoomFactor(1.0);
                        if let Ok(core) = controller.CoreWebView2() {
                            if let Ok(settings) = core.Settings() {
                                let _ = settings.SetIsZoomControlEnabled(true);
                            }
                        }

                        let mut token: i64 = 0;
                        let _ = controller.add_ZoomFactorChanged(
                            &ZoomFactorChangedEventHandler::create(Box::new(move |sender, _| {
                                if let Some(ctrl) = sender {
                                    let mut factor = 1.0;
                                    if ctrl.ZoomFactor(&mut factor).is_ok()
                                        && (factor - 1.0).abs() > 1e-4
                                    {
                                        let _ = ctrl.SetZoomFactor(1.0);
                                    }
                                }
                                Ok(())
                            })),
                            &mut token,
                        );
                    });
                }
            }
            if !isolated_profile {
                migrate_legacy_database(app.handle());
                backup_database(app.handle());
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrate_legacy_database_copies_db_and_sidecars_once() {
        let root = std::env::temp_dir().join(format!("velapdf_db_migrate_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let legacy_dir = root.join("com.aurapdf.desktop");
        let new_dir = root.join("com.velapdf.desktop");
        std::fs::create_dir_all(&legacy_dir).unwrap();

        std::fs::write(legacy_dir.join("aurapdf.db"), b"legacy-sqlite-data").unwrap();
        std::fs::write(legacy_dir.join("aurapdf.db-wal"), b"legacy-wal").unwrap();
        std::fs::write(legacy_dir.join("aurapdf.db-shm"), b"legacy-shm").unwrap();

        assert!(migrate_legacy_database_from_dirs(&legacy_dir, &new_dir));
        assert_eq!(
            std::fs::read(new_dir.join("velapdf.db")).unwrap(),
            b"legacy-sqlite-data"
        );
        assert_eq!(
            std::fs::read(new_dir.join("velapdf.db-wal")).unwrap(),
            b"legacy-wal"
        );
        assert_eq!(
            std::fs::read(new_dir.join("velapdf.db-shm")).unwrap(),
            b"legacy-shm"
        );
        assert!(!new_dir.join("velapdf.db.migrating").exists());
        // Legacy DB remains untouched for safety
        assert!(legacy_dir.join("aurapdf.db").exists());

        // Subsequent runs must NOT overwrite the existing velapdf.db
        std::fs::write(new_dir.join("velapdf.db"), b"updated-vela-data").unwrap();
        assert!(!migrate_legacy_database_from_dirs(&legacy_dir, &new_dir));
        assert_eq!(
            std::fs::read(new_dir.join("velapdf.db")).unwrap(),
            b"updated-vela-data"
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
