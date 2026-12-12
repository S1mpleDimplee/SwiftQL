'use strict';
// Everything that talks to ffmpeg/ffprobe lives here so it can be tested without Electron.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function binPath(name, resourcesPath) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [];
  if (process.env[`SWIFTQL_${name.toUpperCase()}`]) candidates.push(process.env[`SWIFTQL_${name.toUpperCase()}`]);
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'bin', exe));
  candidates.push(path.join(__dirname, '..', 'vendor', 'bin', exe));
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return name; // fall back to PATH
}

function run(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr, err });
    });
  });
}

async function detectEncoders(ffmpeg) {
  const out = { nvenc: false, hevcNvenc: false, x264: false, zscale: false };
  const enc = await run(ffmpeg, ['-hide_banner', '-encoders']);
  if (enc.code !== 0 && !enc.stdout) return out;
  out.x264 = /libx264/.test(enc.stdout);
  const flt = await run(ffmpeg, ['-hide_banner', '-filters']);
  out.zscale = /\bzscale\b/.test(flt.stdout || '') && /\btonemap\b/.test(flt.stdout || '');
  const test = async (codec) => {
    if (!new RegExp(codec).test(enc.stdout)) return false;
    // A tiny real encode is the only reliable way to know the GPU/driver can do it.
    const r = await run(ffmpeg, ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=0.2',
      '-frames:v', '2', '-c:v', codec, '-f', 'null', '-']);
    return r.code === 0;
  };
  out.nvenc = await test('h264_nvenc');
  out.hevcNvenc = await test('hevc_nvenc');
  return out;
}

async function probe(ffprobe, file) {
  const r = await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (r.code !== 0) throw new Error('Could not read this file as a video.');
  let j;
  try { j = JSON.parse(r.stdout); } catch { throw new Error('Could not read this file as a video.'); }
  const v = (j.streams || []).find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  if (!v) throw new Error('No video track found.');
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  let w = v.width, h = v.height;
  const rot = (v.side_data_list || []).find((d) => d.rotation !== undefined);
  const rotation = rot ? Math.abs(Math.round(rot.rotation)) % 360 : (parseInt(v.tags?.rotate || '0', 10) || 0);
  if (rotation === 90 || rotation === 270) [w, h] = [h, w];
  const [n, d] = String(v.avg_frame_rate || v.r_frame_rate || '0/1').split('/').map(Number);
  const fps = d ? n / d : 0;
  const duration = parseFloat(j.format?.duration || v.duration || '0') || 0;
  const trc = v.color_transfer || '';
  return {
    width: w, height: h, fps, duration,
    size: parseInt(j.format?.size || '0', 10) || fs.statSync(file).size,
    bitrate: parseInt(j.format?.bit_rate || '0', 10) || 0,
    codec: v.codec_name, hasAudio: !!a,
    hdr: trc === 'arib-std-b67' || trc === 'smpte2084',
  };
}

// Scale so the SHORT side equals `short` (works for portrait and landscape).
function scaleFilter(short) {
  return `scale=w='if(gt(iw,ih),-2,${short})':h='if(gt(iw,ih),${short},-2)':flags=lanczos+accurate_rnd+full_chroma_int`;
}

const HDR_TO_SDR = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv';

/**
 * opts: { encoder: 'h264_nvenc'|'hevc_nvenc'|'libx264', bitrateMbps, shortSide (0 = keep),
 *         sharpen, audioKbps, hdrToSdr, hasAudio, fps (0 = keep) }
 */
function buildArgs(input, output, opts, pass /* undefined | 1 | 2 */, passlog) {
  const kbps = Math.round(opts.bitrateMbps * 1000);
  const filters = [];
  if (opts.hdrToSdr) filters.push(HDR_TO_SDR);
  if (opts.shortSide > 0) filters.push(scaleFilter(opts.shortSide));
  if (opts.fps > 0) filters.push(`fps=${opts.fps}`);
  if (opts.sharpen) filters.push('unsharp=5:5:0.45:5:5:0.0');
  filters.push('format=yuv420p');

  const a = ['-hide_banner', '-nostdin', '-y', '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1',
    '-vf', filters.join(',')];
  const common = ['-b:v', `${kbps}k`, '-maxrate', `${Math.round(kbps * 1.5)}k`, '-bufsize', `${kbps * 2}k`];

  if (opts.encoder === 'libx264') {
    a.push('-c:v', 'libx264', '-preset', opts.cpuPreset || 'slow', '-profile:v', 'high', ...common, '-bf', '3', '-g', '120');
    if (pass) a.push('-pass', String(pass), '-passlogfile', passlog);
  } else if (opts.encoder === 'hevc_nvenc') {
    a.push('-c:v', 'hevc_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-multipass', 'fullres', ...common,
      '-spatial-aq', '1', '-temporal-aq', '1', '-rc-lookahead', '32', '-tag:v', 'hvc1');
  } else {
    a.push('-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-multipass', 'fullres', ...common,
      '-profile:v', 'high', '-spatial-aq', '1', '-temporal-aq', '1', '-rc-lookahead', '32', '-bf', '3', '-g', '120');
  }
  if (opts.hdrToSdr) a.push('-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv');

  if (pass === 1) {
    a.push('-an', '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null');
  } else {
    if (opts.hasAudio) a.push('-c:a', 'aac', '-b:a', `${opts.audioKbps || 192}k`, '-ar', '48000');
    a.push('-movflags', '+faststart', '-f', 'mp4', output);
  }
  a.push('-progress', 'pipe:1', '-nostats');
  return a;
}

function uniqueOutput(dir, base) {
  let n = 1, p;
  do {
    p = path.join(dir, n === 1 ? `${base}_swiftql.mp4` : `${base}_swiftql_${n}.mp4`);
    n++;
  } while (fs.existsSync(p));
  return p;
}

/**
 * Runs one encode job. Returns { promise, cancel }.
 * onProgress({ pct, speed, fps, etaSec })
 */
function encode(ffmpeg, job, onProgress) {
  const { input, destDir, info, opts } = job;
  const base = path.basename(input, path.extname(input));
  const finalPath = uniqueOutput(destDir, base);
  const partPath = finalPath.replace(/\.mp4$/, '.part.mp4');
  const twoPass = opts.encoder === 'libx264' && opts.twoPass;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'swiftql-'));
  const passlog = path.join(tmp, 'pass');
  let current = null, cancelled = false, logTail = '';

  const cleanup = () => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(partPath, { force: true }); } catch {}
  };

  const runPass = (pass, from, span) => new Promise((resolve, reject) => {
    const args = buildArgs(input, partPath, opts, pass, passlog);
    const p = spawn(ffmpeg, args, { windowsHide: true });
    current = p;
    let buf = '';
    const started = Date.now();
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && info.duration > 0) {
          const sec = Number(m[1]) / 1e6;
          const frac = Math.min(1, sec / info.duration);
          const elapsed = (Date.now() - started) / 1000;
          const eta = frac > 0.02 ? elapsed * (1 - frac) / frac : null;
          onProgress({ pct: from + span * frac, etaSec: eta, pass, speed: elapsed > 0 ? sec / elapsed : 0 });
        }
      }
    });
    p.stderr.on('data', (d) => { logTail = (logTail + d).slice(-6000); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(cancelled ? 'cancelled' : `ffmpeg exited with code ${code}`))));
  });

  const promise = (async () => {
    try {
      if (twoPass) { await runPass(1, 0, 0.3); await runPass(2, 0.3, 0.7); }
      else await runPass(undefined, 0, 1);
      if (cancelled) throw new Error('cancelled');
      fs.renameSync(partPath, finalPath);
      const size = fs.statSync(finalPath).size;
      if (size < 1024) throw new Error('Output file is empty.');
      return { output: finalPath, size };
    } catch (e) {
      cleanup();
      const err = new Error(cancelled ? 'cancelled' : e.message);
      err.log = logTail; err.cancelled = cancelled;
      throw err;
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
  })();

  return { promise, cancel: () => { cancelled = true; if (current) current.kill('SIGKILL'); } };
}

async function thumbnail(ffmpeg, file, duration) {
  const t = duration > 2 ? Math.min(duration * 0.1, 3) : 0;
  return new Promise((resolve) => {
    execFile(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'scale=-2:144', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '5', '-'],
      { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
        resolve(!err && stdout && stdout.length ? 'data:image/jpeg;base64,' + stdout.toString('base64') : null);
      });
  });
}

module.exports = { thumbnail, binPath, detectEncoders, probe, buildArgs, encode, scaleFilter };
