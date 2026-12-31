use base64::Engine;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    WindowEvent,
};

#[cfg(desktop)]
use std::io::{BufRead, BufReader, Read, Write};
#[cfg(desktop)]
use std::net::{TcpListener, TcpStream};

pub const BRIDGE_PORT: u16 = 41923;

pub struct AppState {
    pub vault_dir: Mutex<PathBuf>,
    pub bridge_token: String,
    pub app_data_dir: PathBuf,
    pub desktop_prefs: Mutex<DesktopPrefs>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPrefs {
    pub supported: bool,
    pub minimize_to_tray: bool,
    pub autostart: bool,
    pub start_minimized: bool,
}

impl Default for DesktopPrefs {
    fn default() -> Self {
        Self {
            supported: cfg!(desktop),
            minimize_to_tray: true,
            autostart: false,
            start_minimized: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeInfo {
    pub enabled: bool,
    pub port: u16,
    pub token: String,
    pub vault_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipAssetInput {
    pub filename: String,
    pub mime_type: String,
    pub base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipPayload {
    pub title: String,
    pub markdown: String,
    pub parent_id: Option<String>,
    pub source_url: Option<String>,
    pub tags: Option<Vec<String>>,
    pub assets: Option<Vec<ClipAssetInput>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedClipAssetMeta {
    pub filename: String,
    pub mime_type: String,
    pub size: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipReceivedEvent {
    pub title: String,
    pub markdown: String,
    pub parent_id: Option<String>,
    pub source_url: Option<String>,
    pub tags: Option<Vec<String>>,
    pub assets: Vec<SavedClipAssetMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpRequest {
    pub method: String,
    pub url: String,
    pub headers: Option<HashMap<String, String>>,
    pub body_base64: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body_base64: String,
}

fn safe_join(base: &Path, relative: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(relative);
    let mut result = base.to_path_buf();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(part) => result.push(part),
            Component::CurDir => {}
            _ => return Err(format!("Invalid relative path: {}", relative)),
        }
    }
    Ok(result)
}

fn generate_hex_token() -> String {
    let mut bytes = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn load_or_create_token(app_data_dir: &Path) -> String {
    let token_path = app_data_dir.join("bridge-token.txt");
    if let Ok(existing) = fs::read_to_string(&token_path) {
        let trimmed = existing.trim();
        if trimmed.len() >= 32 {
            return trimmed.to_string();
        }
    }
    let token = generate_hex_token();
    let _ = fs::create_dir_all(app_data_dir);
    let _ = fs::write(&token_path, &token);
    token
}

fn default_vault_dir(app: &AppHandle) -> PathBuf {
    let base = app
        .path()
        .document_dir()
        .or_else(|_| app.path().app_data_dir())
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("NoteCatcher")
}

fn load_desktop_prefs(app_data_dir: &Path) -> DesktopPrefs {
    let prefs_path = app_data_dir.join("desktop-prefs.json");
    if let Ok(raw) = fs::read_to_string(&prefs_path) {
        if let Ok(mut parsed) = serde_json::from_str::<DesktopPrefs>(&raw) {
            parsed.supported = cfg!(desktop);
            return parsed;
        }
    }
    DesktopPrefs::default()
}

fn save_desktop_prefs(app_data_dir: &Path, prefs: &DesktopPrefs) -> Result<(), String> {
    let _ = fs::create_dir_all(app_data_dir);
    let prefs_path = app_data_dir.join("desktop-prefs.json");
    let json = serde_json::to_string_pretty(prefs).map_err(|e| e.to_string())?;
    fs::write(prefs_path, json).map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
fn apply_os_autostart(enabled: bool, start_minimized: bool) -> Result<(), String> {
    let config_dir = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .ok_or_else(|| "Unable to locate XDG config directory".to_string())?;
    let autostart_dir = config_dir.join("autostart");
    let desktop_file = autostart_dir.join("notecatcher.desktop");

    if !enabled {
        if desktop_file.exists() {
            fs::remove_file(&desktop_file).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }

    fs::create_dir_all(&autostart_dir).map_err(|e| e.to_string())?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exec_line = if start_minimized {
        format!("\"{}\" --minimized", exe.to_string_lossy())
    } else {
        format!("\"{}\"", exe.to_string_lossy())
    };
    let content = format!(
        "[Desktop Entry]\nType=Application\nName=NoteCatcher\nComment=Tree-structured Markdown notes with E2EE Dropbox Sync\nExec={}\nIcon=notecatcher\nTerminal=false\nX-GNOME-Autostart-enabled=true\n",
        exec_line
    );
    fs::write(&desktop_file, content).map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
fn apply_os_autostart(enabled: bool, start_minimized: bool) -> Result<(), String> {
    use std::process::Command;
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    if !enabled {
        let _ = Command::new("reg")
            .args(["delete", key, "/v", "NoteCatcher", "/f"])
            .output();
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let value = if start_minimized {
        format!("\"{}\" --minimized", exe.to_string_lossy())
    } else {
        format!("\"{}\"", exe.to_string_lossy())
    };
    let out = Command::new("reg")
        .args(["add", key, "/v", "NoteCatcher", "/t", "REG_SZ", "/d", &value, "/f"])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).to_string());
    }
    Ok(())
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
fn apply_os_autostart(_enabled: bool, _start_minimized: bool) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
fn desktop_get_prefs(state: State<'_, AppState>) -> Result<DesktopPrefs, String> {
    let prefs = state.desktop_prefs.lock().map_err(|e| e.to_string())?;
    Ok(prefs.clone())
}

#[tauri::command]
fn desktop_set_prefs(
    state: State<'_, AppState>,
    minimize_to_tray: bool,
    autostart: bool,
    start_minimized: bool,
) -> Result<DesktopPrefs, String> {
    let updated = DesktopPrefs {
        supported: cfg!(desktop),
        minimize_to_tray,
        autostart,
        start_minimized,
    };
    apply_os_autostart(updated.autostart, updated.start_minimized)?;
    save_desktop_prefs(&state.app_data_dir, &updated)?;
    let mut guard = state.desktop_prefs.lock().map_err(|e| e.to_string())?;
    *guard = updated.clone();
    Ok(updated)
}

#[tauri::command]
fn vault_get_info(state: State<'_, AppState>) -> Result<BridgeInfo, String> {
    let dir = state.vault_dir.lock().map_err(|e| e.to_string())?;
    Ok(BridgeInfo {
        enabled: cfg!(desktop),
        port: BRIDGE_PORT,
        token: state.bridge_token.clone(),
        vault_dir: dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
fn vault_set_dir(state: State<'_, AppState>, path: String) -> Result<String, String> {
    let target = PathBuf::from(&path);
    fs::create_dir_all(target.join(".notecatcher")).map_err(|e| e.to_string())?;
    fs::create_dir_all(target.join("assets")).map_err(|e| e.to_string())?;
    let mut dir = state.vault_dir.lock().map_err(|e| e.to_string())?;
    *dir = target;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn vault_read_text(state: State<'_, AppState>, relative_path: String) -> Result<Option<String>, String> {
    let dir = state.vault_dir.lock().map_err(|e| e.to_string())?;
    let full = safe_join(&dir, &relative_path)?;
    if !full.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(&full).map_err(|e| e.to_string())?;
    Ok(Some(content))
}

#[tauri::command]
fn vault_write_text(
    state: State<'_, AppState>,
    relative_path: String,
    content: String,
) -> Result<(), String> {
    let dir = state.vault_dir.lock().map_err(|e| e.to_string())?;
    let full = safe_join(&dir, &relative_path)?;
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&full, content).map_err(|e| e.to_string())
}

#[tauri::command]
fn vault_delete_path(state: State<'_, AppState>, relative_path: String) -> Result<(), String> {
    let dir = state.vault_dir.lock().map_err(|e| e.to_string())?;
    let full = safe_join(&dir, &relative_path)?;
    if !full.exists() {
        return Ok(());
    }
    if full.is_dir() {
        fs::remove_dir_all(&full).map_err(|e| e.to_string())?;
    } else {
        fs::remove_file(&full).map_err(|e| e.to_string())?;
    }

    // Prune any empty ancestor folders inside the vault (never touch vault root, .notecatcher, or assets)
    let mut parent = full.parent();
    while let Some(p) = parent {
        if p == dir.as_path() || !p.starts_with(dir.as_path()) {
            break;
        }
        let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if name == ".notecatcher" || name == "assets" {
            break;
        }
        if fs::remove_dir(p).is_err() {
            // Directory is not empty (or cannot be removed) — stop walking up
            break;
        }
        parent = p.parent();
    }
    Ok(())
}

#[tauri::command]
fn vault_write_asset_base64(
    state: State<'_, AppState>,
    filename: String,
    base64_data: String,
) -> Result<String, String> {
    let dir = state.vault_dir.lock().map_err(|e| e.to_string())?;
    let clean_name = Path::new(&filename)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid asset filename".to_string())?;
    let full = safe_join(&dir, &format!("assets/{}", clean_name))?;
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.as_bytes())
        .map_err(|e| e.to_string())?;
    fs::write(&full, bytes).map_err(|e| e.to_string())?;
    Ok(clean_name.to_string())
}

#[tauri::command]
fn vault_read_asset_base64(
    state: State<'_, AppState>,
    filename: String,
) -> Result<Option<String>, String> {
    let dir = state.vault_dir.lock().map_err(|e| e.to_string())?;
    let clean_name = Path::new(&filename)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid asset filename".to_string())?;
    let full = safe_join(&dir, &format!("assets/{}", clean_name))?;
    if !full.exists() {
        return Ok(None);
    }
    let bytes = fs::read(&full).map_err(|e| e.to_string())?;
    Ok(Some(base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[tauri::command]
fn vault_save_exported_file(path: String, content: String) -> Result<(), String> {
    fs::write(path, content).map_err(|e| e.to_string())
}

/// CORS-free native HTTP client (uses compiled-in Mozilla WebPKI roots so Android never panics
/// in `rustls-platform-verifier-android` when JNI verifier initialization is absent).
#[tauri::command]
async fn native_http_request(req: NativeHttpRequest) -> Result<NativeHttpResponse, String> {
    let method = reqwest::Method::from_bytes(req.method.as_bytes()).map_err(|e| e.to_string())?;
    let root_certs = webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .filter_map(|cert| reqwest::Certificate::from_der(cert.as_ref()).ok());
    let client = reqwest::Client::builder()
        .user_agent(concat!("NoteCatcher/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(25))
        .tls_certs_only(root_certs)
        .build()
        .map_err(|e| e.to_string())?;

    let mut builder = client.request(method, &req.url);
    if let Some(headers) = req.headers {
        for (k, v) in headers {
            builder = builder.header(&k, &v);
        }
    }
    if let Some(b64) = req.body_base64 {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64.as_bytes())
            .map_err(|e| e.to_string())?;
        builder = builder.body(bytes);
    }

    let resp = builder.send().await.map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let mut out_headers = HashMap::new();
    for (k, v) in resp.headers() {
        if let Ok(val) = v.to_str() {
            out_headers.insert(k.as_str().to_ascii_lowercase(), val.to_string());
        }
    }
    let body_bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    let body_base64 = base64::engine::general_purpose::STANDARD.encode(&body_bytes);

    Ok(NativeHttpResponse {
        status,
        headers: out_headers,
        body_base64,
    })
}

#[cfg(desktop)]
fn start_clipper_bridge(app_handle: AppHandle) {
    std::thread::spawn(move || {
        let listener = match TcpListener::bind(("127.0.0.1", BRIDGE_PORT)) {
            Ok(l) => l,
            Err(_) => return,
        };

        for stream in listener.incoming().flatten() {
            let handle = app_handle.clone();
            std::thread::spawn(move || {
                let _ = handle_bridge_connection(stream, handle);
            });
        }
    });
}

#[cfg(desktop)]
fn write_http_json(stream: &mut TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type, Authorization\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status,
        body.len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

#[cfg(desktop)]
fn handle_bridge_connection(mut stream: TcpStream, app: AppHandle) -> Result<(), String> {
    let mut reader = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
    let mut request_line = String::new();
    reader.read_line(&mut request_line).map_err(|e| e.to_string())?;
    let parts: Vec<&str> = request_line.split_whitespace().collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let method = parts[0];
    let path = parts[1];

    let mut content_length: usize = 0;
    let mut auth_header: Option<String> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).map_err(|e| e.to_string())?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key == "content-length" {
                content_length = val.parse().unwrap_or(0);
            } else if key == "authorization" {
                auth_header = Some(val.to_string());
            }
        }
    }

    if method == "OPTIONS" {
        write_http_json(&mut stream, "204 No Content", "");
        return Ok(());
    }

    if method == "GET" && path == "/health" {
        write_http_json(&mut stream, "200 OK", r#"{"ok":true,"app":"NoteCatcher"}"#);
        return Ok(());
    }

    let state = app.state::<AppState>();
    let expected_auth = format!("Bearer {}", state.bridge_token);
    if auth_header.as_deref() != Some(expected_auth.as_str()) {
        write_http_json(&mut stream, "401 Unauthorized", r#"{"error":"Unauthorized"}"#);
        return Ok(());
    }

    if method == "GET" && path == "/tree" {
        let dir = state.vault_dir.lock().map_err(|e| e.to_string())?;
        let tree_path = dir.join(".notecatcher/tree.json");
        let content = fs::read_to_string(&tree_path)
            .unwrap_or_else(|_| r#"{"schemaVersion":1,"nodes":{},"assets":{}}"#.to_string());
        write_http_json(&mut stream, "200 OK", &content);
        return Ok(());
    }

    if method == "POST" && path == "/clip" {
        if content_length > 25 * 1024 * 1024 {
            write_http_json(&mut stream, "413 Payload Too Large", r#"{"error":"Payload too large"}"#);
            return Ok(());
        }
        let mut body_buf = vec![0u8; content_length];
        reader.read_exact(&mut body_buf).map_err(|e| e.to_string())?;
        let payload: ClipPayload = match serde_json::from_slice(&body_buf) {
            Ok(p) => p,
            Err(e) => {
                write_http_json(
                    &mut stream,
                    "400 Bad Request",
                    &serde_json::json!({ "error": e.to_string() }).to_string(),
                );
                return Ok(());
            }
        };

        // Write clipped assets to disk right away and emit lightweight metadata (no base64 IPC bloat)
        let mut saved_assets: Vec<SavedClipAssetMeta> = Vec::new();
        if let Some(assets) = &payload.assets {
            let dir = state.vault_dir.lock().map_err(|e| e.to_string())?;
            let assets_dir = dir.join("assets");
            let _ = fs::create_dir_all(&assets_dir);
            for asset in assets {
                if let Some(clean_name) = Path::new(&asset.filename).file_name().and_then(|s| s.to_str()) {
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&asset.base64) {
                        if fs::write(assets_dir.join(clean_name), &bytes).is_ok() {
                            saved_assets.push(SavedClipAssetMeta {
                                filename: clean_name.to_string(),
                                mime_type: asset.mime_type.clone(),
                                size: bytes.len(),
                            });
                        }
                    }
                }
            }
        }

        let event_payload = ClipReceivedEvent {
            title: payload.title,
            markdown: payload.markdown,
            parent_id: payload.parent_id,
            source_url: payload.source_url,
            tags: payload.tags,
            assets: saved_assets,
        };

        let _ = app.emit("notecatcher://clip-received", &event_payload);
        write_http_json(&mut stream, "200 OK", r#"{"ok":true}"#);
        return Ok(());
    }

    write_http_json(&mut stream, "404 Not Found", r#"{"error":"Not found"}"#);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle();
            let vault_dir = default_vault_dir(handle);
            let _ = fs::create_dir_all(vault_dir.join(".notecatcher"));
            let _ = fs::create_dir_all(vault_dir.join("assets"));

            let app_data = handle
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| vault_dir.join(".notecatcher"));
            let bridge_token = load_or_create_token(&app_data);
            let desktop_prefs = load_desktop_prefs(&app_data);

            app.manage(AppState {
                vault_dir: Mutex::new(vault_dir),
                bridge_token,
                app_data_dir: app_data,
                desktop_prefs: Mutex::new(desktop_prefs.clone()),
            });

            #[cfg(desktop)]
            {
                start_clipper_bridge(handle.clone());

                let show_item = MenuItem::with_id(handle, "show", "Open NoteCatcher", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(handle, "quit", "Quit", true, None::<&str>)?;
                let tray_menu = Menu::with_items(handle, &[&show_item, &quit_item])?;

                let mut tray_builder = TrayIconBuilder::with_id("notecatcher-tray")
                    .menu(&tray_menu)
                    .tooltip("NoteCatcher")
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "show" => {
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.show();
                                let _ = win.unminimize();
                                let _ = win.set_focus();
                            }
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            let app = tray.app_handle();
                            if let Some(win) = app.get_webview_window("main") {
                                if win.is_visible().unwrap_or(false) {
                                    let _ = win.hide();
                                } else {
                                    let _ = win.show();
                                    let _ = win.unminimize();
                                    let _ = win.set_focus();
                                }
                            }
                        }
                    });

                if let Some(icon) = handle.default_window_icon().cloned() {
                    tray_builder = tray_builder.icon(icon);
                }
                let _ = tray_builder.build(handle);

                let launch_minimized =
                    std::env::args().any(|a| a == "--minimized") || desktop_prefs.start_minimized;
                if launch_minimized {
                    if let Some(win) = handle.get_webview_window("main") {
                        let _ = win.hide();
                    }
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let should_minimize = state
                    .desktop_prefs
                    .lock()
                    .map(|p| p.minimize_to_tray)
                    .unwrap_or(false);
                if should_minimize {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            desktop_get_prefs,
            desktop_set_prefs,
            vault_get_info,
            vault_set_dir,
            vault_read_text,
            vault_write_text,
            vault_delete_path,
            vault_write_asset_base64,
            vault_read_asset_base64,
            vault_save_exported_file,
            native_http_request
        ])
        .run(tauri::generate_context!())
        .expect("error while running NoteCatcher");
}
