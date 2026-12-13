use crate::bins::{command, Bins};
use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::process::Stdio;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeInfo {
    /// Display size (rotation already applied).
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub duration: f64,
    pub size: u64,
    pub bitrate: u64,
    pub vcodec: String,
    pub acodec: Option<String>,
    pub hdr: bool,
    pub pix_fmt: String,
}

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

fn rate(s: &str) -> f64 {
    let mut it = s.split('/');
    let n: f64 = it.next().and_then(|x| x.parse().ok()).unwrap_or(0.0);
    let d: f64 = it.next().and_then(|x| x.parse().ok()).unwrap_or(1.0);
    if d > 0.0 {
        n / d
    } else {
        0.0
    }
}

pub fn parse_probe(json: &str, file_size: u64) -> Result<ProbeInfo, String> {
    let bad = || "Could not read this file as a video.".to_string();
    let j: Value = serde_json::from_str(json).map_err(|_| bad())?;
    let streams = j["streams"].as_array().cloned().unwrap_or_default();
    let v = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"].as_i64() != Some(1))
        .ok_or_else(|| "No video track found.".to_string())?;
    let a = streams.iter().find(|s| s["codec_type"] == "audio");

    let mut w = v["width"].as_u64().unwrap_or(0) as u32;
    let mut h = v["height"].as_u64().unwrap_or(0) as u32;
    let rotation = v["side_data_list"]
        .as_array()
        .and_then(|l| l.iter().find_map(|d| num(&d["rotation"])))
        .or_else(|| num(&v["tags"]["rotate"]))
        .unwrap_or(0.0);
    let rot = (rotation.round() as i64).rem_euclid(360);
    if rot == 90 || rot == 270 {
        std::mem::swap(&mut w, &mut h);
    }
    let mut fps = rate(v["avg_frame_rate"].as_str().unwrap_or(""));
    if !(fps > 0.0 && fps < 2000.0) {
        fps = rate(v["r_frame_rate"].as_str().unwrap_or(""));
    }
    let trc = v["color_transfer"].as_str().unwrap_or("");
    Ok(ProbeInfo {
        width: w,
        height: h,
        fps,
        duration: num(&j["format"]["duration"]).or_else(|| num(&v["duration"])).unwrap_or(0.0),
        size: num(&j["format"]["size"]).map(|x| x as u64).unwrap_or(file_size),
        bitrate: num(&j["format"]["bit_rate"]).map(|x| x as u64).unwrap_or(0),
        vcodec: v["codec_name"].as_str().unwrap_or("").to_string(),
        acodec: a.and_then(|a| a["codec_name"].as_str()).map(String::from),
        hdr: trc == "arib-std-b67" || trc == "smpte2084",
        pix_fmt: v["pix_fmt"].as_str().unwrap_or("").to_string(),
    })
}

pub fn probe(bins: &Bins, file: &Path) -> Result<ProbeInfo, String> {
    let out = command(&bins.ffprobe)
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(file)
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("Could not start ffprobe: {e}"))?;
    if !out.status.success() {
        return Err("Could not read this file as a video.".into());
    }
    let size = std::fs::metadata(file).map(|m| m.len()).unwrap_or(0);
    parse_probe(&String::from_utf8_lossy(&out.stdout), size)
}

/// Small JPEG preview as a data URL.
pub fn thumbnail(bins: &Bins, file: &Path, duration: f64) -> Option<String> {
    let t = if duration > 2.0 { (duration * 0.1).min(3.0) } else { 0.0 };
    let out = command(&bins.ffmpeg)
        .args(["-v", "error", "-ss", &format!("{t:.2}"), "-i"])
        .arg(file)
        .args(["-frames:v", "1", "-vf", "scale=-2:180", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "5", "-"])
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() || out.stdout.is_empty() {
        return None;
    }
    Some(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&out.stdout)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portrait_iphone_hdr() {
        let j = r#"{"streams":[{"codec_type":"video","codec_name":"hevc","width":1920,"height":1080,
          "avg_frame_rate":"120/1","color_transfer":"arib-std-b67","pix_fmt":"yuv420p10le",
          "side_data_list":[{"rotation":-90}]},{"codec_type":"audio","codec_name":"aac"}],
          "format":{"duration":"6.5","size":"1000","bit_rate":"79600000"}}"#;
        let p = parse_probe(j, 0).unwrap();
        assert_eq!((p.width, p.height), (1080, 1920));
        assert!(p.hdr);
        assert_eq!(p.fps, 120.0);
        assert_eq!(p.acodec.as_deref(), Some("aac"));
        assert_eq!(p.bitrate, 79_600_000);
    }

    #[test]
    fn skips_cover_art() {
        let j = r#"{"streams":[{"codec_type":"video","codec_name":"mjpeg","disposition":{"attached_pic":1}}],"format":{}}"#;
        assert!(parse_probe(j, 0).is_err());
    }
}
