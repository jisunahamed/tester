mod os_control;

use serde::Serialize;
use sysinfo::System;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub os: String,
    pub os_version: String,
    pub cpu_count: usize,
    pub total_ram_mb: u64,
    pub recommended_parallel_browsers: usize,
}

#[tauri::command]
fn get_system_info() -> SystemInfo {
    let mut sys = System::new_all();
    sys.refresh_memory();
    sys.refresh_cpu_list(sysinfo::CpuRefreshKind::nothing());

    let cpu_count = sys.cpus().len().max(1);
    let total_ram_mb = (sys.total_memory() / (1024 * 1024)).max(1);

    // Heuristic: ~1.5 GB RAM per parallel headless browser, capped by CPU cores & 12 max
    let by_ram = ((total_ram_mb.saturating_sub(2048)) / 1536).max(1) as usize;
    let by_cpu = (cpu_count / 2).max(1);
    let recommended_parallel_browsers = by_ram.min(by_cpu).clamp(1, 12);

    SystemInfo {
        os: System::name().unwrap_or_else(|| std::env::consts::OS.to_string()),
        os_version: System::long_os_version().unwrap_or_else(|| "Unknown".to_string()),
        cpu_count,
        total_ram_mb,
        recommended_parallel_browsers,
    }
}

use std::net::TcpStream;
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::Duration;
use tauri::Manager;

struct CoreChild(Mutex<Option<Child>>);

fn resolve_local_app_data_dir() -> Option<std::path::PathBuf> {
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return Some(std::path::PathBuf::from(local).join("TorveQA"));
        }
    }
    None
}

fn spawn_core_if_needed() -> Option<Child> {
    if TcpStream::connect_timeout(
        &"127.0.0.1:43110".parse().unwrap(),
        Duration::from_millis(250),
    )
    .is_ok()
    {
        return None;
    }

    #[cfg(windows)]
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let data_dir = resolve_local_app_data_dir();

    if let Ok(exe_dir) = std::env::current_exe().map(|p| p.parent().map(|d| d.to_path_buf())) {
        if let Some(dir) = exe_dir {
            // 1. Bundled standalone Bun runtime + core server bundle (installed app)
            let bundled_bun = dir.join("resources").join("bun.exe");
            let bundled_core_dir = dir.join("resources").join("core");
            let bundled_server = bundled_core_dir.join("server.js");
            let ui_dir = dir.join("resources").join("ui");

            if bundled_bun.exists() && bundled_server.exists() {
                let mut cmd = Command::new(&bundled_bun);
                cmd.arg("run").arg(&bundled_server).current_dir(&bundled_core_dir);
                if let Some(ref dd) = data_dir {
                    cmd.env("TORVE_QA_DATA_DIR", dd);
                }
                if ui_dir.exists() {
                    cmd.env("TORVE_QA_UI_DIR", &ui_dir);
                }
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }
                if let Ok(child) = cmd.spawn() {
                    return Some(child);
                }
            }

            // 2. Sibling compiled sidecar fallback
            let sidecar = dir.join("torve-qa-core.exe");
            if sidecar.exists() {
                let mut cmd = Command::new(sidecar);
                if let Some(ref dd) = data_dir {
                    cmd.env("TORVE_QA_DATA_DIR", dd);
                }
                if ui_dir.exists() {
                    cmd.env("TORVE_QA_UI_DIR", &ui_dir);
                }
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }
                if let Ok(child) = cmd.spawn() {
                    return Some(child);
                }
            }
        }
    }

    let mut cmd = Command::new("bun");
    cmd.args(["run", "dev:core"]);
    if let Some(ref dd) = data_dir {
        cmd.env("TORVE_QA_DATA_DIR", dd);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn().ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(CoreChild(Mutex::new(None)))
        .setup(|app| {
            os_control::spawn_os_bridge();
            let child = spawn_core_if_needed();
            if let Ok(mut guard) = app.state::<CoreChild>().0.lock() {
                *guard = child;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                if let Ok(mut guard) = window.app_handle().state::<CoreChild>().0.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_system_info,
            os_control::os_list_windows,
            os_control::os_capture_screen,
            os_control::os_get_ui_tree,
            os_control::os_click,
            os_control::os_type,
            os_control::os_press_key,
            os_control::os_scroll
        ])
        .run(tauri::generate_context!())
        .expect("error while running Torve QA desktop application");
}
