#!/usr/bin/env bash
# Builds a portable Windows x64 folder + zip. Needs vendor/bin/ffmpeg.exe and ffprobe.exe (see README).
set -e
cd "$(dirname "$0")/.."
[ -f vendor/bin/ffmpeg.exe ] || { echo "Missing vendor/bin/ffmpeg.exe (see README)"; exit 1; }
rm -rf dist && mkdir dist
npx @electron/packager . SwiftQL --platform=win32 --arch=x64 --out=dist --overwrite \
  --extra-resource=vendor/bin --icon=build/icon.ico \
  --ignore='^/(vendor|dist|test|scripts|requests)($|/)' --prune=true
cp LICENSE README.md dist/SwiftQL-win32-x64/ 2>/dev/null || true
(cd dist && zip -qr SwiftQL-win-x64.zip SwiftQL-win32-x64)
ls -la dist/*.zip
