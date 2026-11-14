// title: Laundry Day Cash
const SECONDS = 8;

function draw(ctx, t, W, H, P) {
  const FLOOR = 800;
  const MX = 640, MTOP = 400;
  const DCX = 640, DCY = 625, DR = 118, GR = 94;
  const CL = ['#FF4D6D', '#FFD23F', '#3DDC97', '#7B61FF', '#FF8C42'];
  const seg = (a, b) => clamp((t - a) / (b - a));
  const S = 1.3;

  function star(x, y, s) {
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = k * Math.PI / 4, rr = k % 2 ? s * 0.32 : s;
      ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath(); ctx.fill();
  }

  // ---------- timeline ----------
  const walkIn = seg(0, 0.14);
  const walkOut = seg(0.84, 1);
  let manX, walkAmp;
  if (t < 0.84) { manX = lerp(-140, 330, ease.out(walkIn)); walkAmp = 1 - Math.pow(walkIn, 3); }
  else { manX = lerp(330, 1260, ease.in(walkOut)); walkAmp = Math.min(1, walkOut * 6); }
  const hop = Math.sin(Math.PI * seg(0.77, 0.83)) * 34;
  const p = seg(0.26, 0.56);
  const rot = ease.inOut(p) * TAU * 7;
  const I = Math.sin(Math.PI * p);
  const water = clamp(p * 8) * clamp((1 - p) * 8);
  const oA = ease.inOut(seg(0.12, 0.15)) * (1 - ease.inOut(seg(0.22, 0.25)));
  const oB = ease.inOut(seg(0.62, 0.65)) * (1 - ease.inOut(seg(0.74, 0.77)));
  const open = Math.max(oA, oB);
  const L = seg(0.56, 0.68);
  const prog = t < 0.56 ? p : 1 - seg(0.8, 0.9);
  const loadS = i => 0.145 + i * 0.012, FL = 0.035;
  const unS = i => 0.655 + i * 0.012;

  // ---------- background ----------
  const g = ctx.createLinearGradient(0, 0, 0, FLOOR);
  g.addColorStop(0, '#6FD3F7'); g.addColorStop(1, '#BDF1FF');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, FLOOR);
  ctx.fillStyle = 'rgba(255,255,255,0.13)';
  for (let i = 0; i < 8; i++) ctx.fillRect(i * 150 + 40, 0, 60, FLOOR);

  // clock
  ctx.save(); ctx.translate(970, 300);
  ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(0, 0, 54, 0, TAU); ctx.fill();
  ctx.strokeStyle = '#FF4D6D'; ctx.lineWidth = 8; ctx.stroke();
  ctx.lineCap = 'round'; ctx.strokeStyle = '#2B2D42';
  const hm = TAU * t * 4 - Math.PI / 2, hh = TAU * t - Math.PI / 2;
  ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(hm) * 38, Math.sin(hm) * 38); ctx.stroke();
  ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(hh) * 23, Math.sin(hh) * 23); ctx.stroke();
  ctx.restore();

  // floating soap bubbles
  for (let i = 0; i < 16; i++) {
    const k = 1 + (i % 2);
    const ph = (hash(i * 3.1) + t * k) % 1;
    const x = hash(i * 7.7) * W + Math.sin(TAU * (t * 2 + hash(i))) * 20;
    const y = FLOOR - 20 - ph * 540;
    const r = 8 + hash(i * 1.3) * 16;
    ctx.globalAlpha = Math.sin(Math.PI * ph) * 0.6;
    ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.22, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // floor
  ctx.fillStyle = '#FFC93C'; ctx.fillRect(0, FLOOR, W, H - FLOOR);
  ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, FLOOR - 14, W, 14);
  ctx.strokeStyle = 'rgba(214,140,0,0.35)'; ctx.lineWidth = 3;
  for (let x = -280; x < 1400; x += 140) {
    ctx.beginPath(); ctx.moveTo(x, FLOOR); ctx.lineTo(x + (x - 540) * 0.5, H); ctx.stroke();
  }
  [850, 910].forEach(y => { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); });

  // ---------- scene scaled up around the floor line ----------
  ctx.save();
  ctx.translate(540, FLOOR); ctx.scale(S, S); ctx.translate(-540, -FLOOR);

  // finish rays (behind machine)
  if (L > 0 && L < 1) {
    const a = Math.sin(Math.PI * L);
    ctx.save(); ctx.translate(DCX, DCY);
    for (let i = 0; i < 14; i++) {
      const ang = i * TAU / 14 + L * 1.2;
      ctx.fillStyle = i % 2 ? `rgba(255,255,255,${0.55 * a})` : `rgba(255,230,0,${0.6 * a})`;
      ctx.beginPath(); ctx.moveTo(0, 0);
      ctx.arc(0, 0, 300, ang - 0.09, ang + 0.09); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  // washing machine
  ctx.fillStyle = 'rgba(160,100,0,0.25)';
  ctx.beginPath(); ctx.ellipse(MX, FLOOR + 6, 190, 18, 0, 0, TAU); ctx.fill();

  const ox = Math.sin(TAU * t * 90) * 3 * I, oy = Math.sin(TAU * t * 70) * 1.5 * I;
  ctx.save(); ctx.translate(ox, oy);
  ctx.fillStyle = '#B9C7D3';
  ctx.fillRect(MX - 150, FLOOR - 14, 36, 16); ctx.fillRect(MX + 114, FLOOR - 14, 36, 16);
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath(); ctx.roundRect(MX - 170, MTOP, 340, FLOOR - MTOP - 6, 28); ctx.fill();
  ctx.fillStyle = 'rgba(120,160,190,0.12)';
  ctx.beginPath(); ctx.roundRect(MX + 120, MTOP, 50, FLOOR - MTOP - 6, [0, 28, 28, 0]); ctx.fill();
  ctx.fillStyle = '#E3EEF5'; ctx.fillRect(MX - 170, MTOP + 84, 340, 6);
  ctx.fillStyle = '#1F2A44';
  ctx.beginPath(); ctx.roundRect(500, 424, 130, 40, 10); ctx.fill();
  ctx.fillStyle = '#3DDC97';
  ctx.beginPath(); ctx.roundRect(508, 434, Math.max(0.01, 114 * prog), 20, 6); ctx.fill();
  let led = '#C9D3DC';
  if (t >= 0.26 && t < 0.56) led = Math.sin(TAU * t * 24) > 0 ? '#3FA9F5' : '#9ED6FF';
  else if (t >= 0.56 && t < 0.68) led = Math.sin(TAU * t * 40) > 0 ? '#3DDC97' : '#FFFFFF';
  else if (t >= 0.68 && t < 0.9) led = '#3DDC97';
  ctx.fillStyle = led; ctx.beginPath(); ctx.arc(668, 444, 11, 0, TAU); ctx.fill();
  ctx.fillStyle = '#E3EEF5'; ctx.beginPath(); ctx.arc(752, 444, 25, 0, TAU); ctx.fill();
  const ka = -Math.PI / 2 + prog * TAU * 0.75;
  ctx.strokeStyle = '#FF4D6D'; ctx.lineWidth = 6; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(752, 444); ctx.lineTo(752 + Math.cos(ka) * 17, 444 + Math.sin(ka) * 17); ctx.stroke();

  ctx.fillStyle = '#CFDAE3'; ctx.beginPath(); ctx.arc(DCX, DCY, DR + 10, 0, TAU); ctx.fill();
  ctx.save(); ctx.translate(DCX, DCY);
  ctx.beginPath(); ctx.arc(0, 0, GR, 0, TAU); ctx.clip();
  ctx.fillStyle = '#1E3A78'; ctx.fillRect(-GR, -GR, GR * 2, GR * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  for (let i = 0; i < 12; i++) {
    const a = rot + i * TAU / 12;
    ctx.beginPath(); ctx.arc(Math.cos(a) * 80, Math.sin(a) * 80, 4, 0, TAU); ctx.fill();
  }
  for (let i = 0; i < 5; i++) {
    if (t < loadS(i) + FL || t >= unS(i)) continue;
    const a = Math.PI / 2 + (i - 2) * 0.42 + rot + I * Math.sin(TAU * t * 6 + i) * 0.5;
    const rr = 60 + I * 8;
    ctx.save(); ctx.translate(Math.cos(a) * rr, Math.sin(a) * rr); ctx.rotate(a + i);
    ctx.fillStyle = CL[i];
    ctx.beginPath(); ctx.roundRect(-22, -14, 44, 28, 10); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fillRect(-22, -3, 44, 6);
    ctx.restore();
  }
  if (water > 0) {
    const lvl = GR - water * GR * 0.95;
    ctx.fillStyle = 'rgba(120,205,255,0.5)';
    ctx.beginPath(); ctx.moveTo(-GR, GR);
    for (let x = -GR; x <= GR; x += 10) ctx.lineTo(x, lvl + Math.sin(x * 0.05 + TAU * t * 12) * 7 * water);
    ctx.lineTo(GR, GR); ctx.closePath(); ctx.fill();
    ctx.fillStyle = `rgba(255,255,255,${0.8 * water})`;
    for (let i = 0; i < 10; i++) {
      const ph = (hash(i * 5.3) + t * 8) % 1;
      const bx = -GR + hash(i * 2.1) * GR * 2;
      ctx.beginPath(); ctx.arc(bx, GR - ph * (GR * 2), 3 + hash(i) * 5, 0, TAU); ctx.fill();
    }
  }
  ctx.restore();

  const th = open * 2.0;
  const hinge = DCX - DR;
  ctx.save(); ctx.translate(hinge + DR * Math.cos(th), DCY); ctx.scale(Math.cos(th), 1);
  ctx.fillStyle = '#F2F6F9';
  ctx.beginPath(); ctx.arc(0, 0, DR, 0, TAU); ctx.arc(0, 0, GR - 4, 0, TAU, true); ctx.fill();
  ctx.strokeStyle = '#BFCBD6'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.arc(0, 0, DR - 2, 0, TAU); ctx.stroke();
  ctx.fillStyle = 'rgba(170,225,255,0.28)';
  ctx.beginPath(); ctx.arc(0, 0, GR - 4, 0, TAU); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 10;
  ctx.beginPath(); ctx.arc(0, 0, GR - 22, Math.PI * 1.05, Math.PI * 1.45); ctx.stroke();
  ctx.fillStyle = '#BFCBD6';
  ctx.beginPath(); ctx.roundRect(DR - 22, -26, 14, 52, 7); ctx.fill();
  ctx.restore();
  ctx.restore(); // shake

  // sparkles
  if (L > 0 && L < 1) {
    const a = Math.sin(Math.PI * L);
    for (let i = 0; i < 18; i++) {
      const ang = i * TAU / 18 + hash(i) * 0.3;
      const d = 130 + ease.out(L) * (150 + hash(i * 4) * 100);
      const y = DCY + Math.sin(ang) * d;
      if (y < 345) continue;
      ctx.globalAlpha = a;
      ctx.fillStyle = i % 3 === 0 ? '#FFFFFF' : CL[i % 5];
      star(DCX + Math.cos(ang) * d, y, 8 + 16 * (1 - L));
    }
    ctx.globalAlpha = 1;
  }

  // man
  const swing = Math.sin(TAU * t * 20) * walkAmp;
  const bob = hop + (t > 0.26 && t < 0.56 ? Math.abs(Math.sin(TAU * t * 8)) * 4 : 0) + Math.abs(swing) * 5;
  const bx = manX + 64, by = 652 - bob;
  ctx.fillStyle = 'rgba(160,100,0,0.25)';
  ctx.beginPath(); ctx.ellipse(manX + 10, FLOOR + 4, 60, 10, 0, 0, TAU); ctx.fill();
  ctx.lineCap = 'round';
  const hipY = 692 - bob;
  for (const s of [-1, 1]) {
    const a = swing * s * 0.45;
    const fx = manX + s * 8 + Math.sin(a) * 104, fy = hipY + Math.cos(a) * 104;
    ctx.strokeStyle = '#2B2D42'; ctx.lineWidth = 24;
    ctx.beginPath(); ctx.moveTo(manX + s * 8, hipY); ctx.lineTo(fx, fy); ctx.stroke();
    ctx.fillStyle = '#1B1B2F';
    ctx.beginPath(); ctx.ellipse(fx + 8, fy + 4, 18, 9, 0, 0, TAU); ctx.fill();
  }
  ctx.strokeStyle = '#E63E5C'; ctx.lineWidth = 20;
  ctx.beginPath(); ctx.moveTo(manX - 6, 588 - bob); ctx.lineTo(bx - 30, by - 4); ctx.stroke();
  ctx.fillStyle = '#FF4D6D';
  ctx.beginPath(); ctx.roundRect(manX - 38, 562 - bob, 76, 140, 32); ctx.fill();
  ctx.fillStyle = '#F6C28B';
  ctx.beginPath(); ctx.arc(manX + 4, 516 - bob, 36, 0, TAU); ctx.fill();
  ctx.fillStyle = '#2B2D42';
  ctx.beginPath(); ctx.arc(manX + 2, 510 - bob, 37, Math.PI * 1.02, Math.PI * 1.9); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.arc(manX + 22, 516 - bob, 4.5, 0, TAU); ctx.fill();
  ctx.strokeStyle = '#2B2D42'; ctx.lineWidth = 3.5;
  ctx.beginPath(); ctx.arc(manX + 20, 526 - bob, 9, 0.2, 1.3); ctx.stroke();
  for (let i = 0; i < 5; i++) {
    if (t < loadS(i)) {
      ctx.fillStyle = CL[i];
      ctx.beginPath(); ctx.arc(bx - 30 + i * 15, by - 26 - (i % 2) * 8, 16, 0, TAU); ctx.fill();
    }
    if (t > unS(i) + FL) {
      ctx.fillStyle = CL[i];
      ctx.beginPath(); ctx.roundRect(bx - 36, by - 38 - i * 13, 72, 13, 5); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.3)'; ctx.fillRect(bx - 36, by - 33 - i * 13, 72, 3);
    }
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath(); ctx.roundRect(bx - 48, by - 26, 96, 52, 12); ctx.fill();
  ctx.strokeStyle = '#C8D6E2'; ctx.lineWidth = 4; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(bx - 40, by); ctx.lineTo(bx + 40, by); ctx.stroke();
  ctx.strokeStyle = '#FF4D6D'; ctx.lineWidth = 20;
  ctx.beginPath(); ctx.moveTo(manX + 12, 588 - bob); ctx.lineTo(bx - 38, by + 2); ctx.stroke();
  ctx.fillStyle = '#F6C28B';
  ctx.beginPath(); ctx.arc(bx - 38, by + 2, 11, 0, TAU); ctx.fill();

  // flying clothes
  for (let i = 0; i < 5; i++) {
    for (const [s0, from] of [[loadS(i), 0], [unS(i), 1]]) {
      const k = (t - s0) / FL;
      if (k <= 0 || k >= 1) continue;
      const e = ease.inOut(k), u = from ? 1 - e : e;
      const x = lerp(bx, DCX, u), y = lerp(by - 30, DCY, u) - Math.sin(Math.PI * k) * 120;
      ctx.save(); ctx.translate(x, y); ctx.rotate(k * 5 + i);
      ctx.fillStyle = CL[i];
      ctx.beginPath(); ctx.roundRect(-22, -14, 44, 28, 10); ctx.fill();
      ctx.restore();
    }
  }

  // money
  const m = (t - 0.76) / 0.21;
  if (m > 0 && m < 1.2) {
    const r = rand(42);
    for (let i = 0; i < 30; i++) {
      const d = r() * 0.2, vx = (r() - 0.5) * 900, vy = 650 + r() * 350;
      const coin = r() < 0.4, sp = r() * TAU;
      const k = (m - d) / 0.75;
      if (k <= 0 || k >= 1) continue;
      const x = 430 + vx * k, y = 610 - vy * k + 1150 * k * k;
      ctx.globalAlpha = 1 - clamp((k - 0.75) / 0.25);
      ctx.save(); ctx.translate(x, y);
      if (coin) {
        ctx.scale(Math.abs(Math.cos(sp + k * 14)) + 0.05, 1);
        ctx.fillStyle = '#FFD23F'; ctx.beginPath(); ctx.arc(0, 0, 18, 0, TAU); ctx.fill();
        ctx.strokeStyle = '#F4A100'; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(0, 0, 12, 0, TAU); ctx.stroke();
      } else {
        ctx.rotate(sp + k * 4);
        ctx.scale(1, Math.cos(sp + k * 10) * 0.6 + 0.4);
        ctx.fillStyle = '#3DDC97'; ctx.beginPath(); ctx.roundRect(-34, -18, 68, 36, 6); ctx.fill();
        ctx.strokeStyle = '#1E9E68'; ctx.lineWidth = 3; ctx.strokeRect(-28, -12, 56, 24);
        ctx.fillStyle = '#1E9E68'; ctx.beginPath(); ctx.arc(0, 0, 9, 0, TAU); ctx.fill();
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }
  // big coin above head
  const c = seg(0.78, 0.95);
  if (c > 0 && c < 1) {
    const sc = ease.back(clamp(c * 3));
    ctx.globalAlpha = 1 - clamp((c - 0.7) / 0.3);
    ctx.save(); ctx.translate(manX + 4, 420 - c * 40 - bob * 0.3);
    ctx.scale(sc * (0.25 + 0.75 * Math.abs(Math.cos(TAU * c * 2))), sc);
    ctx.fillStyle = '#FFD23F'; ctx.beginPath(); ctx.arc(0, 0, 44, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#F4A100'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(0, 0, 35, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#F4A100'; ctx.font = 'bold 50px Impact'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('$', 0, 3);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  ctx.restore(); // scene scale
}