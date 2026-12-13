// Liquid glass on the GPU: a WebGL2 port of the glass shader from MasterKPG/rust-glass (MIT/Apache-2.0).
// One canvas behind the page draws a soft backdrop and a lens for every panel. It only draws when
// something on screen moved (layout, scroll, hover, animation), so the GPU is idle the rest of the time.
// Without WebGL2 the CSS look in styles.css stays in place.
(() => {
  'use strict';

  const SEL = '.group, .item, .preset, .dest, .drop';
  const LIGHT = (() => { const x = -0.5, y = -0.85, l = Math.hypot(x, y); return [x / l, y / l]; })();
  const BG_SCALE = 0.5; // the backdrop is soft, half resolution is plenty

  // Materials from rust-glass (values in points, scaled by the pixel ratio on use).
  // [inner_amount, inner_height, outer_amount, outer_height, dispersion, blur, face_lo, face_hi,
  //  saturation, rim, rim_width, dark_edge, light_spill, inner_glow, inner_shadow, rim_base,
  //  shadow, shadow_radius, shadow_y, shadow_tint]
  const PX = [0, 1, 2, 3, 5, 10, 17, 18]; // indexes measured in points
  const REGULAR = [17, 13, 3, 4, 0.10, 4.2, 0.06, 0.52, 1.45, 0.75, 0.8, 0.22, 0.18, 0.16, 0.05, 0.34, 0.16, 16, 6, 0.35];
  const PANEL = [24, 18, 4, 5, 0.10, 8, 0.06, 0.52, 1.5, 0.75, 0.8, 0.22, 0.22, 0.12, 0.05, 0.34, 0.20, 22, 8, 0.35];
  const THICK = [34, 26, 4, 5, 0.10, 11, 0.06, 0.52, 1.6, 0.75, 0.8, 0.22, 0.26, 0.10, 0.05, 0.34, 0.26, 34, 14, 0.35];
  const materialFor = (el) => el.classList.contains('drop') ? THICK : el.classList.contains('group') ? PANEL : REGULAR;

  const VS_FULL = `#version 300 es
  void main() {
    vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
    gl_Position = vec4(c * 2.0 - 1.0, 0.0, 1.0);
  }`;

  // The backdrop: the same soft blobs as body.liquid::before, in the accent color.
  const FS_BG = `#version 300 es
  precision highp float;
  uniform vec2 uTex;
  uniform vec3 uAccent;
  out vec4 o;
  vec3 blob(vec3 c, vec2 u, vec2 at, vec2 r, vec3 col, float a, float end) {
    float t = length((u - at) / r);
    return mix(c, col, a * (1.0 - smoothstep(0.0, end, t)));
  }
  void main() {
    vec2 uv = gl_FragCoord.xy / uTex;           // y down, like the page
    vec2 u = (uv + 0.1) / 1.2;                  // the ::before box is 120% of the window
    float g = clamp(dot(u - 0.5, vec2(0.342, 0.940)) + 0.5, 0.0, 1.0); // 160deg
    vec3 c = g < 0.6 ? mix(vec3(0.102, 0.114, 0.141), vec3(0.071, 0.078, 0.098), g / 0.6)
                     : mix(vec3(0.071, 0.078, 0.098), vec3(0.086, 0.094, 0.118), (g - 0.6) / 0.4);
    c = blob(c, u, vec2(0.12, 0.18), vec2(0.38, 0.46), uAccent, 0.46, 0.75);
    c = blob(c, u, vec2(0.88, 0.12), vec2(0.34, 0.40), vec3(0.655, 0.545, 0.98), 0.28, 0.75);
    c = blob(c, u, vec2(0.78, 0.92), vec2(0.44, 0.50), uAccent, 0.30, 0.78);
    c = blob(c, u, vec2(0.30, 0.96), vec2(0.30, 0.36), vec3(0.369, 0.878, 0.71), 0.16, 0.75);
    float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    o = vec4(c + (n - 0.5) / 255.0, 1.0);
  }`;

  const VS_QUAD = `#version 300 es
  uniform vec4 uQuad;
  uniform vec2 uSize;
  out vec2 vP;
  void main() {
    vec2 c = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
    vP = mix(uQuad.xy, uQuad.zw, c);
    gl_Position = vec4(vP.x / uSize.x * 2.0 - 1.0, 1.0 - vP.y / uSize.y * 2.0, 0.0, 1.0);
  }`;

  const COMMON = `
  uniform sampler2D uBg;
  uniform vec2 uSize;
  uniform float uLodBias;
  vec3 bgs(vec2 p, float r) {
    vec2 uv = clamp(p, vec2(0.5), uSize - 0.5) / uSize;
    float lod = r < 0.35 ? 0.0 : clamp(log2(1.0 + r * 0.75), 0.0, 6.0);
    return textureLod(uBg, uv, max(lod - uLodBias, 0.0)).rgb;
  }`;

  const FS_BLIT = `#version 300 es
  precision highp float;
  ${COMMON}
  in vec2 vP;
  out vec4 o;
  void main() { o = vec4(bgs(vP, 0.0), 1.0); }`;

  // The glass, ported from rust-glass glass.wgsl (shade(), low quality path, dark glass).
  const FS_GLASS = `#version 300 es
  precision highp float;
  ${COMMON}
  uniform vec2 uLight;
  uniform float uPpp;
  uniform vec4 uRect, uClip, uTint;
  uniform float uRadius, uOp, uBright;
  uniform vec4 uM0, uM1, uM2, uM3, uM4;
  in vec2 vP;
  out vec4 o;

  float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
  vec3 vib(vec3 c, float s) { return max(mix(vec3(luma(c)), c, s), vec3(0.0)); }
  float gauss(float x) { return exp(-x * x); }
  float bevel(float t) { float u = 1.0 - clamp(t, 0.0, 1.0); return 1.0 - sqrt(max(1.0 - u * u, 0.0)); }

  // Signed distance and outward normal of a rounded rectangle.
  vec3 sdf(vec2 p, vec2 h, float r) {
    r = min(r, min(h.x, h.y));
    vec2 s = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
    vec2 q = abs(p) - (h - r);
    if (q.x > 0.0 && q.y > 0.0) { float l = length(q); return vec3(l - r, s * q / max(l, 1e-5)); }
    vec2 e = q - r;
    return e.x > e.y ? vec3(e.x, s.x, 0.0) : vec3(e.y, 0.0, s.y);
  }

  float lens(float depth, float w) {
    float wide = clamp(1.0 + 1.5 * w, 0.4, 3.0);
    return uM0.z * bevel(depth / max(uM0.w, 0.5)) - uM0.x * bevel(depth / max(uM0.y * wide, 0.5));
  }

  void main() {
    vec2 p = vP;
    if (p.x < uClip.x || p.y < uClip.y || p.x > uClip.z || p.y > uClip.w) discard;
    vec2 ctr = (uRect.xy + uRect.zw) * 0.5, hf = (uRect.zw - uRect.xy) * 0.5;
    vec3 f = sdf(p - ctr, hf, uRadius);
    float d = f.x; vec2 n = f.yz;
    float half_ = min(hf.x, hf.y);
    float cov = smoothstep(0.72, -0.72, d);
    float op = uOp;

    // Shadow under the glass, tinted by the light that passed through it.
    vec4 under = vec4(0.0);
    if (cov < 1.0 && uM4.x > 0.001) {
      float ds = sdf(p - vec2(0.0, uM4.z) - ctr, hf, uRadius).x;
      float soft = 1.0 / (1.0 + exp(ds / (uM4.y * 0.38)));
      float contact = exp(-max(d, 0.0) / (1.2 * uPpp)) * min(uM2.w, 0.3) * 0.30;
      float a = clamp(uM4.x * soft + contact, 0.0, 1.0) * op;
      vec3 rgb = vec3(0.0);
      if (a > 0.004) {
        vec2 q = p - n * (max(d, 0.0) + half_ * 0.95);
        vec3 bg = vib(bgs(mix(q, ctr, 0.55), max(half_ * 1.6, 10.0 * uPpp)), 2.4);
        rgb = min(bg * bg * 1.05, vec3(1.0)) * uM4.w;
      }
      under = vec4(rgb * a, a);
    }

    vec4 res = under;
    if (cov > 0.0) {
      float depth = max(-d, 0.0);
      float facing = dot(n, uLight);
      float near = max(facing, 0.0), far = max(-facing, 0.0);

      // Lens. Dispersion flips on the far side, where light leaves the body.
      float disp = uM1.x * mix(1.0, -0.55, smoothstep(0.0, 0.5, far));
      float shift = lens(depth, 0.0);
      float foot = abs(1.0 - lens(depth + 0.5, 0.0) + lens(max(depth - 0.5, 0.0), 0.0));
      float blur = uM1.y * mix(0.45, 1.0, smoothstep(0.0, max(uM0.y, 1.0), depth));
      blur = max(blur, min((foot - 1.0) * 0.4, 6.0));
      vec3 c;
      if (abs(shift * disp) > 0.35) {
        c.r = bgs(p + n * shift * (1.0 + disp), blur).r;
        c.g = bgs(p + n * shift, blur).g;
        c.b = bgs(p + n * shift * (1.0 - disp), blur).b;
      } else {
        c = bgs(p + n * shift, blur);
      }

      // Light from the wider surroundings spills onto the edge.
      float e = uM3.x * 0.5 * exp(-depth / max(uM0.y * 0.8, 1.0));
      if (e > 0.008) c = mix(c, vib(bgs(p + n * (uM0.y * 0.8 + 6.0 * uPpp), 14.0 * uPpp), 1.5), e);

      // Face: vibrancy, range compression, tint.
      c = vib(c, mix(1.0, uM2.x, op));
      float lum = luma(c);
      c = vec3(mix(0.0, uM1.z, op)) + c * (mix(1.0, uM1.w, op) - mix(0.0, uM1.z, op));
      float ta = uTint.a * op;
      if (ta > 0.0) c = mix(c, uTint.rgb * (0.86 + 0.26 * lum) + vec3(0.05 * lum), ta);

      // Directional light: soft shade on the near side, focused light on the far side.
      float body = max(min(half_ * 0.95, 34.0 * uPpp), 1.0);
      float eb = 1.0 - smoothstep(0.0, body, depth);
      c *= 1.0 - uM3.z * eb * eb * near * op;
      c = mix(c, vec3(1.0), uM3.y * eb * eb * far * op);

      // Dark line just inside the outline, then the specular rim.
      float sd = -d;
      float edge = gauss(max(sd - 0.18 * uPpp, 0.0) / max(0.40 * uPpp, 0.7));
      if (edge > 0.01 && uM2.w > 0.0) {
        vec3 bodyc = vib(bgs(mix(p - n * half_, ctr, 0.8), max(half_ * 0.85, 6.0 * uPpp)), 10.0);
        c = mix(c, bodyc * 0.5, uM2.w * edge * op * (1.0 - 0.92 * smoothstep(0.1, 0.8, far)));
      }
      float rw = max(uM2.z, 0.9);
      float profile = 0.55 * gauss((sd - rw * 0.55) / (rw * 0.68)) + 0.225 * exp(-max(sd, 0.0) / (rw * 3.2));
      float halo = exp(-depth / max(2.0 * uPpp, 0.8)) * min(uM3.y * 2.4, 0.6) * smoothstep(0.0, 0.5, far);
      float dir = (1.0 - 0.9 * uM2.w) * pow(near, 1.6) + pow(far, 1.2);
      float key = uM3.w + (1.0 - uM3.w) * min(dir, 1.0);
      vec3 rimc = mix(vec3(1.0), min(vib(c, 1.4) * 1.5 + 0.15, vec3(1.0)), 0.25);
      c = mix(c, rimc, clamp(uM2.y * (key * profile + dir * halo), 0.0, 1.0) * op);
      c = mix(c, vec3(1.0), uBright * op);

      float a = cov * smoothstep(0.0, 0.25, op);
      res = vec4(clamp(c, 0.0, 1.0) * a, a) + under * (1.0 - a);
    }
    o = res;
  }`;

  let canvas, gl, progBg, progBlit, progGlass, fbo, tex, vao, U = new Map();
  let W = 0, H = 0, dpr = 1, bgW = 0, bgH = 0;
  let active = false, frames = 0, raf = 0, bgDirty = true, lastSig = '', accent = '';

  function compile(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const name = gl.getActiveUniform(p, i).name;
      u[name] = gl.getUniformLocation(p, name);
    }
    U.set(p, u);
    return p;
  }

  function setup() {
    canvas = document.createElement('canvas');
    canvas.className = 'glass-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
    if (!gl) return false;
    try {
      progBg = compile(VS_FULL, FS_BG);
      progBlit = compile(VS_QUAD, FS_BLIT);
      progGlass = compile(VS_QUAD, FS_GLASS);
    } catch (err) {
      console.warn('glass: shader failed, using the CSS look', err);
      return false;
    }
    vao = gl.createVertexArray();
    tex = gl.createTexture();
    fbo = gl.createFramebuffer();
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); document.body.classList.remove('gl'); gl = null; });
    canvas.addEventListener('webglcontextrestored', () => { if (setupAgain()) sync(); });
    document.body.prepend(canvas);
    return true;
  }

  function setupAgain() {
    canvas.remove();
    U = new Map();
    return setup();
  }

  function resize() {
    dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(innerWidth * dpr)), h = Math.max(1, Math.round(innerHeight * dpr));
    if (w === W && h === H) return;
    W = w; H = h;
    canvas.width = W; canvas.height = H;
    bgDirty = true;
  }

  function parseColor(s) {
    s = s.trim();
    let m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) { const v = parseInt(m[1], 16); return [(v >> 16) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]; }
    m = /rgba?\(([^)]+)\)/.exec(s);
    if (m) { const v = m[1].split(/[ ,/]+/).map(Number); return [v[0] / 255, v[1] / 255, v[2] / 255]; }
    return [0.42, 0.72, 1];
  }

  function drawBackdrop() {
    bgW = Math.max(1, Math.round(W * BG_SCALE)); bgH = Math.max(1, Math.round(H * BG_SCALE));
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, bgW, bgH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, bgW, bgH);
    gl.useProgram(progBg);
    gl.uniform2f(U.get(progBg).uTex, bgW, bgH);
    gl.uniform3fv(U.get(progBg).uAccent, parseColor(accent));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.generateMipmap(gl.TEXTURE_2D);
    bgDirty = false;
  }

  // Where every glass element is, in canvas pixels, plus what the shader needs about it.
  function collect() {
    const out = [];
    const clips = new Map();
    for (const el of document.querySelectorAll(SEL)) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const box = el.parentElement && el.parentElement.closest('.panel, .queue');
      let clip = clips.get(box);
      if (!clip) {
        const c = box ? box.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        clip = [c.left * dpr, c.top * dpr, c.right * dpr, c.bottom * dpr];
        clips.set(box, clip);
      }
      if (r.bottom * dpr < clip[1] - 60 || r.top * dpr > clip[3] + 60) continue;
      const cs = getComputedStyle(el);
      let op = parseFloat(cs.opacity);
      const pane = el.closest('.pane');
      if (pane) op *= parseFloat(getComputedStyle(pane).opacity);
      if (op < 0.01) continue;
      const tinted = (el.classList.contains('preset') && el.classList.contains('on')) || el.classList.contains('running');
      const hover = el.matches(':hover') ? (el.matches(':active') ? 0.07 : 0.035) : 0;
      out.push({
        el,
        rect: [r.left * dpr, r.top * dpr, r.right * dpr, r.bottom * dpr],
        radius: (parseFloat(cs.borderTopLeftRadius) || 0) * dpr,
        clip, op: Math.min(op, 1), hover,
        tint: tinted ? (el.classList.contains('running') ? 0.12 : 0.24) : 0,
        mat: materialFor(el),
      });
    }
    return out;
  }

  function render() {
    if (!active || !gl) return;
    resize();
    const css = getComputedStyle(document.body).getPropertyValue('--accent');
    if (css !== accent) { accent = css; bgDirty = true; }
    const list = collect();
    const sig = W + 'x' + H + '|' + list.map((g) => g.rect.map(Math.round).join(',') + ':' + g.op.toFixed(2) + g.hover + g.tint + g.radius).join(';');
    if (!bgDirty && sig === lastSig) return; // nothing moved: skip the GPU work
    lastSig = sig;
    gl.bindVertexArray(vao);
    if (bgDirty) drawBackdrop();

    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    gl.useProgram(progBlit);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const ub = U.get(progBlit);
    gl.uniform1i(ub.uBg, 0);
    gl.uniform2f(ub.uSize, W, H);
    gl.uniform1f(ub.uLodBias, Math.log2(1 / BG_SCALE));
    gl.uniform4f(ub.uQuad, 0, 0, W, H);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(progGlass);
    const u = U.get(progGlass);
    gl.uniform1i(u.uBg, 0);
    gl.uniform2f(u.uSize, W, H);
    gl.uniform1f(u.uLodBias, Math.log2(1 / BG_SCALE));
    gl.uniform2f(u.uLight, LIGHT[0], LIGHT[1]);
    gl.uniform1f(u.uPpp, dpr);
    const ac = parseColor(accent);
    for (const g of list) {
      const m = g.mat.map((v, i) => (PX.includes(i) ? v * dpr : v));
      const pad = m[17] * 2.5 + m[18] + 2;
      const q = [
        Math.max(g.rect[0] - pad, g.clip[0]), Math.max(g.rect[1] - pad, g.clip[1]),
        Math.min(g.rect[2] + pad, g.clip[2]), Math.min(g.rect[3] + pad, g.clip[3]),
      ];
      if (q[2] <= q[0] || q[3] <= q[1]) continue;
      gl.uniform4fv(u.uQuad, q);
      gl.uniform4fv(u.uRect, g.rect);
      gl.uniform4fv(u.uClip, g.clip);
      gl.uniform1f(u.uRadius, g.radius);
      gl.uniform1f(u.uOp, g.op);
      gl.uniform1f(u.uBright, g.hover);
      gl.uniform4f(u.uTint, ac[0], ac[1], ac[2], g.tint);
      gl.uniform4f(u.uM0, m[0], m[1], m[2], m[3]);
      gl.uniform4f(u.uM1, m[4], m[5], m[6], m[7]);
      gl.uniform4f(u.uM2, m[8], m[9], m[10], m[11]);
      gl.uniform4f(u.uM3, m[12], m[13], m[14], m[15]);
      gl.uniform4f(u.uM4, m[16], m[17], m[18], m[19]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  function tick() {
    raf = 0;
    render();
    if (--frames > 0 && active) raf = requestAnimationFrame(tick);
  }

  // Draw for the next n frames (enough to follow a CSS transition), then stop.
  function kick(n = 2) {
    if (!active) return;
    frames = Math.max(frames, n);
    if (!raf) raf = requestAnimationFrame(tick);
  }

  const touchesGlass = (t) => t instanceof Element && (t.matches(SEL) || t.querySelector(SEL) || t.closest(SEL));

  function sync() {
    const want = document.body.classList.contains('liquid') && !!gl;
    if (want === active) { if (active) kick(2); return; }
    active = want;
    document.body.classList.toggle('gl', active);
    canvas.style.display = active ? '' : 'none';
    if (active) { lastSig = ''; bgDirty = true; kick(4); }
  }

  function init() {
    if (!setup()) return;
    sync();
    new MutationObserver((recs) => {
      if (recs.some((r) => r.target === document.body && r.attributeName === 'class')) sync();
      kick(2);
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
    addEventListener('resize', () => kick(3));
    document.addEventListener('scroll', () => kick(2), true);
    for (const ev of ['transitionrun', 'animationstart']) {
      document.addEventListener(ev, (e) => { if (touchesGlass(e.target)) kick(40); }, true);
    }
    for (const ev of ['pointerover', 'pointerout', 'pointerdown', 'pointerup']) {
      document.addEventListener(ev, (e) => { if (e.target instanceof Element && e.target.closest(SEL)) kick(2); }, true);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
