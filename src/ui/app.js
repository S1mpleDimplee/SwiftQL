'use strict';
const $ = (s) => document.querySelector(s);
const PRESETS = {
  balanced: { shortSide: 1080, bitrate: 16, hint: 'Sharp 1080p at a moderate size. Good for most uploads.' },
  boost: { shortSide: 1440, bitrate: 30, hint: 'Upscales to 1440p with a high bitrate, so TikTok has more to work with.' },
  max: { shortSide: 2160, bitrate: 60, hint: '4K and a very high bitrate. Big files, slowest.' },
};
let S = {}, enc = { nvenc: false, hevcNvenc: false, x264: true }, platform = 'win32';
let items = [], running = false, stopAll = false, seq = 0;

const ICON = {
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  x: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/></svg>',
  folder: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M1.5 4.500a1 1 0 0 1 1-1h3.200l1.500 1.700h6.300a1 1 0 0 1 1 1v6.300a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z"/></svg>',
  play: '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M4.500 2.700v10.600L13 8z"/></svg>',
  info: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="6.2"/><path d="M8 7.200v4M8 4.800v.1"/></svg>',
};
$('#btn-settings').innerHTML = ICON.gear;

const fmtSize = (b) => b >= 1e9 ? (b / 1e9).toFixed(2) + ' GB' : (b / 1e6).toFixed(b >= 1e8 ? 0 : 1) + ' MB';
const fmtTime = (s) => { s = Math.round(s); const m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : m ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`; };
const base = (p) => p.split(/[\\/]/).pop();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function save(p) { Object.assign(S, p); window.sq.setSettings(p); }

/* ---------- settings -> UI ---------- */
function setSeg(el, v) { el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === v)); }
function fillRange(r) { r.style.setProperty('--fill', ((r.value - r.min) / (r.max - r.min) * 100) + '%'); }

function encoderOptions() {
  const sel = $('#encoder'); const cur = S.encoder;
  const opts = [['auto', enc.nvenc ? 'Automatic (NVIDIA GPU)' : 'Automatic (CPU)']];
  if (enc.nvenc) opts.push(['h264_nvenc', 'NVIDIA GPU · H.264 (fast)']);
  if (enc.hevcNvenc) opts.push(['hevc_nvenc', 'NVIDIA GPU · HEVC (smaller)']);
  opts.push(['libx264', 'CPU · H.264 (best quality per MB)']);
  sel.innerHTML = opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  sel.value = opts.some(([v]) => v === cur) ? cur : 'auto';
  const gpu = enc.nvenc;
  $('#enc-hint').textContent = gpu ? 'NVIDIA GPU detected. Conversions will be very fast.' : 'No NVIDIA GPU encoder found. Using the CPU, which is slower.';
  updateTwoPass();
}
function effEncoder() { return S.encoder === 'auto' ? (enc.nvenc ? 'h264_nvenc' : 'libx264') : S.encoder; }
function updateTwoPass() {
  const cpu = effEncoder() === 'libx264';
  $('#twopass').disabled = !cpu;
  $('#twopass').checked = cpu && S.twoPass;
}

function paint() {
  setSeg($('#preset'), S.preset);
  $('#preset-hint').textContent = PRESETS[S.preset]?.hint || 'Custom settings.';
  $('#res').value = String(S.shortSide);
  $('#bitrate').value = S.bitrate; fillRange($('#bitrate'));
  $('#bitrate-out').textContent = S.bitrate + ' Mbps';
  $('#sharpen').checked = S.sharpen; $('#hdr').checked = S.hdrToSdr;
  updateTwoPass();
  document.body.classList.remove('look-glass', 'look-solid', 'accent-blue', 'accent-sky', 'accent-indigo');
  document.body.classList.add('look-' + S.look, 'accent-' + S.accent);
  document.body.classList.toggle('mat', S.material !== 'none' && platform === 'win32');
  setSeg($('#look'), S.look); setSeg($('#material'), S.material);
  document.querySelectorAll('#accent button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.accent));
  $('#notify').checked = S.notify;
  $('#dest-label').textContent = S.destDir || 'Same folder as the original';
  $('#dest-label').title = S.destDir;
  renderSummary(); refreshEstimates();
}

/* ---------- queue ---------- */
function opts(info) {
  return { encoder: S.encoder, bitrateMbps: S.bitrate, shortSide: S.shortSide, sharpen: S.sharpen, hdrToSdr: S.hdrToSdr,
    twoPass: S.twoPass, hasAudio: info.hasAudio, audioKbps: 192, cpuPreset: 'slow', fps: 0 };
}
function outDims(info) {
  if (!S.shortSide) return null;
  const portrait = info.height >= info.width, s = Math.min(info.width, info.height);
  const long = Math.round(Math.max(info.width, info.height) * S.shortSide / s / 2) * 2;
  return portrait ? [S.shortSide, long] : [long, S.shortSide];
}
function estSize(info) { return (S.bitrate * 1e6 + (info.hasAudio ? 192e3 : 0)) / 8 * info.duration; }

function sub(it) {
  const i = it.info;
  if (it.state === 'probing') return 'Reading…';
  if (it.state === 'error') return esc(it.error || 'Failed');
  if (it.state === 'done') return `<b>${esc(fmtSize(it.size))}</b> · ${(it.size / i.size).toFixed(1)}× the original · ${esc(base(it.output))}`;
  const d = outDims(i);
  const est = estSize(i);
  const ratio = est / i.size;
  return `${i.width}×${i.height} · ${fmtTime(i.duration)} · ${fmtSize(i.size)} → ${d ? d.join('×') : 'same size'}, about <b>${fmtSize(est)}</b>` +
    (ratio < 1 ? ' <span style="color:var(--warn)">(smaller than the original)</span>' : '');
}
function render(it) {
  let li = it.el;
  if (!li) { li = it.el = document.createElement('li'); li.className = 'item'; $('#list').append(li); }
  li.dataset.state = it.state;
  const st = { probing: '', queued: 'Waiting', encoding: `<span class="pct">${Math.round((it.pct || 0) * 100)}%</span>${it.eta != null ? fmtTime(it.eta) + ' left' : 'Starting…'}${it.pass ? ' · pass ' + it.pass : ''}`,
    done: 'Done', error: 'Failed', cancelled: 'Cancelled' }[it.state] ?? '';
  const act = [];
  if (it.state === 'done') act.push(`<button class="icon" data-a="play" title="Play">${ICON.play}</button><button class="icon" data-a="show" title="Show in folder">${ICON.folder}</button>`);
  if (it.state === 'error' && it.log) act.push(`<button class="icon" data-a="log" title="Details">${ICON.info}</button>`);
  act.push(`<button class="icon" data-a="rm" title="${it.state === 'encoding' ? 'Cancel' : 'Remove'}">${ICON.x}</button>`);
  li.innerHTML = `<div class="thumb">${it.thumb ? `<img src="${it.thumb}" alt="">` : ''}</div>
    <div class="meta"><div class="name" title="${esc(it.path)}">${esc(base(it.path))}</div><div class="sub">${it.info || it.error ? sub(it) : 'Reading…'}</div><div class="bar-track"><i style="width:${Math.round((it.pct || 0) * 100)}%"></i></div></div>
    <div class="status">${st}</div><div class="actions">${act.join('')}</div>`;
}
function renderSummary() {
  const el = $('#summary'); const q = items.filter((i) => i.state === 'queued');
  $('#empty').classList.toggle('hide', items.length > 0);
  if (running) { el.textContent = `Converting ${items.filter((i) => i.state === 'done').length + 1} of ${items.filter((i) => ['queued', 'encoding', 'done'].includes(i.state)).length}…`; }
  else if (!q.length) el.textContent = items.length ? 'Nothing waiting.' : '';
  else {
    const tot = q.reduce((a, i) => a + estSize(i.info), 0);
    el.innerHTML = `<b>${q.length}</b> video${q.length > 1 ? 's' : ''} ready · about <b>${fmtSize(tot)}</b> total`;
  }
  const go = $('#go'); go.textContent = running ? 'Stop' : 'Convert'; go.classList.toggle('danger', running);
  go.classList.toggle('primary', !running); go.disabled = !running && !q.length;
  $('#clear').disabled = !items.some((i) => ['done', 'error', 'cancelled'].includes(i.state));
}
function refreshEstimates() { for (const it of items) if (['queued', 'error'].includes(it.state) && it.info) render(it); renderSummary(); }

async function addPaths(paths) {
  for (const p of paths) {
    if (items.some((i) => i.path === p && i.state !== 'done')) continue;
    if (!(await window.sq.isVideo(p))) continue;
    const it = { id: 'j' + (++seq), path: p, state: 'probing' };
    items.push(it); render(it); renderSummary();
    window.sq.probe(p).then(async (r) => {
      if (!r.ok) { it.state = 'error'; it.error = r.error; }
      else {
        it.info = r.info; it.state = 'queued'; render(it);
        window.sq.thumb(p, r.info.duration).then((t) => { it.thumb = t; render(it); });
      }
      render(it); renderSummary();
    });
  }
}

async function runQueue() {
  running = true; stopAll = false; renderSummary();
  for (const it of items) {
    if (stopAll) break;
    if (it.state !== 'queued') continue;
    it.state = 'encoding'; it.pct = 0; it.eta = null; it.pass = 0; render(it); renderSummary();
    const r = await window.sq.encode({ id: it.id, input: it.path, info: it.info, opts: opts(it.info) });
    if (r.ok) { it.state = 'done'; it.output = r.output; it.size = r.size; it.pct = 1; }
    else if (r.cancelled) { it.state = it.removed ? 'removed' : 'queued'; it.pct = 0; }
    else { it.state = 'error'; it.error = r.error; it.log = r.log; }
    if (it.state === 'removed') { items = items.filter((x) => x !== it); it.el?.remove(); } else render(it);
    renderSummary();
  }
  running = false; renderSummary();
}

window.sq.onProgress((d) => {
  const it = items.find((i) => i.id === d.id); if (!it || it.state !== 'encoding') return;
  it.pct = d.pct; it.eta = d.etaSec; it.pass = d.pass > 0 && d.pass < 3 && S.twoPass && effEncoder() === 'libx264' ? d.pass : 0;
  const li = it.el; if (!li) return;
  li.querySelector('.bar-track i').style.width = (d.pct * 100).toFixed(1) + '%';
  li.querySelector('.status').innerHTML = `<span class="pct">${Math.round(d.pct * 100)}%</span>${d.etaSec != null ? fmtTime(d.etaSec) + ' left' : 'Working…'}${it.pass ? ' · pass ' + it.pass : ''}`;
});

$('#list').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-a]'); if (!b) return;
  const it = items.find((i) => i.el === b.closest('.item')); if (!it) return;
  const a = b.dataset.a;
  if (a === 'rm') {
    if (it.state === 'encoding') { it.removed = true; window.sq.cancel(it.id); return; }
    items = items.filter((x) => x !== it); it.el.remove(); renderSummary();
  } else if (a === 'show') {
    if (await window.sq.exists(it.output)) window.sq.show(it.output); else { it.state = 'error'; it.error = 'The converted file was moved or deleted.'; render(it); }
  } else if (a === 'play') window.sq.open(it.output);
  else if (a === 'log') { $('#logtext').textContent = it.log; $('#logdlg').showModal(); }
});

$('#go').onclick = () => {
  if (running) { stopAll = true; const cur = items.find((i) => i.state === 'encoding'); if (cur) window.sq.cancel(cur.id); }
  else runQueue();
};
$('#clear').onclick = () => { items = items.filter((i) => { const gone = ['done', 'error', 'cancelled'].includes(i.state); if (gone) i.el?.remove(); return !gone; }); renderSummary(); };

/* ---------- adding files ---------- */
$('#drop').onclick = async () => addPaths(await window.sq.pickFiles());
$('#drop').onkeydown = async (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); addPaths(await window.sq.pickFiles()); } };
let dragDepth = 0;
addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('#veil').classList.add('on'); });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#veil').classList.remove('on'); } });
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; $('#veil').classList.remove('on');
  addPaths([...e.dataTransfer.files].map((f) => window.sq.pathFor(f)).filter(Boolean));
});

/* ---------- controls ---------- */
$('#preset').onclick = (e) => {
  const v = e.target.closest('button')?.dataset.v; if (!v) return;
  const p = PRESETS[v]; save({ preset: v, shortSide: p.shortSide, bitrate: p.bitrate }); paint();
};
$('#res').onchange = (e) => { save({ shortSide: +e.target.value, preset: 'custom' }); paint(); };
$('#bitrate').oninput = (e) => { fillRange(e.target); $('#bitrate-out').textContent = e.target.value + ' Mbps'; S.bitrate = +e.target.value; S.preset = 'custom'; setSeg($('#preset'), ''); $('#preset-hint').textContent = 'Custom settings.'; refreshEstimates(); };
$('#bitrate').onchange = (e) => { save({ bitrate: +e.target.value, preset: 'custom' }); };
$('#encoder').onchange = (e) => { save({ encoder: e.target.value }); updateTwoPass(); };
$('#sharpen').onchange = (e) => save({ sharpen: e.target.checked });
$('#hdr').onchange = (e) => save({ hdrToSdr: e.target.checked });
$('#twopass').onchange = (e) => save({ twoPass: e.target.checked });

/* settings dialog */
$('#btn-settings').onclick = () => $('#settings').showModal();
$('#s-close').onclick = () => $('#settings').close();
$('#l-close').onclick = () => $('#logdlg').close();
document.querySelectorAll('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));
$('#look').onclick = (e) => { const v = e.target.closest('button')?.dataset.v; if (v) { save({ look: v }); paint(); } };
$('#material').onclick = (e) => { const v = e.target.closest('button')?.dataset.v; if (v) { save({ material: v }); paint(); } };
$('#accent').onclick = (e) => { const v = e.target.closest('button')?.dataset.v; if (v) { save({ accent: v }); paint(); } };
$('#notify').onchange = (e) => save({ notify: e.target.checked });
$('#dest-pick').onclick = async () => { const d = await window.sq.pickFolder(); if (d) { save({ destDir: d }); paint(); } };
$('#dest-reset').onclick = () => { save({ destDir: '' }); paint(); };

/* window */
$('#w-min').onclick = () => window.sq.win('min');
$('#w-max').onclick = () => window.sq.win('max');
$('#w-close').onclick = () => window.sq.win('close');

window.sq.onEncoders((e) => { enc = e; encoderOptions(); paint(); });

(async function init() {
  const r = await window.sq.init();
  S = r.settings; enc = r.encoders; platform = r.platform;
  if (platform !== 'win32') $('#material-field').hidden = true;
  $('#about').textContent = `SwiftQL ${r.version} · MIT licence · converts with FFmpeg (GPL).`;
  encoderOptions(); paint();
})();
