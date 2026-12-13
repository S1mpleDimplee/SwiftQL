use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bins {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
}

/// What this machine's ffmpeg (and GPU) can do.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Caps {
    pub version: String,
    pub nvenc_h264: bool,
    pub nvenc_hevc: bool,
    pub libx264: bool,
    pub zscale: bool,
    pub minterpolate: bool,
    pub tmix: bool,
}

/// A Command that never flashes a console window on Windows.
pub fn command(program: &Path) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c.stdin(Stdio::null());
    c
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn find_one(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    let env_key = format!("SWIFTQL_{}", name.to_ascii_uppercase());
    if let Some(p) = std::env::var_os(&env_key).map(PathBuf::from) {
        if p.is_file() {
            return Some(p);
        }
    }
    let file = exe(name);
    let path_dirs = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
        .unwrap_or_default();
    dirs.iter()
        .flat_map(|d| [d.join(&file), d.join("bin").join(&file)])
        .chain(path_dirs.into_iter().map(|d| d.join(&file)))
        .find(|p| p.is_file())
}

/// Looks next to the app first (the bundled build), then on PATH.
pub fn find_bins(dirs: &[PathBuf]) -> Option<Bins> {
    Some(Bins {
        ffmpeg: find_one("ffmpeg", dirs)?,
        ffprobe: find_one("ffprobe", dirs)?,
    })
}

fn output_of(bins: &Bins, args: &[&str]) -> Option<String> {
    let out = command(&bins.ffmpeg)
        .args(args)
        .stderr(Stdio::null())
        .output()
        .ok()?;
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn has_word(haystack: &str, word: &str) -> bool {
    haystack
        .split(|c: char| c.is_whitespace())
        .any(|w| w == word)
}

/// A tiny real encode is the only reliable way to know the GPU and driver can do it.
fn test_encoder(bins: &Bins, codec: &str) -> bool {
    command(&bins.ffmpeg)
        .args([
            "-hide_banner", "-v", "error", "-f", "lavfi", "-i", "color=c=black:s=640x360:d=0.2",
            "-frames:v", "2", "-c:v", codec, "-f", "null", "-",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

pub fn detect_caps(bins: &Bins) -> Caps {
    let mut caps = Caps::default();
    let version = output_of(bins, &["-hide_banner", "-version"]).unwrap_or_default();
    caps.version = version
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(2))
        .unwrap_or("")
        .to_string();
    let encoders = output_of(bins, &["-hide_banner", "-encoders"]).unwrap_or_default();
    let filters = output_of(bins, &["-hide_banner", "-filters"]).unwrap_or_default();
    caps.libx264 = has_word(&encoders, "libx264");
    caps.zscale = has_word(&filters, "zscale") && has_word(&filters, "tonemap");
    caps.minterpolate = has_word(&filters, "minterpolate");
    caps.tmix = has_word(&filters, "tmix");

    let want_h264 = has_word(&encoders, "h264_nvenc");
    let want_hevc = has_word(&encoders, "hevc_nvenc");
    let b1 = bins.clone();
    let b2 = bins.clone();
    let h264 = std::thread::spawn(move || want_h264 && test_encoder(&b1, "h264_nvenc"));
    let hevc = std::thread::spawn(move || want_hevc && test_encoder(&b2, "hevc_nvenc"));
    caps.nvenc_h264 = h264.join().unwrap_or(false);
    caps.nvenc_hevc = hevc.join().unwrap_or(false);
    caps
}
