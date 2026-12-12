# SwiftQL

A fast video converter for Windows that upscales and re-encodes clips at a high bitrate, so TikTok (and similar apps) compress them less.

- NVIDIA GPU encoding (NVENC, H.264 or HEVC), with automatic CPU fallback
- Presets: Balanced (1080p, 16 Mbps), TikTok Boost (1440p, 30 Mbps), Max (4K, 60 Mbps)
- Works with portrait and landscape, fixes washed-out iPhone HDR clips
- Blue theme with an optional liquid-glass look, plus Windows 11 Mica/Acrylic

## Use it (Windows 10/11, 64-bit)
1. Download `SwiftQL-win-x64.zip` from the Releases page and extract it.
2. Open the folder and run `SwiftQL.exe`. If SmartScreen warns, click **More info → Run anyway** (the app is unsigned).
3. Drop videos in, pick a preset, press **Convert**. Output is saved as `name_swiftql.mp4`.

## Build from source
```
npm install
# put ffmpeg.exe and ffprobe.exe (BtbN win64 GPL build) into vendor/bin/
npm start            # run
node test/encoder-test.js
npm run package      # Windows build in dist/ (bash required)
```

## Licence
MIT for SwiftQL code. Releases bundle FFmpeg (GPL).
