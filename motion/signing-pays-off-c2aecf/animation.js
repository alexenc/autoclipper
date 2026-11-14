// title: Signing Pays Off
const SECONDS = 8;

function draw(ctx, t, W, H, P) {
  const pal = P.palette;
  const ACC = pal.accent, ACC2 = pal.accent2, FG = pal.fg;
  const sm = (a, b, x) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };
  const hexA = (h, a) => {
    let s = String(h).replace('#', '');
    if (s.length === 3) s = s.split('').map(c => c + c).join('');
    const n = parseInt(s.slice(0, 6), 16) || 0;
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };
  const rr = (x, y, w, h, r) => {
    ctx.beginPath(); ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  };
  const circ = (x, y, r) => { ctx.beginPath(); ctx.arc(x, y, Math.max(0, r), 0, TAU); };

  const SKIN = '#f0c39b', SUIT = '#2a3c69', SLEEVE = '#33487c', PANTS = '#1c2745';
  const HAIR = '#2a1f1a', INK = '#1d3b8f', GREEN = '#43c477', GREEND = '#1d7a45', DARK = '#15171d';
  const DX = 540, DY = 770, CX = 540, CY = 395;
  const PX = 560, PY = 616, PS = 0.38;

  // ---------------- lawyer path ----------------
  let fx = 150, fy = 720, s = 0.85, th = 0, sitK = 0, walking = true;
  if (t >= 0.03 && t < 0.17) {
    const u = (t - 0.03) / 0.14, e = ease.inOut(u);
    fx = lerp(150, DX, e); fy = lerp(720, DY, e); s = lerp(0.85, 1, e);
    th = 0.4 * Math.sin(Math.PI * u) * Math.sin((fx - 150) / 200 * TAU);
  } else if (t >= 0.17 && t < 0.77) {
    fx = DX; fy = DY; s = 1; walking = false;
    sitK = t < 0.23 ? ease.inOut((t - 0.17) / 0.06) : t < 0.71 ? 1 : ease.inOut(1 - (t - 0.71) / 0.06);
  } else if (t >= 0.77) {
    const u = Math.min(1, (t - 0.77) / 0.2), e = 2 * u * u - u * u * u;
    fx = lerp(DX, 1300, e); fy = DY; s = 1;
    th = 0.4 * clamp(u * 5) * Math.sin((fx - DX) / 200 * TAU);
  }

  // ---------------- signing timeline ----------------
  const C0 = [0.24, 0.395, 0.55];
  const TB = C0.map(c => c + 0.128);
  const restL = [482, 614], restR = [604, 614];
  const sig = u => [-36 + 72 * u + 7 * Math.sin(u * TAU * 4.5),
                    31 - 9 * Math.sin(u * TAU * 4.5 + 0.6) * (1 - 0.4 * u) + 4 * u];
  const toW = p => [PX + p[0], PY + p[1] * PS];
  const BD = [705, 556];
  const A0 = [DX + 58, DY - 175], L0 = [DX - 58, DY - 175];
  const bcPath = k => [lerp(A0[0], BD[0], k), lerp(A0[1], BD[1], k) - 90 * Math.sin(Math.PI * k)];

  let hL = null, hR = null, slide = null, fly = null, headDown = 0, joy = 0, bc = null, bcFront = false;
  for (const tb of TB) { const a = t - tb; joy = Math.max(joy, sm(-0.004, 0.01, a) * (1 - sm(0.09, 0.13, a))); }
  let boost = 0;
  for (const tb of TB) { const gk = (t - tb) / 0.14; if (gk >= 0 && gk < 1) boost = Math.max(boost, sm(0, 0.1, gk) * (1 - gk)); }

  if (!walking) {
    hL = restL; hR = restR; bc = BD; bcFront = true;
    if (t < 0.23 || t > 0.71) {
      const k = sitK;
      bc = bcPath(k); bcFront = k > 0.35;
      hL = [lerp(L0[0], restL[0], k), lerp(L0[1], restL[1], k)];
      const m = sm(0.6, 1, k);
      hR = [lerp(bc[0], restR[0], m), lerp(bc[1], restR[1], m)];
    }
    for (let i = 0; i < 3; i++) {
      const a = t - C0[i];
      if (a < 0 || a >= 0.135) continue;
      if (a < 0.035) {
        const k = a / 0.035;
        if (k < 0.4) { const e = ease.inOut(k / 0.4); hL = [lerp(restL[0], 368, e), 614]; slide = { x: 410, p: 0 }; }
        else { const e = ease.inOut((k - 0.4) / 0.6); const x = lerp(410, PX, e); slide = { x, p: 0 }; hL = [x - 42, 614]; }
      } else if (a < 0.105) {
        const k = (a - 0.035) / 0.07, p = clamp((k - 0.15) / 0.8);
        slide = { x: PX, p };
        hL = [PX - 42, 614];
        const tip = toW(sig(p)), e = sm(0, 0.15, k);
        hR = [lerp(restR[0], tip[0] + 10, e), lerp(restR[1], tip[1] - 12, e)];
        headDown = sm(0, 0.12, k) * (1 - sm(0.9, 1, k));
      } else {
        const k = (a - 0.105) / 0.03, e = ease.inOut(k), tip = toW(sig(1));
        fly = { k };
        hL = [lerp(PX - 42, restL[0], e), 614];
        hR = [lerp(tip[0] + 10, restR[0], e), lerp(tip[1] - 12, restR[1], e) - 40 * Math.sin(Math.PI * k)];
      }
    }
  }

  // ---------------- pose ----------------
  const by = 160 * (1 - Math.cos(th)) + sitK * 70;
  const shY = -305 + by;
  let hLl, hRl;
  if (walking) {
    const pL = -th * 0.9, pR = th * 0.25;
    hLl = [-58 + Math.sin(pL) * 130, shY + Math.cos(pL) * 130];
    hRl = [58 + Math.sin(pR) * 130, shY + Math.cos(pR) * 130];
    bc = [fx + hRl[0] * s, fy + hRl[1] * s];
  } else {
    hLl = [(hL[0] - fx) / s, (hL[1] - fy) / s];
    hRl = [(hR[0] - fx) / s, (hR[1] - fy) / s];
  }

  const ik = (sx, sy, hx, hy, l, bend) => {
    let dx = hx - sx, dy = hy - sy, d = Math.hypot(dx, dy) || 1;
    const m = 2 * l - 0.5;
    if (d > m) { hx = sx + dx / d * m; hy = sy + dy / d * m; d = m; }
    const b = Math.acos(clamp(d / (2 * l), -1, 1));
    const ang = Math.atan2(dy, dx) + bend * b;
    return [sx + Math.cos(ang) * l, sy + Math.sin(ang) * l, hx, hy];
  };

  // ---------------- drawing helpers ----------------
  const briefcase = (x, y, sc) => {
    ctx.save(); ctx.translate(x, y); ctx.scale(sc, sc);
    ctx.strokeStyle = '#3d2614'; ctx.lineWidth = 5; rr(-14, -4, 28, 16, 6); ctx.stroke();
    ctx.fillStyle = '#8a5a2e'; rr(-38, 8, 76, 52, 6); ctx.fill();
    ctx.fillStyle = '#6e4624'; ctx.fillRect(-38, 21, 76, 3);
    ctx.fillStyle = ACC; ctx.fillRect(-25, 17, 8, 9); ctx.fillRect(17, 17, 8, 9);
    ctx.restore();
  };

  const figureBody = () => {
    ctx.save(); ctx.translate(fx, fy); ctx.scale(s, s);
    if (sitK < 1) { ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.beginPath(); ctx.ellipse(0, 2, 62, 10, 0, 0, TAU); ctx.fill(); }
    ctx.lineCap = 'round';
    for (const sd of [1, -1]) {
      const a = sd < 0 ? th : -th, hx = sd * 17, hy = -160 + by, L = 160 - sitK * 70;
      const ex = hx + Math.sin(a) * L, ey = hy + Math.cos(a) * L;
      ctx.strokeStyle = PANTS; ctx.lineWidth = 28;
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(ex, ey); ctx.stroke();
      ctx.fillStyle = '#0a0b0f'; ctx.beginPath(); ctx.ellipse(ex + 9, ey - 2, 20, 9, 0, 0, TAU); ctx.fill();
    }
    const o = by;
    ctx.fillStyle = SKIN; ctx.fillRect(-11, -352 + o, 22, 30);
    ctx.fillStyle = SUIT; ctx.beginPath();
    ctx.moveTo(-46, -140 + o); ctx.lineTo(-54, -300 + o); ctx.quadraticCurveTo(-56, -324 + o, -30, -326 + o);
    ctx.lineTo(30, -326 + o); ctx.quadraticCurveTo(56, -324 + o, 54, -300 + o); ctx.lineTo(46, -140 + o);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#f4f4f0'; ctx.beginPath();
    ctx.moveTo(-20, -326 + o); ctx.lineTo(20, -326 + o); ctx.lineTo(0, -262 + o); ctx.closePath(); ctx.fill();
    ctx.fillStyle = ACC2; ctx.beginPath();
    ctx.moveTo(-7, -324 + o); ctx.lineTo(7, -324 + o); ctx.lineTo(4, -312 + o); ctx.lineTo(9, -268 + o);
    ctx.lineTo(0, -256 + o); ctx.lineTo(-9, -268 + o); ctx.lineTo(-4, -312 + o); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#1c2949'; ctx.lineWidth = 4; ctx.beginPath();
    ctx.moveTo(-21, -326 + o); ctx.lineTo(-2, -256 + o); ctx.moveTo(21, -326 + o); ctx.lineTo(2, -256 + o);
    ctx.moveTo(-36, -321 + o); ctx.lineTo(-24, -292 + o); ctx.lineTo(-6, -252 + o);
    ctx.moveTo(36, -321 + o); ctx.lineTo(24, -292 + o); ctx.lineTo(6, -252 + o); ctx.stroke();
    ctx.fillStyle = '#1c2949'; circ(0, -232 + o, 3.5); ctx.fill(); circ(0, -205 + o, 3.5); ctx.fill();
    ctx.fillStyle = '#f4f4f0'; ctx.beginPath();
    ctx.moveTo(26, -288 + o); ctx.lineTo(42, -288 + o); ctx.lineTo(39, -298 + o); ctx.lineTo(33, -292 + o); ctx.lineTo(28, -297 + o);
    ctx.closePath(); ctx.fill();

    // head
    const hy = -372 + o + headDown * 6 - joy * 4;
    ctx.save(); ctx.translate(0, hy); ctx.rotate(-0.07 * joy + th * 0.05);
    ctx.fillStyle = SKIN; circ(-35, 4, 8); ctx.fill(); circ(35, 4, 8); ctx.fill(); circ(0, 0, 36); ctx.fill();
    ctx.fillStyle = HAIR; ctx.beginPath();
    ctx.moveTo(-37, 6); ctx.bezierCurveTo(-44, -44, 34, -54, 38, -2);
    ctx.bezierCurveTo(30, -24, 4, -28, -14, -20); ctx.bezierCurveTo(-24, -16, -32, -8, -37, 6);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = DARK; ctx.lineWidth = 2.5;
    rr(-25, -5, 20, 15, 4); ctx.stroke(); rr(5, -5, 20, 15, 4); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-5, 1); ctx.lineTo(5, 1); ctx.stroke();
    if (joy > 0.4) {
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(-15, 5, 5, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
      ctx.beginPath(); ctx.arc(15, 5, 5, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
    } else {
      const ly = 2 + headDown * 3;
      ctx.fillStyle = DARK; circ(-15, ly, 3.4); ctx.fill(); circ(15, ly, 3.4); ctx.fill();
    }
    const bY = -12 - joy * 4;
    ctx.strokeStyle = HAIR; ctx.lineWidth = 3.5; ctx.beginPath();
    ctx.moveTo(-24, bY + 1); ctx.lineTo(-8, bY); ctx.moveTo(8, bY); ctx.lineTo(24, bY + 1); ctx.stroke();
    if (joy > 0.4) {
      ctx.fillStyle = '#6e1f1a'; ctx.beginPath(); ctx.arc(0, 15, 10, 0, Math.PI); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillRect(-7, 15, 14, 3);
    } else {
      ctx.strokeStyle = '#7a3a2a'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(0, 12, 8, 0.25 * Math.PI, 0.75 * Math.PI); ctx.stroke();
    }
    ctx.restore();
    ctx.restore();
  };

  const figureArms = (pen) => {
    ctx.save(); ctx.translate(fx, fy); ctx.scale(s, s);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const [sd, h, bend] of [[-1, hLl, 1], [1, hRl, -1]]) {
      const sx = sd * 48, sy = shY - 8;
      const e = ik(sx, sy, h[0], h[1], 72, bend);
      ctx.strokeStyle = SLEEVE; ctx.lineWidth = 22;
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(e[0], e[1]); ctx.lineTo(e[2], e[3]); ctx.stroke();
      if (pen && sd > 0) {
        ctx.strokeStyle = '#0d0e12'; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(e[2] + 14, e[3] - 24); ctx.lineTo(e[2] - 10, e[3] + 12); ctx.stroke();
        ctx.strokeStyle = ACC; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(e[2] + 14, e[3] - 24); ctx.lineTo(e[2] + 10, e[3] - 18); ctx.stroke();
      }
      ctx.fillStyle = '#f4f4f0'; circ(e[2] - (e[2] - e[0]) * 0.08, e[3] - (e[3] - e[1]) * 0.08, 11); ctx.fill();
      ctx.fillStyle = SKIN; circ(e[2], e[3], 11); ctx.fill();
    }
    ctx.restore();
  };

  const paperAt = (x, y, sy, rot, sc, p, al, seal) => {
    if (al <= 0) return;
    ctx.save(); ctx.globalAlpha = al; ctx.translate(x, y); ctx.rotate(rot); ctx.scale(sc, sc * sy);
    ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fillRect(-46, -56, 100, 120);
    ctx.fillStyle = '#f6f5ef'; ctx.fillRect(-50, -60, 100, 120);
    ctx.fillStyle = '#c8c8c0'; ctx.fillRect(-38, -48, 44, 6);
    for (let j = 0; j < 4; j++) ctx.fillRect(-38, -32 + j * 11, j === 3 ? 48 : 76, 4);
    ctx.fillStyle = '#9b9b93'; ctx.fillRect(-38, 44, 76, 2);
    if (p > 0) {
      ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath();
      const n = Math.max(2, Math.ceil(p * 40));
      for (let j = 0; j <= n; j++) { const q = sig(p * j / n); j ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }
      ctx.stroke();
    }
    if (seal) { ctx.strokeStyle = ACC2; ctx.lineWidth = 3; circ(30, -44, 10); ctx.stroke(); }
    ctx.restore();
  };

  const bill = (x, y, rot, fyS, al) => {
    ctx.save(); ctx.globalAlpha = al; ctx.translate(x, y); ctx.rotate(rot); ctx.scale(1, fyS);
    ctx.fillStyle = GREEN; rr(-32, -16, 64, 32, 4); ctx.fill();
    ctx.strokeStyle = GREEND; ctx.lineWidth = 2.5; ctx.strokeRect(-26, -11, 52, 22);
    ctx.fillStyle = GREEND; circ(0, 0, 8); ctx.fill();
    ctx.fillStyle = '#c9f7da'; ctx.font = 'bold 13px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('$', 0, 1);
    ctx.restore();
  };

  const coin = (x, y, r, sx, al) => {
    if (al <= 0 || r <= 0) return;
    ctx.save(); ctx.globalAlpha = al; ctx.translate(x, y); ctx.scale(sx, 1);
    ctx.fillStyle = ACC; circ(0, 0, r); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.28)'; ctx.lineWidth = Math.max(1.5, r * 0.12); circ(0, 0, r * 0.74); ctx.stroke();
    if (r > 18) {
      ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.font = `${Math.round(r * 1.25)}px Impact`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('$', 0, r * 0.06);
    }
    ctx.restore();
  };

  // ======== scene (zoomed in slightly for phone readability) ========
  ctx.save();
  ctx.translate(540, 600); ctx.scale(1.12, 1.12); ctx.translate(-540, -600);

  // ---------------- room ----------------
  const wg = ctx.createLinearGradient(0, -100, 0, 720);
  wg.addColorStop(0, '#0f1117'); wg.addColorStop(1, '#1a1d25');
  ctx.fillStyle = wg; ctx.fillRect(-100, -100, W + 200, 820);
  ctx.fillStyle = '#0b0c10'; ctx.fillRect(-100, 720, W + 200, H);
  ctx.fillStyle = '#1e222b'; ctx.fillRect(-100, 716, W + 200, 8);

  // lamp light cone
  const la = 0.025 * Math.sin(TAU * t);
  const lx = 540 + Math.sin(la) * 200, ly = 200;
  const cg = ctx.createLinearGradient(0, ly + 38, 0, 860);
  cg.addColorStop(0, `rgba(255,232,170,${0.12 + 0.1 * boost})`); cg.addColorStop(1, 'rgba(255,232,170,0)');
  ctx.fillStyle = cg; ctx.beginPath();
  ctx.moveTo(lx - 50, ly + 38); ctx.lineTo(lx + 50, ly + 38); ctx.lineTo(lx + 340, 860); ctx.lineTo(lx - 340, 860);
  ctx.closePath(); ctx.fill();

  // wall clock
  {
    const kx = 380, ky = 300;
    ctx.fillStyle = '#1d2029'; circ(kx, ky, 44); ctx.fill();
    ctx.strokeStyle = '#3a3f4c'; ctx.lineWidth = 6; circ(kx, ky, 44); ctx.stroke();
    ctx.strokeStyle = hexA(FG, 0.5); ctx.lineWidth = 3;
    for (let j = 0; j < 12; j++) {
      const a = j / 12 * TAU;
      ctx.beginPath(); ctx.moveTo(kx + Math.cos(a) * 32, ky + Math.sin(a) * 32);
      ctx.lineTo(kx + Math.cos(a) * 38, ky + Math.sin(a) * 38); ctx.stroke();
    }
    ctx.lineCap = 'round';
    ctx.strokeStyle = FG; ctx.lineWidth = 5;
    const ha = -2.1;
    ctx.beginPath(); ctx.moveTo(kx, ky); ctx.lineTo(kx + Math.cos(ha) * 20, ky + Math.sin(ha) * 20); ctx.stroke();
    const ma = TAU * t - Math.PI / 2;
    ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.moveTo(kx, ky); ctx.lineTo(kx + Math.cos(ma) * 30, ky + Math.sin(ma) * 30); ctx.stroke();
    const sa = TAU * t * 8 - Math.PI / 2;
    ctx.strokeStyle = ACC2; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(kx, ky); ctx.lineTo(kx + Math.cos(sa) * 34, ky + Math.sin(sa) * 34); ctx.stroke();
    ctx.fillStyle = ACC2; circ(kx, ky, 4); ctx.fill();
  }

  // wall chart
  {
    const x0 = 780, y0 = 245, cw = 200, ch = 150;
    ctx.fillStyle = '#0f1117'; rr(x0, y0, cw, ch, 8); ctx.fill();
    ctx.strokeStyle = '#2e333f'; ctx.lineWidth = 6; rr(x0, y0, cw, ch, 8); ctx.stroke();
    ctx.strokeStyle = '#1b1f28'; ctx.lineWidth = 2;
    for (let j = 1; j < 4; j++) { ctx.beginPath(); ctx.moveTo(x0 + 10, y0 + j * 37); ctx.lineTo(x0 + cw - 10, y0 + j * 37); ctx.stroke(); }
    ctx.fillStyle = '#232b3a';
    for (let j = 0; j < 8; j++) {
      const bh = 18 + j * 8 + 6 * Math.sin(TAU * t * 2 + j);
      ctx.fillRect(x0 + 18 + j * 22, y0 + ch - 12 - bh, 12, bh);
    }
    ctx.strokeStyle = GREEN; ctx.lineWidth = 4; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath();
    let ex = 0, ey = 0;
    for (let j = 0; j < 8; j++) {
      ex = x0 + 24 + j * 22; ey = y0 + ch - 26 - j * 12 - 8 * Math.sin(TAU * t + j * 1.3);
      j ? ctx.lineTo(ex, ey) : ctx.moveTo(ex, ey);
    }
    ctx.stroke();
    ctx.fillStyle = ACC; circ(ex, ey, 5 + 2 * wave(t, 2)); ctx.fill();
  }

  // drifting gold motes
  {
    const R = rand(7);
    for (let i = 0; i < 24; i++) {
      const x = R() * W, sp = 1 + Math.floor(R() * 2), ph = R(), sz = 1.5 + R() * 2.5;
      const u = (t * sp + ph) % 1;
      const y = 900 - u * 640;
      ctx.fillStyle = hexA(ACC, Math.sin(Math.PI * u) * 0.22);
      circ(x + 12 * Math.sin(TAU * (u + ph)), y, sz); ctx.fill();
    }
  }

  // door
  const early = t < 0.08;
  ctx.fillStyle = '#05060a'; ctx.fillRect(75, 320, 150, 400);
  if (early) {
    ctx.save();
    if (t < 0.045) { ctx.beginPath(); ctx.rect(-200, -200, W + 400, 922); ctx.clip(); }
    figureBody();
    if (walking) briefcase(bc[0], bc[1], s);
    figureArms(false);
    ctx.restore();
  }
  {
    const op = sm(0.005, 0.045, t) * (1 - sm(0.15, 0.21, t));
    const pw = 150 * Math.cos(op * 1.32), ex = op * 14;
    const q = (u, v) => [75 + pw * u, lerp(320 - ex * u, 720 + ex * u, v)];
    const quad = (u0, v0, u1, v1) => {
      const a = q(u0, v0), b = q(u1, v0), c = q(u1, v1), d = q(u0, v1);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.closePath();
    };
    ctx.fillStyle = '#262b37'; quad(0, 0, 1, 1); ctx.fill();
    ctx.strokeStyle = '#1b1f28'; ctx.lineWidth = 3;
    quad(0.15, 0.07, 0.85, 0.45); ctx.stroke(); quad(0.15, 0.53, 0.85, 0.93); ctx.stroke();
    const kn = q(0.84, 0.5);
    ctx.fillStyle = ACC; circ(kn[0], kn[1], 5 * Math.max(0.3, pw / 150)); ctx.fill();
  }
  ctx.strokeStyle = '#2e333f'; ctx.lineWidth = 10; ctx.lineJoin = 'miter';
  ctx.beginPath(); ctx.moveTo(70, 722); ctx.lineTo(70, 315); ctx.lineTo(230, 315); ctx.lineTo(230, 722); ctx.stroke();

  // pendant lamp
  ctx.strokeStyle = '#2a2e38'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(540, -100); ctx.lineTo(lx, ly); ctx.stroke();
  ctx.fillStyle = '#2b303c'; ctx.beginPath();
  ctx.moveTo(lx - 20, ly); ctx.lineTo(lx + 20, ly); ctx.lineTo(lx + 56, ly + 38); ctx.lineTo(lx - 56, ly + 38); ctx.closePath(); ctx.fill();
  ctx.fillStyle = ACC; ctx.fillRect(lx - 56, ly + 35, 112, 4);
  ctx.fillStyle = `rgba(255,240,190,${0.75 + 0.25 * boost})`;
  ctx.beginPath(); ctx.ellipse(lx, ly + 40, 30, 7, 0, 0, TAU); ctx.fill();

  // burst glow behind the lawyer
  if (boost > 0) {
    const gg = ctx.createRadialGradient(CX, CY + 30, 0, CX, CY + 30, 280);
    gg.addColorStop(0, hexA(ACC, 0.35 * boost)); gg.addColorStop(1, hexA(ACC, 0));
    ctx.fillStyle = gg; ctx.fillRect(CX - 290, CY - 260, 580, 580);
  }

  // chair
  ctx.fillStyle = '#1b1e27'; rr(452, 438, 176, 250, 34); ctx.fill();
  ctx.strokeStyle = '#2b303c'; ctx.lineWidth = 4; rr(452, 438, 176, 250, 34); ctx.stroke();
  ctx.strokeStyle = '#242832'; ctx.lineWidth = 3;
  for (let j = 0; j < 3; j++) { ctx.beginPath(); ctx.moveTo(496 + j * 44, 472); ctx.lineTo(496 + j * 44, 660); ctx.stroke(); }

  // rug
  ctx.fillStyle = '#151821'; ctx.beginPath(); ctx.ellipse(540, 845, 340, 42, 0, 0, TAU); ctx.fill();

  // lawyer (main layer)
  if (!early) {
    figureBody();
    if (walking) { briefcase(bc[0], bc[1], s); figureArms(false); }
    else if (!bcFront) briefcase(bc[0], bc[1], 1);
  }

  // desk
  ctx.fillStyle = 'rgba(0,0,0,0.4)'; ctx.beginPath(); ctx.ellipse(540, 832, 260, 14, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = '#8a6247'; ctx.beginPath();
  ctx.moveTo(332, 588); ctx.lineTo(748, 588); ctx.lineTo(772, 640); ctx.lineTo(308, 640); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#a67a5a'; ctx.fillRect(308, 640, 464, 10);
  ctx.fillStyle = '#5e412f'; ctx.fillRect(318, 650, 444, 180);
  ctx.strokeStyle = '#4d3526'; ctx.lineWidth = 3; ctx.strokeRect(340, 668, 400, 140);
  ctx.fillStyle = ACC; rr(480, 690, 120, 24, 4); ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(500, 700, 80, 4);

  // desk items
  for (let j = 0; j < 5; j++) paperAt(410, 622 - j * 3, PS, 0, 1, 0, 1, false);
  if (slide) paperAt(slide.x, lerp(610, PY, (slide.x - 410) / (PX - 410)), PS, 0, 1, slide.p, 1, false);
  if (!walking && bcFront) briefcase(bc[0], bc[1], 1);
  if (!walking) figureArms(true);

  // signed paper flies up
  if (fly) {
    const k = fly.k, e = ease.out(k);
    paperAt(lerp(PX, CX, e), lerp(PY, CY, e), lerp(PS, 1, e), -0.25 * Math.sin(Math.PI * k), lerp(1, 0.6, e), 1, 1 - sm(0.7, 1, k), true);
  }

  // money bursts
  for (let i = 0; i < 3; i++) {
    const age = t - TB[i];
    if (age < 0 || age > 0.27) continue;
    const rk = age / 0.05;
    if (rk < 1) {
      ctx.strokeStyle = hexA(ACC, 0.9 * (1 - rk)); ctx.lineWidth = 2 + 8 * (1 - rk);
      circ(CX, CY, 30 + 160 * ease.out(rk)); ctx.stroke();
    }
    const R = rand(1000 + i * 97);
    for (let b = 0; b < 16; b++) {
      const isCoin = b >= 12;
      const dx = (R() - 0.5) * 720, U = 330 + R() * 110, D = 300 + R() * 170, ph = R() * TAU, fl = 1 + R() * 2;
      const rot0 = (R() - 0.5) * 1.2, spin = (R() - 0.5) * 5, delay = R() * 0.02, L = 0.2 + R() * 0.045;
      const a = (age - delay) / L;
      if (a <= 0 || a >= 1) continue;
      const x = CX + dx * ease.out(a) + 22 * Math.sin(TAU * a * 2 + ph) * a;
      const y = CY - 2 * U * a + (2 * U + D) * a * a;
      const al = sm(0, 0.05, a) * (1 - sm(0.75, 1, a));
      const flip = Math.abs(Math.cos(TAU * a * fl + ph));
      if (isCoin) coin(x, y, 12, 0.2 + 0.8 * flip, al);
      else bill(x, y, rot0 + spin * a, 0.25 + 0.75 * flip, al);
    }
    const sk = age / 0.1;
    if (sk < 1) {
      ctx.fillStyle = hexA(FG, 1 - sk);
      for (let j = 0; j < 8; j++) {
        const an = j / 8 * TAU + i * 0.4, d = 50 + 140 * ease.out(sk), z = 10 * (1 - sk);
        const x = CX + Math.cos(an) * d, y = CY + Math.sin(an) * d * 0.7;
        ctx.beginPath();
        ctx.moveTo(x, y - z); ctx.quadraticCurveTo(x, y, x + z, y); ctx.quadraticCurveTo(x, y, x, y + z);
        ctx.quadraticCurveTo(x, y, x - z, y); ctx.quadraticCurveTo(x, y, x, y - z); ctx.fill();
      }
    }
    const ck = age / 0.16;
    if (ck < 1) {
      const sc = Math.max(0, ease.back(clamp(ck / 0.3)));
      coin(CX, CY - 30 - 50 * ease.out(ck), 36 * sc, 0.25 + 0.75 * Math.abs(Math.cos(TAU * ck)), 1 - sm(0.7, 1, ck));
    }
  }

  // plant (foreground right)
  {
    const px = 945;
    for (let j = 0; j < 8; j++) {
      const an = -Math.PI / 2 + (j - 3.5) * 0.28 + 0.06 * Math.sin(TAU * t + j * 0.7);
      const len = 90 + (j % 3) * 25;
      ctx.save(); ctx.translate(px + Math.cos(an) * len / 2, 772 + Math.sin(an) * len / 2); ctx.rotate(an);
      ctx.fillStyle = j % 2 ? '#2f8f5b' : '#3aa86b';
      ctx.beginPath(); ctx.ellipse(0, 0, len / 2, 12, 0, 0, TAU); ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = '#2b303c'; ctx.beginPath();
    ctx.moveTo(px - 42, 768); ctx.lineTo(px + 42, 768); ctx.lineTo(px + 30, 852); ctx.lineTo(px - 30, 852); ctx.closePath(); ctx.fill();
    ctx.fillStyle = ACC; ctx.fillRect(px - 42, 768, 84, 5);
  }

  ctx.restore();

  // calm top strip + soft vignette
  const tg = ctx.createLinearGradient(0, 0, 0, 230);
  tg.addColorStop(0, 'rgba(0,0,0,0.5)'); tg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = tg; ctx.fillRect(0, 0, W, 230);
  const vg = ctx.createRadialGradient(W / 2, H * 0.6, H * 0.35, W / 2, H * 0.6, H * 0.85);
  vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.45)');
  ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
}