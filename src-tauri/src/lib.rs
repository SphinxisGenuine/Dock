pub mod assets;
pub mod error;
pub mod link_preview;
pub mod models;
pub mod server;
pub mod workspace;

use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartManagerExt};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::{
    server::{bind_local_listener, build_router, AppState, DEFAULT_HOST, DEFAULT_PORT},
    workspace::WorkspaceOptions,
};

static QUICK_NOTE_LAST_SHOWN: Mutex<Option<Instant>> = Mutex::new(None);

fn mark_quick_note_shown() {
    if let Ok(mut guard) = QUICK_NOTE_LAST_SHOWN.lock() {
        *guard = Some(Instant::now());
    }
}

fn should_ignore_quick_note_blur() -> bool {
    if let Ok(guard) = QUICK_NOTE_LAST_SHOWN.lock() {
        if let Some(t) = *guard {
            return t.elapsed() < Duration::from_millis(150);
        }
    }
    false
}

#[cfg(target_os = "windows")]
fn apply_tool_window_style(win: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let next = (ex_style | WS_EX_TOOLWINDOW.0 as isize) & !(WS_EX_APPWINDOW.0 as isize);
            if next != ex_style {
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_tool_window_style(_win: &tauri::WebviewWindow) {}

/// True when the foreground window belongs to Dock itself: the main window, the quick note,
/// or a native dialog owned by one of them (e.g. the folder picker).
#[cfg(target_os = "windows")]
fn foreground_is_ours(app: &tauri::AppHandle) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GetForegroundWindow, GA_ROOTOWNER};
    let ours: Vec<_> = ["main", "quick-note"]
        .iter()
        .filter_map(|l| app.get_webview_window(l))
        .filter_map(|w| w.hwnd().ok())
        .collect();
    unsafe {
        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return false;
        }
        let root = GetAncestor(fg, GA_ROOTOWNER);
        ours.iter().any(|h| *h == fg || *h == root)
    }
}

#[cfg(not(target_os = "windows"))]
fn foreground_is_ours(app: &tauri::AppHandle) -> bool {
    ["main", "quick-note"]
        .iter()
        .filter_map(|l| app.get_webview_window(l))
        .any(|w| w.is_focused().unwrap_or(false))
}

/// True while the left mouse button is held: the user may be dragging something from another
/// app onto Dock (summoned with Alt+Q mid-drag), so the window must not hide under them.
#[cfg(target_os = "windows")]
fn mouse_button_held() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
    unsafe { (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0 }
}

#[cfg(not(target_os = "windows"))]
fn mouse_button_held() -> bool {
    false
}

/// The main window is a tool window (not in Alt+Tab), so when the user switches away it would
/// linger behind other apps. Hide it instead, so it only comes back via Alt+Q.
fn hide_main_after_blur(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        // Let focus settle: a native dialog or the quick note may be what took it.
        std::thread::sleep(Duration::from_millis(150));
        let Some(win) = app.get_webview_window("main") else { return };
        if !win.is_visible().unwrap_or(false) || foreground_is_ours(&app) || mouse_button_held() {
            return;
        }
        let _ = win.emit("parking://flush-save", ());
        hide_window_cleanly(&win);
    });
}

/// Backup for `hide_main_after_blur`: some ways of switching apps (three-finger touchpad swipe,
/// Task View, clicking the taskbar) don't always deliver a focus-lost event to the window. Watch
/// the foreground window instead, and once Dock has been in front and something else takes over,
/// hide the main window.
fn watch_main_foreground(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut was_in_front = false;
        let mut away_ticks = 0u8;
        loop {
            std::thread::sleep(Duration::from_millis(200));
            let Some(win) = app.get_webview_window("main") else { continue };
            if !win.is_visible().unwrap_or(false) {
                was_in_front = false;
                away_ticks = 0;
                continue;
            }
            if foreground_is_ours(&app) {
                was_in_front = true;
                away_ticks = 0;
            } else if mouse_button_held() {
                // A drag from another app may be heading for the board: wait until it is dropped
                away_ticks = 0;
            } else if was_in_front {
                // Two ticks in a row (~400 ms) so a brief flicker mid-gesture doesn't hide it.
                away_ticks += 1;
                if away_ticks >= 2 {
                    was_in_front = false;
                    away_ticks = 0;
                    let _ = win.emit("parking://flush-save", ());
                    hide_window_cleanly(&win);
                }
            }
        }
    });
}

/// wry ties WebView2's `IsPinchZoomEnabled` to `zoom_hotkeys_enabled` (default false). With pinch
/// disabled, WebView2 swallows precision-touchpad pinch gestures and the page never receives the
/// synthetic `ctrl+wheel` events the canvas uses to zoom. Re-enable pinch only (browser zoom
/// hotkeys stay off); the canvas cancels `ctrl+wheel` so the page itself is never scaled.
#[cfg(target_os = "windows")]
fn enable_touchpad_pinch_events(win: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings5;
    use windows::core::Interface;
    let _ = win.with_webview(|webview| unsafe {
        if let Ok(core) = webview.controller().CoreWebView2() {
            if let Ok(settings) = core.Settings() {
                if let Ok(settings5) = settings.cast::<ICoreWebView2Settings5>() {
                    let _ = settings5.SetIsPinchZoomEnabled(true);
                }
            }
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn enable_touchpad_pinch_events(_win: &tauri::WebviewWindow) {}

fn show_and_focus_window(app: &tauri::AppHandle, label: &str) {
    if let Some(win) = app.get_webview_window(label) {
        if label == "quick-note" {
            mark_quick_note_shown();
        }
        let _ = win.set_skip_taskbar(true);
        apply_tool_window_style(&win);
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        if label == "quick-note" {
            let _ = win.emit("parking://quick-note-focus", ());
        }
    }
}

fn hide_window_cleanly(win: &tauri::WebviewWindow) {
    let _ = win.set_skip_taskbar(true);
    apply_tool_window_style(win);
    let _ = win.hide();
}

fn toggle_window(app: &tauri::AppHandle, label: &str) {
    if let Some(win) = app.get_webview_window(label) {
        let is_visible = win.is_visible().unwrap_or(false);
        let is_focused = win.is_focused().unwrap_or(false);
        if is_visible && is_focused {
            if label == "main" {
                let _ = win.emit("parking://flush-save", ());
            }
            hide_window_cleanly(&win);
        } else {
            show_and_focus_window(app, label);
        }
    }
}

#[tauri::command]
fn hide_main_window(app: tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        hide_window_cleanly(&win);
    }
}

/// Bring the main window to the front, e.g. after something was dropped onto it from another app
/// (a drop does not activate the target window).
#[tauri::command]
fn focus_main_window(app: tauri::AppHandle) {
    show_and_focus_window(&app, "main");
}

#[tauri::command]
fn hide_quick_note(app: tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("quick-note") {
        hide_window_cleanly(&win);
    }
}

#[tauri::command]
fn open_main_from_quick_note(app: tauri::AppHandle) {
    show_and_focus_window(&app, "main");
}

#[tauri::command]
async fn quick_note_get(
    ws: tauri::State<'_, std::sync::Arc<crate::workspace::WorkspaceManager>>,
) -> Result<crate::models::QuickNoteDraft, String> {
    ws.load_quick_note().await.map_err(|e| e.message)
}

#[tauri::command]
async fn quick_note_save(
    ws: tauri::State<'_, std::sync::Arc<crate::workspace::WorkspaceManager>>,
    title: String,
    content: String,
) -> Result<crate::models::QuickNoteDraft, String> {
    ws.save_quick_note(&title, &content)
        .await
        .map_err(|e| e.message)
}

#[tauri::command]
async fn quick_note_commit(
    app: tauri::AppHandle,
    ws: tauri::State<'_, std::sync::Arc<crate::workspace::WorkspaceManager>>,
    title: String,
    content: String,
) -> Result<crate::models::CommitQuickNoteResponse, String> {
    let res = ws
        .commit_quick_note(&title, &content)
        .await
        .map_err(|e| e.message)?;
    let _ = app.emit("parking://canvas-updated", ());
    Ok(res)
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    if let Some(lock) =
        app.try_state::<std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>>()
    {
        if let Ok(mut guard) = lock.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(());
            }
        }
    }
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let alt_q = Shortcut::new(Some(Modifiers::ALT), Code::KeyQ);
    let alt_n = Shortcut::new(Some(Modifiers::ALT), Code::KeyN);

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !args.iter().any(|a| a == "--hidden") {
                show_and_focus_window(app, "main");
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() != ShortcutState::Pressed {
                        return;
                    }
                    if shortcut == &alt_q {
                        toggle_window(app, "main");
                    } else if shortcut == &alt_n {
                        toggle_window(app, "quick-note");
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            hide_main_window,
            focus_main_window,
            hide_quick_note,
            open_main_from_quick_note,
            quit_app,
            quick_note_get,
            quick_note_save,
            quick_note_commit,
        ])
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                if window.label() == "main" {
                    let _ = window.emit("parking://flush-save", ());
                }
                let _ = window.set_skip_taskbar(true);
                let _ = window.hide();
            }
            WindowEvent::Focused(true) => {
                if window.label() == "quick-note" {
                    let _ = window.emit("parking://quick-note-focus", ());
                }
            }
            WindowEvent::Focused(false) => {
                if window.label() == "main" {
                    hide_main_after_blur(window.app_handle().clone());
                }
                if window.label() == "quick-note" && !should_ignore_quick_note_blur() {
                    let _ = window.emit("parking://quick-note-blur", ());
                    let _ = window.set_skip_taskbar(true);
                    let _ = window.hide();
                }
            }
            _ => {}
        })
        .setup(move |app| {
            let args: Vec<String> = std::env::args().skip(1).collect();
            let start_hidden = args.iter().any(|a| a == "--hidden");
            let (dir, preferred_port) = crate::server::parse_cli_args(&args);

            let state = AppState::new(WorkspaceOptions::default(), None);
            let mut canvas_rx = state.canvas_events.subscribe();

            let (port, shutdown_tx) = tauri::async_runtime::block_on(async {
                state
                    .workspace
                    .init_workspace(dir.as_deref())
                    .await
                    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.message))?;

                let fallback = !cfg!(debug_assertions) || preferred_port != DEFAULT_PORT;
                let listener = bind_local_listener(preferred_port, fallback).await?;
                let actual_port = listener.local_addr()?.port();
                let router = build_router(state.clone());

                let (tx, rx) = tokio::sync::oneshot::channel::<()>();
                tauri::async_runtime::spawn(async move {
                    let _ = axum::serve(listener, router)
                        .with_graceful_shutdown(async {
                            let _ = rx.await;
                        })
                        .await;
                });

                Ok::<_, std::io::Error>((actual_port, tx))
            })?;

            let _ = app.manage(std::sync::Mutex::new(Some(shutdown_tx)));
            let _ = app.manage(state.workspace.clone());

            let app_handle_sync = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while let Ok(()) = canvas_rx.recv().await {
                    let _ = app_handle_sync.emit("parking://canvas-updated", ());
                }
            });

            if !cfg!(debug_assertions) {
                let autostart_manager = app.autolaunch();
                if matches!(autostart_manager.is_enabled(), Ok(false)) {
                    let _ = autostart_manager.enable();
                }
            }

            if let Err(err) = app.global_shortcut().register(alt_q) {
                eprintln!("Warning: could not register Alt+Q global shortcut: {err}");
            }
            if let Err(err) = app.global_shortcut().register(alt_n) {
                eprintln!("Warning: could not register Alt+N global shortcut: {err}");
            }

            let api_base = format!("http://{DEFAULT_HOST}:{port}");
            let init_script = format!("window.__PARKING_API_BASE__ = \"{api_base}\";");

            let main_win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Dock")
                .inner_size(1360.0, 860.0)
                .min_inner_size(800.0, 560.0)
                .resizable(true)
                // No native title bar: the tool-window caption only showed the title and a misaligned
                // close button. The app's TopBar is the drag region; Alt+Q hides the window.
                .decorations(false)
                .shadow(true)
                .skip_taskbar(true)
                .center()
                .visible(!start_hidden)
                .initialization_script(&init_script)
                // Let the page receive HTML5 drag & drop (files, images, links from other apps);
                // Tauri's native handler would otherwise swallow drops on Windows.
                .disable_drag_drop_handler()
                .build()?;

            apply_tool_window_style(&main_win);
            // Use the bundled Dock logo (icons/icon.ico) as the window icon for every window
            let window_icon = app.default_window_icon().cloned();
            if let Some(icon) = window_icon.clone() {
                let _ = main_win.set_icon(icon);
            }
            enable_touchpad_pinch_events(&main_win);

            watch_main_foreground(app.handle().clone());

            let quick_win = WebviewWindowBuilder::new(
                app,
                "quick-note",
                WebviewUrl::App("index.html?mode=quick-note".into()),
            )
            .title("Dock Quick Note")
            .inner_size(600.0, 360.0)
            .min_inner_size(400.0, 260.0)
            .resizable(true)
            .decorations(false)
            .shadow(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .center()
            .visible(false)
            .zoom_hotkeys_enabled(false)
            .initialization_script(&init_script)
            .build()?;

            apply_tool_window_style(&quick_win);
            if let Some(icon) = window_icon {
                let _ = quick_win.set_icon(icon);
            }

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Dock")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(lock) = app_handle
                    .try_state::<std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>>()
                {
                    if let Ok(mut guard) = lock.lock() {
                        if let Some(tx) = guard.take() {
                            let _ = tx.send(());
                        }
                    }
                }
            }
        });
}
