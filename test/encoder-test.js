// Run with: node test/encoder-test.js  (needs ffmpeg + ffprobe on PATH)
const assert = require('assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const E = require('../src/encoder');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sq-test-'));
  const src = path.join(dir, 'clip.mp4');
  // 720x1280 portrait, 3s, with audio
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=720x1280:r=30:d=3', '-f', 'lavfi', '-i', 'sine=d=3',
    '-c:v', 'libx264', '-b:v', '2M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
  const ff = 'ffmpeg', fp = 'ffprobe';
  const info = await E.probe(fp, src);
  assert.equal(info.width, 720); assert.equal(info.height, 1280); assert(info.hasAudio);
  const enc = await E.detectEncoders(ff);
  console.log('encoders', enc);
  for (const twoPass of [false, true]) {
    let last = 0;
    const j = E.encode(ff, { input: src, destDir: dir, info, opts: { encoder: 'libx264', bitrateMbps: 20, shortSide: 1440, sharpen: true, hasAudio: true, twoPass, cpuPreset: 'veryfast' } }, (p) => { last = p.pct; });
    const r = await j.promise;
    const o = await E.probe(fp, r.output);
    console.log(twoPass ? '2-pass' : '1-pass', o.width + 'x' + o.height, (r.size / 1e6).toFixed(1) + ' MB', 'pct', last.toFixed(2));
    assert.equal(o.width, 1440); assert.equal(o.height, 2560); assert(o.hasAudio); assert(last > 0.9);
  }
  // landscape upscale, no audio flag
  const land = path.join(dir, 'land.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', land]);
  const li = await E.probe(fp, land);
  const r2 = await E.encode(ff, { input: land, destDir: dir, info: li, opts: { encoder: 'libx264', bitrateMbps: 30, shortSide: 2160, hasAudio: false, cpuPreset: 'ultrafast' } }, () => {}).promise;
  const o2 = await E.probe(fp, r2.output);
  assert.equal(o2.width, 3840); assert.equal(o2.height, 2160); assert(!o2.hasAudio);
  // cancel leaves nothing behind
  const c = E.encode(ff, { input: src, destDir: dir, info, opts: { encoder: 'libx264', bitrateMbps: 20, shortSide: 2160, hasAudio: true, cpuPreset: 'veryslow' } }, () => {});
  setTimeout(() => c.cancel(), 300);
  await c.promise.then(() => assert.fail('should cancel'), (e) => assert(e.cancelled));
  assert(!fs.readdirSync(dir).some((f) => f.includes('.part.')), 'partial left behind');
  // bad file
  fs.writeFileSync(path.join(dir, 'bad.mp4'), 'nope');
  await E.probe(fp, path.join(dir, 'bad.mp4')).then(() => assert.fail(), () => {});
  console.log('args (nvenc):', E.buildArgs('in.mov', 'out.mp4', { encoder: 'h264_nvenc', bitrateMbps: 40, shortSide: 1440, hasAudio: true }).join(' '));
  console.log('ALL OK');
})().catch((e) => { console.error(e); process.exit(1); });
