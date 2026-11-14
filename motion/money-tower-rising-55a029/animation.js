// title: Money Tower Rising
const SECONDS = 8;

function draw(ctx, t, W, H, P) {
  const N = 4, FH = 140, BW = 520, BX = W / 2 - BW / 2, BASE = 560, SL = 18;
  const COLS = ['#FF4D6D', '#FFB703', '#06D6A0', '#8338EC'];
  const mod = (a, b) => ((a % b) + b) % b;
  const ft = t * N, k = Math.floor(ft), f = ft - k;
  const scrollAt = (ff) => ease.inOut(clamp((ff - 0.78) / 0.22));
  const s = k + scrollAt(f);
  const bottomY = (j) => BASE + (s - j) * FH;

  function rr(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ---------- background ----------
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#2FA8F5');
  g.addColorStop(1, '#9BE7FF');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.translate(540, 430);
  ctx.rotate(t * TAU / 8);
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  for (let i = 0; i < 16; i += 2) {
    const a0 = (i / 16) * TAU, a1 = ((i + 1) / 16) * TAU;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a0) * 1400, Math.sin(a0) * 1400);
    ctx.lineTo(Math.cos(a1) * 1400, Math.sin(a1) * 1400);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // clouds (single opaque path, no overlap seams)
  const clouds = [[0.0, 300, 1.0], [0.37, 460, 0.8], [0.68, 360, 1.2]];
  ctx.fillStyle = '#F4FBFF';
  for (const [ph, cy, sc] of clouds) {
    const cx = ((t + ph) % 1) * (W + 500) - 250;
    ctx.beginPath();
    ctx.arc(cx, cy, 30 * sc, 0, TAU);
    ctx.moveTo(cx + 40 * sc + 42 * sc, cy - 14 * sc);
    ctx.arc(cx + 40 * sc, cy - 14 * sc, 42 * sc, 0, TAU);
    ctx.moveTo(cx + 86 * sc + 30 * sc, cy);
    ctx.arc(cx + 86 * sc, cy, 30 * sc, 0, TAU);
    ctx.rect(cx, cy, 86 * sc, 30 * sc);
    ctx.fill('nonzero');
  }

  // ---------- floors ----------
  const ww = 86, wh = 70, gap = (BW - 80 - 4 * ww) / 3;
  function drawFloor(j, yb, wallP, winFn, slabY) {
    const col = COLS[mod(j, 4)];
    const hh = (FH - SL) * wallP;
    if (hh > 0) {
      ctx.fillStyle = col;
      ctx.fillRect(BX, yb - hh, BW, hh);
      ctx.fillStyle = 'rgba(0,0,0,0.16)';
      ctx.fillRect(BX + BW - 46, yb - hh, 46, hh);
      ctx.fillStyle = 'rgba(255,255,255,0.2)';
      ctx.fillRect(BX, yb - hh, 16, hh);
    }
    const wy = yb - FH + SL + 26;
    for (let i = 0; i < 4; i++) {
      const sc = winFn(i);
      if (sc <= 0) continue;
      const cx = BX + 40 + i * (ww + gap) + ww / 2, cy = wy + wh / 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(sc, sc);
      rr(-ww / 2, -wh / 2, ww, wh, 9);
      ctx.fillStyle = '#E4F8FF';
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = 'rgba(0,0,0,0.22)';
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.beginPath();
      ctx.moveTo(-ww / 2 + 12, wh / 2 - 7);
      ctx.lineTo(-ww / 2 + 36, -wh / 2 + 7);
      ctx.lineTo(-ww / 2 + 50, -wh / 2 + 7);
      ctx.lineTo(-ww / 2 + 26, wh / 2 - 7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    if (slabY !== null) {
      rr(BX - 18, slabY, BW + 36, SL, 6);
      ctx.fillStyle = '#2B2D42';
      ctx.fill();
    }
  }

  for (let j = k - 4; j < k; j++) {
    const yb = bottomY(j);
    if (yb - FH > H + 20) continue;
    drawFloor(j, yb, 1, () => 1, yb - FH);
  }

  const ybK = bottomY(k), target = ybK - FH;
  const wallP = ease.out(clamp(f / 0.18));
  const d = clamp((f - 0.08) / 0.34);
  const slabY = target - 700 * (1 - ease.in(d));
  drawFloor(k, ybK, wallP, (i) => ease.back(clamp((f - 0.18 - i * 0.035) / 0.1)), slabY);

  // crane hook
  const hookY = f < 0.44 ? slabY - 34 : target - 34 - 760 * ease.in(clamp((f - 0.46) / 0.3));
  if (hookY > -40) {
    ctx.strokeStyle = '#2B2D42';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(540, -10);
    ctx.lineTo(540, hookY);
    ctx.stroke();
    if (f < 0.44) {
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(540, hookY);
      ctx.lineTo(BX + 24, slabY);
      ctx.moveTo(540, hookY);
      ctx.lineTo(BX + BW - 24, slabY);
      ctx.stroke();
    }
    ctx.fillStyle = P.palette.accent2;
    ctx.beginPath();
    ctx.arc(540, hookY, 10, 0, TAU);
    ctx.fill();
  }

  // landing dust
  const e = clamp((f - 0.42) / 0.22);
  if (e > 0 && e < 1) {
    ctx.fillStyle = `rgba(255,255,255,${(1 - e) * 0.9})`;
    for (let side = -1; side <= 1; side += 2) {
      const ex = side < 0 ? BX - 18 : BX + BW + 18;
      for (let i = 0; i < 4; i++) {
        const a = -0.2 - i * 0.35;
        const r = ease.out(e) * (55 + i * 15);
        ctx.beginPath();
        ctx.arc(ex + side * Math.cos(a) * r, target + 9 + Math.sin(a) * r, 15 * (1 - e) + 4, 0, TAU);
        ctx.fill();
      }
    }
  }

  // ---------- worker ----------
  const WX = BX + BW - 110, SC = 1.7;
  const hShow = ease.back(clamp((f - 0.44) / 0.08)) * (1 - ease.in(clamp((f - 0.86) / 0.08)));
  if (hShow > 0.001) {
    ctx.fillStyle = '#11121C';
    ctx.beginPath();
    ctx.ellipse(WX, target + 3, 40, 7, 0, 0, TAU);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, target + 2);
    ctx.clip();
    ctx.translate(WX, target + (1 - hShow) * 190);
    ctx.scale(SC, SC);

    const ph = clamp((f - 0.48) / 0.32);
    const sw = ph > 0 && ph < 1 ? Math.sin(TAU * ph * 12) : 0;
    ctx.fillStyle = '#1D3557';
    ctx.fillRect(-12, -30, 10, 30);
    ctx.fillRect(2, -30, 10, 30);
    ctx.strokeStyle = '#FFC9A0';
    ctx.lineWidth = 7;
    ctx.lineCap = 'round';
    const aR = -0.9 - 0.7 * sw, aL = -Math.PI + 0.9 - 0.7 * sw;
    ctx.beginPath();
    ctx.moveTo(12, -62);
    ctx.lineTo(12 + Math.cos(aR) * 26, -62 + Math.sin(aR) * 26);
    ctx.moveTo(-12, -62);
    ctx.lineTo(-12 + Math.cos(aL) * 26, -62 + Math.sin(aL) * 26);
    ctx.stroke();
    rr(-17, -72, 34, 44, 8);
    ctx.fillStyle = '#FF7B00';
    ctx.fill();
    ctx.fillStyle = P.palette.accent;
    ctx.fillRect(-17, -50, 34, 6);
    ctx.fillStyle = '#FFC9A0';
    ctx.beginPath();
    ctx.arc(0, -86, 13, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#2B2D42';
    ctx.beginPath();
    ctx.arc(-5, -86, 2, 0, TAU);
    ctx.arc(5, -86, 2, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#2B2D42';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, -82, 5, 0.2, Math.PI - 0.2);
    ctx.stroke();
    ctx.fillStyle = P.palette.accent;
    ctx.beginPath();
    ctx.arc(0, -92, 15, Math.PI, TAU);
    ctx.fill();
    rr(-20, -94, 40, 6, 3);
    ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.fillRect(-2, -106, 4, 13);
    ctx.restore();
  }

  // ---------- money ----------
  const B = 26, GR = 900;
  for (let m = 0; m <= 2; m++) {
    const jm = mod(k - m, 4);
    for (let i = 0; i < B; i++) {
      const fs = 0.48 + (i / B) * 0.32;
      const a = (f + m - fs) * (SECONDS / N);
      if (a < 0) continue;
      const r = rand(jm * 131 + i * 7 + 3);
      const dir = r() < 0.5 ? -1 : 1;
      const vx = dir * (140 + r() * 400);
      const vy = -(220 + r() * 180);
      const x0 = WX, y0 = BASE + scrollAt(fs) * FH - FH - 95 * SC;
      const fph = r() * TAU;
      const x = x0 + vx * (1 - Math.exp(-1.1 * a)) / 1.1 + 28 * Math.sin(a * 5 + fph) * clamp(a);
      const y = y0 + vy * a + 0.5 * GR * a * a;
      if (y > H + 60) continue;
      const rot = r() * TAU + (r() - 0.5) * 6 * a;
      const flip = Math.cos(a * (4 + r() * 4) + fph);
      const pop = ease.back(clamp(a / 0.15));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.scale(flip * pop * 1.15, pop * 1.15);
      if (i % 4 === 3) {
        ctx.fillStyle = '#E0A800';
        ctx.beginPath();
        ctx.arc(0, 0, 18, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#FFD60A';
        ctx.beginPath();
        ctx.arc(0, 0, 14, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#B07D00';
      } else {
        rr(-30, -16, 60, 32, 4);
        ctx.fillStyle = '#2DC653';
        ctx.fill();
        ctx.strokeStyle = '#1B8A3A';
        ctx.lineWidth = 3;
        rr(-25, -11, 50, 22, 3);
        ctx.stroke();
        ctx.fillStyle = '#1B8A3A';
        ctx.beginPath();
        ctx.arc(0, 0, 9, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
      }
      ctx.font = 'bold 16px Arial';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('$', 0, 1);
      ctx.restore();
    }
  }
}