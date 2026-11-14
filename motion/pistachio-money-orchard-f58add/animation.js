// title: Pistachio Money Orchard
const SECONDS = 8;

function draw(ctx, t, W, H, P) {
  const S = 190, N = 8, CW = 216, L = 660;
  const o = t * N * S;
  const fl = Math.floor(o / S + 1e-9);
  const base = o - fl * S;
  const sway = Math.sin(TAU * t) * 12;

  // ground
  ctx.fillStyle = '#F7DCA3';
  ctx.fillRect(0, 0, W, H);

  // grass strips + furrows
  const fs = S / 4, fbase = o % fs;
  for (let c = -1; c <= 5; c++) {
    const cx = c * CW + 108 + sway;
    ctx.fillStyle = '#C6E68C';
    ctx.fillRect(cx - 72, 0, 144, H);
    ctx.fillStyle = '#B5DC78';
    ctx.fillRect(cx - 72, 0, 8, H);
    ctx.fillRect(cx + 64, 0, 8, H);
    ctx.strokeStyle = '#EBC47F';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let y = -fs + fbase; y < H + fs; y += fs) {
      ctx.moveTo(cx + 108 - 14, y);
      ctx.lineTo(cx + 108 - 14, y + 20);
      ctx.moveTo(cx + 108 + 14, y + fs / 2);
      ctx.lineTo(cx + 108 + 14, y + fs / 2 + 20);
    }
    ctx.stroke();
  }

  // collect trees
  const trees = [];
  for (let k = -1; k <= 6; k++) {
    const j = k - fl;
    const jm = ((j % N) + N) % N;
    const ry = k * S + base;
    for (let c = -1; c <= 5; c++) {
      const seed = jm * 11 + (c + 1) * 97 + 3;
      const tx = c * CW + 108 + sway + (hash(seed) - 0.5) * 30;
      const ty = ry + (hash(seed + 1) - 0.5) * 26;
      const r = 54 + hash(seed + 2) * 14;
      const yT = 330 + hash(seed + 3) * 150;
      const a = (ty - yT) / L;
      trees.push({ tx, ty, r, a, seed });
      ctx.fillStyle = '#9FD266';
      for (let g = 0; g < 3; g++) {
        const gx = c * CW + 108 + sway + (hash(seed + 20 + g) - 0.5) * 120;
        const gy = ry + S / 2 + (hash(seed + 30 + g) - 0.5) * 60;
        ctx.beginPath();
        ctx.arc(gx, gy, 4 + hash(seed + 40 + g) * 3, 0, TAU);
        ctx.fill();
      }
    }
  }

  // tree shadows
  ctx.fillStyle = 'rgba(70,90,20,0.22)';
  for (const tr of trees) {
    ctx.beginPath();
    ctx.ellipse(tr.tx + 16, tr.ty + 20, tr.r * 1.08, tr.r * 1.0, 0, 0, TAU);
    ctx.fill();
  }

  // canopies
  for (const tr of trees) {
    const { tx, ty, r, a, seed } = tr;
    let sc = 1;
    if (a > 0 && a < 0.3) sc = 1 + 0.15 * Math.sin(a / 0.3 * TAU * 1.5) * (1 - a / 0.3);
    const harvested = a > 0;
    const R = r * sc;
    const lobes = 6;
    ctx.fillStyle = harvested ? '#2BB24C' : '#2A9A42';
    ctx.beginPath();
    ctx.arc(tx, ty, R * 0.82, 0, TAU);
    for (let l = 0; l < lobes; l++) {
      const an = l / lobes * TAU + hash(seed + 5) * 2;
      const lx = tx + Math.cos(an) * R * 0.48, ly = ty + Math.sin(an) * R * 0.48;
      ctx.moveTo(lx + R * 0.48, ly);
      ctx.arc(lx, ly, R * 0.48, 0, TAU);
    }
    ctx.fill();
    ctx.fillStyle = harvested ? '#5FD85E' : '#48C455';
    ctx.beginPath();
    ctx.arc(tx - R * 0.14, ty - R * 0.16, R * 0.62, 0, TAU);
    ctx.fill();
    ctx.fillStyle = harvested ? '#A6F08A' : '#86DF6E';
    ctx.beginPath();
    ctx.arc(tx - R * 0.28, ty - R * 0.3, R * 0.26, 0, TAU);
    ctx.fill();
    if (!harvested) {
      for (let n = 0; n < 9; n++) {
        const an = hash(seed + 50 + n) * TAU;
        const d = R * (0.25 + hash(seed + 60 + n) * 0.5);
        ctx.fillStyle = n % 3 === 0 ? '#E3F27A' : '#F59BB2';
        ctx.beginPath();
        ctx.arc(tx + Math.cos(an) * d, ty + Math.sin(an) * d, 5.5, 0, TAU);
        ctx.fill();
      }
    }
    if (a > 0 && a < 0.25) {
      const k = a / 0.25;
      ctx.strokeStyle = `rgba(255,255,255,${(1 - k) * 0.85})`;
      ctx.lineWidth = 7 * (1 - k) + 1;
      ctx.beginPath();
      ctx.arc(tx, ty, R * (0.9 + ease.out(k) * 1.1), 0, TAU);
      ctx.stroke();
    }
  }

  // bills & coins
  const items = [];
  for (const tr of trees) {
    const { tx, ty, a, seed } = tr;
    if (a <= 0 || a >= 1) continue;
    const n = 6;
    for (let i = 0; i < n; i++) {
      const h1 = hash(seed * 3 + i * 17), h2 = hash(seed * 5 + i * 29), h3 = hash(seed * 7 + i * 41);
      const ang = i / n * TAU + h1 * 0.9;
      const dist = ease.out(clamp(a * 2.2)) * (90 + h2 * 110);
      const bx = tx + Math.cos(ang) * dist + Math.sin(a * 10 + h1 * 6) * 20 * a;
      const by = ty + Math.sin(ang) * dist * 0.75 - a * L * 0.5;
      const s = (0.25 + 0.9 * ease.back(clamp(a * 3))) * (0.9 + h3 * 0.3);
      const al = clamp((1 - a) / 0.3);
      const sx = Math.cos(a * TAU * (1.5 + h2) + h1 * 6);
      const rot = ang + (h3 - 0.5) * a * 5;
      items.push({ bx, by, s, al, sx, rot, coin: i === 5 && h3 > 0.4 });
    }
  }

  const rr = (x, y, w, h, r) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };

  for (const it of items) {
    const off = 10 + it.s * 26;
    ctx.save();
    ctx.globalAlpha = it.al * 0.18;
    ctx.translate(it.bx + off, it.by + off * 1.1);
    ctx.rotate(it.rot);
    ctx.scale(it.sx * it.s, it.s);
    ctx.fillStyle = '#5A4A1E';
    if (it.coin) { ctx.beginPath(); ctx.arc(0, 0, 18, 0, TAU); ctx.fill(); }
    else { rr(-34, -17, 68, 34, 5); ctx.fill(); }
    ctx.restore();
  }

  ctx.font = 'bold 20px Arial';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const it of items) {
    ctx.save();
    ctx.globalAlpha = it.al;
    ctx.translate(it.bx, it.by);
    ctx.rotate(it.rot);
    ctx.scale(it.sx * it.s, it.s);
    const front = it.sx > 0;
    if (it.coin) {
      ctx.fillStyle = front ? '#FFD21F' : '#F2B705';
      ctx.beginPath(); ctx.arc(0, 0, 18, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#C98700'; ctx.lineWidth = 3; ctx.stroke();
      ctx.fillStyle = '#FFF3A6';
      ctx.beginPath(); ctx.arc(-5, -5, 5, 0, TAU); ctx.fill();
    } else {
      ctx.fillStyle = '#FFFFFF';
      rr(-37, -20, 74, 40, 7); ctx.fill();
      ctx.fillStyle = front ? '#8DF08A' : '#66D676';
      rr(-34, -17, 68, 34, 5); ctx.fill();
      ctx.strokeStyle = '#146B2C'; ctx.lineWidth = 3; ctx.stroke();
      ctx.strokeStyle = 'rgba(20,107,44,0.45)'; ctx.lineWidth = 2;
      rr(-28, -11, 56, 22, 3); ctx.stroke();
      ctx.fillStyle = '#E2FFD6';
      ctx.beginPath(); ctx.arc(0, 0, 10, 0, TAU); ctx.fill();
      ctx.fillStyle = '#146B2C';
      ctx.fillText('$', 0, 1);
    }
    ctx.restore();
  }

  // sparkles near bursts
  for (const tr of trees) {
    if (tr.a <= 0 || tr.a >= 0.3) continue;
    const k = tr.a / 0.3;
    for (let i = 0; i < 4; i++) {
      const an = i / 4 * TAU + hash(tr.seed + 90) * 3;
      const d = tr.r * (1 + k * 1.3);
      const x = tr.tx + Math.cos(an) * d, y = tr.ty + Math.sin(an) * d;
      const sz = 13 * Math.sin(k * Math.PI);
      ctx.fillStyle = `rgba(255,255,255,${0.95 * (1 - k)})`;
      ctx.beginPath();
      ctx.moveTo(x, y - sz); ctx.lineTo(x + sz * 0.3, y); ctx.lineTo(x, y + sz); ctx.lineTo(x - sz * 0.3, y);
      ctx.closePath(); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(x - sz, y); ctx.lineTo(x, y + sz * 0.3); ctx.lineTo(x + sz, y); ctx.lineTo(x, y - sz * 0.3);
      ctx.closePath(); ctx.fill();
    }
  }

  // calm top strip
  const g = ctx.createLinearGradient(0, 0, 0, 220);
  g.addColorStop(0, 'rgba(247,220,163,0.45)');
  g.addColorStop(1, 'rgba(247,220,163,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, 220);
}