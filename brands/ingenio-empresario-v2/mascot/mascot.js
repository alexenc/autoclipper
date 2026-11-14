// Chispa v2 — same character as v1 (the logo's bulb, alive, bill in its belly), restyled: clean anime / cel-shaded.
// Rules: flat fills, 1 hard shadow tone (+1 optional highlight) per colour, light from top-left, no gradients, no alpha fades.
// STYLE 'A' = uniform 10 px ink line everywhere.  STYLE 'B' = thick ink silhouette + thin 6 px inner lines, broader shadow.
const STYLE = 'A';
const POSES = { idle: 3, wave: 2.5, point: 2, surprised: 1.5, celebrate: 2.5, thinking: 3 };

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
    lift: 0, sx: 1, sy: 1, rot: 0,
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
  const s = poseState(P.pose || 'idle', t);
  const k = Math.min(W, H) / 720 * 0.95;
  ctx.save();
  ctx.translate(W / 2, H - 22 * k);
  ctx.scale(k, k);
  if (s.confetti) {
    if (ST.sil) { PASS = 'sil'; drawConfetti(ctx, t); }
    PASS = 'color'; drawConfetti(ctx, t);
  }
  ctx.translate(0, -s.lift);
  ctx.rotate(s.rot);
  ctx.scale(s.sx, s.sy);
  drawRays(ctx, s);
  if (ST.sil) { PASS = 'sil'; body(ctx, s); }
  PASS = 'color';
  body(ctx, s);
  ctx.restore();
}
