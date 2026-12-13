use crate::bins::Caps;
use crate::probe::ProbeInfo;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// iPhone (HLG / PQ) HDR to normal SDR colours, so the video doesn't look grey and washed out.
pub const HDR_TO_SDR: &str =
    "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv";
const SHARPEN: &str = "unsharp=5:5:0.45:5:5:0.0";
/// tmix keeps this many frames in memory, so keep it sane.
const MAX_BLEND: u32 = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum JobKind {
    /// Re-encode with resolution / fps / bitrate.
    #[default]
    Convert,
    /// Copy the streams into a clean, upload-ready MP4 (no quality loss, seconds).
    Quick,
    /// Smoothie-style motion blur: optional interpolation, then frame blending.
    Blur,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum EncoderPref {
    #[default]
    Auto,
    Gpu,
    Cpu,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Codec {
    #[default]
    H264,
    Hevc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Weighting {
    Equal,
    #[default]
    Gaussian,
    Pyramid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Quality {
    #[default]
    High,
    Max,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JobSpec {
    pub input: PathBuf,
    /// None = next to the input file.
    pub out_dir: Option<PathBuf>,
    pub kind: JobKind,
    pub encoder: EncoderPref,
    pub codec: Codec,
    /// Short side in pixels (1080 = 1080p, also for portrait). 0 = keep.
    pub short_side: u32,
    /// Output frame rate. 0 = keep.
    pub fps: u32,
    pub bitrate_kbps: u32,
    pub audio_kbps: u32,
    pub hdr_fix: bool,
    pub sharpen: bool,
    pub two_pass: bool,
    /// 0..1, 1 = blend every frame between two output frames (a 360 degree shutter).
    pub blur_amount: f64,
    pub blur_fps: u32,
    pub weighting: Weighting,
    /// Make in-between frames first (0 = off). Very slow, only for low fps clips.
    pub interpolate_fps: u32,
    /// Drop repeated frames before interpolating (game captures that stutter).
    pub deduplicate: bool,
    /// Playback speed of the result: 0.5 = half speed, 2 = double. Blur only.
    pub timescale: f64,
    /// Color tweaks on the finished frames. -1..1, 0 = unchanged.
    pub brightness: f64,
    /// 0..2, 1 = unchanged.
    pub contrast: f64,
    /// 0..3, 1 = unchanged.
    pub saturation: f64,
    pub quality: Quality,
    /// Added to the file name: clip_tiktok.mp4
    pub suffix: String,
    /// Also write a small JPEG of the newest frame (4 a second) for the live preview window.
    pub preview: bool,
}

impl Default for JobSpec {
    fn default() -> Self {
        Self {
            input: PathBuf::new(),
            out_dir: None,
            kind: JobKind::Convert,
            encoder: EncoderPref::Auto,
            codec: Codec::H264,
            short_side: 1080,
            fps: 120,
            bitrate_kbps: 60_000,
            audio_kbps: 320,
            hdr_fix: true,
            sharpen: false,
            two_pass: false,
            blur_amount: 0.8,
            blur_fps: 60,
            weighting: Weighting::Gaussian,
            interpolate_fps: 0,
            deduplicate: false,
            timescale: 1.0,
            brightness: 0.0,
            contrast: 1.0,
            saturation: 1.0,
            quality: Quality::High,
            suffix: "swiftql".into(),
            preview: false,
        }
    }
}

/// What will actually run.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// "h264_nvenc", "hevc_nvenc", "libx264" or "copy".
    pub encoder: String,
    pub notes: Vec<String>,
}

impl Plan {
    pub fn choose(spec: &JobSpec, caps: &Caps) -> Plan {
        let mut notes = Vec::new();
        if spec.kind == JobKind::Quick {
            return Plan { encoder: "copy".into(), notes };
        }
        let gpu_ok = match spec.codec {
            Codec::H264 => caps.nvenc_h264,
            Codec::Hevc => caps.nvenc_hevc,
        };
        let use_gpu = match spec.encoder {
            EncoderPref::Cpu => false,
            EncoderPref::Auto => gpu_ok,
            EncoderPref::Gpu => {
                if !gpu_ok {
                    notes.push("No working NVIDIA encoder found, used CPU instead.".into());
                }
                gpu_ok
            }
        };
        let encoder = if use_gpu {
            match spec.codec {
                Codec::H264 => "h264_nvenc",
                Codec::Hevc => "hevc_nvenc",
            }
        } else {
            if spec.codec == Codec::Hevc {
                notes.push("HEVC needs an NVIDIA GPU here, made H.264 instead.".into());
            }
            "libx264"
        };
        Plan { encoder: encoder.into(), notes }
    }
}

/// How many source frames get blended into one output frame.
pub fn frames_blended(amount: f64, base_fps: f64, out_fps: f64) -> u32 {
    if out_fps <= 0.0 || base_fps <= 0.0 {
        return 1;
    }
    ((amount.clamp(0.0, 1.0) * base_fps / out_fps).round() as u32).clamp(1, MAX_BLEND)
}

/// Symmetric weights only: then the order tmix uses doesn't matter.
pub fn blend_weights(n: u32, w: Weighting) -> Vec<f64> {
    let n = n.max(1);
    let c = (n as f64 - 1.0) / 2.0;
    (0..n)
        .map(|i| {
            let i = i as f64;
            match w {
                Weighting::Equal => 1.0,
                Weighting::Pyramid => (i + 1.0).min(n as f64 - i),
                Weighting::Gaussian => {
                    let sigma = (n as f64 / 4.0).max(0.5);
                    (-(i - c).powi(2) / (2.0 * sigma * sigma)).exp()
                }
            }
        })
        .collect()
}

fn scale_filter(short: u32) -> String {
    format!("scale=w='if(gt(iw,ih),-2,{short})':h='if(gt(iw,ih),{short},-2)':flags=lanczos+accurate_rnd+full_chroma_int")
}

fn s<T: ToString>(v: T) -> String {
    v.to_string()
}

/// Playback speed for a job (1.0 unless it is a blur with a timescale set).
pub fn blur_timescale(spec: &JobSpec) -> f64 {
    if spec.kind != JobKind::Blur || !spec.timescale.is_finite() || spec.timescale <= 0.0 {
        return 1.0;
    }
    (spec.timescale.clamp(0.1, 4.0) * 100.0).round() / 100.0
}

/// The fps the blend starts from (after timescale and optional interpolation).
pub fn blur_base_fps(spec: &JobSpec, info: &ProbeInfo, caps: &Caps) -> f64 {
    let src = info.fps * blur_timescale(spec);
    if spec.interpolate_fps > 0 && caps.minterpolate && f64::from(spec.interpolate_fps) > src + 0.5 {
        f64::from(spec.interpolate_fps)
    } else {
        src
    }
}

/// ffmpeg's atempo only takes 0.5..2, so bigger changes are chained.
pub fn atempo_chain(t: f64) -> String {
    let mut t = t;
    let mut parts = Vec::new();
    while t < 0.5 {
        parts.push("atempo=0.5".to_string());
        t /= 0.5;
    }
    while t > 2.0 {
        parts.push("atempo=2".to_string());
        t /= 2.0;
    }
    if (t - 1.0).abs() > 1e-6 || parts.is_empty() {
        parts.push(format!("atempo={}", (t * 10_000.0).round() / 10_000.0));
    }
    parts.join(",")
}

fn color_filter(spec: &JobSpec) -> Option<String> {
    let fin = |v: f64, d: f64| if v.is_finite() { v } else { d };
    let b = fin(spec.brightness, 0.0).clamp(-1.0, 1.0);
    let c = fin(spec.contrast, 1.0).clamp(0.0, 2.0);
    let s = fin(spec.saturation, 1.0).clamp(0.0, 3.0);
    if b.abs() < 0.0005 && (c - 1.0).abs() < 0.0005 && (s - 1.0).abs() < 0.0005 {
        return None;
    }
    Some(format!("eq=brightness={b:.3}:contrast={c:.3}:saturation={s:.3}"))
}

fn video_filters(spec: &JobSpec, info: &ProbeInfo, caps: &Caps) -> (Vec<String>, bool) {
    let mut f = Vec::new();
    let hdr = spec.hdr_fix && info.hdr && caps.zscale;
    if hdr {
        f.push(HDR_TO_SDR.to_string());
    }
    let src_short = info.width.min(info.height);
    if spec.short_side > 0 && spec.short_side != src_short {
        f.push(scale_filter(spec.short_side));
    }
    match spec.kind {
        JobKind::Blur => {
            let ts = blur_timescale(spec);
            let src = info.fps * ts;
            let base = blur_base_fps(spec, info, caps);
            let interp = base > src + 0.5;
            if interp && spec.deduplicate {
                f.push("mpdecimate".into());
            }
            if (ts - 1.0).abs() > 1e-6 {
                f.push(format!("setpts=PTS/{ts}"));
            }
            if interp {
                f.push(format!(
                    "minterpolate=fps={}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",
                    spec.interpolate_fps
                ));
            }
            let out = spec.blur_fps.max(1);
            let n = frames_blended(spec.blur_amount, base, f64::from(out));
            if n > 1 && caps.tmix {
                let w: Vec<String> = blend_weights(n, spec.weighting)
                    .iter()
                    .map(|x| format!("{x:.4}"))
                    .collect();
                f.push(format!("tmix=frames={n}:weights='{}'", w.join(" ")));
            }
            f.push(format!("fps={out}"));
            if let Some(eq) = color_filter(spec) {
                f.push(eq);
            }
        }
        _ => {
            if spec.fps > 0 && (info.fps - f64::from(spec.fps)).abs() > 0.01 {
                f.push(format!("fps={}", spec.fps));
            }
            if spec.sharpen {
                f.push(SHARPEN.to_string());
            }
        }
    }
    f.push("format=yuv420p".into());
    (f, hdr)
}

fn out_fps(spec: &JobSpec, info: &ProbeInfo) -> f64 {
    match spec.kind {
        JobKind::Blur => f64::from(spec.blur_fps.max(1)),
        _ if spec.fps > 0 => f64::from(spec.fps),
        _ if info.fps > 0.0 => info.fps,
        _ => 60.0,
    }
}

const QUICK_VIDEO: &[&str] = &["h264", "hevc", "av1", "vp9"];
const QUICK_AUDIO: &[&str] = &["aac", "mp3", "alac", "opus", "flac", "ac3", "eac3"];

/// ffmpeg argument lists, one per pass. `part` is where the MP4 is written.
pub fn build_args(
    spec: &JobSpec,
    info: &ProbeInfo,
    caps: &Caps,
    encoder: &str,
    part: &Path,
    passlog: &Path,
) -> Result<Vec<Vec<String>>, String> {
    let input = spec.input.to_string_lossy().to_string();
    // `graph` = a -filter_complex that ends in [v]; None maps the input video directly.
    let head_with = |a: &mut Vec<String>, graph: Option<&str>| {
        a.extend(["-hide_banner", "-nostdin", "-y", "-i"].map(s));
        a.push(input.clone());
        let vmap = match graph {
            Some(g) => {
                a.extend([s("-filter_complex"), g.to_string()]);
                "[v]"
            }
            None => "0:v:0",
        };
        a.extend([s("-map"), s(vmap)]);
        a.extend(["-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1"].map(s));
    };
    let head = |a: &mut Vec<String>| head_with(a, None);
    let tail = |a: &mut Vec<String>| {
        a.extend(["-movflags", "+faststart", "-f", "mp4"].map(s));
        a.push(part.to_string_lossy().to_string());
        a.extend(["-progress", "pipe:1", "-nostats"].map(s));
    };
    let has_audio = info.acodec.is_some();

    if spec.kind == JobKind::Quick {
        if !QUICK_VIDEO.contains(&info.vcodec.as_str()) {
            return Err(format!(
                "Quick mode can't copy {} video. Switch to Re-encode.",
                info.vcodec.to_uppercase()
            ));
        }
        let mut a = Vec::new();
        head(&mut a);
        a.extend(["-c:v", "copy"].map(s));
        if info.vcodec == "hevc" {
            a.extend(["-tag:v", "hvc1"].map(s));
        }
        if let Some(ac) = &info.acodec {
            if QUICK_AUDIO.contains(&ac.as_str()) {
                a.extend(["-c:a", "copy"].map(s));
            } else {
                a.extend(["-c:a", "aac", "-b:a", "320k", "-ar", "48000"].map(s));
            }
        }
        tail(&mut a);
        return Ok(vec![a]);
    }

    let (filters, hdr) = video_filters(spec, info, caps);
    let gop = s((out_fps(spec, info) * 2.0).round() as u32);
    let mut v: Vec<String> = vec!["-vf".into(), filters.join(",")];

    if spec.kind == JobKind::Blur {
        // Made for editing afterwards: constant quality, no bitrate cap.
        let max = spec.quality == Quality::Max;
        match encoder {
            "libx264" => v.extend(
                ["-c:v", "libx264", "-preset", "medium", "-crf", if max { "12" } else { "16" }, "-profile:v", "high"].map(s),
            ),
            enc => {
                v.extend(["-c:v", enc, "-preset", "p5", "-tune", "hq", "-rc", "vbr", "-cq"].map(s));
                v.push(if max { "14" } else { "18" }.into());
                v.extend(["-b:v", "0", "-spatial-aq", "1"].map(s));
                if enc == "hevc_nvenc" {
                    v.extend(["-tag:v", "hvc1"].map(s));
                } else {
                    v.extend(["-profile:v", "high"].map(s));
                }
            }
        }
    } else {
        let kbps = spec.bitrate_kbps.max(500);
        let rate = [
            s("-b:v"), format!("{kbps}k"),
            s("-maxrate"), format!("{}k", kbps * 3 / 2),
            s("-bufsize"), format!("{}k", kbps * 2),
        ];
        match encoder {
            "libx264" => {
                v.extend(["-c:v", "libx264", "-preset", "slow", "-profile:v", "high"].map(s));
                v.extend(rate);
                v.extend(["-bf", "3"].map(s));
            }
            "hevc_nvenc" => {
                v.extend(["-c:v", "hevc_nvenc", "-preset", "p7", "-tune", "hq", "-rc", "vbr", "-multipass", "fullres"].map(s));
                v.extend(rate);
                v.extend(["-spatial-aq", "1", "-temporal-aq", "1", "-rc-lookahead", "32", "-tag:v", "hvc1"].map(s));
            }
            _ => {
                v.extend(["-c:v", "h264_nvenc", "-preset", "p7", "-tune", "hq", "-rc", "vbr", "-multipass", "fullres"].map(s));
                v.extend(rate);
                v.extend(["-profile:v", "high", "-spatial-aq", "1", "-temporal-aq", "1", "-rc-lookahead", "32", "-bf", "3"].map(s));
            }
        }
    }
    v.extend([s("-g"), gop]);
    if hdr {
        v.extend(["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"].map(s));
    }

    let audio_kbps = if spec.kind == JobKind::Blur { 320 } else { spec.audio_kbps.clamp(64, 512) };
    let ts = blur_timescale(spec);
    // Live preview: split the finished frames, the copy goes to a JPEG that ffmpeg keeps
    // overwriting (atomically, so a reader never sees half a picture).
    let preview = spec.preview.then(|| passlog.with_file_name("preview.jpg"));
    let graph = preview.as_ref().map(|_| {
        format!(
            "[0:v:0]{},split=2[v][p];[p]fps=4,scale=1280:720:force_original_aspect_ratio=decrease,format=yuvj420p[pv]",
            filters.join(",")
        )
    });
    let full = |extra: &[String]| {
        let mut a = Vec::new();
        head_with(&mut a, graph.as_deref());
        // With a graph the filters live in it, so drop the leading "-vf <filters>".
        a.extend(v.iter().skip(if graph.is_some() { 2 } else { 0 }).cloned());
        a.extend(extra.iter().cloned());
        if has_audio {
            if (ts - 1.0).abs() > 1e-6 {
                a.push(s("-af"));
                a.push(atempo_chain(ts));
            }
            a.extend(["-c:a", "aac", "-b:a"].map(s));
            a.push(format!("{audio_kbps}k"));
            a.extend(["-ar", "48000"].map(s));
        }
        tail(&mut a);
        if let Some(p) = &preview {
            a.extend(["-map", "[pv]", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2", "-update", "1", "-atomic_writing", "1"].map(s));
            a.push(p.to_string_lossy().to_string());
        }
        a
    };

    let two_pass = encoder == "libx264" && spec.two_pass && spec.kind == JobKind::Convert;
    if !two_pass {
        return Ok(vec![full(&[])]);
    }
    let log = passlog.to_string_lossy().to_string();
    let mut p1 = Vec::new();
    head(&mut p1);
    p1.extend(v.iter().cloned());
    p1.extend([s("-pass"), s("1"), s("-passlogfile"), log.clone(), s("-an"), s("-f"), s("null")]);
    p1.push(if cfg!(windows) { "NUL" } else { "/dev/null" }.into());
    p1.extend(["-progress", "pipe:1", "-nostats"].map(s));
    let p2 = full(&[s("-pass"), s("2"), s("-passlogfile"), log]);
    Ok(vec![p1, p2])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info() -> ProbeInfo {
        ProbeInfo {
            width: 1920,
            height: 1080,
            fps: 120.0,
            duration: 6.0,
            vcodec: "hevc".into(),
            acodec: Some("aac".into()),
            hdr: true,
            ..Default::default()
        }
    }

    fn caps() -> Caps {
        Caps { nvenc_h264: true, zscale: true, minterpolate: true, tmix: true, libx264: true, ..Default::default() }
    }

    #[test]
    fn blend_counts() {
        assert_eq!(frames_blended(1.0, 240.0, 60.0), 4);
        assert_eq!(frames_blended(0.8, 120.0, 60.0), 2);
        assert_eq!(frames_blended(0.0, 120.0, 60.0), 1);
        assert_eq!(frames_blended(1.0, 30.0, 60.0), 1);
        assert_eq!(frames_blended(1.0, 100_000.0, 30.0), MAX_BLEND);
    }

    #[test]
    fn weights_are_symmetric() {
        for w in [Weighting::Equal, Weighting::Gaussian, Weighting::Pyramid] {
            let v = blend_weights(7, w);
            let r: Vec<f64> = v.iter().rev().cloned().collect();
            assert_eq!(v, r);
        }
        assert_eq!(blend_weights(5, Weighting::Pyramid), vec![1.0, 2.0, 3.0, 2.0, 1.0]);
    }

    #[test]
    fn tiktok_gpu() {
        let spec = JobSpec { input: "in.mov".into(), ..Default::default() };
        let plan = Plan::choose(&spec, &caps());
        assert_eq!(plan.encoder, "h264_nvenc");
        let a = build_args(&spec, &info(), &caps(), &plan.encoder, Path::new("o.part.mp4"), Path::new("p")).unwrap();
        assert_eq!(a.len(), 1);
        let j = a[0].join(" ");
        assert!(j.contains("zscale"), "{j}");
        assert!(!j.contains("scale=w"), "1080p source should not be rescaled: {j}");
        assert!(!j.contains("fps=120"), "{j}");
        assert!(j.contains("-b:v 60000k -maxrate 90000k -bufsize 120000k"), "{j}");
        assert!(j.contains("-g 240"), "{j}");
        assert!(j.contains("-c:a aac -b:a 320k"), "{j}");
        assert!(j.ends_with("o.part.mp4 -progress pipe:1 -nostats"), "{j}");
    }

    #[test]
    fn cpu_two_pass() {
        let spec = JobSpec { input: "in.mov".into(), encoder: EncoderPref::Cpu, two_pass: true, short_side: 720, fps: 60, ..Default::default() };
        let a = build_args(&spec, &info(), &caps(), "libx264", Path::new("o.mp4"), Path::new("p")).unwrap();
        assert_eq!(a.len(), 2);
        assert!(a[0].join(" ").contains("-pass 1"));
        assert!(a[0].join(" ").contains("-an"));
        assert!(a[1].join(" ").contains("-pass 2"));
        assert!(a[1].join(" ").contains("scale=w"));
        assert!(a[1].join(" ").contains("fps=60"));
    }

    #[test]
    fn hevc_without_gpu_falls_back() {
        let spec = JobSpec { codec: Codec::Hevc, encoder: EncoderPref::Gpu, ..Default::default() };
        let plan = Plan::choose(&spec, &Caps::default());
        assert_eq!(plan.encoder, "libx264");
        assert_eq!(plan.notes.len(), 2);
    }

    #[test]
    fn blur_args() {
        let spec = JobSpec {
            input: "in.mov".into(),
            kind: JobKind::Blur,
            short_side: 0,
            interpolate_fps: 480,
            blur_amount: 1.0,
            blur_fps: 60,
            ..Default::default()
        };
        let a = build_args(&spec, &info(), &caps(), "h264_nvenc", Path::new("o.mp4"), Path::new("p")).unwrap();
        let j = a[0].join(" ");
        assert!(j.contains("minterpolate=fps=480"), "{j}");
        assert!(j.contains("tmix=frames=8:"), "{j}");
        assert!(j.contains("fps=60,format=yuv420p"), "{j}");
        assert!(j.contains("-cq 18 -b:v 0"), "{j}");
        assert!(j.contains("-g 120"), "{j}");
    }

    #[test]
    fn blur_advanced() {
        let spec = JobSpec {
            input: "in.mov".into(),
            kind: JobKind::Blur,
            short_side: 0,
            interpolate_fps: 480,
            deduplicate: true,
            timescale: 0.5,
            brightness: 0.1,
            ..Default::default()
        };
        let a = build_args(&spec, &info(), &caps(), "h264_nvenc", Path::new("o.mp4"), Path::new("p")).unwrap();
        let j = a[0].join(" ");
        assert!(j.contains("mpdecimate,setpts=PTS/0.5,minterpolate=fps=480"), "{j}");
        assert!(j.contains("fps=60,eq=brightness=0.100:contrast=1.000:saturation=1.000,format=yuv420p"), "{j}");
        assert!(j.contains("-af atempo=0.5 -c:a aac"), "{j}");
        // 120 fps at half speed is 60 fps worth of motion, 480 / 60 = 8 frames at 100%... 0.8 here.
        assert!(j.contains("tmix=frames=6:"), "{j}");
    }

    #[test]
    fn blur_dedupe_needs_interp() {
        let spec = JobSpec { input: "in.mov".into(), kind: JobKind::Blur, deduplicate: true, ..Default::default() };
        let a = build_args(&spec, &info(), &caps(), "h264_nvenc", Path::new("o.mp4"), Path::new("p")).unwrap();
        let j = a[0].join(" ");
        assert!(!j.contains("mpdecimate"), "{j}");
        assert!(!j.contains("setpts"), "{j}");
        assert!(!j.contains("-af"), "{j}");
        assert!(!j.contains("eq="), "{j}");
    }

    #[test]
    fn atempo_chains() {
        assert_eq!(atempo_chain(0.25), "atempo=0.5,atempo=0.5");
        assert_eq!(atempo_chain(1.5), "atempo=1.5");
        assert_eq!(atempo_chain(4.0), "atempo=2,atempo=2");
        assert_eq!(blur_timescale(&JobSpec { timescale: 0.5, ..Default::default() }), 1.0);
        assert_eq!(blur_timescale(&JobSpec { kind: JobKind::Blur, timescale: f64::NAN, ..Default::default() }), 1.0);
    }

    #[test]
    fn preview_output() {
        let spec = JobSpec { input: "in.mov".into(), preview: true, two_pass: true, ..Default::default() };
        let a = build_args(&spec, &info(), &caps(), "libx264", Path::new("o.mp4"), Path::new("t/pass")).unwrap();
        assert_eq!(a.len(), 2);
        let p1 = a[0].join(" ");
        assert!(p1.contains("-vf ") && !p1.contains("preview"), "{p1}");
        let j = a[1].join(" ");
        assert!(j.contains("-filter_complex [0:v:0]"), "{j}");
        assert!(j.contains("split=2[v][p];[p]fps=4"), "{j}");
        assert!(j.contains("-map [v] -map 0:a:0?"), "{j}");
        assert!(!j.contains("-vf "), "{j}");
        assert!(j.contains("-c:v libx264"), "{j}");
        let pv = Path::new("t").join("preview.jpg").to_string_lossy().to_string();
        assert!(j.ends_with(&format!("-atomic_writing 1 {pv}")), "{j}");
        let q = JobSpec { kind: JobKind::Quick, preview: true, ..spec };
        let j = build_args(&q, &info(), &caps(), "copy", Path::new("o.mp4"), Path::new("t/pass")).unwrap()[0].join(" ");
        assert!(!j.contains("preview"), "{j}");
    }

    #[test]
    fn quick_copy() {
        let spec = JobSpec { input: "in.mov".into(), kind: JobKind::Quick, ..Default::default() };
        let a = build_args(&spec, &info(), &caps(), "copy", Path::new("o.mp4"), Path::new("p")).unwrap();
        let j = a[0].join(" ");
        assert!(j.contains("-c:v copy -tag:v hvc1 -c:a copy"), "{j}");
        let mut i = info();
        i.vcodec = "prores".into();
        assert!(build_args(&spec, &i, &caps(), "copy", Path::new("o.mp4"), Path::new("p")).is_err());
    }
}
