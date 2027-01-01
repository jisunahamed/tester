use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsWindowInfo {
    pub handle: String,
    pub pid: u32,
    pub process_name: String,
    pub title: String,
    pub bounds: OsRect,
    pub is_minimized: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsUiElement {
    pub index: usize,
    pub control_type: String,
    pub name: String,
    pub automation_id: Option<String>,
    pub bounds: OsRect,
    pub cx: i32,
    pub cy: i32,
    pub is_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    pub width: u32,
    pub height: u32,
    pub mime_type: String,
    pub data_base64: String,
}

#[cfg(windows)]
pub mod platform {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use enigo::{Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
    use image::codecs::jpeg::JpegEncoder;
    use image::imageops::FilterType;
    use image::{DynamicImage, RgbaImage};
    use std::io::Cursor;
    use uiautomation::types::TreeScope;
    use uiautomation::UIAutomation;
    use xcap::{Monitor, Window};

    pub fn list_windows() -> Result<Vec<OsWindowInfo>, String> {
        let windows = Window::all().map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for w in windows {
            let title = w.title().unwrap_or_default();
            if title.trim().is_empty() || w.is_minimized().unwrap_or(false) {
                continue;
            }
            let x = w.x().unwrap_or(0);
            let y = w.y().unwrap_or(0);
            let width = w.width().unwrap_or(0) as i32;
            let height = w.height().unwrap_or(0) as i32;
            if width <= 0 || height <= 0 {
                continue;
            }
            out.push(OsWindowInfo {
                handle: w.id().unwrap_or(0).to_string(),
                pid: w.pid().unwrap_or(0),
                process_name: w.app_name().unwrap_or_default(),
                title,
                bounds: OsRect { x, y, width, height },
                is_minimized: w.is_minimized().unwrap_or(false),
            });
        }
        Ok(out)
    }

    fn encode_jpeg(rgba: RgbaImage, max_width: u32, quality: u8) -> Result<CaptureResult, String> {
        let mut dyn_img = DynamicImage::ImageRgba8(rgba);
        if max_width > 0 && dyn_img.width() > max_width {
            let ratio = max_width as f32 / dyn_img.width() as f32;
            let target_h = (dyn_img.height() as f32 * ratio).max(1.0) as u32;
            dyn_img = dyn_img.resize(max_width, target_h, FilterType::Triangle);
        }
        let rgb = dyn_img.to_rgb8();
        let width = rgb.width();
        let height = rgb.height();
        let mut buf = Cursor::new(Vec::new());
        let mut enc = JpegEncoder::new_with_quality(&mut buf, quality.clamp(20, 95));
        enc.encode(
            rgb.as_raw(),
            width,
            height,
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| e.to_string())?;
        Ok(CaptureResult {
            width,
            height,
            mime_type: "image/jpeg".to_string(),
            data_base64: STANDARD.encode(buf.into_inner()),
        })
    }

    pub fn capture_screen(
        window_title: Option<String>,
        max_width: u32,
        quality: u8,
    ) -> Result<CaptureResult, String> {
        if let Some(title_filter) = window_title {
            let needle = title_filter.to_lowercase();
            let windows = Window::all().map_err(|e| e.to_string())?;
            for w in windows {
                if w.title().unwrap_or_default().to_lowercase().contains(&needle) {
                    let img = w.capture_image().map_err(|e| e.to_string())?;
                    return encode_jpeg(img, max_width, quality);
                }
            }
        }
        let monitors = Monitor::all().map_err(|e| e.to_string())?;
        let primary = monitors
            .into_iter()
            .next()
            .ok_or_else(|| "No monitor found".to_string())?;
        let img = primary.capture_image().map_err(|e| e.to_string())?;
        encode_jpeg(img, max_width, quality)
    }

    pub fn get_ui_tree(
        _window_title: Option<String>,
        max_elements: usize,
    ) -> Result<Vec<OsUiElement>, String> {
        let automation = UIAutomation::new().map_err(|e| e.to_string())?;
        let root = automation
            .get_focused_element()
            .or_else(|_| automation.get_root_element())
            .map_err(|e| e.to_string())?;
        let matcher = automation.create_matcher().from(root).depth(5);
        let cond = automation.create_true_condition().map_err(|e| e.to_string())?;
        let found = matcher
            .timeout(1500)
            .find_all()
            .or_else(|_| automation.get_root_element().and_then(|r| r.find_all(TreeScope::Descendants, &cond)))
            .map_err(|e| e.to_string())?;

        let allowed = [
            "Button",
            "Edit",
            "MenuItem",
            "TabItem",
            "CheckBox",
            "RadioButton",
            "ComboBox",
            "ListItem",
            "Hyperlink",
        ];

        let mut elements = Vec::new();
        for el in found {
            if elements.len() >= max_elements {
                break;
            }
            let ctype = el
                .get_control_type()
                .map(|t| format!("{:?}", t))
                .unwrap_or_default();
            if !allowed.iter().any(|a| ctype.contains(a)) {
                continue;
            }
            let rect = match el.get_bounding_rectangle() {
                Ok(r) => r,
                Err(_) => continue,
            };
            let w = rect.get_width();
            let h = rect.get_height();
            if w <= 0 || h <= 0 {
                continue;
            }
            let x = rect.get_left();
            let y = rect.get_top();
            elements.push(OsUiElement {
                index: elements.len() + 1,
                control_type: ctype,
                name: el.get_name().unwrap_or_default(),
                automation_id: el.get_automation_id().ok().filter(|s| !s.is_empty()),
                bounds: OsRect { x, y, width: w, height: h },
                cx: x + w / 2,
                cy: y + h / 2,
                is_enabled: el.is_enabled().unwrap_or(true),
            });
        }
        Ok(elements)
    }

    pub fn click_at(x: i32, y: i32, button: String, double_click: bool) -> Result<(), String> {
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        enigo.move_mouse(x, y, Coordinate::Abs).map_err(|e| e.to_string())?;
        let btn = if button.eq_ignore_ascii_case("right") {
            Button::Right
        } else {
            Button::Left
        };
        enigo.button(btn, Direction::Click).map_err(|e| e.to_string())?;
        if double_click {
            enigo.button(btn, Direction::Click).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn type_text(text: String) -> Result<(), String> {
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        enigo.text(&text).map_err(|e| e.to_string())
    }

    pub fn press_key(key_name: String) -> Result<(), String> {
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        let key = match key_name.to_lowercase().as_str() {
            "enter" | "return" => Key::Return,
            "tab" => Key::Tab,
            "escape" | "esc" => Key::Escape,
            "backspace" => Key::Backspace,
            "space" => Key::Space,
            _ => return Err(format!("Unsupported key: {}", key_name)),
        };
        enigo.key(key, Direction::Click).map_err(|e| e.to_string())
    }

    pub fn scroll_at(x: i32, y: i32, delta_y: i32) -> Result<(), String> {
        let mut enigo = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
        enigo.move_mouse(x, y, Coordinate::Abs).map_err(|e| e.to_string())?;
        enigo.scroll(delta_y, enigo::Axis::Vertical).map_err(|e| e.to_string())
    }
}

#[cfg(not(windows))]
pub mod platform {
    use super::*;
    pub fn list_windows() -> Result<Vec<OsWindowInfo>, String> {
        Err("OS control is only supported on Windows".into())
    }
    pub fn capture_screen(_: Option<String>, _: u32, _: u8) -> Result<CaptureResult, String> {
        Err("OS control is only supported on Windows".into())
    }
    pub fn get_ui_tree(_: Option<String>, _: usize) -> Result<Vec<OsUiElement>, String> {
        Err("OS control is only supported on Windows".into())
    }
    pub fn click_at(_: i32, _: i32, _: String, _: bool) -> Result<(), String> {
        Err("OS control is only supported on Windows".into())
    }
    pub fn type_text(_: String) -> Result<(), String> {
        Err("OS control is only supported on Windows".into())
    }
    pub fn press_key(_: String) -> Result<(), String> {
        Err("OS control is only supported on Windows".into())
    }
    pub fn scroll_at(_: i32, _: i32, _: i32) -> Result<(), String> {
        Err("OS control is only supported on Windows".into())
    }
}

#[tauri::command]
pub fn os_list_windows() -> Result<Vec<OsWindowInfo>, String> {
    platform::list_windows()
}

#[tauri::command]
pub fn os_capture_screen(
    window_title: Option<String>,
    max_width: Option<u32>,
    quality: Option<u8>,
) -> Result<CaptureResult, String> {
    platform::capture_screen(window_title, max_width.unwrap_or(1280), quality.unwrap_or(75))
}

#[tauri::command]
pub fn os_get_ui_tree(
    window_title: Option<String>,
    max_elements: Option<usize>,
) -> Result<Vec<OsUiElement>, String> {
    platform::get_ui_tree(window_title, max_elements.unwrap_or(120))
}

#[tauri::command]
pub fn os_click(x: i32, y: i32, button: Option<String>, double_click: Option<bool>) -> Result<(), String> {
    platform::click_at(x, y, button.unwrap_or_else(|| "left".into()), double_click.unwrap_or(false))
}

#[tauri::command]
pub fn os_type(text: String) -> Result<(), String> {
    platform::type_text(text)
}

#[tauri::command]
pub fn os_press_key(key: String) -> Result<(), String> {
    platform::press_key(key)
}

#[tauri::command]
pub fn os_scroll(x: i32, y: i32, delta_y: i32) -> Result<(), String> {
    platform::scroll_at(x, y, delta_y)
}

/// Starts a lightweight localhost-only HTTP JSON bridge on 127.0.0.1:43115
/// using std::net::TcpListener so packages/core can call native Rust OS commands directly.
pub fn spawn_os_bridge() {
    std::thread::spawn(|| {
        let listener = match std::net::TcpListener::bind("127.0.0.1:43115") {
            Ok(l) => l,
            Err(_) => return,
        };
        for stream in listener.incoming().flatten() {
            use std::io::{Read, Write};
            let mut s = stream;
            let mut buf = [0u8; 8192];
            let n = match s.read(&mut buf) {
                Ok(n) if n > 0 => n,
                _ => continue,
            };
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");
            let path = first_line.split_whitespace().nth(1).unwrap_or("/");
            let body_str = req.split("\r\n\r\n").nth(1).unwrap_or("{}");
            let json_body: serde_json::Value =
                serde_json::from_str(body_str).unwrap_or_else(|_| serde_json::json!({}));

            let resp_json = match path {
                "/health" => serde_json::json!({ "ok": true, "driver": "rust_native" }),
                "/windows" => match platform::list_windows() {
                    Ok(w) => serde_json::json!({ "ok": true, "windows": w }),
                    Err(e) => serde_json::json!({ "ok": false, "error": e }),
                },
                "/capture" => {
                    let wt = json_body.get("windowTitle").and_then(|v| v.as_str()).map(String::from);
                    let mw = json_body.get("maxWidth").and_then(|v| v.as_u64()).unwrap_or(1280) as u32;
                    let q = json_body.get("quality").and_then(|v| v.as_u64()).unwrap_or(75) as u8;
                    match platform::capture_screen(wt, mw, q) {
                        Ok(c) => serde_json::json!({ "ok": true, "capture": c }),
                        Err(e) => serde_json::json!({ "ok": false, "error": e }),
                    }
                }
                "/ui-tree" => {
                    let wt = json_body.get("windowTitle").and_then(|v| v.as_str()).map(String::from);
                    let me = json_body.get("maxElements").and_then(|v| v.as_u64()).unwrap_or(120) as usize;
                    match platform::get_ui_tree(wt, me) {
                        Ok(els) => serde_json::json!({ "ok": true, "elements": els }),
                        Err(e) => serde_json::json!({ "ok": false, "error": e }),
                    }
                }
                _ => serde_json::json!({ "ok": false, "error": "Unknown route" }),
            };

            let payload = resp_json.to_string();
            let http = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                payload.len(),
                payload
            );
            let _ = s.write_all(http.as_bytes());
        }
    });
}
