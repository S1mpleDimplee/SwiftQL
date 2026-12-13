# SwiftQL

A fast local video tool for Windows. Re-encode clips at a high bitrate so TikTok compresses them less, repack them without quality loss, or add smooth motion blur to high-fps gameplay.

- **Convert**: presets TikTok (1080p, 120 fps, 60 Mbps), Balanced, 1440p boost and Archive (4K). H.264 or HEVC, optional two-pass on CPU, sharpening, iPhone HDR color fix.
- **Quick copy**: puts the same video and sound into a clean MP4, no re-encoding.
- **Motion blur**: blends frames of 120/240 fps clips into motion blur (amount, output fps, weighting, optional frame interpolation).
- NVIDIA GPU encoding (NVENC) with automatic CPU fallback.
- Liquid glass or Windows Acrylic window and a tooltip on every option.

Suggested workflow: blur first, edit, then export with the TikTok preset.

## Use it (Windows 10/11, 64-bit)
1. Download `SwiftQL-win-x64.zip` from the Releases page and extract it.
2. Run `SwiftQL.exe` (keep the `ffmpeg` folder next to it). If SmartScreen warns, click **More info > Run anyway** (the app is unsigned).
3. Drop videos in, pick a tab and settings, press the button at the bottom right.

Output is saved next to the original (or a folder you pick) as `name_tiktok.mp4`, `name_blur.mp4`, `name_upload.mp4` and so on.

## Build from source
Rust (stable) on Windows, with WebView2 (built into Windows 11).
```
cargo test -p swiftql-core          # encoder argument tests (any OS)
cargo build --release -p swiftql    # target/release/swiftql.exe
powershell -File scripts/fetch-ffmpeg.ps1 -Dest target/release/ffmpeg
```
GitHub Actions builds the zip on every push. Pushing a `v*` tag attaches it to that release.

Layout: `swiftql-core/` (ffmpeg probing, argument building, jobs), `src-tauri/` (Tauri v2 app and commands), `ui/` (HTML/CSS/JS front end).

## Licence
MIT for SwiftQL code. Releases bundle FFmpeg (GPL) from BtbN/FFmpeg-Builds.
