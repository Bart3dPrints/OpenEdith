// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::{
    fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, RunEvent, WindowEvent,
};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

const BACKEND_PORT: u16 = 21420;
const BASE_URL: &str = "http://127.0.0.1:21420";

#[derive(Default)]
struct BackendState {
    child: Mutex<Option<Child>>,
    last_error: Mutex<Option<String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ApiConnection {
    base_url: String,
    token: String,
    dev_mode: bool,
}

fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// Keep this path identical to the backend's `defaultDataDir()`.
fn data_dir() -> PathBuf {
    if let Some(custom) = std::env::var_os("EDITH_DATA_DIR") {
        if !custom.is_empty() {
            return PathBuf::from(custom);
        }
    }
    #[cfg(target_os = "macos")]
    {
        home_dir()
            .join("Library")
            .join("Application Support")
            .join("OpenEdith")
    }
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home_dir().join("AppData").join("Roaming"));
        base.join("OpenEdith")
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let base = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home_dir().join(".local").join("share"));
        base.join("openedith")
    }
}

fn token_path() -> PathBuf {
    data_dir().join("api-token")
}

fn read_token() -> Option<String> {
    fs::read_to_string(token_path())
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| value.len() >= 32)
}

/// Minimal loopback health probe without pulling an HTTP client into the shell.
fn health_ok() -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], BACKEND_PORT));
    let mut stream = match TcpStream::connect_timeout(&address, Duration::from_millis(450)) {
        Ok(stream) => stream,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(900)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(450)));
    let request = b"GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\nAccept: application/json\r\nConnection: close\r\n\r\n";
    if stream.write_all(request).is_err() {
        return false;
    }
    let mut buffer = Vec::with_capacity(512);
    let mut chunk = [0u8; 512];
    for _ in 0..4 {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => buffer.extend_from_slice(&chunk[..count]),
            Err(_) => break,
        }
    }
    if buffer.len() < 12 {
        return false;
    }
    let response = String::from_utf8_lossy(&buffer);
    let is_ok = response.starts_with("HTTP/1.0 200") || response.starts_with("HTTP/1.1 200");
    // Confirm this is OpenEdith and not an unrelated service that happens to use the port.
    is_ok && response.contains("OpenEdith")
}

fn sidecar_path() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    #[cfg(target_os = "windows")]
    let candidates = [
        dir.join("edith-server.exe"),
        dir.join("binaries").join("edith-server.exe"),
    ];
    #[cfg(not(target_os = "windows"))]
    let candidates = [
        dir.join("edith-server"),
        dir.join("binaries").join("edith-server"),
    ];
    candidates.into_iter().find(|path| path.is_file())
}

fn server_source_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("server")
}

fn set_last_error(state: &BackendState, message: Option<String>) {
    if let Ok(mut guard) = state.last_error.lock() {
        *guard = message;
    }
}

fn spawn_backend(state: &BackendState) -> Result<(), String> {
    // Never spawn a second backend when one is already healthy on the private port.
    if health_ok() {
        set_last_error(state, None);
        return Ok(());
    }

    {
        let mut guard = state
            .child
            .lock()
            .map_err(|_| "Backend state lock was poisoned".to_string())?;
        if let Some(existing) = guard.as_mut() {
            match existing.try_wait() {
                Ok(None) => return Ok(()), // Our child is still starting.
                _ => {
                    *guard = None;
                }
            }
        }
    }

    let mut command: Command;
    if let Some(path) = sidecar_path() {
        command = Command::new(path);
    } else if cfg!(debug_assertions) {
        command = Command::new("bun");
        command.arg("run").arg("src/index.ts");
        command.current_dir(server_source_dir());
    } else {
        let message = "Bundled backend sidecar (edith-server) was not found next to the app.";
        set_last_error(state, Some(message.to_string()));
        return Err(message.to_string());
    }

    // Always run with the development audio guard active and without audible output.
    command
        .env("EDITH_ENV", "development")
        .env("EDITH_DEV_MODE", "1")
        .env("EDITH_PORT", BACKEND_PORT.to_string())
        .env_remove("EDITH_ALLOW_AUDIBLE_OUTPUT")
        .env_remove("EDITH_DEV_ALLOW_AUDIBLE_OUTPUT")
        .stdin(Stdio::null());

    if cfg!(debug_assertions) {
        command
            .env("EDITH_LOG_LEVEL", "info")
            .stdout(Stdio::inherit())
            .stderr(Stdio::inherit());
    } else {
        command
            .env("EDITH_LOG_LEVEL", "warn")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    match command.spawn() {
        Ok(child) => {
            let mut guard = state
                .child
                .lock()
                .map_err(|_| "Backend state lock was poisoned".to_string())?;
            *guard = Some(child);
            set_last_error(state, None);
            Ok(())
        }
        Err(error) => {
            let message = format!("Could not start the OpenEdith backend: {error}");
            set_last_error(state, Some(message.clone()));
            Err(message)
        }
    }
}

fn stop_backend(state: &BackendState) {
    if let Ok(mut guard) = state.child.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn wait_until_down(timeout: Duration) {
    let started = Instant::now();
    while started.elapsed() < timeout {
        if !health_ok() {
            return;
        }
        std::thread::sleep(Duration::from_millis(150));
    }
}

fn restart_backend(app: &AppHandle) {
    let state = app.state::<BackendState>();
    stop_backend(&state);
    wait_until_down(Duration::from_secs(2));
    if let Err(error) = spawn_backend(&state) {
        eprintln!("[openedith] backend restart failed: {error}");
    }
}

fn wait_for_ready() -> Result<String, String> {
    let started = Instant::now();
    let timeout = Duration::from_secs(18);
    loop {
        if health_ok() {
            if let Some(token) = read_token() {
                return Ok(token);
            }
        }
        if started.elapsed() >= timeout {
            return Err(
                "The OpenEdith backend did not become ready on 127.0.0.1:21420 within 18 seconds. Use the tray menu to restart it."
                    .to_string(),
            );
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn hide_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

#[tauri::command]
async fn get_api_connection(app: AppHandle) -> Result<ApiConnection, String> {
    {
        let state = app.state::<BackendState>();
        if !health_ok() {
            spawn_backend(&state)?;
        }
    }
    let token = match tauri::async_runtime::spawn_blocking(wait_for_ready)
        .await
        .map_err(|error| format!("Backend readiness task failed: {error}"))?
    {
        Ok(token) => token,
        Err(message) => {
            let state = app.state::<BackendState>();
            let last_error = state
                .last_error
                .lock()
                .ok()
                .and_then(|guard| guard.clone());
            return Err(match last_error {
                Some(detail) => format!("{message} Last error: {detail}"),
                None => message,
            });
        }
    };
    Ok(ApiConnection {
        base_url: BASE_URL.to_string(),
        token,
        dev_mode: true,
    })
}

#[tauri::command]
fn set_launch_at_login(app: AppHandle, enabled: bool) -> Result<(), String> {
    let manager = app.autolaunch();
    if enabled {
        manager
            .enable()
            .map_err(|error| format!("Could not enable launch at login: {error}"))
    } else {
        manager
            .disable()
            .map_err(|error| format!("Could not disable launch at login: {error}"))
    }
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let target = url.trim().to_string();
    let allowed_scheme = target.starts_with("https://")
        || target.starts_with("x-apple.systempreferences:")
        || target.starts_with("ms-settings:");
    // OAuth URLs contain '&' and percent-encoded '%' parameters, so those must be allowed.
    // Every opener below passes the URL as a single argv element (never through a shell).
    let unsafe_chars = target
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '\'' | '|' | '<' | '>' | '^' | '`'));
    if !allowed_scheme || unsafe_chars || target.len() > 4096 {
        return Err("This link is not allowed.".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg(&target)
            .spawn()
            .map_err(|error| format!("Could not open link: {error}"))?;
    }
    #[cfg(target_os = "windows")]
    {
        // rundll32 receives the URL as one argument; avoid cmd.exe string parsing where '&' is special.
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &target])
            .spawn()
            .map_err(|error| format!("Could not open link: {error}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|error| format!("Could not open link: {error}"))?;
    }
    Ok(())
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "show" => show_window(app),
        "hide" => hide_window(app),
        "restart" => restart_backend(app),
        "quit" => app.exit(0),
        _ => {}
    }
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItemBuilder::with_id("show", "Show OpenEdith").build(app)?;
    let hide = MenuItemBuilder::with_id("hide", "Hide Window").build(app)?;
    let restart = MenuItemBuilder::with_id("restart", "Restart Backend").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit OpenEdith").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&show)
        .item(&hide)
        .separator()
        .item(&restart)
        .separator()
        .item(&quit)
        .build()?;

    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("OpenEdith — EDITH")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(BackendState::default())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_window(app);
        }))
        .menu(|app| {
            let show = MenuItemBuilder::with_id("show", "Show OpenEdith").build(app)?;
            let hide = MenuItemBuilder::with_id("hide", "Hide Window").build(app)?;
            let restart = MenuItemBuilder::with_id("restart", "Restart Backend").build(app)?;
            let quit = MenuItemBuilder::with_id("quit", "Quit OpenEdith").build(app)?;
            let app_menu = SubmenuBuilder::new(app, "OpenEdith")
                .item(&show)
                .item(&hide)
                .separator()
                .item(&restart)
                .separator()
                .item(&quit)
                .build()?;
            MenuBuilder::new(app).item(&app_menu).build()
        })
        .on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Hide to the menu bar / tray instead of exiting; Quit lives in the tray menu.
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_api_connection,
            set_launch_at_login,
            open_external_url
        ])
        .setup(|app| {
            build_tray(app)?;

            let handle = app.handle().clone();
            let state = handle.state::<BackendState>();
            if let Err(error) = spawn_backend(&state) {
                eprintln!("[openedith] backend startup failed: {error}");
            }

            if std::env::args().any(|arg| arg == "--hidden") {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building OpenEdith")
        .run(|app_handle, event| {
            if let RunEvent::Exit = event {
                let state = app_handle.state::<BackendState>();
                stop_backend(&state);
            }
        });
}
