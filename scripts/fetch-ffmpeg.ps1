# Downloads the newest BtbN FFmpeg release build (win64, GPL, shared) into .\ffmpeg
# Usage: powershell -File scripts/fetch-ffmpeg.ps1 [-Dest ffmpeg]
param([string]$Dest = "ffmpeg")
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$headers = @{ "User-Agent" = "swiftql-build" }
if ($env:GITHUB_TOKEN) { $headers["Authorization"] = "Bearer $env:GITHUB_TOKEN" }
$rel = Invoke-RestMethod -Headers $headers "https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/tags/latest"

# Prefer the newest numbered release (ffmpeg-n8.0-latest-...), fall back to master.
$assets = $rel.assets | Where-Object { $_.name -match '^ffmpeg-n(\d+)\.(\d+)-latest-win64-gpl-shared-.*\.zip$' } |
  Sort-Object { [int]($_.name -replace '^ffmpeg-n(\d+)\.(\d+).*', '$1') }, { [int]($_.name -replace '^ffmpeg-n(\d+)\.(\d+).*', '$2') }
$asset = $assets | Select-Object -Last 1
if (-not $asset) { $asset = $rel.assets | Where-Object { $_.name -eq "ffmpeg-master-latest-win64-gpl-shared.zip" } }
if (-not $asset) { throw "No win64 gpl-shared build found" }
Write-Host "Using $($asset.name)"

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("ffdl-" + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null
$zip = Join-Path $tmp "ff.zip"
Invoke-WebRequest -Headers @{ "User-Agent" = "swiftql-build" } $asset.browser_download_url -OutFile $zip
Expand-Archive $zip -DestinationPath $tmp
$bin = Get-ChildItem $tmp -Recurse -Filter ffmpeg.exe | Select-Object -First 1
if (-not $bin) { throw "ffmpeg.exe not in archive" }

if (Test-Path $Dest) { Remove-Item $Dest -Recurse -Force }
New-Item -ItemType Directory $Dest | Out-Null
Copy-Item (Join-Path $bin.DirectoryName "*") $Dest
Remove-Item (Join-Path $Dest "ffplay.exe") -ErrorAction SilentlyContinue
$lic = Get-ChildItem $tmp -Recurse -Filter LICENSE.txt | Select-Object -First 1
if ($lic) { Copy-Item $lic.FullName (Join-Path $Dest "LICENSE-ffmpeg.txt") }
Remove-Item $tmp -Recurse -Force
Get-ChildItem $Dest | Format-Table Name, Length
