'use strict';
/* SwiftQL v2 front end. Talks to the Rust side through window.__TAURI__ (withGlobalTauri). */

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const appWin = window.__TAURI__.window.getCurrentWindow();

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const h = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
};

/* ---------------- settings ---------------- */

const DEFAULTS = {
  material: 'mica',
  accent: 'ice',
  destDir: null,
  notify: true,
  tab: 'convert',
  convert: {
    preset: 'tiktok', shortSide: 1080, fps: 120, bitrateKbps: 60000, audioKbps: 320,
    codec: 'h264', encoder: 'auto', hdrFix: true, sharpen: false, twoPass: false, suffix: '',
  },
  quick: { suffix: '' },
  blur: {
    blurAmount: 0.8, blurFps: 60, weighting: 'gaussian', interpolateFps: 0, quality: 'high',
    shortSide: 0, hdrFix: true, encoder: 'auto', codec: 'h264', suffix: '',
  },
};

const PRESETS = [
  { id: 'tiktok', name: 'TikTok', desc: '1080p, 120 fps, 60 Mbps', hint: 'The sharpest upload TikTok accepts. Best for gameplay and fast motion.',
    v: { shortSide: 1080, fps: 120, bitrateKbps: 60000, audioKbps: 320 } },
  { id: 'balanced', name: 'Balanced', desc: '1080p, 60 fps, 16 Mbps', hint: 'Smaller files that still look clean. Good for Discord, Shorts and Reels.',
    v: { shortSide: 1080, fps: 60, bitrateKbps: 16000, audioKbps: 256 } },
  { id: 'boost', name: '1440p boost', desc: '1440p, 60 fps, 30 Mbps', hint: 'Upscales to 1440p so YouTube gives the video its better quality tier.',
    v: { shortSide: 1440, fps: 60, bitrateKbps: 30000, audioKbps: 320 } },
  { id: 'max', name: 'Archive', desc: '4K, source fps, 60 Mbps', hint: 'Keeps as much detail as possible. Big files, meant for keeping or editing.',
    v: { shortSide: 2160, fps: 0, bitrateKbps: 60000, audioKbps: 320 } },
];

const ACCENTS = [
  { id: 'ice', color: '#6cb8ff', name: 'Ice' },
  { id: 'violet', color: '#a78bfa', name: 'Violet' },
  { id: 'rose', color: '#ff7a9a', name: 'Rose' },
  { id: 'mint', color: '#5ee0b5', name: 'Mint' },
];

const MATERIAL_NOTES = {
  mica: 'Tinted by your wallpaper. Needs Windows 11.',
  acrylic: 'Frosted blur of what is behind the window. Can feel slower on older PCs.',
  tabbed: 'A darker Mica, closer to File Explorer.',
  off: 'Solid dark background.',
};

let S = structuredClone(DEFAULTS);
let caps = { nvencH264: false, nvencHevc: false, libx264: true, zscale: true, minterpolate: true, tmix: true, version: '' };
let videoExts = ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'wmv', 'flv', 'ts', 'mts', 'm2ts', '3gp'];
let hasFfmpeg = true;

function merge(base, over) {
  if (!over || typeof over !== 'object') return base;
  for (const k of Object.keys(base)) {
    if (!(k in over)) continue;
    const b = base[k], o = over[k];
    if (b && typeof b === 'object' && !Array.isArray(b)) merge(b, o);
    else if (b === null || typeof b === typeof o) base[k] = o;
  }
  return base;
}

let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => invoke('save_settings', { settings: S }).catch(() => {}), 300);
}

/* ---------------- formatting ---------------- */

function fmtSize(b) {
  if (!b) return '0 MB';
  if (b >= 1e9) return (b / 1e9).toFixed(2) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(b >= 1e8 ? 0 : 1) + ' MB';
  return Math.max(1, Math.round(b / 1e3)) + ' KB';
}
function fmtTime(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const hh = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const ss = String(s).padStart(2, '0');
  return hh ? `${hh}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
function fmtFps(f) {
  if (!f) return '';
  const r = Math.round(f * 100) / 100;
  return (Math.abs(r - Math.round(r)) < 0.02 ? Math.round(r) : r) + ' fps';
}
const baseName = (p) => p.split(/[\\/]/).pop();
const extOf = (p) => (baseName(p).split('.').pop() || '').toLowerCase();
function shortPath(p) {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length <= 2 ? p : '…\\' + parts.slice(-2).join('\\');
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/* ---------------- tabs ---------------- */

function setTab(tab, animate = true) {
  S.tab = tab;
  const pill = $('.tab-pill');
  if (!animate) pill.style.transition = 'none';
  for (const b of $$('.tabs [role=tab]')) {
    const on = b.dataset.tab === tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    if (on) {
      pill.style.width = b.offsetWidth + 'px';
      pill.style.transform = `translateX(${b.offsetLeft}px)`;
    }
  }
  if (!animate) requestAnimationFrame(() => (pill.style.transition = ''));
  for (const p of $$('.pane')) p.classList.toggle('on', p.dataset.pane === tab);
  updateFooter();
  save();
}

/* ---------------- segmented controls ---------------- */

function segSet(id, v) {
  for (const b of $$(`#${id} button`)) {
    const on = b.dataset.v === String(v);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
}
function segBind(id, fn) {
  $(`#${id}`).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b || b.disabled) return;
    fn(b.dataset.v);
  });
}
function segDisable(id, v, off) {
  const b = $(`#${id} button[data-v="${v}"]`);
  if (b) b.disabled = off;
}

function setFill(range) {
  const min = +range.min, max = +range.max;
  range.style.setProperty('--fill', ((+range.value - min) / (max - min)) * 100 + '%');
}

/* ---------------- convert pane ---------------- */

function renderPresets() {
  const box = $('#presets');
  box.textContent = '';
  for (const p of PRESETS) {
    const b = h('button', 'preset');
    b.type = 'button';
    b.dataset.id = p.id;
    b.setAttribute('role', 'radio');
    b.append(h('b', null, p.name), h('span', null, p.desc));
    b.addEventListener('click', () => applyPreset(p.id));
    box.append(b);
  }
  const c = h('button', 'preset custom');
  c.type = 'button';
  c.dataset.id = 'custom';
  c.setAttribute('role', 'radio');
  c.append(h('b', null, 'Custom'), h('span', null, 'Your own settings below'));
  box.append(c);
}

function applyPreset(id) {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) return;
  Object.assign(S.convert, p.v, { preset: id });
  syncConvert();
  save();
}

function markCustom() {
  const c = S.convert;
  const match = PRESETS.find((p) => Object.entries(p.v).every(([k, v]) => c[k] === v));
  c.preset = match ? match.id : 'custom';
}

function gpuOk(codec) {
  return codec === 'hevc' ? caps.nvencHevc : caps.nvencH264;
}

/* Keeps a tab's encoder/codec choice possible on this PC. */
function fixEncoder(o, prefix) {
  if (o.codec === 'hevc' && (!caps.nvencHevc || o.encoder === 'cpu')) o.codec = 'h264';
  if (o.encoder === 'gpu' && !gpuOk(o.codec)) o.encoder = 'auto';
  segDisable(`${prefix}-encoder`, 'gpu', !gpuOk(o.codec));
  segDisable(`${prefix}-codec`, 'hevc', !caps.nvencHevc || o.encoder === 'cpu');
  segSet(`${prefix}-encoder`, o.encoder);
  segSet(`${prefix}-codec`, o.codec);
}

function syncConvert() {
  const c = S.convert;
  markCustom();
  for (const b of $$('#presets .preset')) {
    const on = b.dataset.id === c.preset;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  }
  const p = PRESETS.find((x) => x.id === c.preset);
  $('#preset-hint').textContent = p ? p.hint : 'Pick a preset above to go back to a tested setup.';

  $('#c-res').value = String(c.shortSide);
  $('#c-fps').value = String(c.fps);
  const br = $('#c-bitrate');
  br.value = String(Math.round(c.bitrateKbps / 1000));
  setFill(br);
  $('#c-bitrate-out').textContent = `${Math.round(c.bitrateKbps / 1000)} Mbps`;
  $('#c-audio').value = String(c.audioKbps);
  fixEncoder(c, 'c');

  $('#c-hdr').checked = c.hdrFix;
  $('#c-hdr').disabled = !caps.zscale;
  $('#c-sharpen').checked = c.sharpen;

  const cpu = c.encoder === 'cpu' || (c.encoder === 'auto' && !gpuOk(c.codec));
  const tp = $('#c-twopass');
  tp.checked = c.twoPass && cpu;
  tp.disabled = !cpu;
  tp.closest('.row').classList.toggle('off', !cpu);
  $('#c-twopass-note').textContent = cpu ? 'Better quality on CPU, twice as slow' : 'Only with the CPU encoder';
  $('#c-suffix').value = c.suffix;
}

function bindConvert() {
  const c = S.convert;
  const change = (fn) => (e) => { fn(e.target); syncConvert(); save(); };
  $('#c-res').addEventListener('change', change((t) => (c.shortSide = +t.value)));
  $('#c-fps').addEventListener('change', change((t) => (c.fps = +t.value)));
  $('#c-audio').addEventListener('change', change((t) => (c.audioKbps = +t.value)));
  $('#c-bitrate').addEventListener('input', change((t) => (c.bitrateKbps = +t.value * 1000)));
  segBind('c-codec', (v) => { c.codec = v; syncConvert(); save(); });
  segBind('c-encoder', (v) => { c.encoder = v; syncConvert(); save(); });
  $('#c-hdr').addEventListener('change', change((t) => (c.hdrFix = t.checked)));
  $('#c-sharpen').addEventListener('change', change((t) => (c.sharpen = t.checked)));
  $('#c-twopass').addEventListener('change', change((t) => (c.twoPass = t.checked)));
  $('#c-suffix').addEventListener('input', (e) => { c.suffix = cleanSuffix(e.target.value); save(); });
  $('#c-suffix').addEventListener('change', () => syncConvert());
}

function cleanSuffix(s) {
  return s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').slice(0, 32);
}

/* ---------------- quick pane ---------------- */

function bindQuick() {
  $('#q-suffix').value = S.quick.suffix;
  $('#q-suffix').addEventListener('input', (e) => { S.quick.suffix = cleanSuffix(e.target.value); save(); });
}

/* ---------------- blur pane ---------------- */

function blendWeights(n, w) {
  const c = (n - 1) / 2;
  const sigma = Math.max(n / 4, 0.5);
  return Array.from({ length: n }, (_, i) => {
    if (w === 'pyramid') return Math.min(i + 1, n - i);
    if (w === 'gaussian') return Math.exp(-((i - c) ** 2) / (2 * sigma * sigma));
    return 1;
  });
}

/* The clip the readout talks about: the first one waiting, else the first one in the list. */
function sampleItem() {
  return items.find((i) => i.state === 'waiting' && i.info) || items.find((i) => i.info) || null;
}

function syncBlur() {
  const b = S.blur;
  const amt = $('#b-amount');
  amt.value = String(b.blurAmount);
  setFill(amt);
  $('#b-amount-out').textContent = `${Math.round(b.blurAmount * 100)}%`;
  segSet('b-fps', b.blurFps);
  segSet('b-weighting', b.weighting);
  if (!caps.minterpolate) b.interpolateFps = 0;
  for (const v of ['240', '480', '960']) segDisable('b-interp', v, !caps.minterpolate);
  segSet('b-interp', b.interpolateFps);
  $('#b-res').value = String(b.shortSide);
  segSet('b-quality', b.quality);
  fixEncoder(b, 'b');
  $('#b-hdr').checked = b.hdrFix;
  $('#b-hdr').disabled = !caps.zscale;
  $('#b-suffix').value = b.suffix;

  const it = sampleItem();
  const src = it ? it.info.fps || 60 : 240;
  const interp = b.interpolateFps > src + 0.5 ? b.interpolateFps : 0;
  const base = interp || src;
  const n = Math.min(128, Math.max(1, Math.round(Math.min(1, Math.max(0, b.blurAmount)) * base / b.blurFps)));

  const viz = $('#b-viz');
  const shown = Math.min(n, 24);
  const w = blendWeights(shown, b.weighting);
  const max = Math.max(...w);
  while (viz.children.length < shown) viz.append(document.createElement('i'));
  while (viz.children.length > shown) viz.lastChild.remove();
  [...viz.children].forEach((el, i) => (el.style.height = `${Math.max(8, (w[i] / max) * 100)}%`));

  const who = it ? `Your ${fmtFps(src)} clip` : 'A 240 fps clip';
  let text;
  if (n <= 1) {
    text = `${who} gets no visible blur at these settings. Raise the amount or lower the output frame rate.`;
  } else if (interp) {
    text = `${who} is first made into ${interp} fps, then ${n} frames are blended into each output frame.`;
  } else {
    text = `${who} blends ${n} frames into each output frame.`;
    if (src < 100 && n < 4) text += ' For smoother trails, turn on extra frames below.';
  }
  $('#b-readout').textContent = text;
}

function bindBlur() {
  const b = S.blur;
  $('#b-amount').addEventListener('input', (e) => { b.blurAmount = +e.target.value; syncBlur(); save(); });
  segBind('b-fps', (v) => { b.blurFps = +v; syncBlur(); save(); });
  segBind('b-weighting', (v) => { b.weighting = v; syncBlur(); save(); });
  segBind('b-interp', (v) => { b.interpolateFps = +v; syncBlur(); save(); });
  $('#b-res').addEventListener('change', (e) => { b.shortSide = +e.target.value; save(); });
  segBind('b-quality', (v) => { b.quality = v; syncBlur(); save(); });
  segBind('b-encoder', (v) => { b.encoder = v; syncBlur(); save(); });
  segBind('b-codec', (v) => { b.codec = v; syncBlur(); save(); });
  $('#b-hdr').addEventListener('change', (e) => { b.hdrFix = e.target.checked; save(); });
  $('#b-suffix').addEventListener('input', (e) => { b.suffix = cleanSuffix(e.target.value); save(); });
}

/* ---------------- queue ---------------- */

let items = [];
let itemSeq = 1;
let jobSeq = 1;
let running = false;
let stopping = false;
let current = null;
let batch = { done: 0, failed: 0, total: 0 };

const X_SVG = '<svg viewBox="0 0 10 10"><path d="M1 1l8 8M9 1L1 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

async function addFiles(paths) {
  const fresh = [];
  for (const p of paths) {
    if (!videoExts.includes(extOf(p))) continue;
    if (items.some((i) => i.path === p && i.state !== 'done')) continue;
    const it = { id: itemSeq++, path: p, name: baseName(p), info: null, thumb: null, state: 'waiting', pct: 0, el: null };
    items.push(it);
    fresh.push(it);
    renderItem(it);
  }
  const skipped = paths.length - fresh.length;
  if (skipped > 0 && !fresh.length) flashStatus(paths.length === 1 ? 'That file is not a video SwiftQL can open, or it is already in the list.' : 'None of those files are new videos.');
  updateQueue();
  for (const it of fresh) {
    try {
      it.info = await invoke('probe_file', { path: it.path });
    } catch (e) {
      it.state = 'error';
      it.error = { message: String(e), log: '', cancelled: false };
      renderItem(it);
      updateQueue();
      continue;
    }
    renderItem(it);
    if (S.tab === 'blur') syncBlur();
    invoke('thumb', { path: it.path, duration: it.info.duration || 0 })
      .then((t) => { if (t) { it.thumb = t; renderItem(it); } })
      .catch(() => {});
  }
  syncBlur();
}

function renderItem(it) {
  if (!it.el) {
    const li = h('li', 'item');
    li.innerHTML = '<div class="thumb"></div><div class="item-main"><div class="item-name"></div><div class="item-meta"></div><div class="item-state"></div></div><div class="item-actions"></div><div class="bar-track"><div class="bar-fill"></div></div>';
    it.el = li;
    $('#queue').append(li);
  }
  const li = it.el;
  li.className = `item ${it.state}`;
  $('.item-name', li).textContent = it.name;
  $('.item-name', li).title = it.path;
  if (it.thumb) $('.thumb', li).style.backgroundImage = `url("${it.thumb}")`;

  const meta = $('.item-meta', li);
  meta.textContent = '';
  if (it.info) {
    const parts = [`${it.info.width}x${it.info.height}`, fmtFps(it.info.fps), fmtTime(it.info.duration), fmtSize(it.info.size)].filter(Boolean);
    parts.forEach((p, i) => {
      if (i) meta.append(h('span', 'sep'));
      meta.append(document.createTextNode(p));
    });
    if (it.info.hdr) { meta.append(h('span', 'sep')); meta.append(h('span', 'badge', 'HDR')); }
    if (!it.info.acodec) { meta.append(h('span', 'sep')); meta.append(document.createTextNode('no sound')); }
  } else if (it.state !== 'error') {
    meta.textContent = 'Reading video…';
  }

  const st = $('.item-state', li);
  st.textContent = '';
  const acts = $('.item-actions', li);
  acts.textContent = '';
  const btn = (label, fn, cls) => {
    const b = h('button', cls || null, label);
    b.type = 'button';
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
    acts.append(b);
    return b;
  };

  $('.bar-fill', li).style.width = it.state === 'running' ? `${it.pct}%` : it.state === 'done' ? '100%' : '0%';

  if (it.state === 'waiting') {
    st.textContent = running ? 'Waiting' : 'Ready';
  } else if (it.state === 'running') {
    const p = it.progress;
    if (!p) {
      st.textContent = 'Starting…';
    } else {
      const bits = [`${Math.floor(p.pct)}%`];
      if (p.passes > 1) bits.push(`pass ${p.pass} of ${p.passes}`);
      if (p.etaSec != null) bits.push(`${fmtTime(p.etaSec)} left`);
      if (p.speed) bits.push(`${p.speed.toFixed(p.speed >= 10 ? 0 : 1)}x speed`);
      if (p.encoder) bits.push(encoderName(p.encoder));
      bits.forEach((b, i) => { if (i) st.append(h('span', 'sep')); st.append(document.createTextNode(b)); });
    }
  } else if (it.state === 'done') {
    const r = it.result;
    st.append(document.createTextNode(`Saved ${baseName(r.output)}, ${fmtSize(r.size)}`));
    if (r.notes && r.notes.length) { st.append(h('span', 'sep')); st.append(h('span', 'note', r.notes.join(' '))); }
    st.title = r.output;
    btn('Play', () => invoke('open_file', { path: r.output }).catch(flashStatus));
    btn('Show in folder', () => invoke('reveal', { path: r.output }).catch(flashStatus));
  } else if (it.state === 'error') {
    const e = it.error || {};
    st.textContent = e.cancelled ? 'Stopped' : e.message || 'Something went wrong.';
    st.title = e.message || '';
    if (!e.cancelled && (e.log || e.message)) btn('See why', () => showLog(it));
    if (it.info && !running) btn('Try again', () => { it.state = 'waiting'; it.error = null; it.pct = 0; renderItem(it); updateQueue(); });
  }

  if (it.state !== 'running') {
    const x = btn('', () => removeItem(it), 'x');
    x.innerHTML = X_SVG;
    x.setAttribute('aria-label', `Remove ${it.name} from the list`);
    x.dataset.tip = 'Remove from the list. The file stays where it is.';
  }
}

function encoderName(e) {
  if (e === 'copy') return 'no re-encode';
  if (e.endsWith('_nvenc')) return 'NVIDIA GPU';
  return 'CPU';
}

function removeItem(it) {
  if (it.state === 'running') return;
  items = items.filter((i) => i !== it);
  const el = it.el;
  el.classList.add('leaving');
  el.addEventListener('animationend', () => el.remove(), { once: true });
  setTimeout(() => el.remove(), 400);
  updateQueue();
  syncBlur();
}

function updateQueue() {
  const n = items.length;
  $('#drop').classList.toggle('compact', n > 0);
  $('#queue-head').hidden = n === 0;
  const waiting = items.filter((i) => i.state === 'waiting').length;
  const done = items.filter((i) => i.state === 'done').length;
  let txt = plural(n, 'video', 'videos');
  if (done) txt += `, ${done} done`;
  $('#queue-count').textContent = txt;
  $('#btn-clear').disabled = !items.some((i) => i.state === 'done' || i.state === 'error');
  updateFooter(waiting);
}

const VERB = { convert: 'Convert', quick: 'Copy', blur: 'Blur' };

function updateFooter(waiting = items.filter((i) => i.state === 'waiting').length) {
  const start = $('#btn-start');
  const label = $('#btn-start-label');
  if (running) {
    start.classList.add('stop');
    start.disabled = stopping;
    label.textContent = stopping ? 'Stopping…' : 'Stop';
    return;
  }
  start.classList.remove('stop');
  start.disabled = waiting === 0 || !hasFfmpeg;
  label.textContent = waiting > 1 ? `${VERB[S.tab]} ${waiting} videos` : VERB[S.tab];
}

let statusTimer = 0;
function setStatus(text) {
  clearTimeout(statusTimer);
  $('#status').textContent = text;
}
function flashStatus(text) {
  setStatus(String(text));
  statusTimer = setTimeout(() => ($('#status').textContent = ''), 5000);
}

/* ---------------- running jobs ---------------- */

function buildSpec(it) {
  const kind = S.tab;
  const base = { input: it.path, outDir: S.destDir || null, kind };
  if (kind === 'quick') return { ...base, suffix: S.quick.suffix || 'upload' };
  if (kind === 'blur') {
    const b = S.blur;
    return {
      ...base, blurAmount: b.blurAmount, blurFps: b.blurFps, weighting: b.weighting,
      interpolateFps: b.interpolateFps, quality: b.quality, shortSide: b.shortSide, fps: 0,
      hdrFix: b.hdrFix, encoder: b.encoder, codec: b.codec, suffix: b.suffix || 'blur',
    };
  }
  const c = S.convert;
  return {
    ...base, shortSide: c.shortSide, fps: c.fps, bitrateKbps: c.bitrateKbps, audioKbps: c.audioKbps,
    codec: c.codec, encoder: c.encoder, hdrFix: c.hdrFix, sharpen: c.sharpen, twoPass: c.twoPass,
    suffix: c.suffix || (c.preset === 'tiktok' ? 'tiktok' : 'swiftql'),
  };
}

function startQueue() {
  if (running) return;
  const waiting = items.filter((i) => i.state === 'waiting');
  if (!waiting.length) return;
  running = true;
  stopping = false;
  batch = { done: 0, failed: 0, total: waiting.length };
  items.forEach(renderItem);
  next();
}

async function next() {
  const it = stopping ? null : items.find((i) => i.state === 'waiting' && i.info);
  if (!it) return finishQueue();
  current = it;
  it.jobId = jobSeq++;
  it.state = 'running';
  it.pct = 0;
  it.progress = null;
  renderItem(it);
  updateQueue();
  setStatus(`Video ${batch.done + batch.failed + 1} of ${batch.total}`);
  it.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  try {
    await invoke('start_job', { id: it.jobId, spec: buildSpec(it) });
  } catch (e) {
    jobFailed(it, { message: String(e), log: '', cancelled: false });
  }
}

function finishQueue() {
  running = false;
  stopping = false;
  current = null;
  items.forEach(renderItem);
  updateQueue();
  const { done, failed } = batch;
  if (!done && !failed) { setStatus(''); return; }
  let txt = `${plural(done, 'video', 'videos')} done`;
  if (failed) txt += `, ${failed} not finished`;
  flashStatus(txt);
  if (S.notify && done) {
    invoke('notify', { title: 'SwiftQL', body: failed ? txt : done === 1 ? 'Your video is ready.' : `${done} videos are ready.` }).catch(() => {});
  }
}

function jobFailed(it, err) {
  it.state = 'error';
  it.error = err;
  if (!err.cancelled) batch.failed++;
  current = null;
  renderItem(it);
  updateQueue();
  next();
}

function stopQueue() {
  if (!running || stopping) return;
  stopping = true;
  updateFooter();
  if (current) invoke('cancel_job', { id: current.jobId }).catch(() => {});
  else finishQueue();
}

const byJob = (id) => items.find((i) => i.jobId === id && i.state === 'running');

function onProgress({ id, data }) {
  const it = byJob(id);
  if (!it) return;
  it.progress = data;
  it.pct = Math.min(100, Math.max(it.pct, data.pct));
  renderItem(it);
  setStatus(`Video ${batch.done + batch.failed + 1} of ${batch.total}`);
}

function onDone({ id, data }) {
  const it = byJob(id);
  if (!it) return;
  it.state = 'done';
  it.result = data;
  batch.done++;
  current = null;
  renderItem(it);
  updateQueue();
  next();
}

function onError({ id, data }) {
  const it = byJob(id);
  if (it) jobFailed(it, data);
}

/* ---------------- dialogs ---------------- */

function showLog(it) {
  const e = it.error || {};
  $('#log-title').textContent = `Why ${it.name} failed`;
  $('#log-msg').textContent = e.message || '';
  $('#log-text').textContent = e.log || 'FFmpeg did not write anything.';
  $('#log-text').hidden = !e.log;
  $('#log-copy').hidden = !e.log;
  $('#dlg-log').showModal();
}

function renderAbout(init) {
  const dl = $('#about');
  dl.textContent = '';
  const row = (k, v) => dl.append(h('dt', null, k), h('dd', null, v));
  row('SwiftQL', init.version || '2.0.0');
  row('FFmpeg', hasFfmpeg ? (caps.version || 'found') : 'missing');
  const gpu = caps.nvencH264 ? (caps.nvencHevc ? 'NVIDIA, H.264 and HEVC' : 'NVIDIA, H.264') : 'not found, using the CPU';
  row('GPU encoder', gpu);
}

function renderAccents() {
  const box = $('#s-accent');
  box.textContent = '';
  for (const a of ACCENTS) {
    const b = h('button');
    b.type = 'button';
    b.style.color = a.color;
    b.style.background = a.color;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', a.name);
    b.dataset.v = a.id;
    b.addEventListener('click', () => setAccent(a.id));
    box.append(b);
  }
}

function setAccent(id) {
  if (!ACCENTS.some((a) => a.id === id)) id = 'ice';
  S.accent = id;
  for (const a of ACCENTS) document.body.classList.toggle(`accent-${a.id}`, a.id === id);
  for (const b of $$('#s-accent button')) {
    const on = b.dataset.v === id;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  }
  save();
}

async function setMaterial(m, apply = true) {
  S.material = m;
  segSet('s-material', m);
  let ok = m !== 'off';
  if (apply) ok = await invoke('set_material', { material: m }).catch(() => false);
  document.body.classList.toggle('solid', !ok);
  $('#s-material-note').textContent = m !== 'off' && !ok
    ? 'Glass is not available on this version of Windows, so a solid background is used.'
    : MATERIAL_NOTES[m] || '';
  save();
}

function updateDest() {
  const d = S.destDir;
  $('#dest-label').textContent = d ? shortPath(d) : 'Next to each original';
  $('#dest').title = d || '';
  $('#dest-reset').hidden = !d;
}

/* ---------------- tooltip ---------------- */

function initTooltips() {
  const tip = $('#tip');
  let timer = 0, target = null;
  const hide = () => { clearTimeout(timer); target = null; tip.classList.remove('show'); };
  const place = (el) => {
    tip.textContent = el.dataset.tip;
    tip.style.left = '0px';
    tip.style.top = '0px';
    const r = el.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const pad = 8;
    let top = r.bottom + 8;
    if (top + t.height > innerHeight - pad) top = r.top - t.height - 8;
    let left = r.left + r.width / 2 - t.width / 2;
    left = Math.min(Math.max(pad, left), innerWidth - t.width - pad);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(Math.max(pad, top))}px`;
    tip.classList.add('show');
  };
  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-tip]');
    if (el === target) return;
    hide();
    if (!el) return;
    target = el;
    timer = setTimeout(() => target === el && place(el), 350);
  });
  document.addEventListener('mousedown', hide, true);
  document.addEventListener('wheel', hide, { passive: true, capture: true });
  document.addEventListener('keydown', (e) => e.key === 'Escape' && hide());
  document.addEventListener('mouseleave', hide);
}

/* ---------------- wiring ---------------- */

const GEAR_SVG = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M8.6 2.2h2.8l.4 2.1a6 6 0 0 1 1.5.9l2-.7 1.4 2.4-1.6 1.4a6 6 0 0 1 0 1.8l1.6 1.4-1.4 2.4-2-.7a6 6 0 0 1-1.5.9l-.4 2.1H8.6l-.4-2.1a6 6 0 0 1-1.5-.9l-2 .7-1.4-2.4 1.6-1.4a6 6 0 0 1 0-1.8L3.3 6.9l1.4-2.4 2 .7a6 6 0 0 1 1.5-.9z"/><circle cx="10" cy="10" r="2.4"/></svg>';

function wire() {
  $('#btn-settings').innerHTML = GEAR_SVG;
  $('#wc-min').addEventListener('click', () => appWin.minimize());
  $('#wc-max').addEventListener('click', () => appWin.toggleMaximize());
  $('#wc-close').addEventListener('click', () => appWin.close());

  const tabs = $$('.tabs [role=tab]');
  for (const b of tabs) b.addEventListener('click', () => setTab(b.dataset.tab));
  $('.tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const i = tabs.findIndex((b) => b.dataset.tab === S.tab);
    const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    setTab(n.dataset.tab);
    n.focus();
  });
  addEventListener('resize', () => setTab(S.tab, false));

  const pick = async () => addFiles(await invoke('pick_files').catch(() => []));
  $('#drop').addEventListener('click', pick);
  $('#drop').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
  $('#btn-add').addEventListener('click', pick);
  $('#btn-clear').addEventListener('click', () => items.filter((i) => i.state === 'done' || i.state === 'error').forEach(removeItem));

  $('#btn-start').addEventListener('click', () => (running ? stopQueue() : startQueue()));

  $('#dest').addEventListener('click', async () => {
    const d = await invoke('pick_folder').catch(() => null);
    if (d) { S.destDir = d; updateDest(); save(); }
  });
  $('#dest-reset').addEventListener('click', () => { S.destDir = null; updateDest(); save(); });

  $('#btn-settings').addEventListener('click', () => $('#dlg-settings').showModal());
  $('#s-close').addEventListener('click', () => $('#dlg-settings').close());
  segBind('s-material', (v) => setMaterial(v));
  $('#s-notify').addEventListener('change', (e) => { S.notify = e.target.checked; save(); });

  $('#log-close').addEventListener('click', () => $('#dlg-log').close());
  $('#log-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(`${$('#log-msg').textContent}\n\n${$('#log-text').textContent}`);
      $('#log-copy').textContent = 'Copied';
      setTimeout(() => ($('#log-copy').textContent = 'Copy log'), 1500);
    } catch { /* clipboard blocked */ }
  });
  $('#quit-no').addEventListener('click', () => $('#dlg-quit').close());
  $('#quit-yes').addEventListener('click', () => invoke('quit_app'));
  $('#noff-close').addEventListener('click', () => $('#dlg-noff').close());

  // Click on the dimmed backdrop closes a sheet (not the quit question).
  for (const d of $$('dialog.sheet')) {
    d.addEventListener('click', (e) => {
      if (e.target === d && d.id !== 'dlg-quit') d.close();
    });
  }

  // Keep the window from navigating to a file dropped outside the drop zone.
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => e.preventDefault());

  listen('tauri://drag-enter', () => document.body.classList.add('dragging'));
  listen('tauri://drag-over', () => document.body.classList.add('dragging'));
  listen('tauri://drag-leave', () => document.body.classList.remove('dragging'));
  listen('tauri://drag-drop', (e) => {
    document.body.classList.remove('dragging');
    addFiles((e.payload && e.payload.paths) || []);
  });
  listen('open-files', (e) => addFiles(e.payload || []));
  listen('close-requested', () => $('#dlg-quit').showModal());
  listen('job-progress', (e) => onProgress(e.payload));
  listen('job-done', (e) => onDone(e.payload));
  listen('job-error', (e) => onError(e.payload));
}

async function boot() {
  initTooltips();
  wire();
  renderPresets();
  renderAccents();
  bindConvert();
  bindQuick();
  bindBlur();

  let init = {};
  try {
    init = await invoke('init');
  } catch (e) {
    flashStatus(`Could not start: ${e}`);
  }
  if (init.caps) caps = init.caps;
  if (Array.isArray(init.videoExts) && init.videoExts.length) videoExts = init.videoExts.map((x) => x.toLowerCase());
  hasFfmpeg = init.ffmpeg !== false;
  S = merge(structuredClone(DEFAULTS), init.settings);
  if (!['convert', 'quick', 'blur'].includes(S.tab)) S.tab = 'convert';
  if (!caps.minterpolate) S.blur.interpolateFps = 0;

  syncConvert();
  syncBlur();
  $('#q-suffix').value = S.quick.suffix;
  $('#s-notify').checked = S.notify;
  setAccent(S.accent);
  setMaterial(S.material, false); // the backend already applied it at startup
  renderAbout(init);
  updateDest();
  updateQueue();

  document.body.classList.remove('booting');
  requestAnimationFrame(() => setTab(S.tab, false));

  if (!hasFfmpeg) $('#dlg-noff').showModal();
  if (init.files && init.files.length) addFiles(init.files);
}

boot();
