use std::path::PathBuf;

use parking_lib::{
    server::{bind_local_listener, build_router, parse_cli_args, AppState, DEFAULT_HOST},
    workspace::WorkspaceOptions,
};

fn resolve_dist_dir() -> PathBuf {
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let candidate = exe_dir.join("dist");
            if candidate.is_dir() {
                return candidate;
            }
            if let Some(parent) = exe_dir.parent().and_then(|p| p.parent()) {
                let repo_dist = parent.join("dist");
                if repo_dist.is_dir() {
                    return repo_dist;
                }
            }
        }
    }
    PathBuf::from("dist")
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (dir, port) = parse_cli_args(&args);

    let dist_dir = resolve_dist_dir();
    let state = AppState::new(WorkspaceOptions::default(), Some(dist_dir));
    let active = state.workspace.init_workspace(dir.as_deref()).await?;

    let listener = bind_local_listener(port, false).await?;
    let actual_port = listener.local_addr()?.port();
    println!("PARKING Rust server listening on http://{DEFAULT_HOST}:{actual_port}");
    println!("Active workspace: {}", active.folder_path);

    let router = build_router(state);
    axum::serve(listener, router).await?;
    Ok(())
}
