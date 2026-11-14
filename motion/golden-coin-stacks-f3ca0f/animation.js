// title: Golden Coin Stacks
const SECONDS = 8;

function draw(ctx, t, W, H, P) {
  const PI = Math.PI;

  // ---------- background: deep navy ----------
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#060d22');
  bg.addColorStop(0.55, '#0b1838');
  bg.addColorStop(1, '#050a1b');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const baseY = 870, RX = 98, RY = 29, TH = 19;
  const START_Y = 250;
  const stacks = [
    { x: 250, n: 10, off: 0.0 },
    { x: 540, n: 12, off: 1 / 3 },
    { x: 830, n: 11, off: 2 / 3 },
  ];
  const DROP_WIN = 0.72;
  const RESET_START = 0.84, RESET_SPAN = 0.12, POP = 0.04;

  // per-stack state
  const states = stacks.map((s, idx) => {
    const u = (t + s.off) % 1;
    const step = DROP_WIN / s.n;
    const fall = Math.min(0.06, step * 0.9);
    let present = 0; // coins currently visible in the stack (weighted)
    for (let i = 0; i < s.n; i++) {
      const L = i * step + fall;
      if (u < L) continue;
      const r0 = RESET_START + ((s.n - 1 - i) / s.n) * RESET_SPAN;
      present += 1 - clamp((u - r0) / POP);
    }
    return { u, step, fall, present };
  });

  // ---------- warm glows behind stacks ----------
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  stacks.forEach((s, idx) => {
    const st = states[idx];
    const f = st.present / s.n;
    const h = st.present * TH;
    const cy = baseY - h * 0.55;
    const r = 230 + h * 0.6;
    const g = ctx.createRadialGradient(s.x, cy, 10, s.x, cy, r);
    const a = 0.05 + 0.2 * f;
    g.addColorStop(0, `rgba(255,170,60,${a})`);
    g.addColorStop(0.5, `rgba(255,120,30,${a * 0.4})`);
    g.addColorStop(1, 'rgba(255,100,20,0)');
    ctx.fillStyle = g;
    ctx.fillRect(s.x - r, cy - r, r * 2, r * 2);
  });
  ctx.restore();

  // ---------- floor sheen + soft contact shadow ----------
  stacks.forEach((s, idx) => {
    const st = states[idx];
    const f = st.present / s.n;
    const fy = baseY + TH + 6;
    const g = ctx.createRadialGradient(s.x, fy, 5, s.x, fy, 170);
    g.addColorStop(0, `rgba(255,190,90,${0.1 + 0.18 * f})`);
    g.addColorStop(1, 'rgba(255,190,90,0)');
    ctx.save();
    ctx.translate(s.x, fy);
    ctx.scale(1, 0.28);
    ctx.translate(-s.x, -fy);
    ctx.fillStyle = g;
    ctx.fillRect(s.x - 170, fy - 170, 340, 340);
    ctx.restore();

    const sh = clamp(st.present);
    if (sh > 0.01) {
      ctx.fillStyle = `rgba(0,0,0,${0.4 * sh})`;
      ctx.beginPath();
      ctx.ellipse(s.x, baseY + TH + 4, RX * 1.04, RY * 0.85, 0, 0, TAU);
      ctx.fill();
    }
  });

  // ---------- coin renderer ----------
  function coin(x, y, rx, ry, th, a) {
    if (a <= 0.002) return;
    ctx.globalAlpha = a;
    // side band
    const sg = ctx.createLinearGradient(x - rx, 0, x + rx, 0);
    sg.addColorStop(0, '#6e440c');
    sg.addColorStop(0.35, '#d99a2b');
    sg.addColorStop(0.55, '#f2c24f');
    sg.addColorStop(1, '#7a4c10');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.moveTo(x - rx, y);
    ctx.lineTo(x - rx, y + th);
    ctx.ellipse(x, y + th, rx, ry, 0, PI, 0, true);
    ctx.lineTo(x + rx, y);
    ctx.ellipse(x, y, rx, ry, 0, 0, PI, false);
    ctx.closePath();
    ctx.fill();
    // subtle reeded edge
    if (th > 6) {
      ctx.strokeStyle = 'rgba(90,52,8,0.22)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let j = 1; j < 12; j++) {
        const an = (j / 12) * PI;
        const ex = x + rx * Math.cos(an);
        const ey = ry * Math.sin(an);
        ctx.moveTo(ex, y + ey + 3);
        ctx.lineTo(ex, y + th + ey - 2);
      }
      ctx.stroke();
    }
    // top face
    const tg = ctx.createLinearGradient(x - rx, y - ry, x + rx * 0.6, y + ry);
    tg.addColorStop(0, '#fff3b8');
    tg.addColorStop(0.45, '#ffd45a');
    tg.addColorStop(1, '#e09a22');
    ctx.fillStyle = tg;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#b8761a';
    ctx.lineWidth = 2;
    ctx.stroke();
    // inner ring
    ctx.strokeStyle = 'rgba(170,105,20,0.75)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(x, y, rx * 0.74, ry * 0.74, 0, 0, TAU);
    ctx.stroke();
    // embossed mark
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, ry / rx);
    ctx.font = `bold ${Math.round(rx * 0.95)}px Arial`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(176,108,18,0.8)';
    ctx.fillText('$', 2, 4);
    ctx.fillStyle = 'rgba(255,236,160,0.9)';
    ctx.fillText('$', 0, 0);
    ctx.restore();
    // rim highlight
    ctx.strokeStyle = 'rgba(255,255,240,0.55)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.ellipse(x, y, rx * 0.92, ry * 0.86, 0, PI * 1.1, PI * 1.55);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function sparkle(cx, cy, q, seed, count, spread, alpha) {
    if (q < 0 || q >= 1 || alpha <= 0.01) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const fa = (1 - q) * alpha;
    ctx.fillStyle = `rgba(255,230,150,${0.9 * fa})`;
    for (let j = 0; j < count; j++) {
      const hj = hash(seed + j * 3.1);
      const an = (j / count) * TAU + hj;
      const d = ease.out(q) * (spread + hj * 50);
      const px = cx + Math.cos(an) * d;
      const py = cy + Math.sin(an) * d * 0.3 - Math.sin(q * PI) * (18 + hj * 28);
      ctx.beginPath();
      ctx.arc(px, py, 3 * (1 - q) + 0.6, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---------- stacks ----------
  stacks.forEach((s, idx) => {
    const { u, step, fall } = states[idx];

    // landed coins, bottom to top
    for (let i = 0; i < s.n; i++) {
      const L = i * step + fall;
      if (u < L) break;
      const jx = (hash(i * 7.3 + idx * 91) - 0.5) * 9;
      let y = baseY - i * TH;
      const q = (u - L) / 0.045;
      if (q < 1) y -= Math.sin(q * PI) * 7 * (1 - q);

      // top-down dissolve during reset
      const r0 = RESET_START + ((s.n - 1 - i) / s.n) * RESET_SPAN;
      const d = clamp((u - r0) / POP);
      const e = ease.out(d);
      const sc = 1 + 0.12 * e;
      coin(s.x + jx, y - 26 * e, RX * sc, RY * sc, TH, 1 - d);
      sparkle(s.x + jx, y - 10, (u - r0) / 0.07, i * 17 + idx * 300, 6, RX * 0.7, 0.8);
    }

    // falling coin + landing ring/sparkle
    for (let i = 0; i < s.n; i++) {
      const s0 = i * step;
      const L = s0 + fall;
      const landY = baseY - i * TH;
      const jx = (hash(i * 7.3 + idx * 91) - 0.5) * 9;
      const p = (u - s0) / fall;

      if (p >= 0 && p < 1) {
        const e = ease.in(p);
        const y = lerp(START_Y, landY, e);
        const a = clamp(p * 12);
        const grow = 0.6 + 0.4 * ease.out(clamp(p * 4));
        // soft trail
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const trailLen = 30 + 110 * e;
        const tr = ctx.createLinearGradient(0, y - trailLen, 0, y);
        tr.addColorStop(0, 'rgba(255,190,80,0)');
        tr.addColorStop(1, `rgba(255,190,80,${0.16 * a})`);
        ctx.fillStyle = tr;
        ctx.fillRect(s.x + jx - RX * 0.65, y - trailLen, RX * 1.3, trailLen);
        ctx.restore();
        const c = Math.cos(p * TAU);
        const ryF = 0.55 + 0.45 * c * c;
        coin(s.x + jx, y, RX * grow, RY * ryF * grow, TH * (0.6 + 0.4 * ryF) * grow, a);
      }

      const q2 = (u - L) / 0.08;
      if (q2 >= 0 && q2 < 1) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = `rgba(255,215,120,${0.5 * (1 - q2)})`;
        ctx.lineWidth = 3 * (1 - q2) + 0.5;
        ctx.beginPath();
        ctx.ellipse(s.x + jx, landY, RX * (1 + q2 * 0.5), RY * (1 + q2 * 0.5), 0, 0, TAU);
        ctx.stroke();
        ctx.restore();
        sparkle(s.x + jx, landY, q2, i * 13 + idx * 50, 9, RX * 0.9, 1);
      }
    }
  });

  // ---------- drifting gold dust ----------
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const R = rand(4242);
  for (let i = 0; i < 46; i++) {
    const x0 = R() * W;
    const ph = R();
    const sp = 1 + Math.floor(R() * 2);
    const sz = 0.8 + R() * 2.2;
    const v = (t * sp + ph) % 1;
    const y = lerp(H + 10, 240, v);
    const x = x0 + Math.sin(TAU * (t + ph)) * 14;
    const a = Math.sin(PI * v) * 0.5;
    ctx.fillStyle = `rgba(255,205,110,${a})`;
    ctx.beginPath();
    ctx.arc(x, y, sz, 0, TAU);
    ctx.fill();
  }
  ctx.restore();

  // ---------- vignette ----------
  const vg = ctx.createRadialGradient(W / 2, H * 0.62, H * 0.3, W / 2, H * 0.62, H * 0.95);
  vg.addColorStop(0, 'rgba(2,5,15,0)');
  vg.addColorStop(1, 'rgba(2,5,15,0.65)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, W, H);
}