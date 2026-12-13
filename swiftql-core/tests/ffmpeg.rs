//! Runs real ffmpeg on a generated clip. Skips when ffmpeg isn't installed.
use std::path::PathBuf;
use std::process::Command;
use swiftql_core::*;

fn setup(name: &str) -> Option<(Bins, Caps, PathBuf)> {
    let bins = find_bins(&[])?;
    let caps = detect_caps(&bins);
    let dir = std::env::temp_dir().join(format!("swiftql-it-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).ok()?;
    let src = dir.join("clip.mov");
    let ok = Command::new(&bins.ffmpeg)
        .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=60:d=2",
               "-f", "lavfi", "-i", "sine=f=440:d=2", "-shortest", "-c:v", "libx264", "-c:a", "aac"])
        .arg(&src)
        .status()
        .ok()?
        .success();
    ok.then_some((bins, caps, src))
}

fn run(name: &str, f: impl FnOnce(&mut JobSpec)) -> Option<(JobResult, ProbeInfo, u32)> {
    let (bins, caps, src) = setup(name)?;
    let info = probe(&bins, &src).expect("probe");
    let mut spec = JobSpec { input: src, encoder: EncoderPref::Cpu, ..Default::default() };
    f(&mut spec);
    let mut ticks = 0;
    let r = run_job(&bins, &spec, &info, &caps, &JobHandle::new(), |_| ticks += 1).expect("job");
    let out = probe(&bins, &r.output).expect("probe out");
    let _ = std::fs::remove_dir_all(r.output.parent().unwrap());
    Some((r, out, ticks))
}

#[test]
fn convert_tiktok_cpu() {
    let Some((r, out, _)) = run("convert", |s| { s.short_side = 1080; s.fps = 120; s.bitrate_kbps = 8000; }) else { return };
    assert_eq!(r.encoder, "libx264");
    assert_eq!((out.width, out.height), (1920, 1080));
    assert!((out.fps - 120.0).abs() < 0.5, "{}", out.fps);
    assert_eq!(out.acodec.as_deref(), Some("aac"));
    assert!(r.output.to_string_lossy().ends_with("clip_swiftql.mp4"));
}

#[test]
fn convert_two_pass() {
    let Some((_, out, _)) = run("twopass", |s| { s.short_side = 360; s.fps = 30; s.two_pass = true; s.bitrate_kbps = 1000; }) else { return };
    assert_eq!((out.width, out.height), (640, 360));
}

#[test]
fn quick_remux() {
    let Some((r, out, _)) = run("quick", |s| s.kind = JobKind::Quick) else { return };
    assert_eq!(r.encoder, "copy");
    assert_eq!(out.vcodec, "h264");
    assert!(r.output.to_string_lossy().ends_with("clip_upload.mp4") || r.output.to_string_lossy().contains("swiftql"));
}

#[test]
fn motion_blur() {
    let Some((r, out, _)) = run("blur", |s| {
        s.kind = JobKind::Blur; s.short_side = 0; s.blur_fps = 30; s.blur_amount = 1.0; s.suffix = "blur".into();
    }) else { return };
    assert!((out.fps - 30.0).abs() < 0.5, "{}", out.fps);
    assert_eq!((out.width, out.height), (1280, 720));
    assert!(r.output.to_string_lossy().ends_with("clip_blur.mp4"));
}

#[test]
fn cancel_stops() {
    let Some((bins, caps, src)) = setup("cancel") else { return };
    let info = probe(&bins, &src).unwrap();
    let spec = JobSpec { input: src.clone(), encoder: EncoderPref::Cpu, kind: JobKind::Blur, interpolate_fps: 240, ..Default::default() };
    let h = JobHandle::new();
    let h2 = h.clone();
    std::thread::spawn(move || { std::thread::sleep(std::time::Duration::from_millis(300)); h2.cancel(); });
    let e = run_job(&bins, &spec, &info, &caps, &h, |_| {}).unwrap_err();
    assert!(e.cancelled);
    let left: Vec<_> = std::fs::read_dir(src.parent().unwrap()).unwrap().flatten().map(|e| e.file_name()).collect();
    assert_eq!(left.len(), 1, "{left:?}");
    let _ = std::fs::remove_dir_all(src.parent().unwrap());
}

#[test]
fn live_preview_frames() {
    let Some((bins, caps, src)) = setup("preview") else { return };
    let info = probe(&bins, &src).unwrap();
    let spec = JobSpec { input: src.clone(), encoder: EncoderPref::Cpu, short_side: 720, fps: 60,
        bitrate_kbps: 4000, preview: true, ..Default::default() };
    let h = JobHandle::new();
    let mut got = false;
    let r = run_job(&bins, &spec, &info, &caps, &h, |_| { got |= h.preview_frame().is_some(); }).expect("job");
    assert!(r.notes.iter().all(|n| !n.contains("preview")), "{:?}", r.notes);
    assert!(got, "no preview frame seen while rendering");
    assert!(h.preview_frame().is_none());
    let out = probe(&bins, &r.output).unwrap();
    assert_eq!((out.width, out.height), (1280, 720));
    let _ = std::fs::remove_dir_all(src.parent().unwrap());
}
