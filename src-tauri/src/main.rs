#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use swiftql_core::{
    detect_caps, find_bins, is_video, probe, run_job, thumbnail, Bins, Caps, JobHandle, JobSpec, ProbeInfo, Stats,
    StatsSampler, VIDEO_EXTS,
};
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
struct AppState {
    bins: Mutex<Option<Bins>>,
    caps: Mutex<Option<Caps>>,
    jobs: Mutex<HashMap<u64, JobHandle>>,
    quitting: AtomicBool,
    stats: Mutex<StatsSampler>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InitInfo {
    version: String,
    ffmpeg: bool,
    caps: Caps,
    settings: Value,
    files: Vec<String>,
    video_exts: Vec<String>,
}

fn search_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(d) = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)) {
        dirs.push(d.join("ffmpeg"));
        dirs.push(d);
    }
    if let Ok(r) = app.path().resource_dir() {
        dirs.push(r.join("ffmpeg"));
        dirs.push(r);
    }
    dirs
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

fn video_args(args: impl Iterator<Item = String>) -> Vec<String> {
    args.filter(|a| is_video(std::path::Path::new(a))).collect()
}

fn ensure_bins(app: &AppHandle, state: &AppState) -> Result<Bins, String> {
    let mut slot = state.bins.lock().map_err(|e| e.to_string())?;
    if slot.is_none() {
        *slot = find_bins(&search_dirs(app));
    }
    slot.clone().ok_or_else(|| "FFmpeg is missing. Keep the ffmpeg folder next to SwiftQL.exe.".to_string())
}

fn ensure_caps(state: &AppState, bins: &Bins) -> Caps {
    if let Some(c) = state.caps.lock().ok().and_then(|c| c.clone()) {
        return c;
    }
    let caps = detect_caps(bins);
    if let Ok(mut c) = state.caps.lock() {
        *c = Some(caps.clone());
    }
    caps
}

#[tauri::command]
async fn init(app: AppHandle) -> Result<InitInfo, String> {
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app2.state::<AppState>();
        let bins = ensure_bins(&app2, &state).ok();
        let caps = bins.as_ref().map(|b| ensure_caps(&state, b)).unwrap_or_default();
        let settings = settings_path(&app2)
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or(Value::Null);
        InitInfo {
            version: app2.package_info().version.to_string(),
            ffmpeg: bins.is_some(),
            caps,
            settings,
            files: video_args(std::env::args().skip(1)),
            video_exts: VIDEO_EXTS.iter().map(|s| s.to_string()).collect(),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: Value) -> Result<(), String> {
    let p = settings_path(&app).ok_or("No config folder")?;
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let s = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    std::fs::write(p, s).map_err(|e| e.to_string())
}

#[tauri::command]
async fn probe_file(app: AppHandle, path: String) -> Result<ProbeInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let bins = ensure_bins(&app, &state)?;
        probe(&bins, std::path::Path::new(&path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn thumb(app: AppHandle, path: String, duration: f64) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let bins = ensure_bins(&app, &state).ok()?;
        thumbnail(&bins, std::path::Path::new(&path), duration)
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
async fn pick_files(app: AppHandle) -> Vec<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose videos")
            .add_filter("Videos", VIDEO_EXTS)
            .blocking_pick_files()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned())
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Save converted videos in")
            .blocking_pick_folder()
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct JobEvent<T: Serialize> {
    id: u64,
    data: T,
}

#[tauri::command]
fn start_job(app: AppHandle, state: State<'_, AppState>, id: u64, spec: JobSpec) -> Result<(), String> {
    let bins = ensure_bins(&app, &state)?;
    let handle = JobHandle::new();
    state.jobs.lock().map_err(|e| e.to_string())?.insert(id, handle.clone());
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let caps = ensure_caps(&state, &bins);
        let result = probe(&bins, &spec.input)
            .map_err(|m| swiftql_core::JobError { message: m, log: String::new(), cancelled: false })
            .and_then(|info| {
                let mut last = Instant::now() - Duration::from_secs(1);
                run_job(&bins, &spec, &info, &caps, &handle, |p| {
                    if last.elapsed() >= Duration::from_millis(120) {
                        last = Instant::now();
                        let _ = app.emit("job-progress", JobEvent { id, data: p });
                    }
                })
            });
        if let Ok(mut jobs) = state.jobs.lock() {
            jobs.remove(&id);
        }
        match result {
            Ok(r) => {
                let _ = app.emit("job-done", JobEvent { id, data: r });
            }
            Err(e) => {
                let _ = app.emit("job-error", JobEvent { id, data: e });
            }
        }
    });
    Ok(())
}

#[tauri::command]
fn cancel_job(state: State<'_, AppState>, id: u64) {
    if let Some(h) = state.jobs.lock().ok().and_then(|j| j.get(&id).cloned()) {
        h.cancel();
    }
}

fn cancel_all(state: &AppState) {
    if let Ok(jobs) = state.jobs.lock() {
        for h in jobs.values() {
            h.cancel();
        }
    }
}

#[tauri::command]
fn quit_app(app: AppHandle, state: State<'_, AppState>) {
    state.quitting.store(true, Ordering::SeqCst);
    cancel_all(&state);
    // Give ffmpeg a moment to die so no .part files stay locked.
    std::thread::sleep(Duration::from_millis(250));
    app.exit(0);
}

fn apply_material(win: &WebviewWindow, material: &str) -> bool {
    if material == "off" {
        let _ = win.set_effects(None);
        return false;
    }
    // Native Windows Acrylic behind the glass panels (default; old liquid/mica/tabbed settings land here too).
    win.set_effects(Some(EffectsBuilder::new().effect(Effect::Acrylic).state(EffectState::Active).build()))
        .is_ok()
}

/// Returns false for "off" or when Acrylic isn't available, so the UI falls back to its own background.
#[tauri::command]
fn set_material(window: WebviewWindow, material: String) -> bool {
    apply_material(&window, &material)
}

#[tauri::command]
fn reveal(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_file(app: AppHandle, path: String) -> Result<(), String> {
    app.opener().open_path(path, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn notify(app: AppHandle, title: String, body: String) {
    let focused = app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
    if !focused {
        let _ = app.notification().builder().title(title).body(body).show();
    }
}

/// CPU, memory and GPU use of the PC, SwiftQL and its ffmpeg processes (Task Manager style numbers).
#[tauri::command]
async fn get_stats(app: AppHandle) -> Result<Stats, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let mut s = state.stats.lock().map_err(|e| e.to_string())?;
        Ok(s.sample())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opens (or brings back) the fullscreen live preview window. Async so it can't deadlock on Windows.
#[tauri::command]
async fn open_preview(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("preview") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "preview", WebviewUrl::App("preview.html".into()))
        .title("SwiftQL preview")
        .fullscreen(true)
        .background_color(tauri::window::Color(8, 8, 10, 255))
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Latest JPEG frame of a running render with live preview on (empty when there is none yet).
#[tauri::command]
fn preview_frame(state: State<'_, AppState>) -> tauri::ipc::Response {
    let frame = state
        .jobs
        .lock()
        .ok()
        .and_then(|jobs| jobs.values().find_map(JobHandle::preview_frame))
        .unwrap_or_default();
    tauri::ipc::Response::new(frame)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let files = video_args(argv.into_iter().skip(1));
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(AppState::default())
        .setup(|app| {
            if let Some(w) = app.get_webview_window("main") {
                let material = settings_path(app.handle())
                    .and_then(|p| std::fs::read_to_string(p).ok())
                    .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    .and_then(|v| v["material"].as_str().map(String::from))
                    .unwrap_or_else(|| "off".into());
                apply_material(&w, &material);
                let _ = w.show();
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                let busy = state.jobs.lock().map(|j| !j.is_empty()).unwrap_or(false);
                if busy && !state.quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            init,
            save_settings,
            probe_file,
            thumb,
            pick_files,
            pick_folder,
            start_job,
            cancel_job,
            quit_app,
            set_material,
            reveal,
            open_file,
            notify,
            get_stats,
            open_preview,
            preview_frame
        ])
        .run(tauri::generate_context!())
        .expect("error while running SwiftQL");
}
