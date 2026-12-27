// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    std::panic::set_hook(Box::new(|info| {
        let msg = format!(
            "PANIC: {}\nBacktrace:\n{:?}\n",
            info,
            std::backtrace::Backtrace::force_capture()
        );
        let _ = std::fs::write(
            std::env::temp_dir().join("aurapdf_panic.log"),
            &msg,
        );
    }));
    app_lib::run();
}
