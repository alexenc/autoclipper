// title: Money Pistachio Grove
const SECONDS = 10;

function draw(ctx, t, W, H, P) {
  const cx = W / 2, hy = 420, f = 620, camH = 2.7;
  const D = 2.4, ROWS = 12, ZN = 0.8, ZM = ROWS * D;
  const accent = (P && P.palette && P.palette.accent) || '#FFE600';

  // ---- sky ----
  let g = ctx.createLinearGradient(0, 0, 0, hy);
  g.addColorStop(0, '#5EC8FF');
  g.addColorStop(1, '#DDF6FF');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, hy + 2);

  // soft sun
  const sg = ctx.createRadialGradient(800, 320, 10, 800, 320, 170);
  sg.addColorStop(0, 'rgba(255,248,190,1)');
  sg.addColorStop(0.35, 'rgba(255,244,170,0.7)');
  sg.addColorStop(1, 'rgba(255,244,170,0)');
  ctx.fillStyle = sg;
  ctx.fillRect(600, 140, 400, 300);
  ctx.fillStyle = '#FFF6C4';
  ctx.beginPath(); ctx.arc(800, 320, 48, 0, TAU); ctx.fill();

  // slow clouds
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  for (let i = 0; i < 4; i++) {
    const x = ((hash(i * 3.1) + t) % 1) * (W + 500) - 250;
    const y = 160 + i * 42;
    const s = 0.7 + hash(i + 9) * 0.5;
    ctx.beginPath();
    ctx.arc(x, y, 30 * s, 0, TAU);
    ctx.arc(x + 34 * s, y - 12 * s, 38 * s, 0, TAU);
    ctx.arc(x + 74 * s, y, 28 * s, 0, TAU);
    ctx.fill();
  }

  // hills
  const hill = (base, a1, a2, k1, k2, ph, col) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(0, hy + 4);
    for (let x = 0; x <= W; x += 20) {
      ctx.lineTo(x, hy - base - a1 * Math.sin(x * k1 + ph) - a2 * Math.sin(x * k2 + ph * 2));
    }
    ctx.lineTo(W, hy + 4);
    ctx.closePath();
    ctx.fill();
  };
  hill(42, 22, 12, 0.006, 0.013, 1, '#A9E6A2');
  hill(16, 10, 6, 0.01, 0.021, 2, '#86D879');

  // ---- ground ----
  ctx.fillStyle = '#6CCB4A';
  ctx.fillRect(0, hy, W, H - hy);

  // dirt path
  const pz0 = 0.6, pz1 = ZM + ZN;
  ctx.fillStyle = '#F5D98B';
  ctx.beginPath();
  ctx.moveTo(cx - 0.85 * f / pz0, hy + camH * f / pz0);
  ctx.lineTo(cx + 0.85 * f / pz0, hy + camH * f / pz0);
  ctx.lineTo(cx + 0.85 * f / pz1, hy + camH * f / pz1);
  ctx.lineTo(cx - 0.85 * f / pz1, hy + camH * f / pz1);
  ctx.closePath();
  ctx.fill();

  // moving bands (speed cue)
  ctx.fillStyle = 'rgba(255,255,255,0.11)';
  for (let k = 0; k < ROWS; k++) {
    const z0 = ((k * D - t * ZM) % ZM + ZM) % ZM + ZN;
    const z1 = z0 + D * 0.5;
    const y0 = hy + camH * f / z1, y1 = hy + camH * f / z0;
    if (y0 > H) continue;
    ctx.fillRect(0, y0, W, Math.min(y1, H) - y0);
  }

  // horizon haze
  g = ctx.createLinearGradient(0, hy - 30, 0, hy + 90);
  g.addColorStop(0, 'rgba(221,246,255,0)');
  g.addColorStop(0.3, 'rgba(221,246,255,0.85)');
  g.addColorStop(1, 'rgba(221,246,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, hy - 30, W, 120);

  // ---- helpers ----
  const bill = (x, y, w, h, rot, sy) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, Math.abs(sy) < 0.12 ? (sy < 0 ? -0.12 : 0.12) : sy);
    ctx.rotate(rot);
    ctx.fillStyle = sy < 0 ? '#5CC874' : '#7BE08F';
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.strokeStyle = '#2E9E55';
    ctx.lineWidth = Math.max(1, w * 0.05);
    ctx.strokeRect(-w * 0.42, -h * 0.35, w * 0.84, h * 0.7);
    ctx.fillStyle = '#2E9E55';
    ctx.beginPath(); ctx.arc(0, 0, h * 0.24, 0, TAU); ctx.fill();
    if (w > 60) {
      ctx.fillStyle = '#BFF5C9';
      ctx.font = 'bold ' + Math.round(h * 0.38) + 'px Arial';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('$', 0, h * 0.02);
    }
    ctx.restore();
  };

  // ---- trees ----
  const cols = [-6.2, -2.3, 2.3, 6.2];
  const trees = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < cols.length; c++) {
      const off = Math.abs(cols[c]) > 4 ? D * 0.5 : 0;
      const z = ((r * D + off - t * ZM) % ZM + ZM) % ZM + ZN;
      trees.push({ r, c, X: cols[c], z, p: 1 - (z - ZN) / ZM });
    }
  }
  trees.sort((a, b) => b.z - a.z);

  const blobs = [[-0.55, 1.9, 0.72], [0.55, 1.9, 0.72], [0, 2.45, 0.8], [-0.3, 2.1, 0.78], [0.32, 2.2, 0.7]];
  const M = 8, DUR = 0.14, POP = 0.03;
  const BW = 0.6, BH = 0.3;

  for (const tr of trees) {
    const { X, z, p, r, c } = tr;
    const s = f / z;
    const x = cx + X * s;
    if (x + 2.4 * s < 0 || x - 2.4 * s > W) continue;
    const a = clamp((ZM + ZN - z) / 6) * clamp((z - 1.0) / 0.8);
    if (a <= 0) continue;
    ctx.globalAlpha = a;

    const R = rand(r * 31 + c * 7 + 5);
    const bills = [];
    for (let j = 0; j < M; j++) {
      bills.push({
        s: 0.2 + R() * 0.62,
        sx: (R() - 0.5) * 1.4,
        sy: 1.8 + R() * 0.7,
        lx: (R() - 0.5) * 3.0,
        lz: (R() - 0.5) * 2.0,
        rot: R() * TAU,
        ph: R() * TAU
      });
    }
    const nuts = [];
    for (let j = 0; j < 6; j++) {
      const an = R() * TAU, rr = 0.3 + R() * 0.55;
      nuts.push([Math.cos(an) * rr, 2.2 + Math.sin(an) * rr * 0.75, R() > 0.5]);
    }

    const gy = hy + camH * s;
    // shadow
    ctx.fillStyle = 'rgba(30,110,40,0.25)';
    ctx.beginPath();
    ctx.ellipse(x, gy, 1.3 * s, Math.max(2, 1.3 * s * clamp(camH / z, 0.08, 0.6)), 0, 0, TAU);
    ctx.fill();

    const groundBill = (b, k) => {
      const bz = z + b.lz;
      if (bz < 0.5) return;
      const bs = f / bz;
      const bx = cx + (X + b.lx) * bs, by = hy + camH * bs;
      if (by - BW * bs > H) return;
      const flat = clamp(camH / bz * 1.1, 0.15, 0.7);
      bill(bx, by, BW * bs, BH * bs, b.rot, flat);
      if (k < 1.4) {
        const q = (k - 1) / 0.4;
        ctx.strokeStyle = accent;
        ctx.globalAlpha = a * (1 - q);
        ctx.lineWidth = Math.max(1.5, 0.05 * bs);
        const rr = (0.3 + 0.5 * ease.out(q)) * bs;
        ctx.beginPath();
        ctx.ellipse(bx, by, rr, rr * flat, 0, 0, TAU);
        ctx.stroke();
        ctx.globalAlpha = a;
      }
    };
    for (const b of bills) {
      const k = (p - b.s) / DUR;
      if (k >= 1 && b.lz < 0) groundBill(b, k);
    }

    // trunk
    const sway = 0.06 * Math.sin(TAU * t * 3 + r * 1.3 + c);
    const ty = hy + (camH - 1.3) * s;
    ctx.fillStyle = '#8A5A3B';
    ctx.beginPath();
    ctx.moveTo(x - 0.11 * s, gy);
    ctx.lineTo(x + 0.11 * s, gy);
    ctx.lineTo(x + 0.07 * s + sway * s * 0.5, ty);
    ctx.lineTo(x - 0.07 * s + sway * s * 0.5, ty);
    ctx.closePath();
    ctx.fill();

    for (const b of bills) {
      const k = (p - b.s) / DUR;
      if (k >= 1 && b.lz >= 0) groundBill(b, k);
    }

    // canopy
    ctx.fillStyle = '#2FA84F';
    ctx.beginPath();
    for (const [dx, dy, rr] of blobs) {
      const bx = x + (dx + sway * dy * 0.5) * s, by = hy + (camH - dy) * s;
      ctx.moveTo(bx + rr * s, by);
      ctx.arc(bx, by, rr * s, 0, TAU);
    }
    ctx.fill();
    ctx.fillStyle = '#5ED36B';
    ctx.beginPath();
    for (const [dx, dy, rr] of blobs) {
      const bx = x + (dx - 0.12 + sway * dy * 0.5) * s, by = hy + (camH - dy - 0.12) * s;
      ctx.moveTo(bx + rr * 0.68 * s, by);
      ctx.arc(bx, by, rr * 0.68 * s, 0, TAU);
    }
    ctx.fill();

    // pistachio clusters
    for (const [nx, ny, pink] of nuts) {
      const bx = x + (nx + sway * ny * 0.5) * s, by = hy + (camH - ny) * s;
      ctx.fillStyle = pink ? '#FF9EB5' : '#F3F7A8';
      ctx.beginPath();
      ctx.arc(bx, by, 0.075 * s, 0, TAU);
      ctx.arc(bx + 0.11 * s, by + 0.06 * s, 0.065 * s, 0, TAU);
      ctx.fill();
    }

    // popping + falling bills
    for (const b of bills) {
      const k = (p - b.s) / DUR;
      const kp = (p - (b.s - POP)) / POP;
      if (k < 0 && kp > 0) {
        const sc = ease.back(clamp(kp));
        const bx = x + (b.sx + sway * b.sy * 0.5) * s, by = hy + (camH - b.sy) * s;
        bill(bx, by, BW * s * sc, BH * s * sc, b.rot + Math.sin(kp * TAU) * 0.3, 1);
      } else if (k >= 0 && k < 1) {
        const bxw = X + lerp(b.sx, b.lx, k) + Math.sin(k * Math.PI * 3) * 0.4;
        const byw = lerp(b.sy, 0.02, k * 0.45 + k * k * 0.55);
        const bzw = z + lerp(0, b.lz, k);
        if (bzw < 0.5) continue;
        const bs = f / bzw;
        const flat = clamp(camH / bzw * 1.1, 0.15, 0.7);
        const rot = b.rot + Math.sin(k * TAU * 2 + b.ph) * 0.8 * (1 - k);
        const sy = lerp(Math.cos(k * TAU * 2), flat, ease.in(k));
        bill(cx + bxw * bs, hy + (camH - byw) * bs, BW * bs, BH * bs, rot, sy);
      }
    }
    ctx.globalAlpha = 1;
  }
  ctx.globalAlpha = 1;
}