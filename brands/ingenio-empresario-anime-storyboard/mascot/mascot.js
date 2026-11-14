// STORYBOARD of the topic intro (preview only, see ../README.md). Draws a 1080x1920 reel scaled into 720x720.
// Chispa below is a copy of brands/ingenio-empresario-anime/mascot/mascot.js (POSES -> MPOSES, draw -> drawMascot).
const POSES = { intro: 2.4 }; // 2.0 s intro + 0.4 s after the handoff; sheet frames = 0.0 / 0.6 / 1.2 / 1.8 s

// =========================== Chispa (copy) ===========================
const MPOSES = {
  idle: 3, wave: 2.5, point: 2, surprised: 1.5, celebrate: 2.5, thinking: 3, fly: 1, land: 3, talk: 3, cta: 2.5,
  present: 2.4, shock: 1.6, eureka: 2, laugh: 2, thumbsup: 2,
};
const C = {
  ink: '#161616', white: '#FFFFFF',
  glass: '#FFE34A', glassSh: '#F7A21B', glassLit: '#FFF5A0',
  green: '#3FCF5A', greenDk: '#1F7A36', irisLt: '#B4F5B0',
  steel: '#AEBDCE', steelSh: '#7186A0', navy: '#2C3846',
  mouth: '#5A1A28', tongue: '#FF7A6B', blush: '#FF9A6B', blushLine: '#E8553F',
  sweat: '#8FD8FF',
};
const ST = { line: 6, sil: 8, feat: 9, arm: 16, glassSh: [-62, -30], ringSh: [-26, -12] };
let PASS = 'color';
const SH = { x: 152, y: -292 };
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
function neutral() {
  return {
    lift: 0, sx: 1, sy: 1, rot: 0, tilt: 0, dx: 0,
    R: { x: 176, y: -150, hx: 1, hy: 0.3, hand: 'fist' },
    L: { x: 176, y: -150, hx: 1, hy: 0.3, hand: 'fist' },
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
  return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k), hx: lerp(a.hx, b.hx, k), hy: lerp(a.hy, b.hy, k), hand: k > 0.45 ? b.hand : a.hand };
}
// storyboard only needs surprised, present and idle
function poseState(pose, t) {
  const s = neutral();
  const n = neutral();
  if (pose === 'idle') {
    const b = Math.sin(TAU * t * 2);
    s.sy = 1 + 0.02 * b; s.sx = 1 - 0.012 * b;
    s.rot = 0.03 * Math.sin(TAU * t);
    s.ahR = 0.1 * Math.sin(TAU * t * 2);
  } else if (pose === 'surprised') {
    const k = env(t, 0.1, 0.32);
    s.lift = 44 * Math.sin(Math.PI * seg(t, 0.06, 0.32));
    s.sy = 1 - 0.1 * Math.sin(Math.PI * seg(t, 0, 0.07)) + 0.08 * Math.sin(Math.PI * seg(t, 0.07, 0.28)) - 0.1 * Math.sin(Math.PI * seg(t, 0.32, 0.44));
    s.sx = 1 + (1 - s.sy) * 0.8;
    s.R = lerpArm(n.R, { x: 250, y: -392, hx: 1, hy: 0.5, hand: 'open' }, k);
    s.L = lerpArm(n.L, { x: 250, y: -392, hx: 1, hy: 0.5, hand: 'open' }, k);
    s.eye = k > 0.5 ? 'star' : 'n';
    s.eyeS = 1 + 0.2 * k;
    s.bL += 20 * k; s.bR += 16 * k;
    s.O = k; s.msk = 0.3 * (1 - k); s.mw = n.mw + 2 * k;
    const pop = ease.back(seg(t, 0.07, 0.2)) * (1 - ease.inOut(seg(t, 0.68, 0.9)));
    s.rays = pop; s.glow = pop > 0.5 ? 1 : 0;
    s.billY = -14 * k;
    s.ahS = k;
  } else if (pose === 'present') {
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
  }
  return s;
}
function strokeInk(ctx, p, w) {
  ctx.beginPath(); p(ctx);
  ctx.lineWidth = w; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
}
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
function drawBill(ctx, x, y, w, h, rot, flip) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(rot); ctx.scale(flip, 1);
  ctx.beginPath(); rr(ctx, -w / 2, -h / 2, w, h, h * 0.14);
  ctx.fillStyle = PASS === 'sil' ? C.ink : C.green; ctx.fill();
  ctx.lineWidth = PASS === 'sil' ? ST.line + 2 * ST.sil : ST.line; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke();
  if (PASS !== 'sil') {
    const k = h / 62;
    ctx.strokeStyle = C.greenDk; ctx.lineCap = 'round';
    ctx.save(); ctx.scale(k, k); ctx.lineWidth = 7; dollarStroke(ctx); ctx.stroke(); ctx.restore();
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
const AH = {
  base: [-58, -514],
  N: [[0, 0], [-4, -34], [-30, -50], [-34, -74], [-37, -94], [-26, -106], [-12, -110]],
  S: [[0, 0], [-2, -34], [-5, -66], [-8, -92], [-9, -108], [-10, -120], [-10, -130]],
};
function drawAhoge(ctx, s) {
  const pts = AH.N.map((p, i) => {
    const st = AH.S[i];
    const x = lerp(p[0], st[0], s.ahS), y = lerp(p[1], st[1], s.ahS);
    const c = Math.cos(s.ahR), sn = Math.sin(s.ahR);
    return [AH.base[0] + x * c - y * sn, AH.base[1] + x * sn + y * c];
  });
  ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  ctx.bezierCurveTo(pts[1][0], pts[1][1], pts[2][0], pts[2][1], pts[3][0], pts[3][1]);
  ctx.bezierCurveTo(pts[4][0], pts[4][1], pts[5][0], pts[5][1], pts[6][0], pts[6][1]);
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
    drawBill(c, 0, -232 + s.billY, 124, 62, -0.21 + s.billRot, s.billFlip);
    c.strokeStyle = C.white; c.lineCap = 'round';
    c.lineWidth = 16; c.beginPath(); c.arc(0, -360, 144, Math.PI * 1.12, Math.PI * 1.3); c.stroke();
    c.beginPath(); c.arc(0, -360, 144, Math.PI * 1.36, Math.PI * 1.39); c.stroke();
  });
}
function drawEye(ctx, side, open, s) {
  ctx.save();
  ctx.translate(side * 60, -394);
  ctx.scale(s.eyeS, s.eyeS);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = C.ink;
  const rx = 35, ry = 46;
  if (open < 0.14) {
    ctx.beginPath(); ctx.moveTo(-30, 0); ctx.quadraticCurveTo(0, 16, 30, 0); ctx.lineWidth = 10; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(30 * side, 0); ctx.lineTo(41 * side, -9); ctx.lineWidth = 8; ctx.stroke();
  } else {
    const eyeP = (c) => ell(c, 0, 0, rx, ry);
    ctx.save();
    ctx.beginPath(); eyeP(ctx); ctx.clip();
    ctx.fillStyle = C.white; ctx.fillRect(-60, -60, 120, 120);
    const ix = s.px, iy = s.py + 6;
    const iris = (c) => ell(c, ix, iy, 27, 35);
    ctx.save();
    ctx.beginPath(); iris(ctx); ctx.fillStyle = C.greenDk; ctx.fill(); ctx.clip();
    ctx.beginPath(); ctx.ellipse(ix, iy + 11, 27, 33, 0, 0, TAU); ctx.fillStyle = C.green; ctx.fill();
    ctx.beginPath(); ctx.ellipse(ix, iy + 25, 15, 7, 0, 0, TAU); ctx.fillStyle = C.irisLt; ctx.fill();
    ctx.beginPath(); ctx.ellipse(ix, iy + 2, 11 * s.pupS, 15 * s.pupS, 0, 0, TAU); ctx.fillStyle = C.ink; ctx.fill();
    ctx.restore();
    strokeInk(ctx, iris, 3.5);
    if (s.eye === 'star') glint(ctx, ix - 7, iy - 10, 17);
    else { ctx.beginPath(); ctx.ellipse(ix - 9, iy - 11, 8.5, 11, -0.4, 0, TAU); ctx.fillStyle = C.white; ctx.fill(); }
    ctx.beginPath(); ctx.arc(ix + 10, iy + 15, 4.5, 0, TAU); ctx.fillStyle = C.white; ctx.fill();
    ctx.restore();
    strokeInk(ctx, eyeP, 4);
    ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, Math.PI * 1.06, Math.PI * 1.94); ctx.lineWidth = 11; ctx.stroke();
    const fx = side * rx * Math.cos(Math.PI * 0.06), fy = -ry * Math.sin(Math.PI * 0.06);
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
    ctx.beginPath(); ctx.ellipse(0, bot * 0.8, w * 0.58, 13, 0, 0, TAU); ctx.fillStyle = C.tongue; ctx.fill();
    if (s.teeth > 0.5 && bot - top > 26) { ctx.beginPath(); ctx.ellipse(0, top * 0.75 + 6, w * 1.1, 12, 0, 0, TAU); ctx.fillStyle = C.white; ctx.fill(); }
    ctx.restore();
  }
  strokeInk(ctx, m, ST.line);
  ctx.restore();
}
function drawFace(ctx, s) {
  if (PASS === 'sil') return;
  for (const side of [-1, 1]) {
    const x = side * 110, y = -342;
    ctx.beginPath(); ctx.ellipse(x, y, 23, 11, 0, 0, TAU); ctx.fillStyle = C.blush; ctx.fill();
    ctx.strokeStyle = C.blushLine; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = -1; i <= 1; i++) { ctx.moveTo(x + i * 12 - 4, y + 6); ctx.lineTo(x + i * 12 + 5, y - 7); }
    ctx.stroke();
  }
  drawEye(ctx, -1, s.eyeL, s);
  drawEye(ctx, 1, s.eyeR, s);
  drawBrow(ctx, -1, s.bL, s.bLr, s);
  drawBrow(ctx, 1, s.bR, s.bRr, s);
  drawMouth(ctx, s);
}
function drawHand(ctx, x, y, ang, type) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(ang);
  const glove = (c) => {
    if (type === 'open') for (const a of [-1.0, -0.36, 0.28, 0.92]) ell(c, Math.cos(a) * 30, Math.sin(a) * 30, 18, 11, a);
    const r = (type === 'fist' || type === 'stick') ? 30 : 28; ell(c, 0, 0, r, r);
  };
  cel(ctx, glove, C.white, null, 0, 0, null, type !== 'fist' && type !== 'stick');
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
  drawHand(ctx, h0.x, h0.y, Math.atan2(h0.y - e0.y, h0.x - e0.x), a.hand);
}
function body(ctx, s) {
  drawBase(ctx);
  drawAhoge(ctx, s);
  drawGlass(ctx, s);
  drawScrew(ctx);
  drawFace(ctx, s);
  drawArm(ctx, -1, s.L, s);
  drawArm(ctx, 1, s.R, s);
}
function drawMascot(ctx, t, W, H, pose) {
  const s = poseState(pose, t);
  const k = Math.min(W, H) / 720 * 0.92;
  ctx.save();
  ctx.translate(W / 2, H - 22 * k);
  ctx.scale(k, k);
  ctx.translate(0, -s.lift);
  ctx.rotate(s.rot);
  ctx.scale(s.sx, s.sy);
  drawRays(ctx, s);
  PASS = 'sil'; body(ctx, s);
  PASS = 'color'; body(ctx, s);
  ctx.restore();
}

// =========================== storyboard ===========================
const DS = { yellow: '#FFE000', green: '#3FCF5A', ink: '#161616', white: '#FFFFFF', black: '#0B0B0B' };
const FONT = (px) => `900 ${px}px "Arial Black", Arial, sans-serif`;
const VIDEO = { x: 0, y: 586, w: 1080, h: 608 }; // card layout, 16:9 source
const CARD = { cx: 540, cy: 400, w: 960, h: 340 };
const DOCK = { cy: 468, scale: 0.62 };
const LINES = [[['MONTAR UNA', '']], [['LAVANDERÍA', 'y']], [['CON ', ''], ['60-80K€', 'g']]];

function speakerScene(ctx, z) {
  ctx.save();
  ctx.beginPath(); ctx.rect(VIDEO.x, VIDEO.y, VIDEO.w, VIDEO.h); ctx.clip();
  ctx.translate(540, 890); ctx.scale(z, z); ctx.translate(-540, -890);
  ctx.fillStyle = '#2E3846'; ctx.fillRect(0, VIDEO.y, 1080, VIDEO.h);
  ctx.fillStyle = '#3A4658'; ctx.fillRect(80, 640, 260, 300); ctx.fillRect(760, 650, 220, 240); // shelves / frames
  ctx.fillStyle = '#1E242C'; ctx.fillRect(0, 1110, 1080, 90); // desk
  ctx.fillStyle = '#3B4A63'; ctx.beginPath(); ctx.moveTo(380, 1194); ctx.quadraticCurveTo(390, 960, 540, 950); ctx.quadraticCurveTo(690, 960, 700, 1194); ctx.fill();
  ctx.fillStyle = '#C9A27E'; ctx.beginPath(); ctx.ellipse(540, 850, 78, 94, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = '#2A1E18'; ctx.beginPath(); ctx.ellipse(540, 785, 82, 44, 0, Math.PI, TAU); ctx.fill();
  ctx.fillStyle = '#111'; ctx.fillRect(700, 960, 22, 160); ctx.beginPath(); ctx.ellipse(711, 950, 34, 46, 0, 0, TAU); ctx.fill();
  ctx.restore();
}
function topicCard(ctx, cx, cy, sc, rot) {
  ctx.save();
  ctx.translate(cx, cy); ctx.rotate(rot); ctx.scale(sc, sc);
  const w = CARD.w, h = CARD.h;
  ctx.beginPath(); rr(ctx, -w / 2 + 14, -h / 2 + 16, w, h, 36); ctx.fillStyle = DS.ink; ctx.fill(); // hard shadow
  ctx.beginPath(); rr(ctx, -w / 2, -h / 2, w, h, 36); ctx.fillStyle = DS.white; ctx.fill();
  ctx.save(); ctx.clip(); ctx.fillStyle = DS.yellow; ctx.fillRect(-w / 2, -h / 2, 26, h); ctx.restore(); // brand edge
  ctx.lineWidth = 10; ctx.strokeStyle = DS.ink; ctx.stroke();
  ctx.font = FONT(84); ctx.textBaseline = 'alphabetic';
  const lh = 98, y0 = -((LINES.length - 1) * lh) / 2 + 30;
  LINES.forEach((line, i) => {
    const total = line.reduce((a, p) => a + ctx.measureText(p[0]).width, 0);
    let x = -total / 2 + 13;
    for (const [txt, hi] of line) {
      const tw = ctx.measureText(txt).width;
      if (hi) { ctx.beginPath(); rr(ctx, x - 12, y0 + i * lh - 70, tw + 24, 86, 12); ctx.fillStyle = hi === 'g' ? DS.green : DS.yellow; ctx.fill(); }
      ctx.fillStyle = DS.ink; ctx.fillText(txt, x, y0 + i * lh);
      x += tw;
    }
  });
  ctx.restore();
}
function caption(ctx, T) {
  if (T < 1.75) return;
  const k = 1 + 0.2 * (1 - ease.out(seg(T, 1.75, 1.83)));
  const parts = [['TIENE QUE ', DS.white], ['ABRIRLA', DS.yellow]];
  ctx.save();
  ctx.translate(540, 1150); ctx.scale(k, k);
  ctx.font = FONT(64); ctx.lineJoin = 'round';
  const total = parts.reduce((a, p) => a + ctx.measureText(p[0]).width, 0);
  let x = -total / 2;
  for (const [txt, col] of parts) {
    ctx.lineWidth = 14; ctx.strokeStyle = DS.ink; ctx.strokeText(txt, x, 0);
    ctx.fillStyle = col; ctx.fillText(txt, x, 0);
    x += ctx.measureText(txt).width;
  }
  ctx.restore();
}
function brandLine(ctx) {
  ctx.save();
  ctx.font = '700 54px Arial, sans-serif'; ctx.fillStyle = DS.white; ctx.textAlign = 'center';
  ctx.fillText('Ingenio Empresario', 580, 1290);
  ctx.beginPath(); ctx.arc(315, 1272, 24, 0, TAU); ctx.fillStyle = DS.yellow; ctx.fill();
  ctx.restore();
}
function platformGhosts(ctx) {
  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  for (let i = 0; i < 5; i++) { ctx.beginPath(); ctx.arc(1010, 1010 + i * 140, 42, 0, TAU); ctx.fill(); }
  ctx.fillRect(40, 1720, 640, 34); ctx.fillRect(40, 1780, 460, 30); ctx.fillRect(330, 100, 420, 36);
  ctx.setLineDash([18, 14]); ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(255,224,0,0.55)';
  // key-text safe area (all 3 apps): full width up top, clear of the button rail below y 860
  ctx.beginPath(); ctx.moveTo(60, 220); ctx.lineTo(1020, 220); ctx.lineTo(1020, 860); ctx.lineTo(880, 860); ctx.lineTo(880, 1440); ctx.lineTo(60, 1440); ctx.closePath(); ctx.stroke();
  ctx.restore();
}
function label(ctx, T) {
  const beats = T < 0.3 ? ['card slams in', 'Chispa pops up'] : T < 1.45 ? ['Chispa presents:', '2 taps on the card'] : T < 1.8 ? ['card docks = banner', 'Chispa drops out'] : ['speaker: zoom punch', 'captions start'];
  ctx.save();
  ctx.fillStyle = DS.ink; ctx.font = '900 30px Arial, sans-serif';
  ctx.fillText(`${T.toFixed(1)} s`, 12, 40);
  ctx.font = '700 15px Arial, sans-serif';
  ctx.fillText(beats[0], 12, 66); ctx.fillText(beats[1], 12, 86);
  ctx.restore();
}

function draw(ctx, t, W, H, P) {
  const T = t * POSES.intro;
  const s = H / 1920, x0 = (W - 1080 * s) / 2 + 40;
  label(ctx, T);
  ctx.save();
  ctx.translate(x0, 0); ctx.scale(s, s);
  ctx.save();
  ctx.beginPath(); rr(ctx, 0, 0, 1080, 1920, 50); ctx.clip();
  ctx.fillStyle = DS.black; ctx.fillRect(0, 0, 1080, 1920);
  const punch = ease.out(seg(T, 1.75, 1.85)) * (1 - 0.25 * ease.inOut(seg(T, 1.85, 2.3)));
  speakerScene(ctx, 1 + 0.1 * punch);
  // card: slam in (readable on frame 1), bump on each tap, dock into the banner slot
  const inK = ease.out(seg(T, 0, 0.15));
  const bump = Math.max(pulse(T, 0.8, 0.84, 0.86, 0.95), pulse(T, 1.18, 1.22, 1.24, 1.33));
  const d = ease.inOut(seg(T, 1.45, 1.75));
  const sc = lerp(lerp(1.07, 1, inK) + 0.04 * bump, DOCK.scale, d);
  const rot = lerp(-0.04 + 0.02 * bump, 0, d);
  topicCard(ctx, CARD.cx, lerp(CARD.cy, DOCK.cy, d), sc, rot);
  caption(ctx, T);
  if (T > 1.8) brandLine(ctx);
  // Chispa: pops up from below (surprised "Ding"), presents with the pointer, drops out at the handoff
  const m = 600 / 720, fx = 300, fy = 1730;
  const up = (1 - ease.back(seg(T, 0, 0.25))) * 300 + 900 * ease.in(seg(T, 1.5, 1.8));
  if (T < 1.8) {
    ctx.save();
    ctx.translate(fx - 360 * m, fy - 720 * m + up); ctx.scale(m, m);
    if (T < 0.25) drawMascot(ctx, lerp(0.1, 0.24, seg(T, 0, 0.25)), 720, 720, 'surprised');
    else drawMascot(ctx, Math.min(0.62, (T - 0.25) / MPOSES.present), 720, 720, 'present');
    ctx.restore();
  }
  platformGhosts(ctx);
  ctx.restore();
  ctx.beginPath(); rr(ctx, 0, 0, 1080, 1920, 50); ctx.lineWidth = 10; ctx.strokeStyle = DS.ink; ctx.stroke();
  ctx.restore();
}
