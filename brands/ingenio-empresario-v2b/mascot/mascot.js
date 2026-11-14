// Chispa v2 — variant B. Same character and code as brands/ingenio-empresario-v2 (variant A); only STYLE differs.
// Rules: flat fills, 1 hard shadow tone (+1 optional highlight) per colour, light from top-left, no gradients, no alpha fades.
// STYLE 'A' = uniform 10 px ink line everywhere.  STYLE 'B' = thick ink silhouette + thin 6 px inner lines, broader shadow.
const STYLE = 'B';
// Overlay poses (2026-10-31): fly (held loop, NOT neutral: flies to screen-right), land (arrive -> neutral hold -> take off,
// starts and ends in the fly stance), talk (speaks to a bubble), cta (hops and points down at follow/comment).
const POSES = { idle: 3, wave: 2.5, point: 2, surprised: 1.5, celebrate: 2.5, thinking: 3, fly: 1, land: 3, talk: 3, cta: 2.5 };

const C = {
  ink: '#161616', white: '#FFFFFF',
  glass: '#FFE34A', glassSh: '#F7A21B', glassLit: '#FFF5A0',
  green: '#3FCF5A', greenDk: '#1F7A36',
  steel: '#AEBDCE', steelSh: '#7186A0', navy: '#2C3846',
  mouth: '#5A1A28', tongue: '#FF7A6B', blush: '#FF9A6B',
};
const ST = STYLE === 'A'
  ? { line: 10, sil: 0, feat: 10, arm: 18, glassSh: [-26, -16], ringSh: [-16, -9], handSh: true }
  : { line: 6, sil: 8, feat: 10, arm: 16, glassSh: [-62, -30], ringSh: [-26, -12], handSh: false };
let PASS = 'color'; // 'sil' = silhouette pass (style B only): every body part filled + stroked fat in ink

const SH = { x: 152, y: -292 }; // right shoulder (left is mirrored)
const ARM = 84;

function seg(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
function env(t, a, b) { return ease.inOut(seg(t, 0, a)) * (1 - ease.inOut(seg(t, 1 - b, 1))); }
function pulse(t, a, b, c, d) { return ease.inOut(seg(t, a, b)) * (1 - ease.inOut(seg(t, c, d))); }
function blinkAt(t, at, d) { const k = clamp(1 - Math.abs(t - at) / (d || 0.035), 0, 1); return k * k * (3 - 2 * k); }
function rgb(h) { return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }
function mix(a, b, k) {
  if (k <= 0.001) return a;
  const A = rgb(a), B = rgb(b);
  return `rgb(${Math.round(lerp(A[0], B[0], k))},${Math.round(lerp(A[1], B[1], k))},${Math.round(lerp(A[2], B[2], k))})`;
}

function neutral() {
  return {
    lift: 0, sx: 1, sy: 1, rot: 0, tilt: 0, dx: 0,
    R: { x: 176, y: -150, hx: 1, hy: 0.3, hand: 'fist' },
    L: { x: 176, y: -150, hx: 1, hy: 0.3, hand: 'fist' },
    eyeL: 1, eyeR: 1, eyeS: 1, px: 0, py: 0, pupS: 1, happy: 0,
    bL: 0, bLr: 0, bR: 6, bRr: 0,
    mw: 32, md: 0, msk: 0.3, mdx: 0, O: 0,
    glow: 0, rays: 0, rayLen: 1, billRot: 0, billFlip: 1, billY: 0,
    dots: [0, 0, 0], confetti: false,
  };
}
function lerpArm(a, b, k) {
  return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), hx: lerp(a.hx, b.hx, k), hy: lerp(a.hy, b.hy, k), hand: k > 0.45 ? b.hand : a.hand };
}
function lerpState(a, b, k) {
  const o = {};
  for (const key in a) {
    const A = a[key], B = b[key];
    if (typeof A === 'number') o[key] = lerp(A, B, k);
    else if (Array.isArray(A)) o[key] = A.map((v, i) => lerp(v, B[i], k));
    else if (A && typeof A === 'object') o[key] = lerpArm(A, B, k);
    else o[key] = k > 0.5 ? B : A;
  }
  return o;
}
function frac(v) { return v - Math.floor(v); }
function fmod(a, m) { return ((a % m) + m) % m; }

// in-flight stance (flying toward screen-right); ph = phase of the 1 s fly loop
function flyState(ph) {
  const s = neutral();
  const b = Math.sin(TAU * ph * 2);
  s.lift = 84 + 9 * b;
  s.tilt = 0.42 + 0.025 * Math.sin(TAU * ph * 2 + 1.2);
  s.sy = 1.03 - 0.015 * b; s.sx = 0.97 + 0.012 * b;
  s.R = { x: 286, y: -404 + 6 * Math.sin(TAU * ph * 2 + 0.6), hx: 0.2, hy: 1, hand: 'fist' };
  s.L = { x: 264 + 8 * Math.sin(TAU * ph * 4), y: -176 + 14 * Math.sin(TAU * ph * 4 + 0.5), hx: 0.2, hy: 1, hand: 'open' };
  s.eyeS = 1.04; s.px = 15; s.py = -6;
  s.bL = -2; s.bR = 3; s.bLr = -0.26; s.bRr = -0.2;
  s.md = 24; s.mw = 36; s.msk = 0.7;
  s.glow = 1;
  s.billRot = 0.16 * Math.sin(TAU * ph * 4); s.billY = -4;
  return s;
}

// land: 0-0.36 brake + touch down, 0.36-0.55 exact neutral (cut to talk/idle here), 0.55-0.8 take off, 0.8-1 fly stance
function landState(t, tt) {
  const A = flyState(frac(tt));
  const B = neutral();
  B.lift = 80; B.tilt = -0.3; B.dx = 46;
  B.R = { x: 236, y: -424, hx: 1, hy: 0.3, hand: 'open' }; B.L = { x: 250, y: -392, hx: 1, hy: 0.3, hand: 'open' };
  B.eyeS = 1.18; B.pupS = 0.7; B.bL = 20; B.bR = 22; B.O = 0.85; B.mw = 26; B.msk = 0; B.glow = 1; B.billY = -12; B.billRot = -0.2;
  const C = neutral();
  C.sy = 0.84; C.sx = 1.15;
  C.R = { x: 252, y: -206, hx: 1, hy: -0.3, hand: 'open' }; C.L = { x: 252, y: -206, hx: 1, hy: -0.3, hand: 'open' };
  C.eyeL = C.eyeR = 0.08; C.bL = -4; C.bR = -2; C.md = 8; C.mw = 36; C.msk = 0; C.billY = 10;
  const D = neutral();
  const E = neutral();
  E.sy = 0.86; E.sx = 1.1; E.tilt = 0.12;
  E.R = { x: 206, y: -168, hx: 1, hy: 0.5, hand: 'fist' }; E.L = { x: 206, y: -168, hx: 1, hy: 0.5, hand: 'fist' };
  E.px = 14; E.bL = -4; E.bR = 0; E.bLr = -0.28; E.bRr = -0.22; E.md = 14; E.mw = 34; E.msk = 0.6; E.glow = 1;
  const F = neutral();
  F.lift = 124; F.tilt = 0.3; F.sy = 1.12; F.sx = 0.9;
  F.R = { x: 250, y: -462, hx: 0.3, hy: 1, hand: 'fist' }; F.L = { x: 236, y: -172, hx: 0.2, hy: 1, hand: 'open' };
  F.px = 14; F.py = -10; F.bL = -2; F.bR = 3; F.bLr = -0.26; F.bRr = -0.2; F.md = 28; F.mw = 36; F.msk = 0.7; F.glow = 1;
  let s;
  if (t < 0.1) s = lerpState(A, B, ease.out(seg(t, 0, 0.1)));
  else if (t < 0.22) s = lerpState(B, C, ease.in(seg(t, 0.1, 0.22)));
  else if (t < 0.36) {
    const k = seg(t, 0.22, 0.36);
    s = lerpState(C, D, ease.out(k));
    s.sy += 0.08 * Math.sin(TAU * k) * (1 - k); s.sx -= 0.06 * Math.sin(TAU * k) * (1 - k);
    s.bR += 10 * Math.sin(Math.PI * seg(t, 0.28, 0.36)); // cheeky "ta-da" brow
  } else if (t < 0.55) s = D;
  else if (t < 0.63) s = lerpState(D, E, ease.inOut(seg(t, 0.55, 0.63)));
  else if (t < 0.69) s = lerpState(E, F, ease.out(seg(t, 0.63, 0.69)));
  else if (t < 0.8) s = lerpState(F, A, ease.inOut(seg(t, 0.69, 0.8)));
  else s = A;
  // glow switches in hard steps (cel style: no fades)
  if (t < 0.22) s.glow = 1;
  else if (t < 0.36) s.glow = (t < 0.25 || (t > 0.27 && t < 0.29)) ? 1 : 0;
  else if (t < 0.55) s.glow = 0;
  else if (t < 0.63) s.glow = ((t > 0.585 && t < 0.6) || t > 0.61) ? 1 : 0;
  else s.glow = 1;
  return s;
}

// ---------- poses (same acting as v1) ----------
function poseState(pose, t) {
  const s = neutral();
  const n = neutral();
  if (pose === 'idle') {
    const b = Math.sin(TAU * t * 2);
    s.sy = 1 + 0.02 * b; s.sx = 1 - 0.012 * b;
    s.rot = 0.03 * Math.sin(TAU * t);
    s.px = 9 * Math.sin(TAU * t); s.py = -4 * Math.sin(TAU * t * 2);
    const bl = Math.max(blinkAt(t, 0.38), blinkAt(t, 0.47));
    s.eyeL = s.eyeR = 1 - bl;
    const flick = pulse(t, 0.66, 0.7, 0.8, 0.86);
    s.bR += 10 * flick; s.msk += 0.5 * flick;
    s.R.y += 7 * Math.sin(TAU * t); s.L.y -= 7 * Math.sin(TAU * t);
    s.billRot = 0.07 * Math.sin(TAU * t * 2);
  } else if (pose === 'wave') {
    const e = env(t, 0.2, 0.2);
    const wv = Math.sin(TAU * t * 4) * pulse(t, 0.14, 0.28, 0.74, 0.86);
    s.R = lerpArm(n.R, { x: 226 + 34 * wv, y: -438, hx: 1, hy: 0.3, hand: 'open' }, e);
    s.rot = -0.07 * e + 0.02 * wv;
    s.eyeL = 1 - pulse(t, 0.38, 0.44, 0.6, 0.66);
    s.bL -= 6 * pulse(t, 0.38, 0.44, 0.6, 0.66);
    s.bR += 8 * e;
    s.md = 24 * e; s.mw = 32 + 8 * e; s.msk = 0.3 + 0.4 * e;
    s.sy = 1 + 0.015 * Math.sin(TAU * t * 2);
  } else if (pose === 'point') {
    const e = env(t, 0.22, 0.2);
    const jab = e * e * wave(t, 3);
    s.R = lerpArm(n.R, { x: 258 + 16 * jab, y: -432 - 12 * jab, hx: 0.6, hy: 1, hand: 'point' }, e);
    s.L = lerpArm(n.L, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.rot = 0.07 * e;
    s.px = 13 * e; s.py = -12 * e;
    s.bL += 10 * e; s.bR += 12 * e;
    s.md = 22 * e; s.mw = 30; s.msk = 0.3 + 0.4 * e;
    s.glow = 0.5 * jab;
  } else if (pose === 'surprised') {
    const k = env(t, 0.1, 0.32);
    s.lift = 44 * Math.sin(Math.PI * seg(t, 0.06, 0.32));
    s.sy = 1 - 0.1 * Math.sin(Math.PI * seg(t, 0, 0.07)) + 0.08 * Math.sin(Math.PI * seg(t, 0.07, 0.28)) - 0.1 * Math.sin(Math.PI * seg(t, 0.32, 0.44));
    s.sx = 1 + (1 - s.sy) * 0.8;
    const sh = 7 * Math.sin(TAU * t * 14) * pulse(t, 0.3, 0.36, 0.6, 0.75);
    s.R = lerpArm(n.R, { x: 250 + sh, y: -392, hx: 1, hy: 0.5, hand: 'open' }, k);
    s.L = lerpArm(n.L, { x: 250 - sh, y: -392, hx: 1, hy: 0.5, hand: 'open' }, k);
    s.eyeS = 1 + 0.28 * k; s.pupS = 1 - 0.5 * k;
    s.bL += 22 * k; s.bR += 16 * k;
    s.O = k; s.msk = 0.3 * (1 - k); s.mw = lerp(32, 26, k);
    const pop = ease.back(seg(t, 0.07, 0.2)) * (1 - ease.inOut(seg(t, 0.68, 0.9)));
    s.rays = pop; s.glow = clamp(pop, 0, 1);
    s.rot = 0.035 * Math.sin(TAU * t * 16) * pulse(t, 0.34, 0.4, 0.55, 0.7);
    s.billY = -14 * k; s.billRot = 0.18 * k * Math.sin(TAU * t * 8);
  } else if (pose === 'celebrate') {
    const e = env(t, 0.12, 0.15);
    const h = Math.abs(Math.sin(TAU * t));
    s.lift = 52 * h * e;
    s.sy = 1 + e * (0.04 * h - 0.1 * Math.pow(1 - h, 8)); s.sx = 1 + e * (-0.03 * h + 0.07 * Math.pow(1 - h, 8));
    s.rot = 0.06 * Math.sin(TAU * t * 2) * e;
    const pr = 22 * Math.sin(TAU * t * 4) * e;
    s.R = lerpArm(n.R, { x: 196, y: -488 + pr, hx: 1, hy: 0, hand: 'fist' }, e);
    s.L = lerpArm(n.L, { x: 196, y: -488 - pr, hx: 1, hy: 0, hand: 'fist' }, e);
    s.happy = e;
    s.md = 46 * e; s.mw = 32 + 12 * e; s.msk = 0.3 * (1 - e);
    s.bL += 12 * e; s.bR += 8 * e;
    s.glow = e; s.rays = e; s.rayLen = 1 + 0.12 * Math.sin(TAU * t * 4);
    s.billFlip = Math.cos(TAU * t * 2); s.billY = -10 * e;
    s.confetti = true;
  } else if (pose === 'thinking') {
    const e = env(t, 0.16, 0.16);
    const tap = 7 * Math.max(0, Math.sin(TAU * t * 5)) * pulse(t, 0.25, 0.3, 0.68, 0.74);
    s.L = lerpArm(n.L, { x: 48, y: -306 + tap, hx: 0.35, hy: 1, hand: 'fist' }, e);
    s.R = lerpArm(n.R, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.rot = -0.06 * e + 0.015 * Math.sin(TAU * t * 2) * e;
    s.px = 11 * e; s.py = -14 * e;
    s.bR += 14 * e; s.bL -= 7 * e; s.bLr = 0.28 * e;
    s.mw = 32 - 12 * e; s.msk = 0.3 - 0.9 * e; s.mdx = 14 * e;
    s.eyeL = s.eyeR = 1 - blinkAt(t, 0.44);
    for (let i = 0; i < 3; i++) s.dots[i] = ease.back(seg(t, 0.22 + 0.1 * i, 0.3 + 0.1 * i)) * (1 - ease.inOut(seg(t, 0.8, 0.9)));
    // the bulb flickers on: hard steps, not a fade
    s.glow = Math.max(pulse(t, 0.5, 0.505, 0.53, 0.535), pulse(t, 0.6, 0.605, 0.63, 0.635), pulse(t, 0.7, 0.72, 0.77, 0.8));
  } else if (pose === 'fly') {
    return flyState(t);
  } else if (pose === 'land') {
    return landState(t, t * POSES.land);
  } else if (pose === 'talk') {
    const gate = pulse(t, 0.03, 0.08, 0.92, 0.97);
    const syl = Math.abs(Math.sin(TAU * t * 7));
    const accent = 0.6 + 0.4 * Math.sin(TAU * t * 3 + 0.7);
    const breath = 1 - pulse(t, 0.47, 0.5, 0.54, 0.57);
    const m = syl * accent * breath * gate;
    s.md = 34 * m; s.mw = 32 + 6 * m; s.msk = lerp(0.3, 0.12, gate);
    s.O = 0.75 * pulse(t, 0.27, 0.3, 0.34, 0.37) + 0.75 * pulse(t, 0.74, 0.77, 0.81, 0.84);
    const gL = pulse(t, 0.08, 0.18, 0.4, 0.5);
    const gR = pulse(t, 0.52, 0.62, 0.84, 0.94);
    s.L = lerpArm(n.L, { x: 238, y: -318 + 10 * syl * gate, hx: 1, hy: 0.6, hand: 'open' }, gL);
    s.R = lerpArm(n.R, { x: 290, y: -346 + 8 * syl * gate, hx: 0.4, hy: 1, hand: 'open' }, gR);
    s.rot = 0.045 * gR - 0.03 * gL;
    s.sy = 1 + 0.02 * m; s.sx = 1 - 0.012 * m;
    const st = pulse(t, 0.14, 0.18, 0.24, 0.3) + pulse(t, 0.62, 0.66, 0.72, 0.78);
    s.bL += 10 * st; s.bR += 8 * st;
    s.eyeL = s.eyeR = 1 - blinkAt(t, 0.505);
    s.px = 12 * gR; s.py = -10 * gR;
  } else if (pose === 'cta') {
    const crouch = pulse(t, 0.02, 0.09, 0.1, 0.15);
    const hov = pulse(t, 0.26, 0.32, 0.76, 0.8);
    const up = ease.out(seg(t, 0.12, 0.28)) * (1 - ease.in(seg(t, 0.8, 0.9)));
    const u = seg(t, 0.34, 0.74);
    const jab = Math.pow(Math.abs(Math.sin(Math.PI * 3 * u)), 1.5) * pulse(t, 0.33, 0.35, 0.73, 0.75);
    s.lift = 92 * up + 6 * Math.sin(TAU * t * 4) * hov + 8 * jab;
    const q = Math.sin(Math.PI * seg(t, 0.89, 0.98));
    s.sy = 1 - 0.12 * crouch - 0.12 * q + 0.07 * Math.sin(Math.PI * seg(t, 0.12, 0.26));
    s.sx = 1 + (1 - s.sy) * 0.8;
    const e = pulse(t, 0.14, 0.26, 0.82, 0.92);
    // points down-right (TikTok's follow / comment column); other hand on the belly
    s.R = lerpArm(n.R, { x: 206 + 6 * jab, y: -150 + 14 * jab, hx: -1, hy: 0.4, hand: 'point' }, e);
    s.L = lerpArm(n.L, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.px = 12 * e; s.py = 15 * e; s.eyeS = 1 + 0.1 * e;
    s.md = 30 * e; s.mw = 32 + 8 * e; s.msk = lerp(0.3, 0.2, e);
    s.bL += 14 * e; s.bR += 8 * e;
    s.rot = 0.05 * e + 0.025 * Math.sin(TAU * t * 2) * hov;
    s.glow = (t > 0.2 && t < 0.86) ? 1 : 0;
    s.rays = ease.back(seg(t, 0.18, 0.28)) * (1 - ease.inOut(seg(t, 0.36, 0.46)));
    s.billY = -8 * e;
  }
  return s;
}

// ---------- cel drawing core ----------
// A path fn only ADDS sub-paths (no beginPath), so it can be reused for fill, shadow cut and outline.
function strokeInk(ctx, p, w) {
  ctx.beginPath(); p(ctx);
  ctx.lineWidth = w; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
}
// base fill -> hard shadow (shape minus itself shifted toward the light) -> optional highlight -> ink outline.
// union = the path is several overlapping blobs (a hand): outline only the outside, no interior lines.
function cel(ctx, p, base, shadow, dx, dy, hi, union) {
  if (PASS === 'sil') {
    if (!ST.sil) return;
    ctx.beginPath(); p(ctx); ctx.fillStyle = C.ink; ctx.fill();
    ctx.lineWidth = (union ? 2 : 1) * ST.line + 2 * ST.sil; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke();
    return;
  }
  if (union) strokeInk(ctx, p, 2 * ST.line);
  ctx.beginPath(); p(ctx); ctx.fillStyle = base; ctx.fill();
  if (shadow) {
    ctx.save();
    ctx.beginPath(); p(ctx); ctx.clip();
    ctx.fillStyle = shadow; ctx.fillRect(-3000, -3000, 6000, 6000);
    ctx.translate(dx, dy);
    ctx.beginPath(); p(ctx); ctx.fillStyle = base; ctx.fill();
    ctx.restore();
  }
  if (hi) { ctx.save(); ctx.beginPath(); p(ctx); ctx.clip(); hi(ctx); ctx.restore(); }
  if (!union) strokeInk(ctx, p, ST.line);
}

// ---------- parts ----------
function rr(ctx, x, y, w, h, r) {
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
// closed ellipse sub-path that starts with moveTo (no stray line from the previous point)
function ell(c, x, y, rx, ry, rot) {
  c.moveTo(x + rx * Math.cos(rot || 0), y + rx * Math.sin(rot || 0));
  c.ellipse(x, y, rx, ry, rot || 0, 0, TAU);
  c.closePath();
}
function glassP(ctx) {
  ctx.moveTo(-80, -160);
  ctx.bezierCurveTo(-80, -222, -175, -262, -175, -360);
  ctx.arc(0, -360, 175, Math.PI, TAU);
  ctx.bezierCurveTo(175, -262, 80, -222, 80, -160);
  ctx.closePath();
}

// simplified bill: flat green, dark-green "$", no inner frame, no dots
function drawBill(ctx, x, y, w, h, rot, flip, sign) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(rot); ctx.scale(Math.abs(flip) < 0.08 ? 0.08 * Math.sign(flip || 1) : flip, 1);
  const lw = sign ? ST.line : Math.max(5, ST.line * 0.7);
  ctx.beginPath(); rr(ctx, -w / 2, -h / 2, w, h, h * 0.14);
  ctx.fillStyle = PASS === 'sil' ? C.ink : C.green; ctx.fill();
  ctx.lineWidth = PASS === 'sil' ? lw + 2 * ST.sil : lw; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke();
  if (PASS !== 'sil') {
    ctx.strokeStyle = C.greenDk; ctx.lineCap = 'round';
    if (sign) {
      const k = h / 62;
      ctx.save(); ctx.scale(k, k); ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(0, -6, 8, -0.15 * Math.PI, 0.5 * Math.PI, true);
      ctx.arc(0, 6, 8, -0.5 * Math.PI, 0.85 * Math.PI, false);
      ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, -20); ctx.lineTo(0, 20); ctx.stroke();
      ctx.restore();
    } else {
      ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(0, 0, h * 0.22, 0, TAU); ctx.stroke();
    }
  }
  ctx.restore();
}

function drawRays(ctx, s) {
  if (s.rays < 0.02 || PASS === 'sil') return;
  const angs = [-90, -50, -130, -12, -168];
  ctx.save(); ctx.lineCap = 'round'; ctx.strokeStyle = C.ink;
  for (let i = 0; i < angs.length; i++) {
    const a = angs[i] * Math.PI / 180;
    const len = 56 * s.rays * s.rayLen * (i === 0 ? 1.1 : 1);
    const r0 = 206 + 6 * s.rays;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, -360 + Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * (r0 + len), -360 + Math.sin(a) * (r0 + len));
    ctx.lineWidth = ST.arm * Math.min(1, s.rays * 1.4); ctx.stroke();
  }
  ctx.restore();
}

function drawBase(ctx) {
  for (const side of [-1, 1]) cel(ctx, (c) => ell(c, side * 42, -18, 42, 19), C.navy);
  cel(ctx, (c) => {
    c.moveTo(-56, -78); c.lineTo(56, -78);
    c.quadraticCurveTo(56, -36, 0, -36); c.quadraticCurveTo(-56, -36, -56, -78); c.closePath();
  }, C.navy);
}

function drawScrew(ctx) {
  for (let i = 2; i >= 0; i--) {
    const hw = 84 - i * 7, y = -168 + i * 32;
    cel(ctx, (c) => rr(c, -hw, y, hw * 2, 36, 17), C.steel, C.steelSh, ST.ringSh[0], ST.ringSh[1]);
  }
}

function drawGlass(ctx, s) {
  const base = mix(C.glass, C.glassLit, s.glow);
  const shade = mix(C.glassSh, C.glass, s.glow);
  if (PASS === 'sil') { cel(ctx, glassP, base); return; }
  cel(ctx, glassP, base, shade, ST.glassSh[0], ST.glassSh[1], (c) => {
    // filament + bill (inside the glass, under the outline)
    c.strokeStyle = C.ink; c.lineWidth = ST.line; c.lineCap = 'round';
    c.beginPath(); c.moveTo(-16, -214 + s.billY); c.lineTo(-28, -160); c.moveTo(16, -210 + s.billY); c.lineTo(28, -160); c.stroke();
    drawBill(c, 0, -232 + s.billY, 124, 62, -0.21 + s.billRot, s.billFlip, true);
    // one hard highlight: the logo's white curved stroke, top-left
    c.strokeStyle = C.white; c.lineCap = 'round';
    c.lineWidth = 16; c.beginPath(); c.arc(0, -360, 144, Math.PI * 1.12, Math.PI * 1.34); c.stroke();
    c.beginPath(); c.arc(0, -360, 144, Math.PI * 1.40, Math.PI * 1.43); c.stroke();
  });
}

function drawEye(ctx, side, open, s) {
  ctx.save();
  ctx.translate(side * 56, -398);
  ctx.scale(s.eyeS, s.eyeS);
  ctx.lineCap = 'round'; ctx.strokeStyle = C.ink;
  if (s.happy > 0.5) {
    ctx.beginPath(); ctx.arc(0, 14, 26, Math.PI * 1.15, Math.PI * 1.85);
    ctx.lineWidth = ST.feat; ctx.stroke();
  } else if (open < 0.15) {
    ctx.beginPath(); ctx.moveTo(-26, 4); ctx.quadraticCurveTo(0, 14, 26, 4);
    ctx.lineWidth = ST.feat; ctx.stroke();
  } else {
    const eye = (c) => ell(c, 0, 0, 30, 40 * open);
    ctx.beginPath(); eye(ctx); ctx.fillStyle = C.white; ctx.fill();
    ctx.save(); ctx.clip();
    const pr = 19 * s.pupS;
    ctx.beginPath(); ctx.ellipse(s.px, s.py + 5, pr * 0.92, pr * 1.12, 0, 0, TAU); ctx.fillStyle = C.ink; ctx.fill();
    ctx.beginPath(); ctx.arc(s.px - pr * 0.32, s.py + 5 - pr * 0.45, Math.max(3.5, pr * 0.36), 0, TAU); ctx.fillStyle = C.white; ctx.fill();
    ctx.restore();
    strokeInk(ctx, eye, ST.line);
  }
  ctx.restore();
}

function drawBrow(ctx, side, raise, rot, s) {
  ctx.save();
  ctx.translate(side * 58, -464 - raise - (s.eyeS - 1) * 32);
  ctx.rotate(side * rot);
  strokeInk(ctx, (c) => { c.moveTo(-21, 3); c.quadraticCurveTo(0, -7, 21, 3); }, ST.feat);
  ctx.restore();
}

function drawMouth(ctx, s) {
  ctx.save();
  ctx.translate(s.mdx, -326);
  const O = s.O;
  const w = lerp(s.mw, s.mw * 0.85, O);
  const yL = lerp(-s.msk * 4, 0, O), yR = lerp(-s.msk * 14, 0, O);
  const cx = lerp(0.5, 1, O);
  const top = lerp(8, -40, O), bot = lerp(12 + 1.35 * s.md, 48, O);
  const m = (c) => {
    c.moveTo(-w, yL);
    c.bezierCurveTo(-w * cx, top, w * cx, top, w, yR);
    c.bezierCurveTo(w * Math.max(cx, 0.6), bot, -w * Math.max(cx, 0.6), bot, -w, yL);
    c.closePath();
  };
  ctx.beginPath(); m(ctx); ctx.fillStyle = C.mouth; ctx.fill();
  if (s.md > 10 || O > 0.3) {
    ctx.save(); ctx.clip();
    ctx.beginPath(); ctx.ellipse(0, bot * 0.78, w * 0.58, 15, 0, 0, TAU); ctx.fillStyle = C.tongue; ctx.fill();
    ctx.restore();
  }
  strokeInk(ctx, m, ST.line);
  ctx.restore();
}

function drawFace(ctx, s) {
  if (PASS === 'sil') return;
  ctx.fillStyle = C.blush;
  for (const side of [-1, 1]) { ctx.beginPath(); ctx.ellipse(side * 100, -348, 20, 11, 0, 0, TAU); ctx.fill(); }
  drawEye(ctx, -1, s.eyeL, s);
  drawEye(ctx, 1, s.eyeR, s);
  drawBrow(ctx, -1, s.bL, s.bLr, s);
  drawBrow(ctx, 1, s.bR, s.bRr, s);
  drawMouth(ctx, s);
}

// white gloves, shadow tone = steel light; shadow offset counter-rotated so the light stays top-left
function drawHand(ctx, x, y, ang, type) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(ang);
  const sh = ST.handSh ? C.steel : null;
  const ca = Math.cos(-ang), sa = Math.sin(-ang);
  const ox = -9, oy = -7;
  const dx = ox * ca - oy * sa, dy = ox * sa + oy * ca;
  // one fused glove shape: palm + fingers, outlined only on the outside
  const glove = (c) => {
    if (type === 'open') for (const a of [-1.0, -0.36, 0.28, 0.92]) ell(c, Math.cos(a) * 30, Math.sin(a) * 30, 18, 11, a);
    else if (type === 'point') rr(c, 8, -10, 64, 20, 10);
    const r = type === 'fist' ? 30 : 28; ell(c, 0, 0, r, r);
  };
  cel(ctx, glove, C.white, sh, dx, dy, null, type !== 'fist');
  ctx.restore();
}

function drawArm(ctx, side, a) {
  const S = SH;
  let dx = a.x - S.x, dy = a.y - S.y;
  let d = Math.hypot(dx, dy);
  const maxD = 2 * ARM * 0.995;
  if (d > maxD) { dx *= maxD / d; dy *= maxD / d; d = maxD; }
  d = Math.max(d, 20);
  const base = Math.atan2(dy, dx);
  const off = Math.acos(clamp(d / (2 * ARM), -1, 1));
  const e1 = { x: S.x + Math.cos(base + off) * ARM, y: S.y + Math.sin(base + off) * ARM };
  const e2 = { x: S.x + Math.cos(base - off) * ARM, y: S.y + Math.sin(base - off) * ARM };
  const score = (e) => (e.x - S.x) * a.hx + (e.y - S.y) * a.hy;
  const el = score(e1) >= score(e2) ? e1 : e2;
  const hand = { x: S.x + dx, y: S.y + dy };
  const P = (p) => ({ x: p.x * side, y: p.y });
  const s0 = P({ x: S.x - 8, y: S.y }), e0 = P(el), h0 = P(hand);
  if (PASS !== 'sil') {
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(s0.x, s0.y); ctx.lineTo(e0.x, e0.y); ctx.lineTo(h0.x, h0.y);
    ctx.strokeStyle = C.ink; ctx.lineWidth = ST.arm; ctx.stroke();
    ctx.restore();
  }
  drawHand(ctx, h0.x, h0.y, Math.atan2(h0.y - e0.y, h0.x - e0.x), a.hand);
}

function drawDots(ctx, s) {
  const P = [[176, -500, 14], [218, -552, 20], [272, -598, 28]];
  for (let i = 0; i < 3; i++) {
    const k = s.dots[i];
    if (k < 0.04) continue;
    cel(ctx, (c) => ell(c, P[i][0], P[i][1], P[i][2] * k, P[i][2] * k), C.white);
  }
}

function drawConfetti(ctx, t) {
  for (let i = 0; i < 12; i++) {
    const r = rand(i + 7);
    const t0 = i < 6 ? 0.08 : 0.5;
    const p = seg(t, t0, t0 + 0.4);
    if (p <= 0 || p >= 1) continue;
    const ang = -Math.PI / 2 + (r() - 0.5) * 2.6;
    const sp = 330 + r() * 180;
    const spin = (r() - 0.5) * 10;
    const x = Math.cos(ang) * sp * p;
    const y = -380 + Math.sin(ang) * sp * p + 520 * p * p;
    // pop in, then shrink out (no alpha fade: stays flat)
    const sc = ease.back(Math.min(1, p * 5)) * (1 - ease.in(seg(p, 0.7, 1)));
    if (sc < 0.03) continue;
    ctx.save();
    ctx.translate(x, y); ctx.scale(sc, sc);
    drawBill(ctx, 0, 0, 66, 34, ang + spin * p, Math.cos(p * 9 + i), false);
    ctx.restore();
  }
}

// ---------- sparks ("chispas": Chispa's flight trail) ----------
function starP(x, y, r, rot) {
  return (c) => {
    const pts = [];
    for (let i = 0; i < 8; i++) {
      const a = rot + i * Math.PI / 4, rr2 = i % 2 ? r * 0.42 : r;
      pts.push([x + Math.cos(a) * rr2, y + Math.sin(a) * rr2]);
    }
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i <= 8; i++) { const p = pts[i % 8]; c.lineTo(p[0], p[1]); }
    c.closePath();
  };
}
const SPARK_COL = () => [C.glassLit, C.glass, C.white, C.glassSh];
function sparkList(pose, t, s) {
  const out = [];
  const secs = POSES[pose] || 1;
  const tt = t * secs;
  // flight trail: emitted from the fly-stance base, drifts back (screen-left)
  let gate = null;
  if (pose === 'fly') gate = () => true;
  else if (pose === 'land') gate = (e) => e < 0.05 || e > 0.76 * secs;
  if (gate) {
    const o = bodyPt(flyState(0), 0, -40);
    const N = 7, per = 0.5;
    for (let i = 0; i < N; i++) {
      const r = rand(i * 13 + 5);
      const off = (i / N) * per;
      const age = fmod(tt - off, per);
      if (!gate(tt - age)) continue;
      const p = age / per;
      const pe = 1 - Math.pow(1 - p, 1.5);
      const sz = (26 + r() * 20) * ease.back(Math.min(1, p / 0.14)) * (1 - ease.in(seg(p, 0.4, 1)));
      if (sz < 3) continue;
      const x = o.x - 10 - pe * (250 + r() * 40);
      const y = o.y + 20 + (r() - 0.5) * 110 * (0.3 + p) + pe * 40 + Math.sin(p * 5 + i) * 12;
      out.push({ x, y, r: sz, rot: p * (r() - 0.5) * 6, col: SPARK_COL()[i % 4] });
    }
  }
  // bursts at the feet: touch-down / take-off
  const bursts = pose === 'land' ? [[0.22, 0.36, 7, 3], [0.63, 0.75, 6, 9]] : pose === 'cta' ? [[0.13, 0.25, 5, 21]] : [];
  for (const [a, b, n, seed] of bursts) {
    const p = seg(t, a, b);
    if (p <= 0 || p >= 1) continue;
    for (let i = 0; i < n; i++) {
      const r = rand(seed * 31 + i);
      const side = i % 2 ? 1 : -1;
      const ang = side > 0 ? -0.3 - r() * 0.8 : Math.PI + 0.3 + r() * 0.8;
      const d = 60 + (120 + r() * 90) * ease.out(p);
      const sz = (22 + r() * 14) * ease.back(Math.min(1, p * 6)) * (1 - ease.in(seg(p, 0.5, 1)));
      if (sz < 2) continue;
      out.push({ x: Math.cos(ang) * d, y: -40 + Math.sin(ang) * d, r: sz, rot: p * 3 * side, col: SPARK_COL()[(i + seed) % 4] });
    }
  }
  // cta hover: little sparks puff down from the base while it hovers
  if (pose === 'cta') {
    const N = 4, per = 0.3;
    for (let i = 0; i < N; i++) {
      const r = rand(i * 7 + 40);
      const age = fmod(tt - (i / N) * per, per);
      const e = tt - age;
      if (e < 0.28 * secs || e > 0.8 * secs) continue;
      const p = age / per;
      const sz = (20 + r() * 12) * ease.back(Math.min(1, p / 0.2)) * (1 - ease.in(seg(p, 0.4, 1)));
      if (sz < 2) continue;
      out.push({ x: (r() - 0.5) * 70 + (i % 2 ? 12 : -12) * p * 4, y: -86 + 8 + p * 100, r: sz, rot: p * 4, col: SPARK_COL()[i % 4] });
    }
  }
  return out;
}
// sparks get a lighter silhouette than the body, or the ink swallows them at small sizes
function drawSparks(ctx, list) {
  for (const k of list) {
    const p = starP(k.x, k.y, k.r, k.rot);
    if (PASS === 'sil') {
      if (!ST.sil) continue;
      ctx.beginPath(); p(ctx); ctx.fillStyle = C.ink; ctx.fill();
      ctx.lineWidth = ST.line + ST.sil; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke();
    } else {
      ctx.beginPath(); p(ctx); ctx.fillStyle = k.col; ctx.fill();
    }
  }
}
// speed lines behind the flyer (ink, like the logo's rays); length scales, never fades
function drawSpeed(ctx, pose, t) {
  if (PASS === 'sil') return;
  let g = 0;
  if (pose === 'fly') g = 1;
  else if (pose === 'land') g = Math.max(1 - ease.out(seg(t, 0, 0.08)), ease.in(seg(t, 0.72, 0.8)));
  if (g < 0.02) return;
  const tt = t * POSES[pose];
  const o = bodyPt(flyState(0), 0, -330);
  const rows = [[-150, 0], [-10, 0.37], [130, 0.7]];
  ctx.save(); ctx.strokeStyle = C.ink; ctx.lineCap = 'round'; ctx.lineWidth = ST.arm - 4;
  for (const [dy, ph] of rows) {
    const p = frac(tt * 3 + ph);
    const len = 110 * Math.sin(Math.PI * p) * g;
    if (len < 4) continue;
    const x0 = o.x - 200 - p * 150 + (dy === -10 ? 40 : 0);
    ctx.beginPath(); ctx.moveTo(x0, o.y + dy); ctx.lineTo(x0 - len, o.y + dy); ctx.stroke();
  }
  ctx.restore();
}
// body-space point -> draw space (same transform order as draw())
function bodyPt(s, x, y) {
  x *= s.sx; y *= s.sy;
  const c = Math.cos(s.tilt), sn = Math.sin(s.tilt);
  const ry = y + 300;
  let X = x * c - ry * sn, Y = x * sn + ry * c - 300;
  X += s.dx;
  const c2 = Math.cos(s.rot), s2 = Math.sin(s.rot);
  return { x: X * c2 - Y * s2, y: X * s2 + Y * c2 - s.lift };
}

function body(ctx, s) {
  drawBase(ctx);
  drawGlass(ctx, s);
  drawScrew(ctx);
  drawFace(ctx, s);
  drawArm(ctx, -1, s.L);
  drawArm(ctx, 1, s.R);
  drawDots(ctx, s);
}

function draw(ctx, t, W, H, P) {
  const pose = P.pose || 'idle';
  const s = poseState(pose, t);
  const k = Math.min(W, H) / 720 * 0.95;
  ctx.save();
  ctx.translate(W / 2, H - 22 * k);
  ctx.scale(k, k);
  if (s.confetti) {
    if (ST.sil) { PASS = 'sil'; drawConfetti(ctx, t); }
    PASS = 'color'; drawConfetti(ctx, t);
  }
  const sparks = sparkList(pose, t, s);
  if (sparks.length) {
    if (ST.sil) { PASS = 'sil'; drawSparks(ctx, sparks); }
    PASS = 'color'; drawSparks(ctx, sparks);
  }
  drawSpeed(ctx, pose, t);
  ctx.translate(0, -s.lift);
  ctx.rotate(s.rot);
  ctx.translate(s.dx, 0);
  if (s.tilt) { ctx.translate(0, -300); ctx.rotate(s.tilt); ctx.translate(0, 300); }
  ctx.scale(s.sx, s.sy);
  drawRays(ctx, s);
  if (ST.sil) { PASS = 'sil'; body(ctx, s); }
  PASS = 'color';
  body(ctx, s);
  ctx.restore();
}
