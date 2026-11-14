// Liquid gradient blobs drifting on loop-safe noise, with a soft grain of particles.
const SECONDS = 8;
function draw(ctx, t, W, H, P) {
  ctx.fillStyle = '#0d0820'; ctx.fillRect(0, 0, W, H);
  const cols = ['#7b2ff7', '#f107a3', '#00c6ff', P.palette.accent];
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 4; i++) {
    const x = W * (0.2 + 0.6 * noiseLoop(t, i * 3.1, 1.3));
    const y = H * (0.2 + 0.6 * noiseLoop(t, i * 7.7 + 2, 1.3));
    const r = 260 + 120 * noiseLoop(t, i + 11, 0.9);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, cols[i] + 'cc'); g.addColorStop(1, cols[i] + '00');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  const r = rand(3);
  for (let i = 0; i < 60; i++) {
    const x = r() * W, y0 = r() * H, ph = r();
    const y = (y0 - t * H * (r() < 0.5 ? 1 : 2) + H * 4) % H;
    ctx.globalAlpha = 0.3 + 0.5 * wave(t, 3, ph);
    ctx.fillStyle = '#fff'; ctx.fillRect(x, y, 3, 3);
  }
}
