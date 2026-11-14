// title: Money Tower Rising
const SECONDS = 8;

function draw(ctx, t, W, H, P) {
  const N = 4, FH = 120, BW = 480, BX = (W - BW) / 2, baseY = 650, S = 1.3;
  const cols = ['#FF5A6E', '#FFC531', '#2EC4B6', '#7B61FF'];
  const dark = ['#D63F55', '#E0A200', '#1E9A8F', '#5A40D8'];
  const SLAB = '#1B1F3B';
  const T = t * N;
  const mod = (i) => ((i % N) + N) % N;
  const eo = (k) => 1 - Math.pow(1 - clamp(k), 3);
  const eio = (k) => { k = clamp(k); return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; };
  const eback = (k) => { k = clamp(k); const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2); };
  const sAt = (x) => { const fi = Math.floor(x), u = x - fi; return fi + eio((u - 0.82) / 0.18); };
  const s = sAt(T), f = Math.floor(T), u = T - f;
  const bottomOf = (i, ss) => baseY - (i - ss) * FH;
  const manX = (j) => BX + BW * (0.3 + 0.4 * hash(mod(j) * 7 + 3));

  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ---- sky ----
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#5EC2FF');
  g.addColorStop(1, '#D9F3FF');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.translate(W / 2, 560);
  ctx.rotate(t * TAU / 8);
  ctx.fillStyle = 'rgba(255,255,255,0.13)';
  for (let k = 0; k < 8; k++) {
    const a0 = k * TAU / 8;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, 1100, a0, a0 + TAU / 16);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  const cl = [[150, 300, 1.0, 0.1], [920, 250, 0.8, 0.5], [230, 600, 0.9, 0.3], [880, 520, 1.1, 0.8], [520, 220, 0.6, 0.65]];
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (const [x0, y0, sc, ph] of cl) {
    const x = x0 + 40 * Math.sin(TAU * (t + ph));
    const y = y0 + 8 * Math.sin(TAU * (2 * t + ph));
    ctx.beginPath();
    ctx.arc(x - 40 * sc, y, 28 * sc, 0, TAU);
    ctx.arc(x, y - 14 * sc, 38 * sc, 0, TAU);
    ctx.arc(x + 42 * sc, y, 26 * sc, 0, TAU);
    ctx.fill();
    rr(x - 68 * sc, y, 136 * sc, 26 * sc, 13 * sc);
    ctx.fill();
  }

  // ---- floors ----
  function drawFloor(i, y, p) {
    const c = mod(i);
    const top = y - FH;
    const pc = eo((p - 0.02) / 0.12);
    const chH = FH * pc;
    if (chH > 1) {
      ctx.fillStyle = SLAB;
      for (let k = 1; k < 4; k++) {
        const cx = BX + k * (BW - 16) / 4;
        ctx.fillRect(cx, y - chH, 16, chH);
      }
    }
    const pw = eio((p - 0.1) / 0.16);
    const wh = (FH - 12) * pw;
    if (wh > 0.5) {
      ctx.fillStyle = cols[c];
      ctx.fillRect(BX, y - wh, BW, wh);
      ctx.fillStyle = dark[c];
      ctx.fillRect(BX + BW - 28, y - wh, 28, wh);
    }
    if (chH > 1) {
      ctx.fillStyle = SLAB;
      ctx.fillRect(BX, y - chH, 10, chH);
      ctx.fillRect(BX + BW - 10, y - chH, 10, chH);
    }
    for (let k = 0; k < 4; k++) {
      const pk = eback((p - 0.28 - k * 0.03) / 0.08);
      if (pk <= 0.01) continue;
      const cx = BX + 86 + k * ((BW - 172) / 3) - 6;
      const cy = top + 12 + (FH - 12) / 2;
      const w = 76 * pk, h = 62 * pk;
      ctx.fillStyle = SLAB;
      rr(cx - w / 2 - 4, cy - h / 2 - 4, w + 8, h + 8, 10 * pk);
      ctx.fill();
      ctx.fillStyle = '#E9F8FF';
      rr(cx - w / 2, cy - h / 2, w, h, 8 * pk);
      ctx.fill();
      ctx.fillStyle = 'rgba(94,194,255,0.45)';
      ctx.beginPath();
      ctx.moveTo(cx - w / 2 + w * 0.15, cy + h / 2);
      ctx.lineTo(cx - w / 2 + w * 0.45, cy - h / 2);
      ctx.lineTo(cx - w / 2 + w * 0.65, cy - h / 2);
      ctx.lineTo(cx - w / 2 + w * 0.35, cy + h / 2);
      ctx.fill();
    }
    const ps = eo((p - 0.22) / 0.1);
    if (ps > 0.01) {
      const sw = (BW + 24) * ps;
      ctx.fillStyle = SLAB;
      rr(W / 2 - sw / 2, top, sw, 14, 5);
      ctx.fill();
    }
  }

  for (let i = Math.floor(s) - 5; i <= f; i++) {
    const y = bottomOf(i, s);
    if (y - FH > H) continue;
    drawFloor(i, y, i < f ? 1 : u);
  }

  // scaffold
  {
    const a = clamp(u / 0.04) * clamp((0.47 - u) / 0.07);
    if (a > 0.01) {
      const y = bottomOf(f, s), top = y - FH - 16;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.strokeStyle = '#FF9F1C';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      const L = BX - 22, R = BX + BW + 22;
      ctx.beginPath();
      for (const x of [L, R]) { ctx.moveTo(x, y); ctx.lineTo(x, top); }
      ctx.moveTo(L - 6, top); ctx.lineTo(L + 30, top);
      ctx.moveTo(R + 6, top); ctx.lineTo(R - 30, top);
      ctx.moveTo(L, y); ctx.lineTo(L - 18, top + 30);
      ctx.moveTo(R, y); ctx.lineTo(R + 18, top + 30);
      ctx.stroke();
      ctx.restore();
    }
  }

  // completion burst
  {
    const k = (u - 0.4) / 0.25;
    if (k > 0 && k < 1) {
      const ry = bottomOf(f, s) - FH;
      const e = eo(k);
      ctx.save();
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 7 * (1 - k) + 1;
      ctx.beginPath();
      ctx.ellipse(W / 2, ry, 60 + 260 * e, 20 + 70 * e, 0, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = '#FFE600';
      for (let q = 0; q < 10; q++) {
        const an = Math.PI + (q / 9) * Math.PI;
        const d = 80 + 220 * e;
        const x = W / 2 + Math.cos(an) * d * 1.3, y = ry + Math.sin(an) * d * 0.6;
        const r = 12 * (1 - k);
        ctx.beginPath();
        ctx.moveTo(x, y - r); ctx.lineTo(x + r * 0.4, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.4, y);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // ---- worker ----
  if (u > 0.38 && u < 0.98) {
    const lt = u;
    const ry = bottomOf(f, s) - FH;
    const mx = manX(f);
    const rise = eback((lt - 0.42) / 0.08) * (1 - Math.pow(clamp((lt - 0.88) / 0.08), 2));
    const hOpen = clamp((lt - 0.38) / 0.04) * clamp((0.98 - lt) / 0.04);
    ctx.fillStyle = '#0D1024';
    ctx.beginPath();
    ctx.ellipse(mx, ry + 2, 36 * hOpen + 0.1, 7 * hOpen + 0.1, 0, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, ry + 3);
    ctx.clip();
    ctx.translate(mx, ry + 3 + (1 - rise) * 130);
    ctx.scale(S, S);
    ctx.fillStyle = '#23395B';
    ctx.fillRect(-13, -28, 11, 28);
    ctx.fillRect(2, -28, 11, 28);
    ctx.lineCap = 'round';
    for (const [side, off] of [[1, 0], [-1, 0.03]]) {
      const q = (lt - 0.5 - off) / 0.06;
      const swing = 0.9 + 0.7 * (0.5 + 0.5 * Math.sin(TAU * q));
      const an = -Math.PI / 2 + swing;
      const sx = side * 14, sy = -56;
      const ax = sx + side * Math.cos(an) * 28, ay = sy + Math.sin(an) * 28;
      ctx.strokeStyle = '#FF7A00';
      ctx.lineWidth = 9;
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ax, ay); ctx.stroke();
      ctx.fillStyle = '#3DDC84';
      ctx.save(); ctx.translate(ax, ay); ctx.rotate(side * 0.5);
      ctx.fillRect(-9, -15, 18, 11);
      ctx.restore();
      ctx.fillStyle = '#F6C59A';
      ctx.beginPath(); ctx.arc(ax, ay, 5.5, 0, TAU); ctx.fill();
    }
    ctx.fillStyle = '#FF7A00';
    rr(-17, -64, 34, 38, 9); ctx.fill();
    ctx.fillStyle = '#FFF3B0';
    ctx.fillRect(-17, -47, 34, 5);
    ctx.fillRect(-9, -64, 5, 36);
    ctx.fillRect(4, -64, 5, 36);
    ctx.fillStyle = '#F6C59A';
    ctx.beginPath(); ctx.arc(0, -76, 12.5, 0, TAU); ctx.fill();
    ctx.fillStyle = SLAB;
    ctx.beginPath(); ctx.arc(-4.5, -76, 1.8, 0, TAU); ctx.arc(4.5, -76, 1.8, 0, TAU); ctx.fill();
    ctx.strokeStyle = SLAB; ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.arc(0, -72, 5, 0.2, Math.PI - 0.2); ctx.stroke();
    ctx.fillStyle = '#FFD60A';
    ctx.beginPath(); ctx.arc(0, -81, 14, Math.PI, 0); ctx.fill();
    rr(-19, -83, 38, 5, 2.5); ctx.fill();
    ctx.fillStyle = '#E0A200';
    ctx.fillRect(-2, -95, 4, 13);
    ctx.restore();
  }

  // ---- money ----
  function bill(x, y, rot, flip, sc, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(flip * sc, sc);
    ctx.fillStyle = '#3DDC84';
    rr(-32, -16, 64, 32, 4); ctx.fill();
    ctx.strokeStyle = '#178F4C';
    ctx.lineWidth = 2.5;
    rr(-27, -11, 54, 22, 3); ctx.stroke();
    ctx.fillStyle = '#178F4C';
    ctx.beginPath(); ctx.arc(0, 0, 9, 0, TAU); ctx.fill();
    ctx.fillStyle = '#E9FFF2';
    ctx.font = 'bold 14px Arial';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('$', 0, 1);
    ctx.restore();
  }

  const vt = 300, NB = 22;
  for (let j = f - 3; j <= f; j++) {
    const lj = T - j;
    if (lj < 0.5) continue;
    const jm = mod(j);
    const mx = manX(j);
    for (let m = 0; m < NB; m++) {
      const r = rand(jm * 1000 + m * 7 + 11);
      const r1 = r(), r2 = r(), r3 = r(), r4 = r(), r5 = r();
      const ts = 0.5 + (m / NB) * 0.36 + r5 * 0.01;
      const a = lj - ts;
      if (a < 0) continue;
      const side = m % 2 ? -1 : 1;
      const ry0 = baseY - (j - sAt(j + ts)) * FH - FH;
      const sx = mx + side * 36 * S;
      const sy = ry0 - 80 * S;
      const vx = side * (120 + r1 * 900);
      const vy0 = -(200 + r2 * 520);
      const x = sx + vx * (1 - Math.exp(-1.6 * a)) / 1.6 + Math.sin(a * TAU * (0.9 + r3) + r3 * TAU) * 38 * clamp(a * 2);
      const y = sy + vt * a + (vy0 - vt) * (1 - Math.exp(-3 * a)) / 3;
      if (y > H + 50 || x < -60 || x > W + 60) continue;
      const rot = (r3 - 0.5) * 1.2 + a * (r4 * 2 - 1) * 5;
      const flip = Math.cos(a * TAU * (0.8 + r4 * 1.2));
      const alpha = clamp(a / 0.02) * clamp((3 - a) / 0.3);
      bill(x, y, rot, flip, 0.8 + r2 * 0.4, alpha);
    }
  }
}