// title: Neon Heartbeat Flow
const SECONDS = 6;

function draw(ctx, t, W, H, P) {
  const G = '57,255,20';
  const baseY = 610;
  const AMP = 230;
  const period = 360;
  const BEATS = 6;
  const shift = t * period * BEATS;

  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);

  const fract = v => v - Math.floor(v);
  const g = (p, c, w) => Math.exp(-((p - c) / w) * ((p - c) / w));
  const ecg = p =>
    0.10 * g(p, 0.18, 0.035) -
    0.14 * g(p, 0.375, 0.010) +
    1.00 * g(p, 0.40, 0.013) -
    0.28 * g(p, 0.428, 0.012) +
    0.24 * g(p, 0.62, 0.05);
  const phaseAt = x => fract((x - shift) / period);
  const yAt = x => baseY - ecg(phaseAt(x)) * AMP;

  // beat pulse measured at screen center
  let d = phaseAt(W / 2) - 0.4;
  d -= Math.round(d);
  const pulse = d > 0 ? Math.exp(-(d / 0.025) * (d / 0.025)) : Math.exp(d / 0.1);

  // monitor grid (calm, fades out toward the top)
  const gridGrad = ctx.createLinearGradient(0, 180, 0, H);
  gridGrad.addColorStop(0, `rgba(${G},0)`);
  gridGrad.addColorStop(0.35, `rgba(${G},0.07)`);
  gridGrad.addColorStop(1, `rgba(${G},0.05)`);
  ctx.strokeStyle = gridGrad;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= W; x += 60) { ctx.moveTo(x + 0.5, 180); ctx.lineTo(x + 0.5, H); }
  for (let y = 240; y <= H; y += 60) { ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); }
  ctx.stroke();

  // soft pulsing glow behind the line
  const rg = ctx.createRadialGradient(W / 2, baseY, 0, W / 2, baseY, 640);
  rg.addColorStop(0, `rgba(${G},${0.08 + 0.10 * pulse})`);
  rg.addColorStop(1, `rgba(${G},0)`);
  ctx.fillStyle = rg;
  ctx.fillRect(0, 200, W, H - 200);

  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // heartbeat line
  const pts = [];
  for (let x = -4; x <= W + 4; x += 2) pts.push(x, yAt(x));
  const tracePath = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
  };
  const edge = (alpha, rgb) => {
    const lg = ctx.createLinearGradient(0, 0, W, 0);
    lg.addColorStop(0, `rgba(${rgb},0)`);
    lg.addColorStop(0.12, `rgba(${rgb},${alpha})`);
    lg.addColorStop(0.88, `rgba(${rgb},${alpha})`);
    lg.addColorStop(1, `rgba(${rgb},0)`);
    return lg;
  };
  const pass = (style, width) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    tracePath();
    ctx.stroke();
  };
  pass(edge(0.07 + 0.06 * pulse, G), 30 + 10 * pulse);
  pass(edge(0.2 + 0.1 * pulse, G), 11);
  pass(edge(0.95, G), 4.5);
  pass(edge(0.55 + 0.35 * pulse, '230,255,225'), 1.8);

  // energy particles flowing left to right
  const r = rand(42);
  const N = 300;
  const span = W + 200;
  for (let i = 0; i < N; i++) {
    const rider = r() < 0.28;
    const k = 1 + Math.floor(r() * 3);
    const ph = r();
    const off = (r() - 0.5) * 2;
    const sz = r();
    const wob = r() * TAU;
    const wobK = 1 + Math.floor(r() * 3);

    const offPx = rider ? 0 : off * off * off * 190 + off * 45;
    const follow = rider ? 1 : Math.exp(-(offPx / 70) * (offPx / 70)) * 0.85;
    const wAmp = rider ? 0 : 10;
    const size = rider ? 2.4 + sz * 1.8 : 1.4 + sz * 2.4;

    const u = fract(t * k + ph);
    const x = u * span - 100;
    const wy = wAmp * Math.sin(TAU * t * wobK + wob);
    const py = xx => baseY + offPx + wy - ecg(phaseAt(xx)) * AMP * follow;
    const y = py(x);

    let a = Math.sin(Math.PI * u);
    a *= rider ? 1 : 0.4 + 0.6 * Math.exp(-Math.abs(offPx) / 120);
    a *= 0.85 + 0.15 * pulse;
    if (y < 220) a *= clamp((y - 180) / 60);
    if (a <= 0.01) continue;

    // trail follows the particle's own curve (no straight chords across spikes)
    const tl = (rider ? 40 : 20) + k * 24;
    const SEG = 6;
    ctx.strokeStyle = `rgba(${G},${0.22 * a})`;
    ctx.lineWidth = size * 0.9;
    ctx.beginPath();
    for (let s = 0; s <= SEG; s++) {
      const xx = x - tl + (tl * s) / SEG;
      if (s === 0) ctx.moveTo(xx, py(xx)); else ctx.lineTo(xx, py(xx));
    }
    ctx.stroke();
    ctx.strokeStyle = `rgba(${G},${0.35 * a})`;
    ctx.beginPath();
    for (let s = 0; s <= 3; s++) {
      const xx = x - tl * 0.35 + (tl * 0.35 * s) / 3;
      if (s === 0) ctx.moveTo(xx, py(xx)); else ctx.lineTo(xx, py(xx));
    }
    ctx.stroke();

    // halo
    ctx.fillStyle = `rgba(${G},${(rider ? 0.22 : 0.15) * a})`;
    ctx.beginPath();
    ctx.arc(x, y, size * 4, 0, TAU);
    ctx.fill();
    // core
    ctx.fillStyle = `rgba(215,255,205,${a})`;
    ctx.beginPath();
    ctx.arc(x, y, size, 0, TAU);
    ctx.fill();
  }

  ctx.globalCompositeOperation = 'source-over';
}