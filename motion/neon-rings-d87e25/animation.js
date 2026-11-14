// Neon rings pulsing out from the centre, with a rotating dashed orbit.
const SECONDS = 4;
function draw(ctx, t, W, H, P) {
  const cx = W / 2, cy = H / 2 + 40;
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, W * 0.8);
  g.addColorStop(0, '#1a1530'); g.addColorStop(1, P.palette.bg);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const N = 6;
  for (let i = 0; i < N; i++) {
    const k = (t + i / N) % 1;            // each ring travels outward once per loop
    const r = 40 + k * W * 0.75;
    ctx.globalAlpha = Math.sin(k * Math.PI);  // fades in and out: no pop at the wrap
    ctx.lineWidth = 6 + 18 * (1 - k);
    ctx.strokeStyle = i % 2 ? P.palette.accent : P.palette.accent2;
    ctx.shadowColor = ctx.strokeStyle; ctx.shadowBlur = 30;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.stroke();
  }
  ctx.globalAlpha = 1; ctx.shadowBlur = 0;
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * TAU);
  ctx.setLineDash([24, 18]); ctx.lineWidth = 4; ctx.strokeStyle = P.palette.fg;
  ctx.beginPath(); ctx.arc(0, 0, 230, 0, TAU); ctx.stroke(); ctx.restore();
  const s = 70 + 14 * wave(t, 2);
  ctx.fillStyle = P.palette.accent; ctx.shadowColor = P.palette.accent; ctx.shadowBlur = 50;
  ctx.beginPath(); ctx.arc(cx, cy, s, 0, TAU); ctx.fill();
}
