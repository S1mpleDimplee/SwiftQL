'use strict';
/* SwiftQL v2 front end. Talks to the Rust side through window.__TAURI__ (withGlobalTauri). */

const { invoke } = window.__TAURI__.core;
const { listen, emit } = window.__TAURI__.event;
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
  material: 'off',
  accent: '#6cb8ff',
  destDir: null,
  notify: true,
  preview: true,
  tab: 'convert',
  defaultsV: 0,
  convert: {
    preset: 'tiktok', shortSide: 1080, fps: 120, bitrateKbps: 60000, audioKbps: 320,
    codec: 'h264', encoder: 'auto', hdrFix: false, sharpen: false, twoPass: false, suffix: '',
  },
  quick: { suffix: '' },
  history: { convert: [], quick: [], blur: [] },
  profiles: { convert: [], blur: [] },
  activeProfile: { convert: '', blur: '' },
  blur: {
    blurAmount: 0.8, blurFps: 60, weighting: 'gaussian', interpolateFps: 0, quality: 'high',
    shortSide: 0, hdrFix: false, encoder: 'auto', codec: 'h264', suffix: '',
    deduplicate: false, timescale: 1, brightness: 0, contrast: 1, saturation: 1,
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

const DEFAULT_ACCENT = '#6cb8ff';
// Quick picks under the color picker. ids are what older versions saved.
const ACCENTS = [
  { id: 'ice', color: '#6cb8ff', name: 'Ice' },
  { id: 'violet', color: '#a78bfa', name: 'Violet' },
  { id: 'rose', color: '#ff7a9a', name: 'Rose' },
  { id: 'mint', color: '#5ee0b5', name: 'Mint' },
];

const DEFAULTS_V = 2;
const MATERIAL_NOTES = {
  acrylic: 'Frosted blur of what is behind the window. Can feel slower on older PCs.',
  off: 'Solid dark background with flat panels. The fastest option.',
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
  updateProfileBars();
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
  for (const it of items) if (it.el) it.el.hidden = it.mode !== tab;
  updateQueue();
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
  for (const b of $$('#presets .preset')) {
    const on = b.dataset.id === c.preset;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  }
  const p = PRESETS.find((x) => x.id === c.preset);
  $('#preset-hint').textContent = p ? p.hint : 'Your own settings. Pick a preset to go back to a tested setup.';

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
  const change = (fn) => (e) => { fn(e.target); syncConvert(); save(); };
  // Size, frame rate, bitrate and audio are what a preset sets, so touching them makes it Custom.
  const own = (fn) => change((t) => { fn(t); S.convert.preset = 'custom'; });
  $('#c-res').addEventListener('change', own((t) => (S.convert.shortSide = +t.value)));
  $('#c-fps').addEventListener('change', own((t) => (S.convert.fps = +t.value)));
  $('#c-audio').addEventListener('change', own((t) => (S.convert.audioKbps = +t.value)));
  $('#c-bitrate').addEventListener('input', own((t) => (S.convert.bitrateKbps = +t.value * 1000)));
  segBind('c-codec', (v) => { S.convert.codec = v; syncConvert(); save(); });
  segBind('c-encoder', (v) => { S.convert.encoder = v; syncConvert(); save(); });
  $('#c-hdr').addEventListener('change', change((t) => (S.convert.hdrFix = t.checked)));
  $('#c-sharpen').addEventListener('change', change((t) => (S.convert.sharpen = t.checked)));
  $('#c-twopass').addEventListener('change', change((t) => (S.convert.twoPass = t.checked)));
  $('#c-suffix').addEventListener('input', (e) => { S.convert.suffix = cleanSuffix(e.target.value); save(); });
  $('#c-suffix').addEventListener('change', () => syncConvert());
}

function cleanSuffix(s) {
  return s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').slice(0, 32);
}

/* ---------------- profiles ---------------- */
// Named snapshots of a tab's settings. Stored as { name, v } with v a copy of S.convert / S.blur.

const PROFILE_MAX = 30;
const PROFILE_KINDS = ['convert', 'blur'];
const PROFILE_TAB = { convert: 'Convert', blur: 'Motion blur' };
let pfKind = 'convert';

function syncKind(kind) {
  if (kind === 'convert') syncConvert();
  else syncBlur();
}

function findProfile(kind, name) {
  return S.profiles[kind].find((p) => p.name === name) || null;
}

function profileEdited(kind, p) {
  const cur = S[kind];
  return Object.keys(cur).some((k) => k in p.v && p.v[k] !== cur[k]);
}

function updateProfileBars() {
  for (const kind of PROFILE_KINDS) {
    const btn = $(`#pf-${kind}`);
    if (!btn) continue;
    const val = btn.querySelector('.dd-val');
    const p = findProfile(kind, S.activeProfile[kind]);
    val.textContent = p ? p.name : (S.profiles[kind].length ? 'Pick a profile' : 'No profiles yet');
    val.classList.toggle('none', !p);
    if (p && profileEdited(kind, p)) val.append(h('small', null, 'edited'));
  }
}

function applyProfile(kind, name) {
  const p = findProfile(kind, name);
  if (!p) return;
  merge(S[kind], structuredClone({ ...DEFAULTS[kind], ...p.v }));
  S.activeProfile[kind] = name;
  syncKind(kind);
  save();
  flashStatus(`Loaded ${name}`);
}

function saveProfile(kind, raw) {
  const name = raw.trim().slice(0, 40);
  if (!name) return false;
  const list = S.profiles[kind];
  const entry = { name, v: structuredClone(S[kind]) };
  const i = list.findIndex((p) => p.name === name);
  if (i >= 0) list[i] = entry;
  else if (list.length >= PROFILE_MAX) {
    $('#pf-note').textContent = `You can keep ${PROFILE_MAX} profiles. Delete one first.`;
    return false;
  } else list.push(entry);
  S.activeProfile[kind] = name;
  save();
  flashStatus(`Saved ${name}`);
  return true;
}

function deleteProfile(kind, name) {
  S.profiles[kind] = S.profiles[kind].filter((p) => p.name !== name);
  if (S.activeProfile[kind] === name) S.activeProfile[kind] = '';
  save();
}

function pfDialogCheck() {
  const name = $('#pf-name').value.trim();
  $('#pf-save').disabled = !name;
  $('#pf-note').textContent = findProfile(pfKind, name) ? 'A profile with this name exists. Saving replaces it.' : '';
}

function openProfileDialog(kind) {
  pfKind = kind;
  $('#pf-lead').textContent = `Keeps every ${PROFILE_TAB[kind]} setting under a name, so you can switch back in one click.`;
  $('#pf-name').value = S.activeProfile[kind];
  pfDialogCheck();
  $('#dlg-profile').showModal();
  $('#pf-name').focus();
  $('#pf-name').select();
}

function submitProfileDialog() {
  if (saveProfile(pfKind, $('#pf-name').value)) $('#dlg-profile').close();
}

function bindProfileBar(kind) {
  const btn = $(`#pf-${kind}`);
  let pop = null;
  let active = 0;

  const rows = () => (pop ? [...pop.querySelectorAll('.pf-opt')] : []);
  const setActive = (i) => {
    const r = rows();
    if (!r.length) return;
    active = (i + r.length) % r.length;
    r.forEach((el, k) => el.classList.toggle('active', k === active));
    pop.setAttribute('aria-activedescendant', r[active].id);
  };

  const close = (refocus = false) => {
    if (!pop) return;
    const p = pop;
    pop = null;
    closeOpenDropdown = null;
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('open');
    p.classList.remove('in');
    p.classList.add('out');
    setTimeout(() => p.remove(), 140);
    if (refocus) btn.focus();
  };

  const place = () => {
    const r = btn.getBoundingClientRect();
    const ph = pop.offsetHeight;
    const up = innerHeight - r.bottom < ph + 12 && r.top > ph + 12;
    const w = Math.max(r.width, 240);
    pop.style.width = `${w}px`;
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    pop.style.top = `${up ? r.top - ph - 6 : r.bottom + 6}px`;
    pop.classList.toggle('up', up);
  };

  const build = () => {
    pop.textContent = '';
    const list = S.profiles[kind];
    if (!list.length) {
      pop.append(h('div', 'pf-empty', 'Set things up the way you like, then press Save profile to keep them under a name.'));
      return;
    }
    list.forEach((p, i) => {
      const el = h('div', 'dd-opt pf-opt');
      el.id = `pf-${kind}-opt${i}`;
      el.setAttribute('role', 'option');
      el.setAttribute('aria-selected', String(p.name === S.activeProfile[kind]));
      const del = h('button', 'pf-del');
      del.type = 'button';
      del.tabIndex = -1;
      del.setAttribute('aria-label', `Delete ${p.name}`);
      del.innerHTML = X_SVG;
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!del.classList.contains('sure')) {
          del.classList.add('sure');
          del.textContent = 'Delete';
          return;
        }
        deleteProfile(kind, p.name);
        build();
        setActive(Math.min(i, S.profiles[kind].length - 1));
        place();
      });
      el.append(h('span', 'pf-name', p.name), del);
      el.addEventListener('pointermove', () => { if (active !== i) setActive(i); });
      el.addEventListener('click', () => { applyProfile(kind, p.name); close(true); });
      pop.append(el);
    });
  };

  const onKey = (e) => {
    const r = rows();
    if (e.key === 'ArrowDown') setActive(active + 1);
    else if (e.key === 'ArrowUp') setActive(active - 1);
    else if (e.key === 'Enter' || e.key === ' ') { if (r[active]) r[active].click(); }
    else if (e.key === 'Delete') { if (r[active]) r[active].querySelector('.pf-del').click(); }
    else if (e.key === 'Escape') close(true);
    else if (e.key === 'Tab') { close(true); return; }
    else return;
    e.preventDefault();
  };

  const open = () => {
    if (closeOpenDropdown) closeOpenDropdown();
    pop = h('div', 'dd-pop pf-pop');
    pop.setAttribute('role', 'listbox');
    pop.setAttribute('aria-label', `${PROFILE_TAB[kind]} profiles`);
    pop.tabIndex = -1;
    build();
    pop.addEventListener('keydown', onKey);
    document.body.append(pop);
    place();
    setActive(Math.max(0, S.profiles[kind].findIndex((p) => p.name === S.activeProfile[kind])));
    btn.setAttribute('aria-expanded', 'true');
    btn.classList.add('open');
    pop.focus({ preventScroll: true });
    requestAnimationFrame(() => pop && pop.classList.add('in'));
    closeOpenDropdown = close;
  };

  btn.insertAdjacentHTML('beforeend', '<svg class="dd-chev" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4"/></svg>');
  btn.addEventListener('click', () => (pop ? close(true) : open()));
  btn.addEventListener('keydown', (e) => {
    if (!pop && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); }
  });
  $(`#pf-${kind}-save`).addEventListener('click', () => openProfileDialog(kind));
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
  const mine = items.filter((i) => i.mode === 'blur');
  return mine.find((i) => i.state === 'waiting' && i.info) || mine.find((i) => i.info) || null;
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

  const dedupeOk = b.interpolateFps > 0;
  $('#b-dedupe').checked = b.deduplicate;
  $('#b-dedupe').disabled = !dedupeOk;
  $('#b-dedupe-hint').textContent = dedupeOk ? 'Drops repeated frames so stutters don\u2019t smear' : 'Needs interpolated fps on';
  segSet('b-timescale', b.timescale);
  const colorRows = [
    ['b-bright', b.brightness, (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`],
    ['b-contrast', b.contrast, (v) => `${Math.round(v * 100)}%`],
    ['b-sat', b.saturation, (v) => `${Math.round(v * 100)}%`],
  ];
  for (const [id, v, fmt] of colorRows) {
    const r = $(`#${id}`);
    r.value = String(v);
    setFill(r);
    $(`#${id}-out`).textContent = fmt(v);
  }
  const colorsOff = b.brightness === 0 && b.contrast === 1 && b.saturation === 1;
  $('#b-color-reset').disabled = colorsOff;
  const changed = [];
  if (b.deduplicate && dedupeOk) changed.push('Deduplicate');
  if (b.timescale !== 1) changed.push(`${b.timescale}\u00d7 speed`);
  if (!colorsOff) changed.push('Colors');
  $('#b-adv-sum').textContent = changed.length ? changed.join(', ') : 'Deduplicate, timescale and colors';
  $('#b-adv-sum').classList.toggle('set', changed.length > 0);

  const it = sampleItem();
  const ts = b.timescale > 0 ? b.timescale : 1;
  const raw = it ? it.info.fps || 60 : 240;
  const src = raw * ts;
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

  const who = it ? `Your ${fmtFps(raw)} clip` : 'A 240 fps clip';
  let text;
  if (n <= 1) {
    text = `${who} gets no visible blur at these settings. Raise the amount or lower the output frame rate.`;
  } else if (interp) {
    text = `${who} is first made into ${interp} fps, then ${n} frames are blended into each output frame.`;
  } else {
    text = `${who} blends ${n} frames into each output frame.`;
    if (src < 100 && n < 4) text += ' For smoother trails, turn on interpolated fps below.';
  }
  if (ts !== 1) text += ` Plays at ${ts}\u00d7 speed${ts < 1 ? ', so it has ' + fmtFps(src) + ' of motion to blend' : ''}.`;
  $('#b-readout').textContent = text;
}

function bindBlur() {
  $('#b-amount').addEventListener('input', (e) => { S.blur.blurAmount = +e.target.value; syncBlur(); save(); });
  segBind('b-fps', (v) => { S.blur.blurFps = +v; syncBlur(); save(); });
  segBind('b-weighting', (v) => { S.blur.weighting = v; syncBlur(); save(); });
  segBind('b-interp', (v) => { S.blur.interpolateFps = +v; syncBlur(); save(); });
  $('#b-res').addEventListener('change', (e) => { S.blur.shortSide = +e.target.value; save(); });
  segBind('b-quality', (v) => { S.blur.quality = v; syncBlur(); save(); });
  segBind('b-encoder', (v) => { S.blur.encoder = v; syncBlur(); save(); });
  segBind('b-codec', (v) => { S.blur.codec = v; syncBlur(); save(); });
  $('#b-hdr').addEventListener('change', (e) => { S.blur.hdrFix = e.target.checked; save(); });
  $('#b-suffix').addEventListener('input', (e) => { S.blur.suffix = cleanSuffix(e.target.value); save(); });
  $('#b-dedupe').addEventListener('change', (e) => { S.blur.deduplicate = e.target.checked; syncBlur(); save(); });
  segBind('b-timescale', (v) => { S.blur.timescale = +v; syncBlur(); save(); });
  const colorKey = { 'b-bright': 'brightness', 'b-contrast': 'contrast', 'b-sat': 'saturation' };
  for (const [id, k] of Object.entries(colorKey)) {
    $(`#${id}`).addEventListener('input', (e) => { S.blur[k] = Math.round(+e.target.value * 100) / 100; syncBlur(); save(); });
  }
  $('#b-color-reset').addEventListener('click', () => {
    Object.assign(S.blur, { brightness: 0, contrast: 1, saturation: 1 });
    syncBlur();
    save();
  });
}

/* ---------------- queue ---------------- */

let items = [];
let itemSeq = 1;
let jobSeq = 1;
let running = false;
let stopping = false;
let current = null;
let batch = { done: 0, failed: 0, total: 0, mode: 'convert' };
// Each tab keeps its own list; items remember the tab they were added on.
const tabItems = () => items.filter((i) => i.mode === S.tab);

const X_SVG = '<svg viewBox="0 0 10 10"><path d="M1 1l8 8M9 1L1 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

async function addFiles(paths) {
  const fresh = [];
  for (const p of paths) {
    if (!videoExts.includes(extOf(p))) continue;
    if (items.some((i) => i.path === p && i.mode === S.tab && i.state !== 'done')) continue;
    const it = { id: itemSeq++, mode: S.tab, path: p, name: baseName(p), info: null, thumb: null, state: 'waiting', pct: 0, el: null };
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
    if (it.mode === 'blur') syncBlur();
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
  li.hidden = it.mode !== S.tab;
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
  const mine = tabItems();
  const n = mine.length;
  $('#drop').classList.toggle('compact', n > 0);
  $('#queue-head').hidden = n === 0;
  const waiting = mine.filter((i) => i.state === 'waiting').length;
  const done = mine.filter((i) => i.state === 'done').length;
  let txt = plural(n, 'video', 'videos');
  if (done) txt += `, ${done} done`;
  $('#queue-count').textContent = txt;
  $('#btn-clear').disabled = !mine.some((i) => i.state === 'done' || i.state === 'error');
  updateFooter(waiting);
}

const VERB = { convert: 'Convert', quick: 'Copy', blur: 'Blur' };
const VERB_NAME = { convert: 'Convert', quick: 'Quick', blur: 'Blur' };

function updateFooter(waiting = tabItems().filter((i) => i.state === 'waiting').length) {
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
  const kind = it.mode;
  const base = { input: it.path, outDir: S.destDir || null, kind };
  if (kind === 'quick') return { ...base, suffix: S.quick.suffix || 'upload' };
  if (kind === 'blur') {
    const b = S.blur;
    return {
      ...base, blurAmount: b.blurAmount, blurFps: b.blurFps, weighting: b.weighting,
      interpolateFps: b.interpolateFps, quality: b.quality, shortSide: b.shortSide, fps: 0,
      hdrFix: b.hdrFix, encoder: b.encoder, codec: b.codec, suffix: b.suffix || 'blur',
      deduplicate: b.deduplicate && b.interpolateFps > 0, timescale: b.timescale,
      brightness: b.brightness, contrast: b.contrast, saturation: b.saturation, preview: !!S.preview,
    };
  }
  const c = S.convert;
  return {
    ...base, shortSide: c.shortSide, fps: c.fps, bitrateKbps: c.bitrateKbps, audioKbps: c.audioKbps,
    codec: c.codec, encoder: c.encoder, hdrFix: c.hdrFix, sharpen: c.sharpen, twoPass: c.twoPass,
    suffix: c.suffix || (c.preset === 'tiktok' ? 'tiktok' : 'swiftql'), preview: !!S.preview,
  };
}

function startQueue() {
  if (running) return;
  const waiting = tabItems().filter((i) => i.state === 'waiting');
  if (!waiting.length) return;
  running = true;
  stopping = false;
  batch = { done: 0, failed: 0, total: waiting.length, mode: S.tab };
  items.forEach(renderItem);
  if (S.preview && batch.mode !== 'quick') invoke('open_preview').catch(() => {});
  next();
}

/* The preview window (preview.html) listens for these. */
function previewJob() {
  if (!current || batch.mode === 'quick') return null;
  return { id: current.jobId, name: current.name, i: batch.done + batch.failed + 1, n: batch.total,
    accent: S.accent, progress: current.progress };
}

async function next() {
  const it = stopping ? null : items.find((i) => i.mode === batch.mode && i.state === 'waiting' && i.info);
  if (!it) return finishQueue();
  current = it;
  it.jobId = jobSeq++;
  it.state = 'running';
  it.pct = 0;
  it.progress = null;
  renderItem(it);
  updateQueue();
  setStatus(`Video ${batch.done + batch.failed + 1} of ${batch.total}`);
  if (batch.mode !== 'quick') emit('preview-job', previewJob()).catch(() => {});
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
  if (batch.mode !== 'quick') emit('preview-finished', { done, failed, stopped: done + failed < batch.total }).catch(() => {});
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
  addHistory(it, data);
  renderItem(it);
  updateQueue();
  next();
}

function onError({ id, data }) {
  const it = byJob(id);
  if (it) jobFailed(it, data);
}

/* ---------------- stats ---------------- */

const ST_KEEP = 60;
const stHist = {};
let stTimer = 0;
let stBusy = false;

function stCard(grid, key, name) {
  const c = h('div', 'st-card');
  c.id = 'st-' + key;
  const top = h('div', 'st-top');
  top.append(h('span', 'st-name', name), h('span', 'st-val', '-'));
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'st-spark');
  svg.setAttribute('viewBox', `0 0 ${ST_KEEP - 1} 100`);
  svg.setAttribute('preserveAspectRatio', 'none');
  for (const cls of ['bl', 'ar', 'ln']) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('class', cls);
    svg.append(p);
  }
  svg.firstChild.setAttribute('d', `M0,99L${ST_KEEP - 1},99`);
  c.append(top, svg, h('div', 'st-sub', ''));
  $(grid).append(c);
}

function stSet(key, pct, val, sub) {
  const c = $('#st-' + key);
  const list = (stHist[key] ||= []);
  list.push(Math.max(0, Math.min(100, pct || 0)));
  if (list.length > ST_KEEP) list.shift();
  c.querySelector('.st-val').textContent = val;
  c.querySelector('.st-sub').textContent = sub;
  const off = ST_KEEP - list.length;
  const pts = list.map((v, i) => `${off + i},${(100 - v).toFixed(1)}`);
  const [ln, ar] = [c.querySelector('.ln'), c.querySelector('.ar')];
  ln.setAttribute('d', 'M' + pts.join('L'));
  ar.setAttribute('d', `M${off},100L${pts.join('L')}L${ST_KEEP - 1},100Z`);
}

const fmtGB = (b) => (b / 1073741824).toFixed(b >= 10737418240 ? 0 : 1) + ' GB';
const fmtMem = (b) => (b >= 1073741824 ? fmtGB(b) : Math.round(b / 1048576) + ' MB');
const fmtPct = (v) => (v >= 10 ? Math.round(v) : (Math.round(v * 10) / 10)) + '%';

function renderStats(st) {
  stSet('cpu', st.cpu, fmtPct(st.cpu), plural(st.cores, 'core', 'cores'));
  const memPct = st.memTotal ? (st.memUsed / st.memTotal) * 100 : 0;
  stSet('mem', memPct, fmtPct(memPct), `${fmtGB(st.memUsed)} of ${fmtGB(st.memTotal)}`);
  const g = st.gpu;
  $('#st-gpu').hidden = !g;
  if (g) {
    const bits = [`${fmtMem(g.memUsed)} of ${fmtGB(g.memTotal)}`];
    if (g.temp != null) bits.push(`${Math.round(g.temp)}°C`);
    stSet('gpu', g.util, fmtPct(g.util), bits.join(', '));
    $('#st-gpu .st-name').textContent = g.name.replace(/^NVIDIA (GeForce )?/, '') || 'GPU';
  }
  stSet('win', st.app.cpu, fmtPct(st.app.cpu), `${fmtMem(st.app.mem)} memory`);
  const ff = st.ffmpeg;
  stSet('ff', ff.cpu, ff.count ? fmtPct(ff.cpu) : 'Idle',
    ff.count ? `${fmtMem(ff.mem)} memory` : 'Starts when you render');
  const totPct = st.app.cpu + ff.cpu;
  stSet('tot', totPct, fmtPct(totPct), `${fmtMem(st.app.mem + ff.mem)} memory`);
  renderStatsJob();
}

function renderStatsJob() {
  const el = $('#st-job');
  el.textContent = '';
  if (!current) { el.textContent = running ? 'Getting the next video ready...' : 'Nothing is rendering right now.'; return; }
  const p = current.progress;
  el.append('Rendering ', h('b', '', current.name));
  const bits = [`${Math.floor(current.pct || 0)}%`];
  if (p?.speed) bits.push(`${p.speed.toFixed(2)}x speed`);
  if (p?.passes > 1) bits.push(`pass ${p.pass} of ${p.passes}`);
  if (p?.encoder) bits.push(p.encoder);
  el.append(', ' + bits.join(', '));
}

async function pollStats() {
  if (stBusy) return;
  stBusy = true;
  try { renderStats(await invoke('get_stats')); } catch { /* keep the last numbers */ }
  stBusy = false;
}

function openStats() {
  const d = $('#dlg-stats');
  if (!$('#st-cpu')) {
    stCard('#st-pc', 'cpu', 'CPU');
    stCard('#st-pc', 'mem', 'Memory');
    stCard('#st-pc', 'gpu', 'GPU');
    stCard('#st-app', 'tot', 'Total');
    stCard('#st-app', 'win', 'App window');
    stCard('#st-app', 'ff', 'FFmpeg render');
    $('#st-gpu').hidden = true;
  }
  d.showModal();
  pollStats();
  clearInterval(stTimer);
  stTimer = setInterval(pollStats, 1000);
}

/* ---------------- history ---------------- */

const HISTORY_MAX = 100;
let histTab = 'convert';

function addHistory(it, r) {
  const list = S.history[it.mode];
  if (!list) return;
  list.unshift({ name: it.name, input: it.path, output: r.output, size: r.size || 0, at: Date.now() });
  if (list.length > HISTORY_MAX) list.length = HISTORY_MAX;
  save();
  if ($('#dlg-history').open) renderHistory();
}

function fmtWhen(ms) {
  const d = new Date(ms), now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Today ${time}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday ${time}`;
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

function openHistory() {
  histTab = S.tab;
  renderHistory();
  $('#dlg-history').showModal();
}

function renderHistory() {
  segSet('h-tab', histTab);
  const list = S.history[histTab];
  const ul = $('#h-list');
  ul.textContent = '';
  $('#h-empty').hidden = list.length > 0;
  $('#h-empty').textContent = `Nothing finished on the ${VERB_NAME[histTab]} tab yet.`;
  $('#h-clear').disabled = !list.length;
  for (const e of list) {
    const li = h('li', 'h-item');
    const main = h('div', 'h-main');
    const name = h('div', 'h-name', baseName(e.output));
    name.title = e.output;
    main.append(name, h('div', 'h-meta', `${fmtWhen(e.at)}, ${fmtSize(e.size)}, from ${e.name}`));
    const acts = h('div', 'h-acts');
    const b1 = h('button', null, 'Play');
    b1.addEventListener('click', () => invoke('open_file', { path: e.output }).catch(flashStatus));
    const b2 = h('button', null, 'Show in folder');
    b2.addEventListener('click', () => invoke('reveal', { path: e.output }).catch(flashStatus));
    acts.append(b1, b2);
    li.append(main, acts);
    ul.append(li);
  }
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

/* ---------------- accent color picker ---------------- */

const clamp01 = (x) => Math.min(1, Math.max(0, x));

function normHex(s, allowShort = true) {
  s = String(s || '').trim().replace(/^#/, '');
  if (allowShort && /^[0-9a-f]{3}$/i.test(s)) s = s.split('').map((c) => c + c).join('');
  return /^[0-9a-f]{6}$/i.test(s) ? `#${s.toLowerCase()}` : null;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hsvToHex(hue, s, v) {
  const f = (n) => {
    const k = (n + hue / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255);
  };
  return `#${[f(5), f(3), f(1)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

function hexToHsv(hex) {
  const [r, g, b] = hexToRgb(hex).map((x) => x / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let hue = 0;
  if (d) {
    if (max === r) hue = ((g - b) / d) % 6;
    else if (max === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return { h: hue, s: max ? d / max : 0, v: max };
}

// Picker position. Kept separately so the hue survives dragging to grey or black.
let pk = { h: 210, s: 0.58, v: 1 };

function renderAccents() {
  const box = $('#s-accent');
  box.textContent = '';
  for (const a of ACCENTS) {
    const b = h('button');
    b.type = 'button';
    b.style.color = a.color;
    b.style.background = a.color;
    b.setAttribute('aria-label', `${a.name} (${a.color})`);
    b.dataset.v = a.color;
    b.addEventListener('click', () => setAccent(a.color));
    box.append(b);
  }
}

function setAccent(hex, from = '') {
  hex = normHex(hex) || DEFAULT_ACCENT;
  S.accent = hex;
  const [r, g, b] = hexToRgb(hex);
  const root = document.documentElement.style;
  root.setProperty('--accent', hex);
  root.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, .18)`);
  root.setProperty('--accent-ink', (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.55 ? '#06121f' : '#ffffff');
  if (from !== 'picker') {
    const n = hexToHsv(hex);
    pk = { h: n.s && n.v ? n.h : pk.h, s: n.s, v: n.v };
  }
  drawPicker(from);
  save();
}

function drawPicker(from = '') {
  const sv = $('#pk-sv');
  sv.style.setProperty('--sv-hue', `hsl(${pk.h}, 100%, 50%)`);
  sv.setAttribute('aria-valuetext', `saturation ${Math.round(pk.s * 100)}%, brightness ${Math.round(pk.v * 100)}%`);
  const dot = $('#pk-dot');
  dot.style.left = `${pk.s * 100}%`;
  dot.style.top = `${(1 - pk.v) * 100}%`;
  const hue = $('#pk-hue');
  if (from !== 'hue') hue.value = String(Math.round(pk.h));
  hue.style.setProperty('--hue-c', `hsl(${pk.h}, 100%, 50%)`);
  const hx = $('#pk-hex');
  if (from !== 'hex') {
    hx.value = S.accent;
    hx.classList.remove('bad');
  }
  for (const b of $$('#s-accent button')) b.classList.toggle('on', b.dataset.v === S.accent);
}

function bindPicker() {
  const sv = $('#pk-sv');
  const fromPicker = () => setAccent(hsvToHex(pk.h, pk.s, pk.v), 'picker');
  const moveTo = (e) => {
    const r = sv.getBoundingClientRect();
    pk.s = clamp01((e.clientX - r.left) / r.width);
    pk.v = 1 - clamp01((e.clientY - r.top) / r.height);
    fromPicker();
  };
  sv.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    sv.setPointerCapture(e.pointerId);
    sv.classList.add('dragging');
    moveTo(e);
  });
  sv.addEventListener('pointermove', (e) => { if (sv.hasPointerCapture(e.pointerId)) moveTo(e); });
  const end = () => sv.classList.remove('dragging');
  sv.addEventListener('pointerup', end);
  sv.addEventListener('pointercancel', end);
  sv.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (!d) return;
    e.preventDefault();
    pk.s = clamp01(pk.s + d[0]);
    pk.v = clamp01(pk.v + d[1]);
    fromPicker();
  });
  $('#pk-hue').addEventListener('input', (e) => {
    pk.h = Number(e.target.value);
    setAccent(hsvToHex(pk.h, pk.s, pk.v), 'hue');
  });
  const hx = $('#pk-hex');
  // Live while typing or pasting: a full 6 digit code applies right away, with or without #.
  hx.addEventListener('input', () => {
    const v = normHex(hx.value, false);
    hx.classList.toggle('bad', !v && hx.value.replace(/^\s*#?/, '').length >= 6);
    if (v) setAccent(v, 'hex');
  });
  hx.addEventListener('change', () => {
    const v = normHex(hx.value);
    if (v) setAccent(v);
    else drawPicker();
  });
  hx.addEventListener('keydown', (e) => { if (e.key === 'Enter') hx.blur(); });
  hx.addEventListener('focus', () => hx.select());
  $('#pk-reset').addEventListener('click', () => setAccent(DEFAULT_ACCENT));
}

let materialBusy = false;
async function setMaterial(m, apply = true) {
  if (!MATERIAL_NOTES[m]) m = 'acrylic'; // old settings: liquid/mica/tabbed
  if (materialBusy) { segSet('s-material', S.material); return; }
  S.material = m;
  segSet('s-material', m);
  let ok = m !== 'off';
  if (apply) {
    // Windows redraws the whole window when the glass changes, so cover it with a loading card.
    materialBusy = true;
    const dlg = $('#dlg-settings');
    dlg.classList.add('busy');
    $('#s-busy-text').textContent = m === 'off' ? 'Turning window glass off' : 'Turning on acrylic glass';
    const wait = new Promise((r) => setTimeout(r, 650));
    ok = await invoke('set_material', { material: m }).catch(() => false);
    await wait;
    dlg.classList.remove('busy');
    materialBusy = false;
  }
  document.body.classList.toggle('solid', !ok);
  $('#s-material-note').textContent = m === 'acrylic' && !ok
    ? 'Acrylic is not available on this version of Windows, so a solid background is used.'
    : MATERIAL_NOTES[m];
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

const GEAR_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M10.08 4.85L10.44 2.12L13.56 2.12L13.92 4.85A7.4 7.4 0 0 1 15.70 5.59L17.88 3.91L20.09 6.12L18.41 8.30A7.4 7.4 0 0 1 19.15 10.08L21.88 10.44L21.88 13.56L19.15 13.92A7.4 7.4 0 0 1 18.41 15.70L20.09 17.88L17.88 20.09L15.70 18.41A7.4 7.4 0 0 1 13.92 19.15L13.56 21.88L10.44 21.88L10.08 19.15A7.4 7.4 0 0 1 8.30 18.41L6.12 20.09L3.91 17.88L5.59 15.70A7.4 7.4 0 0 1 4.85 13.92L2.12 13.56L2.12 10.44L4.85 10.08A7.4 7.4 0 0 1 5.59 8.30L3.91 6.12L6.12 3.91L8.30 5.59A7.4 7.4 0 0 1 10.08 4.85Z"/><circle cx="12" cy="12" r="3"/></svg>';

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
  $('#btn-clear').addEventListener('click', () => tabItems().filter((i) => i.state === 'done' || i.state === 'error').forEach(removeItem));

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
  $('#btn-history').addEventListener('click', openHistory);
  $('#btn-stats').addEventListener('click', openStats);
  $('#st-close').addEventListener('click', () => $('#dlg-stats').close());
  $('#dlg-stats').addEventListener('close', () => clearInterval(stTimer));
  $('#s-preview').addEventListener('change', (e) => { S.preview = e.target.checked; save(); });
  listen('preview-hello', () => {
    emit('preview-state', running ? { job: previewJob() } : { job: null }).catch(() => {});
  });
  segBind('h-tab', (v) => { histTab = v; renderHistory(); });
  $('#h-close').addEventListener('click', () => $('#dlg-history').close());
  $('#h-clear').addEventListener('click', () => { S.history[histTab] = []; save(); renderHistory(); });

  // A click on the dimmed backdrop closes a sheet (not the quit question). Clicks inside the
  // sheet's box, padding included, never do, and neither does a drag that started inside it.
  for (const d of $$('dialog.sheet')) {
    if (d.id === 'dlg-quit') continue;
    const outside = (e) => {
      const r = d.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let downOutside = false;
    d.addEventListener('pointerdown', (e) => { downOutside = e.target === d && outside(e); });
    d.addEventListener('click', (e) => {
      if (downOutside && e.target === d && outside(e) && !d.classList.contains('busy')) d.close();
      downOutside = false;
    });
  }

  // No browser right-click menu (Back, Reload, Inspect...). Text fields keep copy and paste.
  addEventListener('contextmenu', (e) => {
    if (!e.target.closest('input[type="text"], textarea, pre')) e.preventDefault();
  });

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

/* ---------------- glass dropdown ---------------- */
// Native <select> popups can't be styled in WebView2, so each one is swapped for a button plus a glass
// listbox. It keeps .value and fires 'change' like a select, so the bind/sync code stays the same.

let closeOpenDropdown = null;

function glassSelect(sel) {
  const opts = [...sel.options].map((o) => ({ v: o.value, t: o.textContent }));
  const btn = h('button', 'dd');
  btn.type = 'button';
  btn.id = sel.id;
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  const lbl = sel.closest('.row')?.querySelector('.lbl');
  if (lbl) btn.setAttribute('aria-label', lbl.textContent.trim());
  const val = h('span', 'dd-val');
  btn.append(val);
  btn.insertAdjacentHTML('beforeend', '<svg class="dd-chev" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4"/></svg>');

  let value = sel.value;
  let pop = null;
  let active = 0;
  let typed = '';
  let typedAt = 0;
  const show = () => { val.textContent = (opts.find((o) => o.v === value) || opts[0]).t; };
  Object.defineProperty(btn, 'value', {
    get: () => value,
    set: (v) => {
      v = String(v);
      if (opts.some((o) => o.v === v)) { value = v; show(); }
    },
  });

  const setActive = (i) => {
    active = (i + opts.length) % opts.length;
    [...pop.children].forEach((el, k) => el.classList.toggle('active', k === active));
    pop.setAttribute('aria-activedescendant', pop.children[active].id);
  };

  const close = (refocus = false) => {
    if (!pop) return;
    const p = pop;
    pop = null;
    closeOpenDropdown = null;
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('open');
    p.classList.remove('in');
    p.classList.add('out');
    setTimeout(() => p.remove(), 140);
    if (refocus) btn.focus();
  };

  const pick = (v) => {
    const changed = v !== value;
    btn.value = v;
    close(true);
    if (changed) btn.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const place = () => {
    const r = btn.getBoundingClientRect();
    const w = Math.max(r.width, 168);
    const ph = pop.offsetHeight;
    const left = Math.min(Math.max(8, r.right - w), innerWidth - w - 8);
    const up = innerHeight - r.bottom < ph + 12 && r.top > ph + 12;
    pop.style.width = `${w}px`;
    pop.style.left = `${left}px`;
    pop.style.top = `${up ? r.top - ph - 6 : r.bottom + 6}px`;
    pop.classList.toggle('up', up);
  };

  const onKey = (e) => {
    if (e.key === 'ArrowDown') setActive(active + 1);
    else if (e.key === 'ArrowUp') setActive(active - 1);
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(opts.length - 1);
    else if (e.key === 'Enter' || e.key === ' ') pick(opts[active].v);
    else if (e.key === 'Escape') close(true);
    else if (e.key === 'Tab') { close(true); return; }
    else if (e.key.length === 1) {
      const now = Date.now();
      typed = (now - typedAt > 700 ? '' : typed) + e.key.toLowerCase();
      typedAt = now;
      const i = opts.findIndex((o) => o.t.toLowerCase().startsWith(typed));
      if (i >= 0) setActive(i);
    } else return;
    e.preventDefault();
  };

  const open = () => {
    if (closeOpenDropdown) closeOpenDropdown();
    pop = h('div', 'dd-pop');
    pop.setAttribute('role', 'listbox');
    pop.tabIndex = -1;
    if (lbl) pop.setAttribute('aria-label', lbl.textContent.trim());
    opts.forEach((o, i) => {
      const el = h('div', 'dd-opt', o.t);
      el.id = `${btn.id}-opt${i}`;
      el.setAttribute('role', 'option');
      el.setAttribute('aria-selected', String(o.v === value));
      el.addEventListener('pointermove', () => { if (active !== i) setActive(i); });
      el.addEventListener('click', () => pick(o.v));
      pop.append(el);
    });
    pop.addEventListener('keydown', onKey);
    document.body.append(pop);
    place();
    setActive(Math.max(0, opts.findIndex((o) => o.v === value)));
    btn.setAttribute('aria-expanded', 'true');
    btn.classList.add('open');
    pop.focus({ preventScroll: true });
    requestAnimationFrame(() => pop && pop.classList.add('in'));
    closeOpenDropdown = close;
  };

  btn.addEventListener('click', () => (pop ? close(true) : open()));
  btn.addEventListener('keydown', (e) => {
    if (!pop && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); open(); }
  });
  sel.replaceWith(btn);
  show();
}

function initDropdowns() {
  $$('select').forEach(glassSelect);
  const dismiss = (e) => {
    if (!closeOpenDropdown) return;
    const t = e.target;
    if (t instanceof Element && (t.closest('.dd-pop') || t.closest('.dd.open'))) return;
    closeOpenDropdown();
  };
  document.addEventListener('pointerdown', dismiss, true);
  document.addEventListener('scroll', dismiss, true);
  addEventListener('resize', () => closeOpenDropdown && closeOpenDropdown());
  addEventListener('blur', () => closeOpenDropdown && closeOpenDropdown());
}

async function boot() {
  initDropdowns();
  initTooltips();
  wire();
  renderPresets();
  renderAccents();
  bindPicker();
  bindConvert();
  bindQuick();
  bindBlur();
  PROFILE_KINDS.forEach(bindProfileBar);
  $('#pf-name').addEventListener('input', pfDialogCheck);
  $('#pf-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitProfileDialog(); } });
  $('#pf-save').addEventListener('click', submitProfileDialog);
  $('#pf-cancel').addEventListener('click', () => $('#dlg-profile').close());

  let init = {};
  try {
    init = await invoke('init');
  } catch (e) {
    flashStatus(`Could not start: ${e}`);
  }
  if (init.caps) caps = init.caps;
  if (Array.isArray(init.videoExts) && init.videoExts.length) videoExts = init.videoExts.map((x) => x.toLowerCase());
  hasFfmpeg = init.ffmpeg !== false;
  merge(S, init.settings); // in place: the control handlers hold references into S
  // One-time switch to the new defaults: no window glass, no iPhone color fix, TikTok preset.
  const migrated = (S.defaultsV || 0) < DEFAULTS_V;
  if (migrated) {
    S.material = 'off';
    S.convert.hdrFix = false;
    S.blur.hdrFix = false;
    const tt = PRESETS.find((p) => p.id === 'tiktok');
    if (tt) Object.assign(S.convert, tt.v, { preset: 'tiktok' });
    S.defaultsV = DEFAULTS_V;
  }
  if (!['convert', 'quick', 'blur'].includes(S.tab)) S.tab = 'convert';
  for (const k of ['convert', 'quick', 'blur']) {
    const l = S.history[k];
    S.history[k] = Array.isArray(l) ? l.filter((e) => e && typeof e.output === 'string').slice(0, HISTORY_MAX) : [];
  }
  if (!caps.minterpolate) S.blur.interpolateFps = 0;
  if (![0.25, 0.5, 1, 1.5, 2].includes(S.blur.timescale)) S.blur.timescale = 1;
  const clampTo = (v, lo, hi, d) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  S.blur.brightness = clampTo(S.blur.brightness, -0.5, 0.5, 0);
  S.blur.contrast = clampTo(S.blur.contrast, 0.5, 1.5, 1);
  S.blur.saturation = clampTo(S.blur.saturation, 0, 2, 1);
  for (const k of PROFILE_KINDS) {
    const l = S.profiles[k];
    S.profiles[k] = Array.isArray(l)
      ? l.filter((p) => p && typeof p.name === 'string' && p.name.trim() && p.v && typeof p.v === 'object').slice(0, PROFILE_MAX)
      : [];
    if (!findProfile(k, S.activeProfile[k])) S.activeProfile[k] = '';
  }

  syncConvert();
  syncBlur();
  updateProfileBars();
  $('#q-suffix').value = S.quick.suffix;
  $('#s-notify').checked = S.notify;
  $('#s-preview').checked = S.preview;
  const oldAccent = ACCENTS.find((a) => a.id === S.accent);
  setAccent(oldAccent ? oldAccent.color : S.accent);
  setMaterial(S.material, migrated); // the backend already applied the saved one at startup
  renderAbout(init);
  updateDest();
  updateQueue();

  document.body.classList.remove('booting');
  requestAnimationFrame(() => setTab(S.tab, false));

  if (!hasFfmpeg) $('#dlg-noff').showModal();
  if (init.files && init.files.length) addFiles(init.files);
}

boot();
