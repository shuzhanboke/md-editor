#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use std::sync::Mutex;
use tauri::{DragDropEvent, Emitter, WindowEvent};

/// 全局状态：最近打开的目录、启动时通过命令行传入的文件
struct AppState {
    last_dir: Mutex<Option<String>>,
    startup_files: Mutex<Vec<String>>,
}

/// Windows「把文件拖到 exe 图标上」会把路径作为启动参数传入。
/// 只接受真实存在且格式支持的文件，避免把其它启动参数误当成文档。
fn startup_file_args() -> Vec<String> {
    collect_startup_files(std::env::args_os().skip(1))
}

fn collect_startup_files<I>(args: I) -> Vec<String>
where
    I: IntoIterator<Item = std::ffi::OsString>,
{
    let mut files = Vec::new();
    for arg in args {
        let path = std::path::PathBuf::from(arg);
        if path.is_file() && is_convertible_path(&path) {
            let s = path.to_string_lossy().to_string();
            if !files.contains(&s) {
                files.push(s);
            }
        }
    }
    files
}

/// 拖拽时识别可导入/可转换的文件类型
fn is_convertible_path(path: &std::path::Path) -> bool {
    let s = path.to_string_lossy().to_lowercase();
    [
        ".md", ".markdown", ".txt", ".pdf", ".docx", ".html", ".htm",
        ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff",
    ]
    .iter()
        .any(|ext| s.ends_with(ext))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
    .manage(AppState {
        last_dir: Mutex::new(None),
        startup_files: Mutex::new(startup_file_args()),
    })
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(drag_drop) = event {
                match drag_drop {
                    DragDropEvent::Enter { paths, .. } => {
                        let supported = paths.iter().any(|p| is_convertible_path(p));
                        let _ = window.emit("file-drop-hover", supported);
                    }
                    DragDropEvent::Drop { paths, .. } => {
                        // 透传全部路径，由前端识别格式并对不支持项给出清晰提示
                        let files: Vec<String> = paths
                            .iter()
                            .map(|p| p.to_string_lossy().to_string())
                            .collect();
                        let _ = window.emit("file-drop", files);
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::read_file,
            commands::read_file_bytes,
            commands::write_file,
            commands::list_dir,
            commands::file_exists,
            commands::get_default_dir,
            commands::open_file_dialog,
            commands::open_any_file_dialog,
            commands::save_file_dialog,
            commands::set_window_title,
            commands::pick_directory,
            commands::pick_dir_via_file,
            commands::search_in_dir,
            commands::save_image,
            commands::git_status,
            commands::git_add,
            commands::git_commit,
            commands::git_push,
            commands::git_branch,
            commands::git_log,
            commands::git_init,
            commands::git_set_remote,
            commands::git_get_remote,
            commands::scan_links,
            commands::get_startup_files,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    #[test]
    fn collects_only_existing_supported_files() {
        let real = std::fs::canonicalize("../README.md").unwrap();
        let args: Vec<OsString> = vec![
            OsString::from("--flag"),
            OsString::from("C://不存在//文档.md"),
            OsString::from(real.clone()),
            OsString::from(real.clone()), // 去重
            OsString::from("../package.json"), // 存在但不支持
        ];
        let files = collect_startup_files(args);
        assert_eq!(files, vec![real.to_string_lossy().to_string()]);
    }
}
