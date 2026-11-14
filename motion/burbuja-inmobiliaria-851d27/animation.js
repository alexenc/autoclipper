// title: Burbuja Inmobiliaria
const SECONDS = 10;

function draw(ctx, t, W, H, P) {
  const pal = P.palette || {};
  const A = pal.accent || '#FFE600', A2 = pal.accent2 || '#E8102E', INK = '#1E2A44';
  const PI = Math.PI;

  // ---------- background (light, warms to pink during crash)
  const crash = clamp((t - 0.55) / 0.08) * (1 - clamp((t - 0.9) / 0.08));
  const br = Math.round(lerp(196, 255, crash)), bg = Math.round(lerp(234, 220, crash)), bb = Math.round(lerp(255, 214, crash));
  ctx.fillStyle = `rgb(${br},${bg},${bb})`;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 4; ctx.lineCap = 'round';
  for (let j = 0, y0 = 210; y0 < H + 20; j++, y0 += 62) {
    ctx.beginPath();
    for (let x = -20; x <= W + 20; x += 30) {
      const y = y0 + Math.sin(x * 0.018 + TAU * t * 2 + j * 1.3) * 6;
      x === -20 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // ---------- Spain map
  const SPAIN = [[-8.9,43.3],[-8.2,43.7],[-7.0,43.55],[-5.8,43.6],[-4.5,43.4],[-3.5,43.45],[-1.8,43.38],[-1.4,43.05],[0.0,42.7],[0.7,42.85],[1.7,42.5],[3.2,42.4],[3.1,41.9],[2.2,41.4],[1.0,41.05],[0.9,40.7],[0.0,40.0],[-0.3,39.4],[0.2,38.75],[-0.5,38.3],[-0.8,37.6],[-1.6,37.3],[-2.1,36.73],[-3.5,36.7],[-4.4,36.7],[-5.0,36.45],[-5.6,36.0],[-6.3,36.6],[-6.4,36.9],[-7.4,37.2],[-7.5,37.6],[-7.0,38.2],[-7.3,38.7],[-7.0,39.0],[-7.5,39.7],[-6.9,40.25],[-6.8,41.0],[-6.2,41.6],[-6.6,41.95],[-7.4,41.85],[-8.1,41.85],[-8.9,41.9],[-8.8,42.5],[-9.3,42.9]];
  const PX = lon => 540 + (lon + 2.5) * 66, PY = lat => 590 - (lat - 40) * 84;
  const poly = SPAIN.map(p => [PX(p[0]), PY(p[1])]);
  const inside = (x, y) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const isles = [[2.95, 39.6, 30, 20], [4.1, 40.0, 16, 9], [1.4, 38.98, 13, 10]];

  const sx = Math.sin(TAU * t * 50) * 4 * crash, sy = Math.cos(TAU * t * 70) * 3 * crash;
  ctx.save();
  ctx.translate(sx, sy);

  const mapPath = (ox, oy) => {
    ctx.beginPath();
    poly.forEach(([x, y], i) => i ? ctx.lineTo(x + ox, y + oy) : ctx.moveTo(x + ox, y + oy));
    ctx.closePath();
    isles.forEach(([lo, la, rx, ry]) => {
      ctx.moveTo(PX(lo) + rx + ox, PY(la) + oy);
      ctx.ellipse(PX(lo) + ox, PY(la) + oy, rx, ry, -0.3, 0, TAU);
    });
  };
  ctx.lineJoin = 'round';
  mapPath(12, 14); ctx.fillStyle = 'rgba(30,42,68,0.18)'; ctx.fill();
  mapPath(0, 0); ctx.fillStyle = '#FFF8E7'; ctx.fill();
  ctx.lineWidth = 6; ctx.strokeStyle = INK; ctx.stroke();

  // ---------- houses layout (fixed)
  const R = rand(11);
  const hs = [];
  let tries = 0;
  while (hs.length < 32 && tries < 3000) {
    tries++;
    const x = lerp(110, 900, R()), y = lerp(330, 910, R());
    if (!inside(x, y) || !inside(x, y - 50) || !inside(x - 28, y) || !inside(x + 28, y)) continue;
    if (hs.some(h => (h.x - x) ** 2 + (h.y - y) ** 2 < 68 * 68)) continue;
    hs.push({ x, y });
  }
  const N = hs.length;
  const COLS = [A, A2, '#2EC4B6', '#3A86FF', '#FF7AB6', '#FF9F1C', '#8AE04A'];
  const order = hs.map((_, i) => i).sort((a, b) => hash(a * 7.7) - hash(b * 7.7));
  order.forEach((idx, r) => (hs[idx].rank = r));
  hs.forEach((h, i) => {
    h.i = i;
    h.s = 44 + hash(i * 3.3) * 12;
    h.body = COLS[i % COLS.length];
    const rc = COLS[(i * 3 + 2) % COLS.length];
    h.roof = rc === h.body ? INK : rc;
    h.tb = 0.03 + (h.rank / N) * 0.36;
    h.tc = 0.56 + hash(i * 13.1) * 0.22;
    h.dir = hash(i * 5.9) < 0.5 ? -1 : 1;
  });

  const peak = clamp((t - 0.4) / 0.04) * (1 - clamp((t - 0.56) / 0.04));
  const rubbleA = 1 - clamp((t - 0.88) / 0.08);

  function house(s, body, roof, g, roofP, roofY) {
    const w = s, h0 = s * 0.75, h = h0 * g;
    ctx.lineWidth = 3.5; ctx.strokeStyle = INK;
    if (g > 0) {
      ctx.fillStyle = body;
      ctx.fillRect(-w / 2, -h, w, h); ctx.strokeRect(-w / 2, -h, w, h);
      if (g > 0.95) {
        ctx.fillStyle = INK; ctx.fillRect(-w * 0.3, -h0 * 0.45, w * 0.22, h0 * 0.45);
        ctx.fillStyle = '#fff'; ctx.fillRect(w * 0.08, -h0 * 0.72, w * 0.26, w * 0.24);
        ctx.strokeRect(w * 0.08, -h0 * 0.72, w * 0.26, w * 0.24);
      }
    }
    if (roofP > 0) {
      ctx.globalAlpha *= clamp(roofP * 3);
      ctx.beginPath();
      ctx.moveTo(-w * 0.64, -h0 + roofY); ctx.lineTo(w * 0.64, -h0 + roofY); ctx.lineTo(0, -h0 - s * 0.55 + roofY);
      ctx.closePath(); ctx.fillStyle = roof; ctx.fill(); ctx.stroke();
    }
  }

  const fx = [];
  const sorted = hs.slice().sort((a, b) => a.y - b.y);
  for (const h of sorted) {
    const { x, y, s, i } = h;
    const kb = (t - h.tb) / 0.05;
    if (kb < 0) continue;
    const kc = (t - h.tc) / 0.05;
    ctx.save();
    ctx.translate(x, y);
    if (kc < 1) {
      const g = ease.out(clamp(kb / 0.5));
      const rp = clamp((kb - 0.4) / 0.6);
      const roofY = -(1 - rp) * (1 - rp) * 60;
      let rot = 0, scy = 1 + 0.07 * Math.sin(TAU * t * 8 + i) * peak;
      if (kc >= 0) {
        if (kc < 0.35) rot = Math.sin(kc * 70) * 0.08;
        else { const p = ease.in((kc - 0.35) / 0.65); rot = h.dir * 0.7 * p; scy = 1 - 0.75 * p; }
      }
      ctx.rotate(rot); ctx.scale(1, scy);
      house(s, h.body, h.roof, g, rp, roofY);
      if (kb > 1 && kb < 2) fx.push({ type: 'ring', h, k: kb - 1 });
    } else if (rubbleA > 0) {
      ctx.globalAlpha = rubbleA;
      ctx.lineWidth = 3; ctx.strokeStyle = INK;
      for (let j = 0; j < 5; j++) {
        const bx = (hash(i * 31 + j) - 0.5) * s * 1.1, by = -hash(i * 17 + j) * s * 0.3;
        const bs = s * (0.24 + hash(i * 9 + j) * 0.18);
        ctx.save(); ctx.translate(bx, by); ctx.rotate(hash(i * 41 + j) * 3);
        ctx.fillStyle = j % 2 ? h.roof : h.body;
        ctx.fillRect(-bs / 2, -bs / 2, bs, bs * 0.7); ctx.strokeRect(-bs / 2, -bs / 2, bs, bs * 0.7);
        ctx.restore();
      }
    }
    ctx.restore();
    if (kc > 0.3 && kc < 2.2) fx.push({ type: 'dust', h, k: (kc - 0.3) / 1.9 });
    const ke = (t - h.tc - 0.025) / 0.14;
    if (ke > 0 && ke < 1) fx.push({ type: i % 2 ? 'money' : 'sad', h, k: ke });
  }

  // ---------- effects
  function flame(x, y, s, col) {
    ctx.beginPath();
    ctx.moveTo(x + s, y);
    ctx.arc(x, y, s, 0, PI);
    ctx.quadraticCurveTo(x - s, y - s, x, y - s * 2.3);
    ctx.quadraticCurveTo(x + s, y - s, x + s, y);
    ctx.fillStyle = col; ctx.fill();
  }

  // dust first (behind icons)
  for (const f of fx) {
    if (f.type !== 'dust') continue;
    const { h, k } = f, { x, y, s } = h;
    ctx.save();
    ctx.fillStyle = '#C9B8A0';
    ctx.globalAlpha = (1 - k) * 0.55;
    for (let j = 0; j < 6; j++) {
      const a = PI + (j / 5) * PI;
      const d = s * (0.3 + ease.out(k) * 0.8);
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d * 0.45, s * (0.16 + k * 0.25), 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  for (const f of fx) {
    if (f.type === 'dust') continue;
    const { h, k } = f, { x, y, s, i } = h;
    ctx.save();
    if (f.type === 'ring') {
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = '#FFC800'; ctx.lineWidth = 5;
      const rr = s * (0.6 + k * 0.9);
      const cy = y - s * 0.55;
      ctx.beginPath(); ctx.arc(x, cy, rr, 0, TAU); ctx.stroke();
      for (let j = 0; j < 6; j++) {
        const a = j * TAU / 6 + 0.3;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(a) * rr * 1.15, cy + Math.sin(a) * rr * 1.15);
        ctx.lineTo(x + Math.cos(a) * rr * 1.4, cy + Math.sin(a) * rr * 1.4);
        ctx.stroke();
      }
    } else {
      const rise = Math.max(20, Math.min(120, y - 60 - 230));
      const ex = x + Math.sin(k * 6 + i) * 14, ey = y - 60 - ease.out(k) * rise;
      const sc = ease.back(clamp(k * 5));
      ctx.globalAlpha = 1 - clamp((k - 0.7) / 0.3);
      ctx.translate(ex, ey); ctx.scale(sc, sc);
      ctx.lineWidth = 3.5; ctx.strokeStyle = INK;
      if (f.type === 'sad') {
        const r = 32;
        ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fillStyle = '#FFD43B'; ctx.fill(); ctx.stroke();
        ctx.fillStyle = INK;
        ctx.beginPath(); ctx.arc(-r * 0.35, -r * 0.1, r * 0.12, 0, TAU); ctx.arc(r * 0.35, -r * 0.1, r * 0.12, 0, TAU); ctx.fill();
        ctx.beginPath(); ctx.moveTo(-r * 0.58, -r * 0.4); ctx.lineTo(-r * 0.15, -r * 0.55);
        ctx.moveTo(r * 0.58, -r * 0.4); ctx.lineTo(r * 0.15, -r * 0.55); ctx.stroke();
        ctx.beginPath(); ctx.arc(0, r * 0.68, r * 0.4, PI * 1.15, PI * 1.85); ctx.stroke();
        const td = (k * 3) % 1;
        ctx.globalAlpha *= 1 - td;
        ctx.fillStyle = '#3A86FF';
        const tx = -r * 0.4, ty = r * 0.15 + td * r * 0.8;
        ctx.beginPath(); ctx.moveTo(tx, ty - 11); ctx.quadraticCurveTo(tx + 8, ty, tx, ty + 7);
        ctx.quadraticCurveTo(tx - 8, ty, tx, ty - 11); ctx.fill();
      } else {
        ctx.rotate(Math.sin(k * 5 + i) * 0.25);
        const w = 78, hh = 42, burn = k * 0.85;
        const top = -hh / 2 + burn * hh;
        ctx.fillStyle = '#3DDC84';
        ctx.fillRect(-w / 2, top, w, hh / 2 - top); ctx.strokeRect(-w / 2, top, w, hh / 2 - top);
        if (burn < 0.45) {
          ctx.fillStyle = INK; ctx.font = 'bold 28px Arial';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('€', 0, 3);
        }
        ctx.fillStyle = '#3A2A1A'; ctx.fillRect(-w / 2, top - 3, w, 6);
        for (let j = 0; j < 3; j++) {
          const fl = 0.75 + 0.25 * Math.sin(TAU * t * 40 + j * 2 + i);
          flame(-24 + j * 24, top, 11 * fl, '#FF6B00');
          flame(-24 + j * 24, top + 1, 6 * fl, '#FFE14D');
        }
        ctx.fillStyle = 'rgb(110,110,120)';
        for (let j = 0; j < 2; j++) {
          const sk = (k * 2 + j * 0.5) % 1;
          ctx.globalAlpha = (1 - sk) * 0.3;
          ctx.beginPath(); ctx.arc((j - 0.5) * 18, top - 30 - sk * 30, 6 + sk * 9, 0, TAU); ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  ctx.restore();
}