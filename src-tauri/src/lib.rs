#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use std::sync::Mutex;
use tauri::{DragDropEvent, Emitter, WindowEvent};

/// 全局状态：最近打开的目录
struct AppState {
    last_dir: Mutex<Option<String>>,
}

/// 拖拽时识别可导入/可转换的文件类型
fn is_convertible_path(path: &std::path::Path) -> bool {
    let s = path.to_string_lossy().to_lowercase();
    [".md", ".markdown", ".txt", ".pdf", ".docx", ".html", ".htm"]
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
