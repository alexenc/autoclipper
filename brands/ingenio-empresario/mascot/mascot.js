// Chispa — the Ingenio Empresario mascot: the logo's light bulb, alive, with the dollar bill in its belly.
// Signature gesture: "¡Ding!" — the bulb lights up and the logo's rays pop out around its head.
const POSES = { idle: 3, wave: 2.5, point: 2, surprised: 1.5, celebrate: 2.5, thinking: 3 };

const C = {
  ink: '#161616',
  glassHi: '#FFFDEB', glass: '#FFF39C', glassEdge: '#FFE14A', orange: '#F7A21B',
  green: '#3FCF5A', greenLt: '#8BEA98', greenMid: '#2E9E47', greenDk: '#1F7A36',
  steel: '#7186A0', steelLt: '#AEBDCE', steelDk: '#2C3846',
  white: '#FFFFFF', mouth: '#4A1620', tongue: '#F0566A', cheek: 'rgba(255,120,60,0.42)',
};
const SH = { x: 152, y: -292 }; // right shoulder (left is mirrored)
const ARM = 84;                 // upper arm = forearm length

function seg(t, a, b) { return clamp((t - a) / (b - a), 0, 1); }
function env(t, a, b) { return ease.inOut(seg(t, 0, a)) * (1 - ease.inOut(seg(t, 1 - b, 1))); }
function pulse(t, a, b, c, d) { return ease.inOut(seg(t, a, b)) * (1 - ease.inOut(seg(t, c, d))); }
function blinkAt(t, at, d) { const k = clamp(1 - Math.abs(t - at) / (d || 0.035), 0, 1); return k * k * (3 - 2 * k); }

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
    s.glow = 0.35 * jab;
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
    s.glow = 0.55 * Math.max(pulse(t, 0.5, 0.515, 0.53, 0.545), pulse(t, 0.6, 0.615, 0.63, 0.645), pulse(t, 0.7, 0.72, 0.76, 0.8));
  }
  return s;
}

// ---------- drawing helpers ----------
function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
function fillStroke(ctx, fill, lw) {
  ctx.fillStyle = fill; ctx.fill();
  ctx.lineWidth = lw; ctx.strokeStyle = C.ink; ctx.stroke();
}

function drawBill(ctx, x, y, w, h, rot, flip, lw, detail) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(rot); ctx.scale(Math.abs(flip) < 0.06 ? 0.06 : flip, 1);
  rrect(ctx, -w / 2, -h / 2, w, h, h * 0.12);
  fillStroke(ctx, C.green, lw);
  ctx.lineWidth = lw * 0.45; ctx.strokeStyle = C.greenDk;
  rrect(ctx, -w / 2 + h * 0.16, -h / 2 + h * 0.16, w - h * 0.32, h - h * 0.32, h * 0.08); ctx.stroke();
  const r = h * 0.3;
  ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fillStyle = C.greenMid; ctx.fill();
  ctx.lineWidth = lw * 0.55; ctx.strokeStyle = C.greenDk; ctx.stroke();
  ctx.fillStyle = C.greenDk;
  ctx.beginPath(); ctx.arc(-w * 0.3, 0, h * 0.09, 0, TAU); ctx.arc(w * 0.3, 0, h * 0.09, 0, TAU); ctx.fill();
  if (detail) { // the "$"
    const k = r / 17;
    ctx.save(); ctx.scale(k, k);
    ctx.strokeStyle = C.greenLt; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, -4.5, 5, -0.2 * Math.PI, 0.5 * Math.PI, true);
    ctx.arc(0, 4.5, 5, -0.5 * Math.PI, 0.8 * Math.PI, false);
    ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, -13); ctx.lineTo(0, 13); ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function glassPath(ctx) {
  ctx.beginPath();
  ctx.moveTo(-80, -160);
  ctx.bezierCurveTo(-80, -222, -175, -262, -175, -360);
  ctx.arc(0, -360, 175, Math.PI, TAU);
  ctx.bezierCurveTo(175, -262, 80, -222, 80, -160);
  ctx.closePath();
}

function drawRays(ctx, s) {
  if (s.rays < 0.02) return;
  const angs = [-90, -50, -130, -12, -168];
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < angs.length; i++) {
    const a = angs[i] * Math.PI / 180;
    const len = 56 * s.rays * s.rayLen * (i === 0 ? 1.1 : 1);
    const r0 = 206 + 6 * s.rays;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, -360 + Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * (r0 + len), -360 + Math.sin(a) * (r0 + len));
    ctx.strokeStyle = C.ink; ctx.lineWidth = 17 * Math.min(1, s.rays * 1.4); ctx.stroke();
  }
  ctx.restore();
}

function drawHalo(ctx, s) {
  if (s.glow < 0.02) return;
  const g = ctx.createRadialGradient(0, -360, 160, 0, -360, 290);
  g.addColorStop(0, `rgba(255,232,60,${0.6 * s.glow})`);
  g.addColorStop(0.45, `rgba(255,232,60,${0.22 * s.glow})`);
  g.addColorStop(1, 'rgba(255,232,60,0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(0, -360, 290, 0, TAU); ctx.fill();
}

function drawBase(ctx) {
  // feet
  for (const side of [-1, 1]) {
    ctx.beginPath(); ctx.ellipse(side * 42, -18, 42, 19, 0, 0, TAU);
    fillStroke(ctx, C.steelDk, 8);
  }
  // contact cap
  ctx.beginPath();
  ctx.moveTo(-56, -76); ctx.lineTo(56, -76);
  ctx.quadraticCurveTo(56, -36, 0, -36); ctx.quadraticCurveTo(-56, -36, -56, -76);
  ctx.closePath();
  fillStroke(ctx, C.steelDk, 8);
}

function drawScrew(ctx) {
  for (let i = 3; i >= 0; i--) {
    const hw = 84 - i * 5, y = -168 + i * 25;
    rrect(ctx, -hw, y, hw * 2, 27, 13);
    fillStroke(ctx, C.steel, 7);
    ctx.beginPath(); ctx.moveTo(-hw + 16, y + 9); ctx.lineTo(hw - 16, y + 9);
    ctx.strokeStyle = C.steelLt; ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.stroke();
  }
}

function drawGlass(ctx, s) {
  glassPath(ctx);
  const g = ctx.createRadialGradient(-50, -420, 0, -50, -420, 300);
  g.addColorStop(0, C.glassHi); g.addColorStop(0.45, C.glass); g.addColorStop(0.75, C.glassEdge); g.addColorStop(1, C.orange);
  ctx.fillStyle = g; ctx.fill();
  if (s.glow > 0.01) {
    const w = ctx.createRadialGradient(0, -380, 20, 0, -380, 200);
    w.addColorStop(0, `rgba(255,255,240,${0.85 * s.glow})`);
    w.addColorStop(1, `rgba(255,250,200,${0.25 * s.glow})`);
    ctx.fillStyle = w; ctx.fill();
  }
  // filament + bill inside
  ctx.save();
  glassPath(ctx); ctx.clip();
  ctx.strokeStyle = C.ink; ctx.lineWidth = 6; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(-16, -214 + s.billY); ctx.lineTo(-26, -160); ctx.moveTo(16, -210 + s.billY); ctx.lineTo(26, -160); ctx.stroke();
  drawBill(ctx, 0, -230 + s.billY, 124, 62, -0.21 + s.billRot, s.billFlip, 6, true);
  ctx.restore();
  // outline
  glassPath(ctx); ctx.lineWidth = 11; ctx.strokeStyle = C.ink; ctx.lineJoin = 'round'; ctx.stroke();
  // highlights
  ctx.strokeStyle = C.white; ctx.lineCap = 'round';
  ctx.lineWidth = 13; ctx.beginPath(); ctx.arc(0, -360, 146, Math.PI * 1.13, Math.PI * 1.36); ctx.stroke();
  ctx.lineWidth = 11; ctx.beginPath(); ctx.arc(0, -360, 146, Math.PI * 1.42, Math.PI * 1.45); ctx.stroke();
}

function drawEye(ctx, side, open, s) {
  ctx.save();
  ctx.translate(side * 56, -400);
  ctx.scale(s.eyeS, s.eyeS);
  ctx.lineCap = 'round';
  if (s.happy > 0.5) {
    ctx.beginPath(); ctx.arc(0, 12, 25, Math.PI * 1.15, Math.PI * 1.85);
    ctx.strokeStyle = C.ink; ctx.lineWidth = 10; ctx.stroke();
  } else if (open < 0.15) {
    ctx.beginPath(); ctx.moveTo(-26, 2); ctx.quadraticCurveTo(0, 12, 26, 2);
    ctx.strokeStyle = C.ink; ctx.lineWidth = 9; ctx.stroke();
  } else {
    ctx.beginPath(); ctx.ellipse(0, 0, 30, 38 * open, 0, 0, TAU);
    ctx.fillStyle = C.white; ctx.fill();
    ctx.save(); ctx.clip();
    const pr = 16 * s.pupS;
    ctx.beginPath(); ctx.arc(s.px, s.py + 4, pr, 0, TAU); ctx.fillStyle = C.ink; ctx.fill();
    ctx.beginPath(); ctx.arc(s.px - pr * 0.35, s.py + 4 - pr * 0.4, Math.max(2.5, pr * 0.33), 0, TAU); ctx.fillStyle = C.white; ctx.fill();
    ctx.restore();
    ctx.beginPath(); ctx.ellipse(0, 0, 30, 38 * open, 0, 0, TAU);
    ctx.strokeStyle = C.ink; ctx.lineWidth = 7; ctx.stroke();
  }
  ctx.restore();
}

function drawBrow(ctx, side, raise, rot, s) {
  ctx.save();
  ctx.translate(side * 58, -462 - raise - (s.eyeS - 1) * 30);
  ctx.rotate(side * rot);
  ctx.beginPath(); ctx.moveTo(-22, 3); ctx.quadraticCurveTo(0, -7, 22, 3);
  ctx.strokeStyle = C.ink; ctx.lineWidth = 11; ctx.lineCap = 'round'; ctx.stroke();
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
  ctx.beginPath();
  ctx.moveTo(-w, yL);
  ctx.bezierCurveTo(-w * cx, top, w * cx, top, w, yR);
  ctx.bezierCurveTo(w * Math.max(cx, 0.6), bot, -w * Math.max(cx, 0.6), bot, -w, yL);
  ctx.closePath();
  ctx.fillStyle = C.mouth; ctx.fill();
  if (s.md > 10 || O > 0.3) {
    ctx.save(); ctx.clip();
    ctx.beginPath(); ctx.ellipse(0, bot * 0.75, w * 0.55, 14, 0, 0, TAU); ctx.fillStyle = C.tongue; ctx.fill();
    ctx.restore();
  }
  ctx.lineWidth = 7; ctx.lineJoin = 'round'; ctx.strokeStyle = C.ink; ctx.stroke();
  ctx.restore();
}

function drawFace(ctx, s) {
  ctx.fillStyle = C.cheek;
  for (const side of [-1, 1]) { ctx.beginPath(); ctx.ellipse(side * 102, -350, 21, 12, 0, 0, TAU); ctx.fill(); }
  drawEye(ctx, -1, s.eyeL, s);
  drawEye(ctx, 1, s.eyeR, s);
  drawBrow(ctx, -1, s.bL, s.bLr, s);
  drawBrow(ctx, 1, s.bR, s.bRr, s);
  drawMouth(ctx, s);
}

function drawHand(ctx, x, y, ang, type) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(ang);
  ctx.lineJoin = 'round';
  if (type === 'open') {
    for (const a of [-1.0, -0.36, 0.28, 0.92]) {
      ctx.save(); ctx.rotate(a); ctx.beginPath(); ctx.ellipse(30, 0, 18, 11, 0, 0, TAU);
      fillStroke(ctx, C.white, 7); ctx.restore();
    }
  } else if (type === 'point') {
    rrect(ctx, 8, -10, 62, 20, 10); fillStroke(ctx, C.white, 7);
  }
  ctx.beginPath(); ctx.arc(0, 0, type === 'fist' ? 30 : 28, 0, TAU);
  fillStroke(ctx, C.white, 8);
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
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(s0.x, s0.y); ctx.lineTo(e0.x, e0.y); ctx.lineTo(h0.x, h0.y);
  ctx.strokeStyle = C.ink; ctx.lineWidth = 19; ctx.stroke();
  ctx.restore();
  drawHand(ctx, h0.x, h0.y, Math.atan2(h0.y - e0.y, h0.x - e0.x), a.hand);
}

function drawDots(ctx, s) {
  const P = [[176, -500, 14], [218, -552, 20], [272, -598, 28]];
  for (let i = 0; i < 3; i++) {
    const k = s.dots[i];
    if (k < 0.02) continue;
    ctx.beginPath(); ctx.arc(P[i][0], P[i][1], P[i][2] * k, 0, TAU);
    fillStroke(ctx, C.white, 6 * Math.min(1, k));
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
    ctx.save();
    ctx.globalAlpha = 1 - seg(p, 0.72, 1);
    const sc = ease.back(Math.min(1, p * 5));
    ctx.translate(x, y); ctx.scale(sc, sc);
    drawBill(ctx, 0, 0, 66, 34, ang + spin * p, Math.cos(p * 9 + i), 5, false);
    ctx.restore();
  }
}

function draw(ctx, t, W, H, P) {
  const s = poseState(P.pose || 'idle', t);
  const k = Math.min(W, H) / 720 * 0.95;
  ctx.save();
  ctx.translate(W / 2, H - 22 * k);
  ctx.scale(k, k);
  if (s.confetti) drawConfetti(ctx, t);
  ctx.translate(0, -s.lift);
  ctx.rotate(s.rot);
  ctx.scale(s.sx, s.sy);
  drawHalo(ctx, s);
  drawRays(ctx, s);
  drawBase(ctx);
  drawGlass(ctx, s);
  drawScrew(ctx);
  drawFace(ctx, s);
  drawArm(ctx, -1, s.L);
  drawArm(ctx, 1, s.R);
  drawDots(ctx, s);
  ctx.restore();
}
