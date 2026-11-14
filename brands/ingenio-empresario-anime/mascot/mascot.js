// Chispa — ANIME edition (2026-11-02). Same character as brands/ingenio-empresario-v2b (logo bulb with the bill inside,
// wire arms, white gloves, screw base, the logo's 5 rays), redrawn in anime: big glossy eyes with money-green irises,
// thick upper lids, thin brows, a small mouth that opens huge, hatched blush, an "ahoge" curl that acts (sways, stands
// up in shock, bends into a "?" when thinking) and anime reaction symbols (sweat drop, gloom lines, $-eyes, >< laugh,
// tears of joy, glints). Cel shading: flat fills, 1 hard shadow tone, light from top-left, thick ink silhouette.
// Engine poses kept with the same names (idle wave point surprised celebrate thinking fly land talk cta), new ones added:
// present (topic intro, pointer stick up-right), shock, eureka ($-eyes), laugh, thumbsup.
const POSES = {
  idle: 3, wave: 2.5, point: 2, surprised: 1.5, celebrate: 2.5, thinking: 3, fly: 1, land: 3, talk: 3, cta: 2.5,
  present: 2.4, shock: 1.6, eureka: 2, laugh: 2, thumbsup: 2,
  // from the reference reel (instagram De7Fjd3omfT, studied 2026-11-02): the narrator's 3 poses Chispa lacked
  hook: 2, awkward: 2.5, fistpump: 2,
};

const C = {
  ink: '#161616', white: '#FFFFFF',
  glass: '#FFE34A', glassSh: '#F7A21B', glassLit: '#FFF5A0',
  green: '#3FCF5A', greenDk: '#1F7A36', irisLt: '#B4F5B0',
  steel: '#AEBDCE', steelSh: '#7186A0', navy: '#2C3846',
  mouth: '#5A1A28', tongue: '#FF7A6B', blush: '#FF9A6B', blushLine: '#E8553F',
  sweat: '#8FD8FF',
};
const ST = { line: 6, sil: 8, feat: 11, arm: 16, glassSh: [-62, -30], ringSh: [-26, -12] };
let PASS = 'color'; // 'sil' = silhouette pass: every body part filled + stroked fat in ink (reads over any video)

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
function frac(v) { return v - Math.floor(v); }
function fmod(a, m) { return ((a % m) + m) % m; }

function neutral() {
  return {
    lift: 0, sx: 1, sy: 1, rot: 0, tilt: 0, dx: 0,
    R: { x: 176, y: -150, hx: 1, hy: 0.3, hand: 'fist', k: 1 },
    L: { x: 176, y: -150, hx: 1, hy: 0.3, hand: 'fist', k: 1 },
    eye: 'n', eyeL: 1, eyeR: 1, eyeS: 1, px: 0, py: 0, pupS: 1, happy: 0, tremble: 0, dp: 1,
    bL: 0, bLr: 0, bR: 4, bRr: 0,
    mw: 24, md: 0, msk: 0.3, mdx: 0, O: 0, jaw: 0, teeth: 0,
    glow: 0, rays: 0, rayLen: 1, billRot: 0, billFlip: 1, billY: 0,
    dots: [0, 0, 0], confetti: false,
    ahR: 0, ahQ: 0, ahS: 0,
    sweat: 0, sweatX: 150, sweatY: -474, gloom: 0, tears: 0, zig: 0, stick: 0, tipK: 1, tipRot: 0,
    gl: [],
  };
}
function lerpArm(a, b, k) {
  return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), hx: lerp(a.hx, b.hx, k), hy: lerp(a.hy, b.hy, k), hand: k > 0.45 ? b.hand : a.hand, k: lerp(a.k ?? 1, b.k ?? 1, k) };
}
function lerpState(a, b, k) {
  const o = {};
  for (const key in a) {
    const A = a[key], B = b[key];
    if (typeof A === 'number') o[key] = lerp(A, B, k);
    else if (Array.isArray(A)) o[key] = A.map((v, i) => (typeof v === 'number' ? lerp(v, B[i], k) : v));
    else if (A && typeof A === 'object') o[key] = lerpArm(A, B, k);
    else o[key] = k > 0.5 ? B : A;
  }
  return o;
}

// in-flight stance (flying toward screen-right); ph = phase of the 1 s fly loop
function flyState(ph) {
  const s = neutral();
  const b = Math.sin(TAU * ph * 2);
  s.lift = 84 + 9 * b;
  s.tilt = 0.42 + 0.025 * Math.sin(TAU * ph * 2 + 1.2);
  s.sy = 1.03 - 0.015 * b; s.sx = 0.97 + 0.012 * b;
  s.R = { x: 286, y: -404 + 6 * Math.sin(TAU * ph * 2 + 0.6), hx: 0.2, hy: 1, hand: 'fist' };
  s.L = { x: 264 + 8 * Math.sin(TAU * ph * 4), y: -176 + 14 * Math.sin(TAU * ph * 4 + 0.5), hx: 0.2, hy: 1, hand: 'open' };
  s.eyeS = 1.04; s.px = 14; s.py = -6;
  s.bL = -2; s.bR = 2; s.bLr = -0.26; s.bRr = -0.2;
  s.md = 22; s.mw = 30; s.msk = 0.7; s.teeth = 1;
  s.glow = 1;
  s.billRot = 0.16 * Math.sin(TAU * ph * 4); s.billY = -4;
  s.ahR = -0.55 + 0.12 * Math.sin(TAU * ph * 4); // the curl streams back in the wind
  return s;
}

// land: 0-0.36 brake + touch down, 0.36-0.55 exact neutral (cut to talk/idle/present here), 0.55-0.8 take off, 0.8-1 fly stance
function landState(t, tt) {
  const A = flyState(frac(tt));
  const B = neutral();
  B.lift = 80; B.tilt = -0.3; B.dx = 46;
  B.R = { x: 236, y: -424, hx: 1, hy: 0.3, hand: 'open' }; B.L = { x: 250, y: -392, hx: 1, hy: 0.3, hand: 'open' };
  B.eyeS = 1.18; B.pupS = 0.7; B.bL = 18; B.bR = 20; B.O = 0.85; B.mw = 24; B.msk = 0; B.glow = 1; B.billY = -12; B.billRot = -0.2;
  B.ahS = 1; B.ahR = -0.3;
  const Cc = neutral();
  Cc.sy = 0.84; Cc.sx = 1.15;
  Cc.R = { x: 252, y: -206, hx: 1, hy: -0.3, hand: 'open' }; Cc.L = { x: 252, y: -206, hx: 1, hy: -0.3, hand: 'open' };
  Cc.eyeL = Cc.eyeR = 0.08; Cc.bL = -4; Cc.bR = -2; Cc.md = 8; Cc.mw = 30; Cc.msk = 0; Cc.billY = 10; Cc.ahR = 0.35;
  const D = neutral();
  const E = neutral();
  E.sy = 0.86; E.sx = 1.1; E.tilt = 0.12;
  E.R = { x: 206, y: -168, hx: 1, hy: 0.5, hand: 'fist' }; E.L = { x: 206, y: -168, hx: 1, hy: 0.5, hand: 'fist' };
  E.px = 14; E.bL = -4; E.bR = 0; E.bLr = -0.28; E.bRr = -0.22; E.md = 12; E.mw = 30; E.msk = 0.6; E.glow = 1; E.teeth = 1;
  const F = neutral();
  F.lift = 124; F.tilt = 0.3; F.sy = 1.12; F.sx = 0.9;
  F.R = { x: 250, y: -462, hx: 0.3, hy: 1, hand: 'fist' }; F.L = { x: 236, y: -172, hx: 0.2, hy: 1, hand: 'open' };
  F.px = 14; F.py = -10; F.bL = -2; F.bR = 2; F.bLr = -0.26; F.bRr = -0.2; F.md = 26; F.mw = 30; F.msk = 0.7; F.glow = 1; F.teeth = 1; F.ahR = -0.5;
  let s;
  if (t < 0.1) s = lerpState(A, B, ease.out(seg(t, 0, 0.1)));
  else if (t < 0.22) s = lerpState(B, Cc, ease.in(seg(t, 0.1, 0.22)));
  else if (t < 0.36) {
    const k = seg(t, 0.22, 0.36);
    s = lerpState(Cc, D, ease.out(k));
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

// ---------- poses ----------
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
    s.ahR = 0.1 * Math.sin(TAU * t * 2);
  } else if (pose === 'wave') {
    const e = env(t, 0.2, 0.2);
    const wv = Math.sin(TAU * t * 4) * pulse(t, 0.14, 0.28, 0.74, 0.86);
    s.R = lerpArm(n.R, { x: 226 + 34 * wv, y: -438, hx: 1, hy: 0.3, hand: 'open' }, e);
    s.rot = -0.07 * e + 0.02 * wv;
    s.eyeL = 1 - pulse(t, 0.38, 0.44, 0.6, 0.66);
    s.bL -= 6 * pulse(t, 0.38, 0.44, 0.6, 0.66);
    s.bR += 8 * e;
    s.md = 22 * e; s.mw = n.mw + 8 * e; s.msk = 0.3 + 0.4 * e; s.teeth = e > 0.5 ? 1 : 0;
    s.sy = 1 + 0.015 * Math.sin(TAU * t * 2);
    s.ahR = 0.18 * wv;
    const g = pulse(t, 0.38, 0.44, 0.6, 0.66);
    if (g > 0.05) s.gl = [[-128, -446, 22 * g]];
  } else if (pose === 'point') {
    const e = env(t, 0.22, 0.2);
    const jab = e * e * wave(t, 3);
    s.R = lerpArm(n.R, { x: 258 + 16 * jab, y: -432 - 12 * jab, hx: 0.6, hy: 1, hand: 'point' }, e);
    s.L = lerpArm(n.L, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.rot = 0.07 * e;
    s.px = 13 * e; s.py = -12 * e;
    s.bL += 10 * e; s.bR += 12 * e;
    s.md = 20 * e; s.mw = n.mw + 2 * e; s.msk = 0.3 + 0.4 * e;
    s.glow = jab > 0.5 ? 1 : 0;
    s.ahR = 0.12 * Math.sin(TAU * t * 3) * e;
  } else if (pose === 'surprised') {
    // hook "¡Ding!": hops, sparkly star eyes, curl stands up, rays
    const k = env(t, 0.1, 0.32);
    s.lift = 44 * Math.sin(Math.PI * seg(t, 0.06, 0.32));
    s.sy = 1 - 0.1 * Math.sin(Math.PI * seg(t, 0, 0.07)) + 0.08 * Math.sin(Math.PI * seg(t, 0.07, 0.28)) - 0.1 * Math.sin(Math.PI * seg(t, 0.32, 0.44));
    s.sx = 1 + (1 - s.sy) * 0.8;
    const sh = 7 * Math.sin(TAU * t * 14) * pulse(t, 0.3, 0.36, 0.6, 0.75);
    s.R = lerpArm(n.R, { x: 250 + sh, y: -392, hx: 1, hy: 0.5, hand: 'open' }, k);
    s.L = lerpArm(n.L, { x: 250 - sh, y: -392, hx: 1, hy: 0.5, hand: 'open' }, k);
    s.eye = k > 0.5 ? 'star' : 'n';
    s.eyeS = 1 + 0.2 * k;
    s.bL += 20 * k; s.bR += 16 * k;
    s.O = k; s.msk = 0.3 * (1 - k); s.mw = n.mw + 2 * k;
    const pop = ease.back(seg(t, 0.07, 0.2)) * (1 - ease.inOut(seg(t, 0.68, 0.9)));
    s.rays = pop; s.glow = pop > 0.5 ? 1 : 0;
    s.rot = 0.035 * Math.sin(TAU * t * 16) * pulse(t, 0.34, 0.4, 0.55, 0.7);
    s.billY = -14 * k; s.billRot = 0.18 * k * Math.sin(TAU * t * 8);
    s.ahS = k;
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
    s.md = 44 * e; s.mw = n.mw + 16 * e; s.msk = 0.3 * (1 - e); s.teeth = e > 0.5 ? 1 : 0;
    s.bL += 12 * e; s.bR += 8 * e;
    s.glow = e > 0.5 ? 1 : 0; s.rays = e; s.rayLen = 1 + 0.12 * Math.sin(TAU * t * 4);
    s.billFlip = Math.cos(TAU * t * 2); s.billY = -10 * e;
    s.confetti = true;
    s.ahR = 0.25 * Math.sin(TAU * t * 2) * e; s.ahS = 0.5 * e;
  } else if (pose === 'thinking') {
    const e = env(t, 0.16, 0.16);
    const tap = 7 * Math.max(0, Math.sin(TAU * t * 5)) * pulse(t, 0.25, 0.3, 0.68, 0.74);
    s.L = lerpArm(n.L, { x: 48, y: -306 + tap, hx: 0.35, hy: 1, hand: 'fist' }, e);
    s.R = lerpArm(n.R, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.rot = -0.06 * e + 0.015 * Math.sin(TAU * t * 2) * e;
    s.px = 11 * e; s.py = -14 * e;
    s.bR += 14 * e; s.bL -= 7 * e; s.bLr = 0.28 * e;
    s.mw = n.mw - 8 * e; s.msk = 0.3 - 0.9 * e; s.mdx = 12 * e;
    const bl = blinkAt(t, 0.44);
    s.eyeR = 1 - bl; s.eyeL = (1 - 0.42 * e) * (1 - bl); // one eye half-lidded: "hmm..."
    for (let i = 0; i < 3; i++) s.dots[i] = ease.back(seg(t, 0.22 + 0.1 * i, 0.3 + 0.1 * i)) * (1 - ease.inOut(seg(t, 0.8, 0.9)));
    s.glow = Math.max(pulse(t, 0.5, 0.505, 0.53, 0.535), pulse(t, 0.6, 0.605, 0.63, 0.635), pulse(t, 0.7, 0.72, 0.77, 0.8)) > 0.5 ? 1 : 0;
    s.ahQ = ease.inOut(seg(t, 0.12, 0.3)) * (1 - ease.inOut(seg(t, 0.84, 0.97))); // the curl becomes a "?"
    s.ahR = 0.06 * Math.sin(TAU * t * 3) * e;
    s.sweat = e; s.sweatX = -170; s.sweatY = -436; // left side: the thought dots own the right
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
    s.md = 30 * m; s.mw = n.mw + 6 * m; s.msk = lerp(0.3, 0.12, gate);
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
    s.ahR = 0.1 * Math.sin(TAU * t * 3);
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
    s.R = lerpArm(n.R, { x: 206 + 6 * jab, y: -150 + 14 * jab, hx: -1, hy: 0.4, hand: 'point' }, e);
    s.L = lerpArm(n.L, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.px = 12 * e; s.py = 15 * e; s.eyeS = 1 + 0.1 * e;
    s.eye = hov > 0.5 ? 'star' : 'n';
    s.md = 28 * e; s.mw = n.mw + 8 * e; s.msk = lerp(0.3, 0.2, e); s.teeth = e > 0.5 ? 1 : 0;
    s.bL += 14 * e; s.bR += 8 * e;
    s.rot = 0.05 * e + 0.025 * Math.sin(TAU * t * 2) * hov;
    s.glow = (t > 0.2 && t < 0.86) ? 1 : 0;
    s.rays = ease.back(seg(t, 0.18, 0.28)) * (1 - ease.inOut(seg(t, 0.36, 0.46)));
    s.billY = -8 * e;
    s.ahR = 0.2 * Math.sin(TAU * t * 4) * hov;
  } else if (pose === 'present') {
    // "Chispa-sensei": pointer stick up-right at the topic card, taps it twice, says the topic, cocky smirk
    const e = env(t, 0.1, 0.12);
    const tap = pulse(t, 0.2, 0.235, 0.255, 0.3) + pulse(t, 0.36, 0.395, 0.415, 0.46);
    s.R = lerpArm(n.R, { x: 236 + 12 * tap, y: -430 - 14 * tap, hx: 0.6, hy: 1, hand: 'stick' }, e);
    s.L = lerpArm(n.L, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.stick = ease.back(seg(e, 0.45, 1));
    s.tipK = 1 + 0.6 * tap; s.tipRot = TAU * t * 2;
    s.rot = 0.05 * e + 0.015 * tap;
    s.sy = 1 - 0.03 * tap; s.sx = 1 + 0.02 * tap;
    s.px = 13 * e; s.py = -13 * e;
    s.bL += 4 * e; s.bR += 13 * e;
    const syl = Math.abs(Math.sin(TAU * t * 6)) * pulse(t, 0.5, 0.54, 0.78, 0.83);
    s.md = 6 * e + 24 * syl; s.mw = n.mw + 4 * e; s.msk = 0.3 + 0.45 * e * (1 - syl); s.teeth = e > 0.5 ? 1 : 0;
    s.eyeL = s.eyeR = 1 - blinkAt(t, 0.66);
    s.glow = tap > 0.5 ? 1 : 0;
    s.ahR = 0.12 * Math.sin(TAU * t * 2) * e;
  } else if (pose === 'shock') {
    // anime shock: jolts back, eyes go blank with tiny pupils, jaw drops, hands to the cheeks, gloom lines, sweat
    const k = env(t, 0.08, 0.25);
    const jolt = Math.sin(Math.PI * seg(t, 0, 0.16));
    const tr = Math.sin(TAU * t * 20) * pulse(t, 0.16, 0.22, 0.62, 0.72);
    s.lift = 34 * jolt; s.dx = -16 * jolt;
    s.sy = 1 + 0.1 * jolt - 0.1 * Math.sin(Math.PI * seg(t, 0.16, 0.26)) - 0.06 * Math.sin(Math.PI * seg(t, 0.75, 0.92));
    s.sx = 1 + (1 - s.sy) * 0.8;
    s.rot = 0.022 * tr - 0.04 * jolt;
    s.R = lerpArm(n.R, { x: 140 + 3 * tr, y: -350, hx: 1, hy: 0.7, hand: 'open' }, k);
    s.L = lerpArm(n.L, { x: 140 - 3 * tr, y: -350, hx: 1, hy: 0.7, hand: 'open' }, k);
    s.eye = k > 0.35 ? 'shock' : 'n'; s.eyeS = 1 + 0.2 * k; s.tremble = 3 * tr;
    s.bL += 20 * k; s.bR += 20 * k; s.bLr = -0.3 * k; s.bRr = -0.3 * k;
    s.O = k; s.jaw = 30 * k; s.mw = n.mw + 14 * k; s.msk = 0.3 * (1 - k);
    s.gloom = k; s.sweat = k; s.ahS = k;
    s.zig = ease.back(seg(t, 0.08, 0.2)) * (1 - ease.inOut(seg(t, 0.68, 0.82)));
    s.billY = 16 * k; // the bill drops too
  } else if (pose === 'eureka') {
    // money / eureka: crouch, POP up with one finger high, lights up, $-eyes, huge grin, bill flips
    const crouch = pulse(t, 0.02, 0.08, 0.1, 0.15);
    const e = pulse(t, 0.1, 0.2, 0.84, 0.95);
    const pop = ease.back(seg(t, 0.12, 0.24)) * (1 - ease.inOut(seg(t, 0.8, 0.92)));
    const hop = Math.sin(Math.PI * seg(t, 0.12, 0.3));
    s.lift = 40 * hop;
    s.sy = 1 - 0.1 * crouch + 0.06 * hop - 0.07 * Math.sin(Math.PI * seg(t, 0.3, 0.4)) - 0.05 * Math.sin(Math.PI * seg(t, 0.9, 0.98));
    s.sx = 1 + (1 - s.sy) * 0.8;
    s.R = lerpArm(n.R, { x: 188, y: -478, hx: 1, hy: 0, hand: 'point' }, e);
    s.L = lerpArm(n.L, { x: 112, y: -222, hx: 1, hy: -0.2, hand: 'fist' }, e);
    s.rot = 0.04 * e + 0.02 * Math.sin(TAU * t * 2) * e;
    s.eye = (t > 0.17 && t < 0.86) ? 'dollar' : 'n';
    s.eyeS = 1 + 0.12 * e; s.dp = 1 + 0.12 * Math.sin(TAU * t * 6);
    s.bL += 14 * e; s.bR += 14 * e;
    s.md = 40 * e; s.mw = n.mw + 14 * e; s.msk = 0.3 * (1 - e); s.teeth = e > 0.5 ? 1 : 0;
    s.glow = pop > 0.5 ? 1 : 0; s.rays = pop; s.rayLen = 1 + 0.1 * Math.sin(TAU * t * 4);
    s.billFlip = Math.cos(TAU * t * 2); s.billY = -12 * e;
    s.ahS = e; s.ahR = 0.14 * Math.sin(TAU * t * 6) * e;
    const g = e * (0.65 + 0.35 * Math.sin(TAU * t * 4));
    if (g > 0.05) s.gl = [[-150, -470, 26 * g], [150, -300, 18 * g]];
  } else if (pose === 'laugh') {
    // >< eyes, mouth wide open, holds its belly, shakes, tears of joy
    const e = env(t, 0.12, 0.14);
    const sh = Math.sin(TAU * t * 10);
    s.lift = 10 * Math.abs(sh) * e; s.rot = 0.035 * sh * e; s.tilt = -0.07 * e;
    s.sy = 1 + 0.03 * Math.abs(sh) * e; s.sx = 1 - 0.02 * Math.abs(sh) * e;
    s.R = lerpArm(n.R, { x: 74, y: -196, hx: 1, hy: 0.25, hand: 'open' }, e);
    s.L = lerpArm(n.L, { x: 74, y: -196, hx: 1, hy: 0.25, hand: 'open' }, e);
    s.eye = e > 0.4 ? 'xd' : 'n';
    s.md = 50 * e + 8 * Math.abs(sh) * e; s.mw = n.mw + 22 * e; s.msk = 0.3 * (1 - e); s.teeth = e > 0.5 ? 1 : 0;
    s.bL += 8 * e; s.bR += 8 * e; s.bLr = -0.32 * e; s.bRr = -0.32 * e;
    s.tears = e;
    s.ahR = 0.25 * sh * e;
    s.billRot = 0.1 * sh * e;
  } else if (pose === 'thumbsup') {
    // wink + thumb up + "kira!" glint on the grin
    const e = env(t, 0.16, 0.18);
    const pump = Math.sin(Math.PI * seg(t, 0.16, 0.3));
    s.R = lerpArm(n.R, { x: 252 + 10 * pump, y: -326 - 10 * pump, hx: 1, hy: 0.5, hand: 'thumb' }, e);
    s.L = lerpArm(n.L, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.rot = 0.06 * e; s.sy = 1 - 0.03 * pump; s.sx = 1 + 0.02 * pump;
    s.eyeL = 1 - pulse(t, 0.14, 0.22, 0.8, 0.88);
    s.px = 8 * e; s.py = -4 * e;
    s.bL -= 4 * e; s.bR += 12 * e;
    s.md = 16 * e; s.mw = n.mw + 10 * e; s.msk = 0.3 + 0.6 * e; s.teeth = e > 0.5 ? 1 : 0;
    s.ahR = 0.12 * Math.sin(TAU * t * 2) * e;
    const g = ease.back(seg(t, 0.3, 0.4)) * (1 - ease.in(seg(t, 0.5, 0.62)));
    const g2 = ease.back(seg(t, 0.24, 0.34)) * (1 - ease.in(seg(t, 0.66, 0.78)));
    s.gl = [];
    if (g > 0.05) s.gl.push([44, -334, 26 * g]);
    if (g2 > 0.05) s.gl.push([318, -444, 30 * g2]);
  } else if (pose === 'hook') {
    // reel frame 1: points straight AT the viewer (foreshortened finger, big hand), cocky one-sided grin, 2 jabs "¡tú!"
    const e = env(t, 0.12, 0.16);
    const jab = pulse(t, 0.14, 0.2, 0.24, 0.32) + 0.7 * pulse(t, 0.4, 0.46, 0.5, 0.58);
    s.R = lerpArm(n.R, { x: 206, y: -318 - 6 * jab, hx: 1, hy: 0.5, hand: 'you', k: 1.7 + 0.4 * jab }, e);
    s.L = lerpArm(n.L, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.sx = s.sy = 1 + 0.03 * e + 0.02 * jab;
    s.rot = -0.035 * e;
    s.bR += 16 * e; s.bL -= 3 * e; s.bLr = -0.3 * e;
    s.eyeL = 1 - 0.32 * e;
    s.md = 26 * e; s.mw = n.mw + 12 * e; s.msk = 0.3 + 0.7 * e; s.mdx = -10 * e; s.teeth = e > 0.5 ? 1 : 0;
    s.ahR = 0.12 * Math.sin(TAU * t * 2) * e;
    if (jab > 0.05) s.gl = [[262, -420, 26 * Math.min(1, jab)]];
  } else if (pose === 'awkward') {
    // reel "es difícil": scratches the side of its head, sheepish ^^ eyes, flat toothy grin, sweat drop, curl droops
    const e = env(t, 0.14, 0.16);
    const scr = Math.sin(TAU * t * 6) * pulse(t, 0.18, 0.24, 0.7, 0.78);
    s.L = lerpArm(n.L, { x: 172 + 6 * scr, y: -452 + 9 * scr, hx: 1, hy: -0.7, hand: 'open' }, e);
    s.R = lerpArm(n.R, { x: 96, y: -208, hx: 1, hy: -0.1, hand: 'fist' }, e);
    s.rot = -0.05 * e; s.tilt = -0.04 * e;
    s.happy = e;
    s.bL += 10 * e; s.bR += 10 * e; s.bLr = 0.26 * e; s.bRr = 0.26 * e;
    s.md = 18 * e; s.mw = n.mw + 12 * e; s.msk = 0.3 - 0.3 * e; s.teeth = e > 0.5 ? 1 : 0;
    s.sweat = e; s.sweatX = 168; s.sweatY = -468;
    s.ahR = -0.45 * e + 0.08 * scr;
  } else if (pose === 'fistpump') {
    // reel "¡0,3 s!": fist up beside the face, pumps 3 times, determined brows, lights up on the big number
    const e = env(t, 0.12, 0.16);
    const p = Math.pow(Math.abs(Math.sin(Math.PI * 3 * seg(t, 0.16, 0.8))), 1.5) * e;
    s.R = lerpArm(n.R, { x: 240, y: -440 + 46 * p, hx: 1, hy: 0.4, hand: 'fist', k: 1.45 }, e);
    s.L = lerpArm(n.L, { x: 100, y: -214, hx: 1, hy: -0.1, hand: 'fist', k: 1.15 }, e);
    s.sy = 1 - 0.045 * p; s.sx = 1 + 0.03 * p;
    s.rot = 0.04 * e;
    s.bL -= 8 * e; s.bR -= 8 * e; s.bLr = -0.5 * e; s.bRr = -0.5 * e;
    s.eyeL = s.eyeR = 1 - 0.18 * e;
    s.md = 30 * e; s.mw = n.mw + 12 * e; s.msk = 0.5 * e + 0.3 * (1 - e); s.teeth = e > 0.5 ? 1 : 0;
    const pop = ease.back(seg(t, 0.14, 0.24)) * (1 - ease.inOut(seg(t, 0.72, 0.86)));
    s.glow = pop > 0.5 ? 1 : 0; s.rays = pop; s.rayLen = 1 + 0.15 * p;
    s.billY = -8 * e;
    s.ahS = 0.6 * e; s.ahR = 0.1 * p;
    if (p > 0.1) s.gl = [[300, -500, 26 * p]];
  }
  return s;
}

// ---------- cel drawing core ----------
function strokeInk(ctx, p, w) {
  ctx.beginPath(); p(ctx);
  ctx.lineWidth = w; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
}
// base fill -> hard shadow (shape minus itself shifted toward the light) -> optional highlight -> ink outline.
function cel(ctx, p, base, shadow, dx, dy, hi, union) {
  if (PASS === 'sil') {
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
function starP(x, y, r, rot, inner) {
  return (c) => {
    const pts = [];
    for (let i = 0; i < 8; i++) {
      const a = rot + i * Math.PI / 4, rr2 = i % 2 ? r * (inner || 0.42) : r;
      pts.push([x + Math.cos(a) * rr2, y + Math.sin(a) * rr2]);
    }
    c.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i <= 8; i++) { const p = pts[i % 8]; c.lineTo(p[0], p[1]); }
    c.closePath();
  };
}
// anime glint "kira!": slim 4-point star, white with an ink rim
function glint(ctx, x, y, r) {
  if (r < 2) return;
  const p = starP(x, y, r, -Math.PI / 2, 0.22);
  ctx.beginPath(); p(ctx); ctx.lineWidth = 5; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.fillStyle = C.white; ctx.fill();
}
function dollarStroke(ctx) {
  ctx.beginPath();
  ctx.arc(0, -6, 8, -0.15 * Math.PI, 0.5 * Math.PI, true);
  ctx.arc(0, 6, 8, -0.5 * Math.PI, 0.85 * Math.PI, false);
  ctx.moveTo(0, -20); ctx.lineTo(0, 20);
}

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
      ctx.save(); ctx.scale(k, k); ctx.lineWidth = 7; dollarStroke(ctx); ctx.stroke(); ctx.restore();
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

// ahoge: one curl of "hair" on the top-left of the bulb (between two of the logo's rays). It acts:
// sways, stands straight up (shock/surprise), bends into a "?" (thinking).
const AH = {
  base: [-58, -514],
  N: [[0, 0], [-4, -34], [-30, -50], [-34, -74], [-37, -94], [-26, -106], [-12, -110]],
  Q: [[0, 0], [0, -36], [36, -44], [36, -82], [36, -126], [-38, -128], [-38, -88]],
  S: [[0, 0], [-2, -34], [-5, -66], [-8, -92], [-9, -108], [-10, -120], [-10, -130]],
};
function drawAhoge(ctx, s) {
  const pts = AH.N.map((p, i) => {
    const q = AH.Q[i], st = AH.S[i];
    let x = lerp(p[0], q[0], s.ahQ), y = lerp(p[1], q[1], s.ahQ);
    x = lerp(x, st[0], s.ahS); y = lerp(y, st[1], s.ahS);
    const c = Math.cos(s.ahR), sn = Math.sin(s.ahR);
    return [AH.base[0] + x * c - y * sn, AH.base[1] + x * sn + y * c];
  });
  const path = (c) => {
    c.moveTo(pts[0][0], pts[0][1]);
    c.bezierCurveTo(pts[1][0], pts[1][1], pts[2][0], pts[2][1], pts[3][0], pts[3][1]);
    c.bezierCurveTo(pts[4][0], pts[4][1], pts[5][0], pts[5][1], pts[6][0], pts[6][1]);
  };
  ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); path(ctx);
  if (PASS === 'sil') { ctx.lineWidth = 34; ctx.strokeStyle = C.ink; ctx.stroke(); }
  else {
    ctx.lineWidth = 24; ctx.strokeStyle = C.ink; ctx.stroke();
    ctx.lineWidth = 11; ctx.strokeStyle = mix(C.glass, C.glassLit, s.glow); ctx.stroke();
  }
  ctx.restore();
}

function drawGlass(ctx, s) {
  const base = mix(C.glass, C.glassLit, s.glow);
  const shade = mix(C.glassSh, C.glass, s.glow);
  if (PASS === 'sil') { cel(ctx, glassP, base); return; }
  cel(ctx, glassP, base, shade, ST.glassSh[0], ST.glassSh[1], (c) => {
    c.strokeStyle = C.ink; c.lineWidth = ST.line; c.lineCap = 'round';
    c.beginPath(); c.moveTo(-16, -214 + s.billY); c.lineTo(-28, -160); c.moveTo(16, -210 + s.billY); c.lineTo(28, -160); c.stroke();
    drawBill(c, 0, -232 + s.billY, 124, 62, -0.21 + s.billRot, s.billFlip, true);
    // the logo's white curved highlight, top-left
    c.strokeStyle = C.white; c.lineCap = 'round';
    c.lineWidth = 16; c.beginPath(); c.arc(0, -360, 144, Math.PI * 1.12, Math.PI * 1.3); c.stroke();
    c.beginPath(); c.arc(0, -360, 144, Math.PI * 1.36, Math.PI * 1.39); c.stroke();
    // anime gloom lines over the forehead (shock)
    if (s.gloom > 0.02) {
      c.strokeStyle = C.navy; c.lineWidth = 7;
      for (let i = 0; i < 6; i++) {
        const x = -95 + i * 38;
        const len = (64 + (i % 2) * 26) * ease.out(s.gloom);
        c.beginPath(); c.moveTo(x, -540); c.lineTo(x, -540 + len); c.stroke();
      }
    }
  });
}

// anime eye: white, two-tone money-green iris, big pupil, 2 highlights, thick upper lid with an outer flick
function drawEye(ctx, side, open, s) {
  ctx.save();
  ctx.translate(side * 60, -394);
  ctx.scale(s.eyeS, s.eyeS);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = C.ink;
  const rx = 35, ry = 46;
  const mode = s.eye;
  if (s.happy > 0.5 || mode === 'happy') {
    ctx.beginPath(); ctx.moveTo(-28, 10); ctx.quadraticCurveTo(0, -30, 28, 10); ctx.lineWidth = 11; ctx.stroke();
  } else if (mode === 'xd') {
    ctx.beginPath(); ctx.moveTo(24 * side, -24); ctx.lineTo(-22 * side, 0); ctx.lineTo(24 * side, 24); ctx.lineWidth = 12; ctx.stroke();
  } else if (open < 0.14) {
    ctx.beginPath(); ctx.moveTo(-30, 0); ctx.quadraticCurveTo(0, 16, 30, 0); ctx.lineWidth = 10; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(30 * side, 0); ctx.lineTo(41 * side, -9); ctx.lineWidth = 8; ctx.stroke();
  } else {
    const full = open > 0.9;
    const lidY = full ? -ry - 12 : -ry + (1 - open) * ry * 1.3;
    const eyeP = (c) => ell(c, 0, 0, rx, ry);
    ctx.save();
    ctx.beginPath(); eyeP(ctx); ctx.clip();
    ctx.beginPath(); ctx.rect(-60, lidY, 120, 140); ctx.clip();
    ctx.fillStyle = C.white; ctx.fillRect(-60, -60, 120, 120);
    if (mode === 'shock') {
      ctx.beginPath(); ctx.arc(s.px * 0.3 + s.tremble, 2, 8, 0, TAU); ctx.fillStyle = C.ink; ctx.fill();
    } else if (mode === 'dollar') {
      ctx.save(); ctx.translate(0, 2); ctx.scale(1.75 * s.dp, 1.75 * s.dp);
      dollarStroke(ctx); ctx.lineCap = 'round'; ctx.strokeStyle = C.ink; ctx.lineWidth = 8.5; ctx.stroke();
      dollarStroke(ctx); ctx.strokeStyle = C.green; ctx.lineWidth = 4.2; ctx.stroke();
      ctx.restore();
      glint(ctx, -16, -24, 11);
    } else {
      const ix = s.px, iy = s.py + 6;
      const iris = (c) => ell(c, ix, iy, 27, 35);
      ctx.save();
      ctx.beginPath(); iris(ctx); ctx.fillStyle = C.greenDk; ctx.fill(); ctx.clip();
      ctx.beginPath(); ctx.ellipse(ix, iy + 11, 27, 33, 0, 0, TAU); ctx.fillStyle = C.green; ctx.fill();
      ctx.beginPath(); ctx.ellipse(ix, iy + 25, 15, 7, 0, 0, TAU); ctx.fillStyle = C.irisLt; ctx.fill();
      ctx.beginPath(); ctx.ellipse(ix, iy + 2, 11 * s.pupS, 15 * s.pupS, 0, 0, TAU); ctx.fillStyle = C.ink; ctx.fill();
      ctx.restore();
      strokeInk(ctx, iris, 3.5);
      if (mode === 'star') {
        glint(ctx, ix - 7, iy - 10, 17);
        ctx.beginPath(); ctx.arc(ix + 10, iy + 15, 4.5, 0, TAU); ctx.fillStyle = C.white; ctx.fill();
      } else {
        ctx.beginPath(); ctx.ellipse(ix - 9, iy - 11, 8.5, 11, -0.4, 0, TAU); ctx.fillStyle = C.white; ctx.fill();
        ctx.beginPath(); ctx.arc(ix + 10, iy + 15, 4.5, 0, TAU); ctx.fill();
      }
    }
    ctx.restore();
    // thin clean outline below the lid
    ctx.save(); ctx.beginPath(); ctx.rect(-60, lidY, 120, 140); ctx.clip(); strokeInk(ctx, eyeP, 4); ctx.restore();
    // thick upper lid + outer flick
    let fx, fy;
    if (full) {
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, Math.PI * 1.06, Math.PI * 1.94); ctx.lineWidth = 11; ctx.stroke();
      fx = side * rx * Math.cos(Math.PI * 0.06); fy = -ry * Math.sin(Math.PI * 0.06);
    } else {
      const hw = rx * Math.sqrt(Math.max(0, 1 - (lidY / ry) * (lidY / ry)));
      ctx.beginPath(); ctx.moveTo(-hw - 2, lidY + 2); ctx.quadraticCurveTo(0, lidY - 6, hw + 2, lidY + 2); ctx.lineWidth = 11; ctx.stroke();
      fx = side * (hw + 2); fy = lidY + 2;
    }
    ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(fx + side * 12, fy - 9); ctx.lineWidth = 8; ctx.stroke();
  }
  ctx.restore();
}

function drawBrow(ctx, side, raise, rot, s) {
  ctx.save();
  ctx.translate(side * 60, -468 - raise - (s.eyeS - 1) * 40);
  ctx.rotate(side * rot);
  strokeInk(ctx, (c) => { c.moveTo(-19, 4); c.quadraticCurveTo(0, -6, 19, 2); }, ST.feat);
  ctx.restore();
}

function drawMouth(ctx, s) {
  ctx.save();
  ctx.translate(s.mdx, -316);
  const O = s.O;
  const w = lerp(s.mw, s.mw * 0.85, O);
  const yL = lerp(-s.msk * 4, 0, O), yR = lerp(-s.msk * 14, 0, O);
  const cx = lerp(0.5, 1, O);
  const top = lerp(6, -22, O), bot = lerp(10 + 1.3 * s.md, 40 + s.jaw, O);
  const m = (c) => {
    c.moveTo(-w, yL);
    c.bezierCurveTo(-w * cx, top, w * cx, top, w, yR);
    c.bezierCurveTo(w * Math.max(cx, 0.6), bot, -w * Math.max(cx, 0.6), bot, -w, yL);
    c.closePath();
  };
  ctx.beginPath(); m(ctx); ctx.fillStyle = C.mouth; ctx.fill();
  if (s.md > 10 || O > 0.3) {
    ctx.save(); ctx.clip();
    ctx.beginPath(); ctx.ellipse(0, bot * 0.8, w * 0.58, 13 + s.jaw * 0.3, 0, 0, TAU); ctx.fillStyle = C.tongue; ctx.fill();
    if (s.teeth > 0.5 && bot - top > 26) {
      ctx.beginPath(); ctx.ellipse(0, top * 0.75 + 6, w * 1.1, 12, 0, 0, TAU); ctx.fillStyle = C.white; ctx.fill();
    }
    ctx.restore();
  }
  strokeInk(ctx, m, ST.line);
  ctx.restore();
}

function drawBlush(ctx) {
  for (const side of [-1, 1]) {
    const x = side * 110, y = -342;
    ctx.beginPath(); ctx.ellipse(x, y, 23, 11, 0, 0, TAU); ctx.fillStyle = C.blush; ctx.fill();
    ctx.strokeStyle = C.blushLine; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = -1; i <= 1; i++) { ctx.moveTo(x + i * 12 - 4, y + 6); ctx.lineTo(x + i * 12 + 5, y - 7); }
    ctx.stroke();
  }
}

function drawFace(ctx, s) {
  if (PASS === 'sil') return;
  if (s.gloom < 0.5) drawBlush(ctx);
  drawEye(ctx, -1, s.eyeL, s);
  drawEye(ctx, 1, s.eyeR, s);
  drawBrow(ctx, -1, s.bL, s.bLr, s);
  drawBrow(ctx, 1, s.bR, s.bRr, s);
  drawMouth(ctx, s);
}

// white gloves; 'thumb' = fist with the thumb up (screen-up), 'stick' = fist holding the pointer
function drawHand(ctx, x, y, ang, type, k) {
  ctx.save();
  ctx.translate(x, y); ctx.scale(k || 1, k || 1);
  if (type === 'you') {
    // pointing AT the viewer: fist + a short foreshortened index finger coming toward the camera (screen-aligned)
    // "I want YOU": fist seen from the front, index finger coming straight at the camera (pad + nail on top)
    const kk = k || 1; // line widths stay constant on screen however big the hand is
    const shapes = [[0, 0, 31, 29, 0], [-10, -2, 19, 16, -0.5], [-18, -6, 18, 18, 0]];
    ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.strokeStyle = C.ink;
    if (PASS === 'sil') {
      for (const [x, y, rx, ry, r] of shapes) {
        ctx.beginPath(); ctx.ellipse(x, y, rx, ry, r, 0, TAU);
        ctx.fillStyle = C.ink; ctx.fill(); ctx.lineWidth = (ST.line + 2 * ST.sil) / kk; ctx.stroke();
      }
      ctx.restore();
      return;
    }
    shapes.forEach(([x, y, rx, ry, r], i) => {
      ctx.beginPath(); ctx.ellipse(x, y, rx, ry, r, 0, TAU);
      ctx.fillStyle = C.white; ctx.fill(); ctx.lineWidth = ST.line / kk; ctx.stroke();
      if (i === 0) {
        ctx.lineWidth = 5 / kk;
        ctx.beginPath(); ctx.moveTo(-2, 14); ctx.quadraticCurveTo(14, 18, 24, 6); ctx.stroke(); // curled fingers
        ctx.beginPath(); ctx.moveTo(4, -20); ctx.quadraticCurveTo(20, -14, 24, -2); ctx.stroke(); // thumb over them
      }
    });
    ctx.lineWidth = 5 / kk;
    ctx.beginPath(); ctx.arc(-18, -12, 8, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke(); // nail
    ctx.restore();
    return;
  }
  ctx.rotate(ang);
  const glove = (c) => {
    if (type === 'open') for (const a of [-1.0, -0.36, 0.28, 0.92]) ell(c, Math.cos(a) * 30, Math.sin(a) * 30, 18, 11, a);
    else if (type === 'point') rr(c, 8, -10, 64, 20, 10);
    else if (type === 'thumb') { c.save(); c.rotate(-ang); ell(c, 6, -34, 13, 24); c.restore(); }
    const r = (type === 'fist' || type === 'thumb' || type === 'stick') ? 30 : 28; ell(c, 0, 0, r, r);
  };
  cel(ctx, glove, C.white, null, 0, 0, null, type !== 'fist' && type !== 'stick');
  if (type === 'fist' && (k || 1) > 1.3 && PASS !== 'sil') {
    // big fists (fistpump) get curled-finger lines so they read as a fist, not a ball
    ctx.lineCap = 'round'; ctx.strokeStyle = C.ink; ctx.lineWidth = 4.5;
    ctx.beginPath(); ctx.moveTo(8, -11); ctx.lineTo(20, -11); ctx.moveTo(8, 0); ctx.lineTo(22, 0); ctx.moveTo(8, 11); ctx.lineTo(20, 11); ctx.stroke();
  }
  ctx.restore();
}

function drawStick(ctx, h0, e0, s) {
  if (s.stick < 0.03) return;
  const a = Math.atan2(h0.y - e0.y, h0.x - e0.x);
  const L = 128 * s.stick;
  ctx.save();
  ctx.translate(h0.x, h0.y); ctx.rotate(a);
  cel(ctx, (c) => rr(c, -10, -7, L + 10, 14, 7), C.navy);
  const r = 22 * s.tipK * Math.min(1, s.stick * 1.5);
  cel(ctx, starP(L + 8, 0, r, s.tipRot - a, 0.45), C.glassLit);
  ctx.restore();
}

function drawArm(ctx, side, a, s) {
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
  if (a.hand === 'stick') drawStick(ctx, h0, e0, s);
  drawHand(ctx, h0.x, h0.y, Math.atan2(h0.y - e0.y, h0.x - e0.x), a.hand, a.k);
}

function drawDots(ctx, s) {
  const P = [[176, -500, 14], [218, -552, 20], [272, -598, 28]];
  for (let i = 0; i < 3; i++) {
    const k = s.dots[i];
    if (k < 0.04) continue;
    cel(ctx, (c) => ell(c, P[i][0], P[i][1], P[i][2] * k, P[i][2] * k), C.white);
  }
}

// ---------- anime reaction symbols (colour pass only) ----------
function dropP(x, y, r) {
  return (c) => {
    c.moveTo(x, y - 1.8 * r);
    c.bezierCurveTo(x + 0.35 * r, y - 1.0 * r, x + r, y - 0.5 * r, x + r, y);
    c.arc(x, y, r, 0, Math.PI);
    c.bezierCurveTo(x - r, y - 0.5 * r, x - 0.35 * r, y - 1.0 * r, x, y - 1.8 * r);
    c.closePath();
  };
}
function drawDrop(ctx, x, y, r) {
  if (r < 2) return;
  const p = dropP(x, y, r);
  ctx.beginPath(); p(ctx); ctx.fillStyle = C.sweat; ctx.fill();
  ctx.lineWidth = 5; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke();
  ctx.beginPath(); ctx.ellipse(x - r * 0.38, y - r * 0.1, r * 0.2, r * 0.36, 0.3, 0, TAU); ctx.fillStyle = C.white; ctx.fill();
}
function drawFx(ctx, s, t) {
  if (PASS === 'sil') return;
  if (s.sweat > 0.03) drawDrop(ctx, s.sweatX, s.sweatY + 10 * s.sweat, 24 * ease.back(Math.min(1, s.sweat)));
  if (s.tears > 0.03) {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 2; i++) {
        const p = frac(t * 4 + i * 0.5 + (side > 0 ? 0.25 : 0));
        const x = side * (100 + 80 * p), y = -392 - 50 * p + 150 * p * p;
        drawDrop(ctx, x, y, 12 * s.tears * (1 - 0.5 * p));
      }
    }
  }
  if (s.zig > 0.03) {
    ctx.save(); ctx.strokeStyle = C.ink; ctx.lineWidth = 8; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      const x0 = side * 222, y0 = -470, n = 5, hgt = 130 * s.zig;
      for (let i = 0; i <= n; i++) {
        const x = x0 + side * (i % 2 ? 14 : -6) * s.zig, y = y0 - hgt / 2 + (hgt * i) / n;
        if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
  for (const g of s.gl) glint(ctx, g[0], g[1], g[2]);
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
    const sc = ease.back(Math.min(1, p * 5)) * (1 - ease.in(seg(p, 0.7, 1)));
    if (sc < 0.03) continue;
    ctx.save();
    ctx.translate(x, y); ctx.scale(sc, sc);
    drawBill(ctx, 0, 0, 66, 34, ang + spin * p, Math.cos(p * 9 + i), false);
    ctx.restore();
  }
}

// ---------- sparks ("chispas": flight trail) ----------
const SPARK_COL = () => [C.glassLit, C.glass, C.white, C.glassSh];
function sparkList(pose, t, s) {
  const out = [];
  const secs = POSES[pose] || 1;
  const tt = t * secs;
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
  const bursts = pose === 'land' ? [[0.22, 0.36, 7, 3], [0.63, 0.75, 6, 9]] : pose === 'cta' ? [[0.13, 0.25, 5, 21]] : pose === 'eureka' ? [[0.13, 0.3, 7, 33]] : [];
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
function drawSparks(ctx, list) {
  for (const k of list) {
    const p = starP(k.x, k.y, k.r, k.rot);
    if (PASS === 'sil') {
      ctx.beginPath(); p(ctx); ctx.fillStyle = C.ink; ctx.fill();
      ctx.lineWidth = ST.line + ST.sil; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke();
    } else {
      ctx.beginPath(); p(ctx); ctx.fillStyle = k.col; ctx.fill();
    }
  }
}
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
function bodyPt(s, x, y) {
  x *= s.sx; y *= s.sy;
  const c = Math.cos(s.tilt), sn = Math.sin(s.tilt);
  const ry = y + 300;
  let X = x * c - ry * sn, Y = x * sn + ry * c - 300;
  X += s.dx;
  const c2 = Math.cos(s.rot), s2 = Math.sin(s.rot);
  return { x: X * c2 - Y * s2, y: X * s2 + Y * c2 - s.lift };
}

function body(ctx, s, t) {
  drawBase(ctx);
  drawAhoge(ctx, s);
  drawGlass(ctx, s);
  drawScrew(ctx);
  drawFace(ctx, s);
  drawArm(ctx, -1, s.L, s);
  drawArm(ctx, 1, s.R, s);
  drawDots(ctx, s);
  drawFx(ctx, s, t);
}

function draw(ctx, t, W, H, P) {
  const pose = P.pose || 'idle';
  const s = poseState(pose, t);
  const k = Math.min(W, H) / 720 * 0.92;
  ctx.save();
  ctx.translate(W / 2, H - 22 * k);
  ctx.scale(k, k);
  if (s.confetti) { PASS = 'sil'; drawConfetti(ctx, t); PASS = 'color'; drawConfetti(ctx, t); }
  const sparks = sparkList(pose, t, s);
  if (sparks.length) { PASS = 'sil'; drawSparks(ctx, sparks); PASS = 'color'; drawSparks(ctx, sparks); }
  drawSpeed(ctx, pose, t);
  ctx.translate(0, -s.lift);
  ctx.rotate(s.rot);
  ctx.translate(s.dx, 0);
  if (s.tilt) { ctx.translate(0, -300); ctx.rotate(s.tilt); ctx.translate(0, 300); }
  ctx.scale(s.sx, s.sy);
  drawRays(ctx, s);
  PASS = 'sil'; body(ctx, s, t);
  PASS = 'color'; body(ctx, s, t);
  ctx.restore();
}
