//! Everything that talks to ffmpeg/ffprobe. No Tauri in here, so it can be tested on any OS.

mod args;
mod bins;
mod job;
mod probe;
mod stats;

pub use args::{
    atempo_chain, blend_weights, blur_timescale, build_args, frames_blended, Codec, EncoderPref, JobKind, JobSpec, Plan, Quality,
    Weighting, HDR_TO_SDR,
};
pub use bins::{command, detect_caps, find_bins, Bins, Caps};
pub use job::{run_job, unique_output, JobError, JobHandle, JobResult, Progress};
pub use probe::{probe, thumbnail, ProbeInfo};
pub use stats::{Gpu, Stats, StatsSampler, Usage};

/// File extensions the app accepts as video.
pub const VIDEO_EXTS: &[&str] = &[
    "mp4", "mov", "m4v", "mkv", "webm", "avi", "wmv", "flv", "mpg", "mpeg", "mts", "m2ts", "3gp", "ts",
];

pub fn is_video(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| VIDEO_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}
