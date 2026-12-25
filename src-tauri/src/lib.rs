pub mod assets;
pub mod error;
pub mod link_preview;
pub mod models;
pub mod server;
pub mod workspace;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

use crate::{
    server::{bind_local_listener, build_router, AppState, DEFAULT_HOST, DEFAULT_PORT},
    workspace::WorkspaceOptions,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let args: Vec<String> = std::env::args().skip(1).collect();
            let (dir, preferred_port) = crate::server::parse_cli_args(&args);

            let state = AppState::new(WorkspaceOptions::default(), None);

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

            let api_base = format!("http://{DEFAULT_HOST}:{port}");
            let init_script = format!("window.__PARKING_API_BASE__ = \"{api_base}\";");

            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("PARKING — Local Canvas")
                .inner_size(1360.0, 860.0)
                .min_inner_size(800.0, 560.0)
                .resizable(true)
                .center()
                .initialization_script(&init_script)
                .build()?;

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building PARKING")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(lock) = app_handle.try_state::<std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>>() {
                    if let Ok(mut guard) = lock.lock() {
                        if let Some(tx) = guard.take() {
                            let _ = tx.send(());
                        }
                    }
                }
            }
        });
}
