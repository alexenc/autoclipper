// Finance: bars grow one by one to a rising trend line, an arrow shoots up, then everything
// settles back down to the starting state for a seamless loop. Coins drift upward behind.
const SECONDS = 6;
function draw(ctx, t, W, H, P) {
  ctx.fillStyle = P.palette.bg; ctx.fillRect(0, 0, W, H);
  // drifting coins (each wraps exactly once per loop)
  const r = rand(7);
  for (let i = 0; i < 18; i++) {
    const x = r() * W, sp = 1 + Math.floor(r() * 2), size = 14 + r() * 22, ph = r();
    const y = H + 60 - (((t * sp + ph) % 1) * (H + 120));
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = P.palette.accent;
    ctx.beginPath(); ctx.ellipse(x, y, size * Math.abs(Math.cos((t * sp + ph) * TAU)) + 2, size, 0, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // grow over 0..0.6, hold to 0.8, shrink 0.8..1
  const grow = t < 0.6 ? ease.out(t / 0.6) : t < 0.8 ? 1 : 1 - ease.inOut((t - 0.8) / 0.2);
  const n = 6, base = H - 170, bw = 110, gap = 40, x0 = (W - (n * bw + (n - 1) * gap)) / 2;
  const tops = [];
  for (let i = 0; i < n; i++) {
    const k = clamp(grow * n - i * 0.7, 0, 1);
    const h = (120 + i * 95) * ease.back(k) * (k > 0 ? 1 : 0);
    const x = x0 + i * (bw + gap);
    const gr = ctx.createLinearGradient(0, base - h, 0, base);
    gr.addColorStop(0, i === n - 1 ? P.palette.accent : '#3DDC97'); gr.addColorStop(1, '#14324a');
    ctx.fillStyle = gr;
    ctx.beginPath(); ctx.roundRect(x, base - h, bw, Math.max(0, h), 14); ctx.fill();
    tops.push([x + bw / 2, base - h - 30]);
  }
  // trend line drawn progressively
  ctx.strokeStyle = P.palette.fg; ctx.lineWidth = 8; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.shadowColor = P.palette.fg; ctx.shadowBlur = 20;
  ctx.beginPath();
  tops.forEach(([x, y], i) => { if (grow * n - i * 0.7 > 0.2) (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); });
  ctx.stroke(); ctx.shadowBlur = 0;
  // arrow head on the last top once fully grown
  const a = clamp((grow - 0.85) / 0.15);
  if (a > 0) {
    const [x, y] = tops[n - 1];
    ctx.globalAlpha = a; ctx.fillStyle = P.palette.accent;
    ctx.save(); ctx.translate(x, y - 20 * a); ctx.beginPath();
    ctx.moveTo(0, -50); ctx.lineTo(40, 10); ctx.lineTo(-40, 10); ctx.closePath(); ctx.fill(); ctx.restore();
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = '#ffffff22'; ctx.fillRect(x0 - 30, base, n * bw + (n - 1) * gap + 60, 6);
}
