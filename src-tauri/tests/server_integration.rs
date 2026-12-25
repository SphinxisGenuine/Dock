use std::{io::Cursor, path::PathBuf};

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use http_body_util::BodyExt;
use image::{ImageFormat, Rgba, RgbaImage};
use parking_lib::{
    link_preview::{is_private_or_reserved_ip, parse_link_url},
    models::{
        create_empty_canvas, AssetMeta, CanvasResponse, CommitQuickNoteResponse, LinkPlatform,
        QuickNoteDraft, RecentFoldersResponse,
    },
    server::{build_router, AppState},
    workspace::WorkspaceOptions,
};
use serde_json::json;
use tempfile::TempDir;
use tower::ServiceExt;

fn sample_png_bytes(w: u32, h: u32) -> Vec<u8> {
    let mut img = RgbaImage::new(w, h);
    for px in img.pixels_mut() {
        *px = Rgba([64, 128, 220, 255]);
    }
    let mut out = Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut out, ImageFormat::Png)
        .expect("encode png");
    out.into_inner()
}

fn multipart_file_body(boundary: &str, field_name: &str, filename: &str, content_type: &str, data: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    body.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
    body.extend_from_slice(
        format!(
            "Content-Disposition: form-data; name=\"{field_name}\"; filename=\"{filename}\"\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(format!("Content-Type: {content_type}\r\n\r\n").as_bytes());
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

async fn setup_app(dir_name: &str) -> (TempDir, PathBuf, axum::Router) {
    let tmp = TempDir::new().expect("tempdir");
    let config_path = tmp.path().join("config.json");
    let board_dir = tmp.path().join(dir_name);
    let state = AppState::new(
        WorkspaceOptions {
            config_path: Some(config_path),
            default_dir: Some(board_dir.clone()),
        },
        None,
    );
    state
        .workspace
        .init_workspace(None)
        .await
        .expect("init workspace");
    let router = build_router(state);
    (tmp, board_dir, router)
}

#[tokio::test]
async fn workspace_canvas_and_recent_folders_http() {
    let (tmp, board_a, router) = setup_app("BoardA").await;
    let board_b = tmp.path().join("BoardB");

    let canvas_file = board_a.join("canvas.json");
    assert!(canvas_file.is_file());
    assert!(board_a.join("assets").is_dir());
    assert!(board_a.join("assets").join(".cache").is_dir());

    // GET /api/canvas
    let res = router
        .clone()
        .oneshot(Request::builder().uri("/api/canvas").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(res.headers().get("x-content-type-options").unwrap(), "nosniff");
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let parsed: CanvasResponse = serde_json::from_slice(&body).unwrap();
    assert_eq!(parsed.label, "BoardA");

    // PUT /api/canvas
    let updated = create_empty_canvas("Updated via Rust");
    let put_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/canvas")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&updated).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(put_res.status(), StatusCode::OK);

    // Reject javascript: link URLs
    let mut bad_doc = create_empty_canvas("Bad link");
    bad_doc.elements.insert(
        "bad".to_string(),
        json!({
            "id": "bad",
            "type": "link",
            "x": 0, "y": 0, "width": 200, "height": 100, "opacity": 1,
            "url": "javascript:alert(1)",
            "platform": "generic",
            "metaStatus": "fallback",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        }),
    );
    bad_doc.z_order.push("bad".to_string());
    let bad_link_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/canvas")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&bad_doc).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_link_res.status(), StatusCode::BAD_REQUEST);

    // POST /api/folders/open
    let open_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/folders/open")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({ "path": board_b.to_string_lossy() })).unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(open_res.status(), StatusCode::OK);
    let opened: CanvasResponse = serde_json::from_slice(
        &open_res.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();
    assert_eq!(opened.label, "BoardB");

    // GET /api/folders/recent
    let recent_res = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/folders/recent")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(recent_res.status(), StatusCode::OK);
    let recent: RecentFoldersResponse = serde_json::from_slice(
        &recent_res.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();
    assert_eq!(recent.recent_folders.len(), 2);
}

#[tokio::test]
async fn blocks_evil_host_origin_csrf_and_wrong_content_type() {
    let (tmp, _, router) = setup_app("SecurityBoard").await;
    let hijack = tmp.path().join("Hijack").to_string_lossy().to_string();

    let evil_host = router
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/canvas")
                .header(header::HOST, "evil.example.com:4310")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(evil_host.status(), StatusCode::FORBIDDEN);

    let evil_origin = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/folders/open")
                .header(header::ORIGIN, "https://evil.example.com")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&json!({ "path": hijack })).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(evil_origin.status(), StatusCode::FORBIDDEN);

    let cross_site = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/assets")
                .header("sec-fetch-site", "cross-site")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cross_site.status(), StatusCode::FORBIDDEN);

    // Tauri WebView origin should be allowed even if sec-fetch-site is cross-site
    let tauri_origin = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/folders/open")
                .header(header::ORIGIN, "http://tauri.localhost")
                .header("sec-fetch-site", "cross-site")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&json!({ "path": hijack })).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(tauri_origin.status(), StatusCode::OK);

    let text_plain = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/folders/open")
                .header(header::CONTENT_TYPE, "text/plain")
                .body(Body::from(serde_json::to_vec(&json!({ "path": hijack })).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(text_plain.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
}

#[tokio::test]
async fn asset_upload_thumbnails_range_svg_and_delete() {
    let (_tmp, board_dir, router) = setup_app("AssetsBoard").await;

    // 1. Upload PNG and verify thumbnails + cache regeneration
    let png = sample_png_bytes(1200, 800);
    let boundary = "----ParkingBoundary123";
    let body = multipart_file_body(boundary, "file", "shot.png", "image/png", &png);
    let up_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/assets")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(body))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(up_res.status(), StatusCode::CREATED);
    let meta: AssetMeta =
        serde_json::from_slice(&up_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    assert_eq!(meta.width, Some(1200));
    assert_eq!(meta.height, Some(800));

    let cache_dir = board_dir.join("assets").join(".cache");
    assert!(cache_dir.join(format!("{}-sm.webp", meta.id)).is_file());
    assert!(cache_dir.join(format!("{}-md.webp", meta.id)).is_file());

    std::fs::remove_dir_all(&cache_dir).unwrap();
    let thumb_res = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/assets/{}/thumb?size=sm", meta.id))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(thumb_res.status(), StatusCode::OK);
    assert_eq!(thumb_res.headers().get(header::CONTENT_TYPE).unwrap(), "image/webp");
    assert!(cache_dir.join(format!("{}-sm.webp", meta.id)).is_file());

    // 2. HTTP Range streaming
    let payload = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let pdf_body = multipart_file_body(boundary, "file", "book.pdf", "application/pdf", payload);
    let pdf_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/assets")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(pdf_body))
                .unwrap(),
        )
        .await
        .unwrap();
    let pdf_meta: AssetMeta =
        serde_json::from_slice(&pdf_res.into_body().collect().await.unwrap().to_bytes()).unwrap();

    let range_res = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/assets/{}", pdf_meta.id))
                .header(header::RANGE, "bytes=10-15")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(range_res.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        range_res.headers().get(header::CONTENT_RANGE).unwrap(),
        "bytes 10-15/36"
    );
    let range_bytes = range_res.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&range_bytes[..], b"ABCDEF");

    let bad_range = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/assets/{}", pdf_meta.id))
                .header(header::RANGE, "bytes=999-1000")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_range.status(), StatusCode::RANGE_NOT_SATISFIABLE);

    // 3. SVG sandboxing + attachment disposition
    let svg = b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";
    let svg_body = multipart_file_body(boundary, "file", "xss.svg", "image/svg+xml", svg);
    let svg_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/assets")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(svg_body))
                .unwrap(),
        )
        .await
        .unwrap();
    let svg_meta: AssetMeta =
        serde_json::from_slice(&svg_res.into_body().collect().await.unwrap().to_bytes()).unwrap();
    let svg_get = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/assets/{}", svg_meta.id))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(svg_get.status(), StatusCode::OK);
    assert!(svg_get
        .headers()
        .get(header::CONTENT_SECURITY_POLICY)
        .unwrap()
        .to_str()
        .unwrap()
        .contains("sandbox"));
    assert!(svg_get
        .headers()
        .get(header::CONTENT_DISPOSITION)
        .unwrap()
        .to_str()
        .unwrap()
        .contains("attachment"));

    // 4. Cover upload & markdown in-place update
    let cover_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/assets/{}/cover", pdf_meta.id))
                .header(header::CONTENT_TYPE, "image/png")
                .body(Body::from(sample_png_bytes(400, 560)))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(cover_res.status(), StatusCode::CREATED);

    let get_cover = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/assets/{}/thumb?size=cover", pdf_meta.id))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(get_cover.status(), StatusCode::OK);
    assert_eq!(get_cover.headers().get(header::CONTENT_TYPE).unwrap(), "image/webp");

    let md_body = multipart_file_body(
        boundary,
        "file",
        "README.md",
        "text/markdown",
        b"# Hello\n\nDraft",
    );
    let md_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/assets")
                .header(
                    header::CONTENT_TYPE,
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(Body::from(md_body))
                .unwrap(),
        )
        .await
        .unwrap();
    let md_meta: AssetMeta =
        serde_json::from_slice(&md_res.into_body().collect().await.unwrap().to_bytes()).unwrap();

    let md_put = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri(format!("/api/assets/{}", md_meta.id))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({ "content": "# Updated\n\nSaved!" })).unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(md_put.status(), StatusCode::OK);

    let md_get = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/assets/{}", md_meta.id))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(md_get.status(), StatusCode::OK);
    assert_eq!(md_get.headers().get(header::CACHE_CONTROL).unwrap(), "no-cache");
    let md_bytes = md_get.into_body().collect().await.unwrap().to_bytes();
    assert_eq!(&md_bytes[..], b"# Updated\n\nSaved!");

    // 5. Delete asset + derivatives
    let del_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("DELETE")
                .uri(format!("/api/assets/{}", meta.id))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(del_res.status(), StatusCode::OK);

    let after_del = router
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/api/assets/{}", meta.id))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(after_del.status(), StatusCode::NOT_FOUND);
}

#[test]
fn link_url_parsing_and_ssrf_checks() {
    let yt = parse_link_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ").unwrap();
    assert_eq!(yt.platform, LinkPlatform::Youtube);
    assert_eq!(yt.platform_meta.unwrap().video_id.as_deref(), Some("dQw4w9WgXcQ"));

    let rd = parse_link_url("https://www.reddit.com/r/rust/comments/abc123/post/").unwrap();
    assert_eq!(rd.platform, LinkPlatform::Reddit);
    assert_eq!(rd.subtitle.as_deref(), Some("r/rust"));

    let x = parse_link_url("https://x.com/openai/status/1234567890").unwrap();
    assert_eq!(x.platform, LinkPlatform::X);
    assert_eq!(x.subtitle.as_deref(), Some("@openai"));

    let gh = parse_link_url("https://github.com/vitejs/vite/pull/1234").unwrap();
    assert_eq!(gh.platform, LinkPlatform::Github);
    assert_eq!(gh.subtitle.as_deref(), Some("vitejs/vite #1234"));

    assert!(is_private_or_reserved_ip("127.0.0.1"));
    assert!(is_private_or_reserved_ip("10.0.0.5"));
    assert!(is_private_or_reserved_ip("172.16.4.1"));
    assert!(is_private_or_reserved_ip("192.168.1.2"));
    assert!(is_private_or_reserved_ip("169.254.169.254"));
    assert!(is_private_or_reserved_ip("::1"));
    assert!(is_private_or_reserved_ip("::ffff:127.0.0.1"));
    assert!(is_private_or_reserved_ip("::ffff:7f00:1"));
    assert!(is_private_or_reserved_ip("64:ff9b::127.0.0.1"));
    assert!(is_private_or_reserved_ip("2002:7f00:0001::"));
    assert!(!is_private_or_reserved_ip("93.184.216.34"));
    assert!(!is_private_or_reserved_ip("2606:2800:220:1:248:1893:25c8:1946"));
}

#[tokio::test]
async fn quick_note_draft_persists_across_reloads() {
    let tmp = TempDir::new().expect("tempdir");
    let config_path = tmp.path().join("config.json");
    let board_dir = tmp.path().join("QuickNoteBoard");

    let state1 = AppState::new(
        WorkspaceOptions {
            config_path: Some(config_path.clone()),
            default_dir: Some(board_dir.clone()),
        },
        None,
    );
    state1.workspace.init_workspace(None).await.unwrap();
    let router1 = build_router(state1);

    // Initial GET returns empty draft
    let initial_res = router1
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/quick-note")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(initial_res.status(), StatusCode::OK);
    let initial_draft: QuickNoteDraft = serde_json::from_slice(
        &initial_res.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();
    assert_eq!(initial_draft.title, "");
    assert_eq!(initial_draft.content, "");

    // PUT requires application/json
    let wrong_ct = router1
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/quick-note")
                .header(header::CONTENT_TYPE, "text/plain")
                .body(Body::from(
                    serde_json::to_vec(&json!({ "title": "Idea", "content": "Details" })).unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(wrong_ct.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

    // PUT saves draft in quick-note.json next to config.json
    let put_res = router1
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/quick-note")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "title": "Sprint Notes",
                        "content": "- Item 1\n- Item 2"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(put_res.status(), StatusCode::OK);
    assert!(tmp.path().join("quick-note.json").is_file());

    // Reload with a fresh AppState using the same config_path
    let state2 = AppState::new(
        WorkspaceOptions {
            config_path: Some(config_path),
            default_dir: Some(board_dir),
        },
        None,
    );
    state2.workspace.init_workspace(None).await.unwrap();
    let router2 = build_router(state2);

    let reloaded_res = router2
        .oneshot(
            Request::builder()
                .uri("/api/quick-note")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(reloaded_res.status(), StatusCode::OK);
    let reloaded: QuickNoteDraft = serde_json::from_slice(
        &reloaded_res.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();
    assert_eq!(reloaded.title, "Sprint Notes");
    assert_eq!(reloaded.content, "- Item 1\n- Item 2");
}

#[tokio::test]
async fn quick_note_commit_validation_formatting_and_non_overlapping_placement() {
    let tmp = TempDir::new().expect("tempdir");
    let config_path = tmp.path().join("config.json");
    let board_dir = tmp.path().join("CommitBoard");

    let state = AppState::new(
        WorkspaceOptions {
            config_path: Some(config_path),
            default_dir: Some(board_dir),
        },
        None,
    );
    state.workspace.init_workspace(None).await.unwrap();
    let mut rx = state.canvas_events.subscribe();
    let router = build_router(state);

    // Empty / "Untitled"-only payloads rejected with 400
    for payload in [
        json!({ "title": "", "content": "   " }),
        json!({ "title": "Untitled", "content": "" }),
        json!({ "title": "  untitled  ", "content": "\n " }),
    ] {
        let res = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/quick-note/commit")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(serde_json::to_vec(&payload).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    }

    // Seed canvas with an existing element at (0, 0)
    let mut seeded = create_empty_canvas("Populated");
    seeded.elements.insert(
        "existing-1".to_string(),
        json!({
            "id": "existing-1",
            "type": "shape",
            "shapeKind": "rectangle",
            "x": 0.0,
            "y": 0.0,
            "width": 280.0,
            "height": 180.0,
            "opacity": 1.0,
            "strokeColor": "#ffffff",
            "fillColor": "transparent",
            "strokeWidth": 2.0,
            "sketchy": false,
            "seed": 1,
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        }),
    );
    seeded.z_order.push("existing-1".to_string());
    let put_canvas = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/canvas")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&seeded).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(put_canvas.status(), StatusCode::OK);

    // Save draft first so we verify commit clears it
    router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/quick-note")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({ "title": "Temp", "content": "Draft" })).unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();

    // Commit 1: Title + content -> "# Title\n\nBody"
    let commit1 = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/quick-note/commit")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "title": "Architecture",
                        "content": "Keep state local."
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(commit1.status(), StatusCode::CREATED);
    let c1: CommitQuickNoteResponse = serde_json::from_slice(
        &commit1.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();
    assert!(c1.ok);
    assert!(c1.element_id.starts_with("note-"));
    assert!(rx.try_recv().is_ok());

    // Draft should now be reset
    let after_commit_draft: QuickNoteDraft = serde_json::from_slice(
        &router
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/quick-note")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    assert_eq!(after_commit_draft.title, "");
    assert_eq!(after_commit_draft.content, "");

    // Commit 2: Untitled + content -> body only (no "# Untitled")
    let commit2 = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/quick-note/commit")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "title": "Untitled",
                        "content": "  Loose thought without heading  "
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(commit2.status(), StatusCode::CREATED);
    let c2: CommitQuickNoteResponse = serde_json::from_slice(
        &commit2.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();

    // Commit 3 & 4: title-only + multi-line note
    let commit3 = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/quick-note/commit")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({ "title": "Solo Heading", "content": "" }))
                        .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(commit3.status(), StatusCode::CREATED);
    let c3: CommitQuickNoteResponse = serde_json::from_slice(
        &commit3.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();

    let commit4 = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/quick-note/commit")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::to_vec(&json!({
                        "title": "Checklist",
                        "content": "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8"
                    }))
                    .unwrap(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(commit4.status(), StatusCode::CREATED);
    let c4: CommitQuickNoteResponse = serde_json::from_slice(
        &commit4.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();

    // Inspect resulting canvas document
    let canvas_res = router
        .oneshot(
            Request::builder()
                .uri("/api/canvas")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(canvas_res.status(), StatusCode::OK);
    let canvas: CanvasResponse = serde_json::from_slice(
        &canvas_res.into_body().collect().await.unwrap().to_bytes(),
    )
    .unwrap();

    let doc = &canvas.document;
    assert_eq!(doc.elements.len(), 5);
    assert_eq!(
        doc.z_order,
        vec![
            "existing-1".to_string(),
            c1.element_id.clone(),
            c2.element_id.clone(),
            c3.element_id.clone(),
            c4.element_id.clone(),
        ]
    );

    assert_eq!(
        doc.elements[&c1.element_id]["content"].as_str(),
        Some("# Architecture\n\nKeep state local.")
    );
    assert_eq!(
        doc.elements[&c2.element_id]["content"].as_str(),
        Some("Loose thought without heading")
    );
    assert_eq!(
        doc.elements[&c3.element_id]["content"].as_str(),
        Some("# Solo Heading")
    );
    let c4_height = doc.elements[&c4.element_id]["height"].as_f64().unwrap();
    assert!((160.0..=380.0).contains(&c4_height));
    assert!(c4_height > 160.0);

    // Assert every pair of elements is non-overlapping with >= 24px clearance
    let rects: Vec<(String, f64, f64, f64, f64)> = doc
        .elements
        .iter()
        .map(|(id, el)| {
            (
                id.clone(),
                el["x"].as_f64().unwrap(),
                el["y"].as_f64().unwrap(),
                el["width"].as_f64().unwrap(),
                el["height"].as_f64().unwrap(),
            )
        })
        .collect();

    for i in 0..rects.len() {
        for j in (i + 1)..rects.len() {
            let (ref id_a, ax, ay, aw, ah) = rects[i];
            let (ref id_b, bx, by, bw, bh) = rects[j];
            let overlaps = ax < bx + bw + 24.0
                && ax + aw + 24.0 > bx
                && ay < by + bh + 24.0
                && ay + ah + 24.0 > by;
            assert!(
                !overlaps,
                "Expected non-overlapping clearance between {id_a} and {id_b}, got {:?} vs {:?}",
                rects[i], rects[j]
            );
        }
    }
}

#[tokio::test]
async fn pdf_highlights_round_trip_and_legacy_docs_load() {
    let (_tmp, board, router) = setup_app("Highlights").await;

    // A canvas saved with highlights keeps them across a save + reload
    let mut doc = create_empty_canvas("With highlights");
    doc.pdf_highlights.insert(
        "asset-1".to_string(),
        json!([{
            "id": "h1",
            "assetId": "asset-1",
            "page": 3,
            "rects": [{ "page": 3, "x": 0.1, "y": 0.2, "w": 0.5, "h": 0.03 }],
            "text": "A quoted passage",
            "color": "yellow",
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        }]),
    );
    let put_res = router
        .clone()
        .oneshot(
            Request::builder()
                .method("PUT")
                .uri("/api/canvas")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_vec(&doc).unwrap()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(put_res.status(), StatusCode::OK);

    let res = router
        .clone()
        .oneshot(Request::builder().uri("/api/canvas").body(Body::empty()).unwrap())
        .await
        .unwrap();
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let parsed: CanvasResponse = serde_json::from_slice(&body).unwrap();
    let saved = parsed.document.pdf_highlights.get("asset-1").unwrap();
    assert_eq!(saved[0]["text"], "A quoted passage");

    // An older canvas.json without the field still loads (defaults to empty)
    let mut legacy = serde_json::to_value(create_empty_canvas("Legacy")).unwrap();
    legacy.as_object_mut().unwrap().remove("pdfHighlights");
    std::fs::write(board.join("canvas.json"), serde_json::to_vec(&legacy).unwrap()).unwrap();
    let res = router
        .clone()
        .oneshot(Request::builder().uri("/api/canvas").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = res.into_body().collect().await.unwrap().to_bytes();
    let parsed: CanvasResponse = serde_json::from_slice(&body).unwrap();
    assert!(parsed.document.pdf_highlights.is_empty());
}
