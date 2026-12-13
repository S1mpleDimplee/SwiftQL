use crate::args::{blur_timescale, build_args, JobKind, JobSpec, Plan};
use crate::bins::{command, Bins, Caps};
use crate::probe::ProbeInfo;
use serde::Serialize;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

const LOG_TAIL: usize = 6000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// 0..100 over all passes.
    pub pct: f64,
    pub eta_sec: Option<f64>,
    /// ffmpeg speed, 1.0 = real time.
    pub speed: Option<f64>,
    pub pass: u32,
    pub passes: u32,
    pub encoder: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobResult {
    pub output: PathBuf,
    pub size: u64,
    pub encoder: String,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobError {
    pub message: String,
    pub log: String,
    pub cancelled: bool,
}

impl JobError {
    fn new(message: impl Into<String>) -> Self {
        Self { message: message.into(), log: String::new(), cancelled: false }
    }
}

/// Shared between the worker thread and whoever wants to cancel.
#[derive(Clone, Default)]
pub struct JobHandle {
    cancelled: Arc<AtomicBool>,
    child: Arc<Mutex<Option<Child>>>,
    preview: Arc<Mutex<Option<PathBuf>>>,
}

impl JobHandle {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Ok(mut c) = self.child.lock() {
            if let Some(child) = c.as_mut() {
                let _ = child.kill();
            }
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn set_preview(&self, path: Option<PathBuf>) {
        *self.preview.lock().unwrap_or_else(|e| e.into_inner()) = path;
    }

    /// The newest live preview JPEG, if this job writes one and a whole picture is on disk.
    pub fn preview_frame(&self) -> Option<Vec<u8>> {
        let path = self.preview.lock().ok()?.clone()?;
        let data = std::fs::read(path).ok()?;
        (data.len() > 4 && data.starts_with(&[0xFF, 0xD8]) && data.ends_with(&[0xFF, 0xD9])).then_some(data)
    }
}

/// `dir/stem_suffix.mp4`, or `_2`, `_3` ... if that exists.
pub fn unique_output(dir: &Path, stem: &str, suffix: &str) -> PathBuf {
    let base = if suffix.is_empty() { stem.to_string() } else { format!("{stem}_{suffix}") };
    let taken = |p: &Path| p.exists() || p.with_extension("part.mp4").exists();
    let first = dir.join(format!("{base}.mp4"));
    if !taken(&first) {
        return first;
    }
    (2..)
        .map(|i| dir.join(format!("{base}_{i}.mp4")))
        .find(|p| !taken(p))
        .expect("endless range")
}

fn default_suffix(kind: JobKind) -> &'static str {
    match kind {
        JobKind::Blur => "blur",
        JobKind::Quick => "upload",
        JobKind::Convert => "swiftql",
    }
}

fn temp_dir() -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!("swiftql-{}-{nanos}", std::process::id()))
}

fn preview_broke(log: &str) -> bool {
    ["preview.jpg", "mjpeg", "image2", "complex filter", "[pv]", "atomic_writing"].iter().any(|k| log.contains(k))
}

fn last_line(log: &str) -> String {
    log.lines()
        .rev()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with("frame=") && !l.starts_with("Conversion failed"))
        .unwrap_or("")
        .to_string()
}

struct PassCtx<'a> {
    pass: u32,
    passes: u32,
    duration: f64,
    started: Instant,
    encoder: &'a str,
}

fn run_pass(
    bins: &Bins,
    args: &[String],
    handle: &JobHandle,
    ctx: &PassCtx,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<(), JobError> {
    let mut child = command(&bins.ffmpeg)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| JobError::new(format!("Could not start ffmpeg: {e}")))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    {
        let mut slot = handle.child.lock().unwrap_or_else(|e| e.into_inner());
        *slot = Some(child);
        if handle.is_cancelled() {
            if let Some(c) = slot.as_mut() {
                let _ = c.kill();
            }
        }
    }

    let tail = std::thread::spawn(move || {
        let mut buf = String::new();
        if let Some(mut err) = stderr {
            let mut chunk = [0u8; 4096];
            while let Ok(n) = err.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                buf.push_str(&String::from_utf8_lossy(&chunk[..n]));
                if buf.len() > LOG_TAIL * 2 {
                    let mut cut = buf.len() - LOG_TAIL;
                    while !buf.is_char_boundary(cut) {
                        cut += 1;
                    }
                    buf.drain(..cut);
                }
            }
        }
        buf
    });

    let mut speed = None;
    if let Some(out) = stdout {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            let (k, v) = match line.split_once('=') {
                Some(kv) => kv,
                None => continue,
            };
            match k {
                "speed" => speed = v.trim().trim_end_matches('x').parse::<f64>().ok(),
                "out_time_us" | "out_time_ms" => {
                    // Both are microseconds (out_time_ms is misnamed in ffmpeg).
                    let Ok(us) = v.trim().parse::<f64>() else { continue };
                    if ctx.duration <= 0.0 {
                        continue;
                    }
                    let p = (us / 1e6 / ctx.duration).clamp(0.0, 1.0);
                    let overall = ((ctx.pass - 1) as f64 + p) / ctx.passes as f64;
                    let elapsed = ctx.started.elapsed().as_secs_f64();
                    let eta = (overall > 0.02).then(|| elapsed / overall * (1.0 - overall));
                    on_progress(Progress {
                        pct: overall * 100.0,
                        eta_sec: eta,
                        speed,
                        pass: ctx.pass,
                        passes: ctx.passes,
                        encoder: ctx.encoder.to_string(),
                    });
                }
                _ => {}
            }
        }
    }

    let child = handle.child.lock().unwrap_or_else(|e| e.into_inner()).take();
    let status = child.map(|mut c| c.wait());
    let mut log = tail.join().unwrap_or_default();
    if log.len() > LOG_TAIL {
        let mut cut = log.len() - LOG_TAIL;
        while !log.is_char_boundary(cut) {
            cut += 1;
        }
        log.drain(..cut);
    }
    if handle.is_cancelled() {
        return Err(JobError { message: "Cancelled".into(), log, cancelled: true });
    }
    match status {
        Some(Ok(s)) if s.success() => Ok(()),
        Some(Ok(s)) => {
            let hint = last_line(&log);
            let message = if hint.is_empty() {
                format!("ffmpeg stopped with an error (code {}).", s.code().unwrap_or(-1))
            } else {
                format!("ffmpeg stopped with an error: {hint}")
            };
            Err(JobError { message, log, cancelled: false })
        }
        Some(Err(e)) => Err(JobError { message: format!("ffmpeg failed: {e}"), log, cancelled: false }),
        None => Err(JobError { message: "ffmpeg vanished.".into(), log, cancelled: false }),
    }
}

fn attempt(
    bins: &Bins,
    spec: &JobSpec,
    info: &ProbeInfo,
    caps: &Caps,
    encoder: &str,
    part: &Path,
    handle: &JobHandle,
    on_progress: &mut dyn FnMut(Progress),
) -> Result<(), JobError> {
    let tmp = temp_dir();
    let _ = std::fs::create_dir_all(&tmp);
    let passlog = tmp.join("pass");
    handle.set_preview(spec.preview.then(|| tmp.join("preview.jpg")));
    let result = (|| {
        let passes = build_args(spec, info, caps, encoder, part, &passlog).map_err(JobError::new)?;
        let n = passes.len() as u32;
        let started = Instant::now();
        for (i, args) in passes.iter().enumerate() {
            let ctx = PassCtx { pass: i as u32 + 1, passes: n, duration: info.duration / blur_timescale(spec), started, encoder };
            run_pass(bins, args, handle, &ctx, on_progress)?;
        }
        Ok(())
    })();
    handle.set_preview(None);
    let _ = std::fs::remove_dir_all(&tmp);
    result
}

/// Runs one file start to finish. Blocks; call it from a worker thread.
pub fn run_job(
    bins: &Bins,
    spec: &JobSpec,
    info: &ProbeInfo,
    caps: &Caps,
    handle: &JobHandle,
    mut on_progress: impl FnMut(Progress),
) -> Result<JobResult, JobError> {
    let dir = match &spec.out_dir {
        Some(d) if !d.as_os_str().is_empty() => d.clone(),
        _ => spec.input.parent().map(Path::to_path_buf).unwrap_or_default(),
    };
    if !dir.as_os_str().is_empty() && !dir.is_dir() {
        std::fs::create_dir_all(&dir).map_err(|e| JobError::new(format!("Can't create the output folder: {e}")))?;
    }
    let stem = spec.input.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "video".into());
    let suffix = if spec.suffix.trim().is_empty() { default_suffix(spec.kind) } else { spec.suffix.trim() };
    let output = unique_output(&dir, &stem, suffix);
    let part = output.with_extension("part.mp4");

    let plan = Plan::choose(spec, caps);
    let mut notes = plan.notes.clone();
    let mut encoder = plan.encoder.clone();

    let mut spec = std::borrow::Cow::Borrowed(spec);
    let mut res = attempt(bins, &spec, info, caps, &encoder, &part, handle, &mut on_progress);
    if let Err(e) = &res {
        // The preview is a nice-to-have: if its extra output broke ffmpeg, render once more without it.
        if !e.cancelled && spec.preview && preview_broke(&e.log) {
            let _ = std::fs::remove_file(&part);
            notes.push("Live preview didn't work for this clip, rendered without it.".into());
            spec.to_mut().preview = false;
            res = attempt(bins, &spec, info, caps, &encoder, &part, handle, &mut on_progress);
        }
    }
    if let Err(e) = &res {
        if !e.cancelled && encoder.ends_with("_nvenc") && caps.libx264 {
            let _ = std::fs::remove_file(&part);
            notes.push("GPU encoder failed, used CPU instead.".into());
            encoder = "libx264".into();
            res = attempt(bins, &spec, info, caps, &encoder, &part, handle, &mut on_progress);
        }
    }
    if let Err(e) = res {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }

    let size = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if size < 1024 {
        let _ = std::fs::remove_file(&part);
        return Err(JobError::new("The output came out empty. Try Re-encode or the CPU encoder."));
    }
    std::fs::rename(&part, &output).map_err(|e| JobError::new(format!("Could not save the file: {e}")))?;
    Ok(JobResult { output, size, encoder, notes })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unique_names() {
        let d = temp_dir();
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(unique_output(&d, "clip", "tiktok"), d.join("clip_tiktok.mp4"));
        std::fs::write(d.join("clip_tiktok.mp4"), b"x").unwrap();
        assert_eq!(unique_output(&d, "clip", "tiktok"), d.join("clip_tiktok_2.mp4"));
        std::fs::write(d.join("clip_tiktok_2.part.mp4"), b"x").unwrap();
        assert_eq!(unique_output(&d, "clip", "tiktok"), d.join("clip_tiktok_3.mp4"));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn last_line_skips_noise() {
        assert_eq!(last_line("a\nUnknown encoder 'x'\nConversion failed!\n"), "Unknown encoder 'x'");
    }
}
