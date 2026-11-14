// title: Money Map Boom
const SECONDS = 8;

function draw(ctx, t, W, H, P) {
  const PI = Math.PI;
  const pj = (lon, lat) => [540 + (lon + 21) * 5.2, 725 - lat * 5.2];
  const BS = 1.35; // building scale

  // ---------- SEA ----------
  const sea = ctx.createLinearGradient(0, 0, 0, H);
  sea.addColorStop(0, '#d4f1ff');
  sea.addColorStop(0.35, '#a9e0fb');
  sea.addColorStop(1, '#6fc0f0');
  ctx.fillStyle = sea;
  ctx.fillRect(0, 0, W, H);

  // grid
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 10]);
  ctx.lineDashOffset = -t * 32;
  for (let lon = -120; lon <= 90; lon += 30) {
    const x = pj(lon, 0)[0];
    ctx.beginPath(); ctx.moveTo(x, 210); ctx.lineTo(x, H); ctx.stroke();
  }
  for (let lat = -40; lat <= 80; lat += 20) {
    const y = pj(0, lat)[1];
    if (y < 210) continue;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
  ctx.restore();

  // shimmering wave marks
  const RW = rand(11);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  for (let i = 0; i < 60; i++) {
    const bx = RW() * W, by = 200 + RW() * (H - 200), ph = RW(), k = 1 + Math.floor(RW() * 2);
    const x = bx + Math.sin(TAU * (t * k + ph)) * 10;
    ctx.globalAlpha = 0.08 + 0.42 * (0.5 - 0.5 * Math.cos(TAU * (t * k + ph)));
    ctx.beginPath();
    ctx.moveTo(x - 14, by);
    ctx.quadraticCurveTo(x - 7, by - 6, x, by);
    ctx.quadraticCurveTo(x + 7, by + 6, x + 14, by);
    ctx.stroke();
  }
  ctx.restore();

  // ---------- LAND ----------
  const LAND = [
    [[-166,66],[-160,71],[-150,71],[-140,70],[-125,70],[-110,69],[-95,72],[-92,67],[-95,60],[-90,57],[-82,53],[-79,57],[-77,62],[-70,62],[-64,60],[-60,55],[-56,52],[-60,47],[-66,45],[-70,42],[-74,40],[-76,36],[-81,31],[-80,26],[-82,26],[-83,29],[-89,30],[-94,29],[-97,26],[-97,21],[-94,18],[-91,19],[-90,21],[-87,21],[-88,16],[-84,15],[-83,10],[-79,9],[-78,7],[-80,7],[-84,9],[-87,12],[-92,14],[-97,16],[-105,20],[-110,24],[-114,30],[-117,32],[-120,34],[-123,38],[-124,42],[-124,47],[-127,51],[-133,56],[-140,60],[-147,61],[-153,58],[-158,56],[-163,55],[-158,58],[-162,60],[-165,62],[-163,64]],
    [[-55,60],[-43,60],[-35,65],[-22,70],[-18,77],[-30,83],[-55,82],[-68,78],[-58,75],[-52,68]],
    [[-80,70],[-68,67],[-62,67],[-72,74],[-85,73]],
    [[-85,22],[-74,20],[-77,21.5],[-84,23]],
    [[-78,8],[-60,10],[-50,0],[-35,-5],[-38,-13],[-40,-22],[-48,-26],[-53,-34],[-58,-38],[-65,-42],[-66,-48],[-68,-54],[-72,-52],[-75,-45],[-73,-37],[-71,-28],[-70,-18],[-76,-14],[-81,-5],[-80,0],[-77,4]],
    [[105,10],[98,16],[92,22],[88,21],[80,15],[78,8],[73,17],[70,22],[66,25],[61,25],[57,26],[56,27],[52,28],[49,30],[48,28],[51,25],[52,24],[56,25.5],[57,23],[59,22],[57,18],[52,16],[45,13],[43,13],[39,21],[35,28],[34,31],[35,36],[30,36],[27,37],[26,40],[23,40],[23,37],[20,39],[19,42],[14,45],[12,44],[16,41],[18,40],[16,38],[12,42],[9,44],[3,43],[0,39],[-2,37],[-6,36],[-9,37],[-9,43],[-2,43.5],[-4,48],[0,49.5],[4,51.5],[8,54],[8,57],[11,58],[5,59],[6,62],[13,66],[18,69],[25,71],[32,70],[42,67],[45,68.5],[58,70],[70,73],[80,73],[105,78]],
    [[32,31],[34,28],[38,18],[43,11.5],[51,12],[48,5],[42,-1],[40,-10],[40,-16],[35,-24],[33,-28],[27,-34],[20,-35],[18,-31],[14,-22],[12,-13],[13,-6],[9,-1],[9,4],[4,6],[-4,5],[-8,4.5],[-13,8],[-17,14],[-17,21],[-13,27],[-10,30],[-6,35.5],[3,37],[10,37.2],[11,34],[20,31],[25,32]],
    [[44,-13],[50,-15],[47,-25],[44,-23]],
    [[-5.5,50],[1.5,51],[1.5,53],[-0.5,54.5],[-2,57],[-3,58.6],[-6,58],[-5,55],[-3,54],[-4.5,52.5]],
    [[-10,52],[-6,52],[-6,55],[-8,55.3],[-10,54]],
    [[-24,64],[-14,64],[-14,66],[-22,66.5]],
  ];
  const shape = (pts, dy) => {
    const q = pts.map(p => pj(p[0], p[1]));
    const n = q.length;
    ctx.beginPath();
    ctx.moveTo((q[n-1][0] + q[0][0]) / 2, (q[n-1][1] + q[0][1]) / 2 + dy);
    for (let i = 0; i < n; i++) {
      const a = q[i], b = q[(i + 1) % n];
      ctx.quadraticCurveTo(a[0], a[1] + dy, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + dy);
    }
    ctx.closePath();
  };
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 18;
  for (const c of LAND) { shape(c, 0); ctx.stroke(); }
  ctx.fillStyle = '#4a9fd6';
  for (const c of LAND) { shape(c, 8); ctx.fill(); }
  ctx.fillStyle = '#b8f27c';
  for (const c of LAND) { shape(c, 0); ctx.fill(); }
  ctx.restore();

  // ---------- PLANES ----------
  const pU = pj(-98, 39), pE = pj(10, 49), pA = pj(-62, -33);
  const routes = [
    [pU, pE, [(pU[0] + pE[0]) / 2, 330], 0.0],
    [pA, pE, [(pA[0] + pE[0]) / 2 + 120, (pA[1] + pE[1]) / 2 + 40], 0.5],
  ];
  for (const [A0, B0, C0, off] of routes) {
    const s = (t + off) % 1;
    const al = clamp(s * 8) * clamp((1 - s) * 8);
    const bz = (u) => [
      (1-u)*(1-u)*A0[0] + 2*(1-u)*u*C0[0] + u*u*B0[0],
      (1-u)*(1-u)*A0[1] + 2*(1-u)*u*C0[1] + u*u*B0[1]];
    ctx.save();
    ctx.globalAlpha = al * 0.7;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 8]);
    ctx.beginPath();
    for (let i = 0; i <= 24; i++) {
      const p = bz(s * i / 24);
      i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    const p = bz(s), p2 = bz(Math.min(1, s + 0.01));
    const ang = Math.atan2(p2[1] - p[1], p2[0] - p[0]);
    ctx.translate(p[0], p[1]);
    ctx.rotate(ang);
    ctx.globalAlpha = al;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(16, 0); ctx.lineTo(-11, -10); ctx.lineTo(-5, 0); ctx.lineTo(-11, 10);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  // ---------- HELPERS ----------
  const rrect = (x, y, w, h, r) => {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  };
  const sparkle = (x, y, r, col) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.quadraticCurveTo(x, y, x, y + r);
    ctx.quadraticCurveTo(x, y, x - r, y);
    ctx.quadraticCurveTo(x, y, x, y - r);
    ctx.fill();
  };
  const spiky = (x, y, r, col, n, rot) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    for (let i = 0; i < n * 2; i++) {
      const rr = i % 2 ? r * 0.58 : r;
      const a = rot + i * PI / n;
      i ? ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr) : ctx.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    ctx.closePath(); ctx.fill();
  };

  const CFG = {
    usa: { n: 7, fh: 18, w0: 58, w1: 58, body: '#3b82f6', side: '#2563eb', win: '#dbeafe', lit: '#fde047', roof: 'usa' },
    eu:  { n: 5, fh: 20, w0: 64, w1: 64, body: '#a855f7', side: '#7e22ce', win: '#f3e8ff', lit: '#fde047', roof: 'eu' },
    arg: { n: 6, fh: 18, w0: 54, w1: 54, body: '#38bdf8', side: '#0284c7', win: '#ffffff', lit: '#fde047', roof: 'arg' },
    dxb: { n: 10, fh: 17, w0: 46, w1: 20, body: '#fbbf24', side: '#d97706', win: '#fff7d6', lit: '#ffffff', roof: 'dxb' },
  };

  const roof = (c) => {
    if (c.roof === 'usa') {
      ctx.fillStyle = c.body; ctx.fillRect(-20, -16, 40, 16.5);
      ctx.fillStyle = c.side; ctx.fillRect(9, -16, 11, 16.5);
      ctx.fillStyle = c.body; ctx.fillRect(-10, -32, 20, 16.5);
      ctx.fillStyle = c.side; ctx.fillRect(4, -32, 6, 16.5);
      ctx.strokeStyle = '#f1f5f9'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(0, -32); ctx.lineTo(0, -55); ctx.stroke();
      ctx.fillStyle = '#ef4444'; ctx.beginPath(); ctx.arc(0, -58, 4.5, 0, TAU); ctx.fill();
    } else if (c.roof === 'eu') {
      ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(0, 0, 26, PI, 0); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.beginPath(); ctx.arc(-8, -10, 6, 0, TAU); ctx.fill();
      ctx.fillStyle = '#facc15'; ctx.fillRect(-4, -34, 8, 9);
      ctx.strokeStyle = '#334155'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, -34); ctx.lineTo(0, -54); ctx.stroke();
      const fw = 14 + Math.sin(TAU * t * 4) * 2;
      ctx.fillStyle = '#2563eb';
      ctx.beginPath(); ctx.moveTo(0, -54); ctx.quadraticCurveTo(fw / 2, -56 + Math.sin(TAU * t * 4) * 2, fw, -54);
      ctx.lineTo(fw, -45); ctx.quadraticCurveTo(fw / 2, -47 + Math.sin(TAU * t * 4) * 2, 0, -45); ctx.fill();
      ctx.fillStyle = '#fde047'; ctx.beginPath(); ctx.arc(fw / 2, -49.5, 2, 0, TAU); ctx.fill();
    } else if (c.roof === 'arg') {
      ctx.fillStyle = '#f8fafc'; ctx.fillRect(-24, -6, 48, 6.5);
      ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 3; ctx.lineCap = 'round';
      for (let i = 0; i < 10; i++) {
        const a = TAU * t + i * TAU / 10;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * 13, -24 + Math.sin(a) * 13);
        ctx.lineTo(Math.cos(a) * 20, -24 + Math.sin(a) * 20);
        ctx.stroke();
      }
      ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(0, -24, 11, 0, TAU); ctx.fill();
    } else {
      ctx.fillStyle = '#fde68a';
      ctx.beginPath(); ctx.moveTo(-9, 0); ctx.lineTo(9, 0); ctx.lineTo(1.5, -62); ctx.lineTo(-1.5, -62); ctx.fill();
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath(); ctx.moveTo(2, 0); ctx.lineTo(9, 0); ctx.lineTo(1.5, -62); ctx.fill();
      ctx.fillStyle = Math.sin(TAU * t * 8) > 0 ? '#ef4444' : '#fca5a5';
      ctx.beginPath(); ctx.arc(0, -64, 3.5, 0, TAU); ctx.fill();
    }
  };

  const tower = (c, prog, seed, A) => {
    const n = c.n, fh = c.fh;
    for (let i = 0; i < n; i++) {
      const k = clamp((prog - i / n * 0.82) / 0.18);
      if (k <= 0) break;
      const e = ease.out(k);
      const w = lerp(c.w0, c.w1, n > 1 ? i / (n - 1) : 0);
      const y = -(i + 1) * fh - (1 - e) * 60;
      ctx.globalAlpha = A * clamp(k * 4);
      const white = c.roof === 'arg' && (i === 2 || i === 3);
      ctx.fillStyle = white ? '#f8fafc' : c.body;
      ctx.fillRect(-w / 2, y, w, fh + 0.6);
      ctx.fillStyle = white ? '#cbd5e1' : c.side;
      ctx.fillRect(w / 2 - w * 0.28, y, w * 0.28, fh + 0.6);
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(-w / 2, y + fh - 2, w, 2);
      const nw = Math.max(2, Math.round(w / 15));
      const gap = (w * 0.72) / nw, ww = Math.min(7, w / (nw * 2));
      for (let j = 0; j < nw; j++) {
        const lit = 0.5 - 0.5 * Math.cos(TAU * (t * 2 + hash(seed * 31 + i * 7 + j))) > 0.78;
        ctx.fillStyle = lit ? c.lit : (white ? '#7dd3fc' : c.win);
        ctx.fillRect(-w / 2 + gap * (j + 0.5) - ww / 2, y + fh * 0.25, ww, fh * 0.45);
      }
    }
    ctx.globalAlpha = A;
    const rk = clamp((prog - 0.86) / 0.14);
    if (rk > 0) {
      ctx.save();
      ctx.translate(0, -n * fh);
      const s = ease.back(rk);
      ctx.scale(s, s);
      roof(c);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  };

  const money = (ox, oy, q, seed) => {
    ctx.save();
    const rq = clamp(q * 2.2);
    if (rq < 1) {
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = (1 - rq) * 0.9;
      ctx.lineWidth = 7 * (1 - rq) + 1;
      ctx.beginPath(); ctx.arc(ox, oy, 14 + ease.out(rq) * 100, 0, TAU); ctx.stroke();
    }
    for (let i = 0; i < 6; i++) {
      const a = i * TAU / 6 + 0.3;
      const sq = clamp((q - i * 0.05) * 3);
      const s = Math.sin(sq * PI);
      if (s <= 0) continue;
      ctx.globalAlpha = 1;
      sparkle(ox + Math.cos(a) * (45 + sq * 40), oy + Math.sin(a) * (34 + sq * 28) - 10, 11 * s, i % 2 ? '#ffffff' : '#fff176');
    }
    const R = rand(seed);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 18; i++) {
      const vx = (R() - 0.5) * 380, vy = -(260 + R() * 140), spin = (R() - 0.5) * 16, bill = R() < 0.4, d = R() * 0.12;
      const qq = (q - d) / (1 - d);
      if (qq <= 0 || qq >= 1) continue;
      const x = ox + vx * qq, y = oy + vy * qq + 420 * qq * qq;
      const s = ease.back(clamp(qq * 6)) * 1.2;
      ctx.globalAlpha = 1 - clamp((qq - 0.75) / 0.25);
      ctx.save();
      ctx.translate(x, y);
      const fl = Math.max(0.18, Math.abs(Math.cos(qq * spin)));
      if (bill) {
        ctx.rotate(spin * qq * 0.4);
        ctx.scale(s, s * fl);
        ctx.fillStyle = '#22c55e'; rrect(-17, -10, 34, 20, 3); ctx.fill();
        ctx.strokeStyle = '#bbf7d0'; ctx.lineWidth = 2; rrect(-13, -6, 26, 12, 2); ctx.stroke();
        ctx.fillStyle = '#86efac'; ctx.beginPath(); ctx.arc(0, 0, 4.5, 0, TAU); ctx.fill();
      } else {
        ctx.scale(s * fl, s);
        ctx.fillStyle = '#e8a400'; ctx.beginPath(); ctx.arc(0, 2, 13, 0, TAU); ctx.fill();
        ctx.fillStyle = '#ffd23f'; ctx.beginPath(); ctx.arc(0, 0, 13, 0, TAU); ctx.fill();
        ctx.strokeStyle = '#f5b400'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(0, 0, 9, 0, TAU); ctx.stroke();
        ctx.fillStyle = '#b45309'; ctx.font = 'bold 14px Arial'; ctx.fillText('$', 0, 1);
      }
      ctx.restore();
    }
    const bq = clamp(q * 3.5);
    const bs = ease.back(bq) * 1.15;
    const by = oy - 40 - ease.out(q) * 15;
    ctx.globalAlpha = 1 - clamp((q - 0.75) / 0.25);
    ctx.save();
    ctx.translate(ox, by);
    ctx.scale(bs, bs);
    ctx.fillStyle = '#0f7a36'; ctx.beginPath(); ctx.arc(0, 4, 30, 0, TAU); ctx.fill();
    ctx.fillStyle = '#16c25a'; ctx.beginPath(); ctx.arc(0, 0, 30, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(0, 0, 24, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#ffffff'; ctx.font = 'bold 36px Impact';
    ctx.fillText('$', 0, 2);
    ctx.restore();
    ctx.restore();
  };

  const sadFace = (x, y, r, tp) => {
    ctx.fillStyle = '#e0a800'; ctx.beginPath(); ctx.arc(x, y + 3, r, 0, TAU); ctx.fill();
    ctx.fillStyle = '#ffd93b'; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    ctx.fillStyle = '#3b2a10';
    ctx.beginPath(); ctx.arc(x - r * 0.35, y - r * 0.05, r * 0.12, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(x + r * 0.35, y - r * 0.05, r * 0.12, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#3b2a10'; ctx.lineWidth = r * 0.1; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x - r * 0.58, y - r * 0.28); ctx.lineTo(x - r * 0.18, y - r * 0.45); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + r * 0.58, y - r * 0.28); ctx.lineTo(x + r * 0.18, y - r * 0.45); ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y + r * 0.62, r * 0.32, PI * 1.15, PI * 1.85); ctx.stroke();
    const ty = y + r * 0.12 + tp * r * 0.75;
    ctx.save();
    ctx.globalAlpha *= 1 - tp;
    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(x - r * 0.35, ty - r * 0.22);
    ctx.quadraticCurveTo(x - r * 0.22, ty, x - r * 0.35, ty + r * 0.12);
    ctx.quadraticCurveTo(x - r * 0.48, ty, x - r * 0.35, ty - r * 0.22);
    ctx.fill();
    ctx.restore();
  };

  // ---------- SITES ----------
  const sites = [
    { ll: [10, 49], off: 0.22, c: CFG.eu, seed: 2 },
    { ll: [-98, 39], off: 0.0, c: CFG.usa, seed: 1 },
    { ll: [54.5, 23], off: 0.64, c: CFG.dxb, seed: 4, dubai: true },
    { ll: [-62, -33], off: 0.44, c: CFG.arg, seed: 3 },
  ];
  for (const s of sites) {
    const [x, y] = pj(s.ll[0], s.ll[1]);
    s.x = x; s.y = y;
    s.p = ((t - s.off) % 1 + 1) % 1;
  }

  // pins / plots
  for (const s of sites) {
    const rr = (t * 4 + s.seed * 0.27) % 1;
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.globalAlpha = (1 - rr) * clamp(rr * 5) * 0.8;
    ctx.beginPath(); ctx.ellipse(s.x, s.y, 10 + rr * 44, (10 + rr * 44) * 0.35, 0, 0, TAU); ctx.stroke();
    const ps = ease.back(clamp(s.p / 0.06)) * (1 - ease.in(clamp((s.p - 0.88) / 0.08))) * 1.3;
    ctx.globalAlpha = 1;
    if (ps > 0) {
      ctx.fillStyle = 'rgba(0,50,90,0.18)';
      ctx.beginPath(); ctx.ellipse(s.x + 5, s.y + 4, 46 * ps, 15 * ps, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath(); ctx.ellipse(s.x, s.y, 42 * ps, 13 * ps, 0, 0, TAU); ctx.fill();
      ctx.strokeStyle = s.c.body; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(s.x, s.y, 34 * ps, 10 * ps, 0, 0, TAU); ctx.stroke();
    }
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(s.x, s.y, 5, 0, TAU); ctx.fill();
    ctx.restore();
  }

  const puffs = (s, prog) => {
    if (prog >= 1) return;
    const c = s.c;
    const cc = (prog * c.n) % 1;
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = (1 - cc) * 0.7;
    for (const sd of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(s.x + sd * (c.w0 / 2 * BS + 5 + cc * 16), s.y - 5 - cc * 8, 5 + cc * 12, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  };

  // buildings
  for (const s of sites) {
    const p = s.p, c = s.c;
    const prog = clamp((p - 0.04) / 0.32);
    if (prog <= 0) continue;
    if (!s.dubai) {
      const sink = clamp((p - 0.86) / 0.08);
      if (sink >= 1) continue;
      const qq = clamp((p - 0.37) / 0.14);
      const sy = 1 + 0.14 * Math.sin(qq * TAU * 1.5) * (1 - qq);
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.scale(BS / Math.sqrt(sy), BS * sy * (1 - ease.in(sink)));
      tower(c, prog, s.seed, 1);
      ctx.restore();
      puffs(s, prog);
    } else {
      const trem = p > 0.36 && p < 0.415 ? Math.sin(TAU * p * 90) * 3 * clamp((p - 0.36) / 0.05) : 0;
      const sh = p > 0.41 && p < 0.5 ? Math.sin(TAU * p * 80) * 8 * (1 - clamp((p - 0.41) / 0.09)) : 0;
      const f = clamp((p - 0.415) / 0.13);
      const A = 1 - clamp((p - 0.555) / 0.04);
      s.sh = sh;
      if (A > 0) {
        ctx.save();
        ctx.translate(s.x - c.w0 / 2 * BS + trem + sh, s.y);
        ctx.rotate(-ease.in(f) * 1.45);
        ctx.scale(BS, BS);
        ctx.translate(c.w0 / 2, 0);
        tower(c, prog, s.seed, A);
        ctx.restore();
      }
      puffs(s, prog);
    }
  }

  // effects layer
  for (const s of sites) {
    const p = s.p, c = s.c;
    if (!s.dubai) {
      const q = (p - 0.38) / 0.4;
      if (q > 0 && q < 1) money(s.x, s.y - (c.n * c.fh + 20) * BS, q, s.seed * 13 + 5);
      continue;
    }
    // ---- Dubai disaster ----
    const fade = 1 - clamp((p - 0.86) / 0.07);
    const dir = [-Math.sin(1.45), -Math.cos(1.45)];
    const L = (c.n * c.fh + 40) * BS;
    const ex = s.x, ey = s.y - 115 * BS;
    const px = s.x - c.w0 / 2 * BS;
    ctx.save();
    // rubble
    const rk = clamp((p - 0.55) / 0.05);
    if (rk > 0 && fade > 0) {
      const RR = rand(77);
      ctx.globalAlpha = fade;
      for (let i = 0; i < 14; i++) {
        const u = RR(), ox = (RR() - 0.5) * 18, sz = 7 + RR() * 11, rot = RR() * PI, col = RR();
        const x = px + dir[0] * L * u + ox, y = s.y + dir[1] * L * u - 4 + ox * 0.3;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(rot);
        ctx.scale(ease.back(rk), ease.back(rk));
        ctx.fillStyle = col < 0.5 ? '#f59e0b' : col < 0.8 ? '#d97706' : '#94a3b8';
        ctx.fillRect(-sz / 2, -sz / 2, sz, sz * 0.7);
        ctx.restore();
      }
    }
    // impact dust
    const dq = clamp((p - 0.54) / 0.22);
    if (dq > 0 && dq < 1) {
      for (let i = 0; i < 8; i++) {
        const u = 0.15 + i / 8 * 0.9;
        const x = px + dir[0] * L * u, y = s.y + dir[1] * L * u - 6;
        ctx.globalAlpha = (1 - dq) * 0.75;
        ctx.fillStyle = i % 2 ? '#ffffff' : '#e2e8f0';
        ctx.beginPath(); ctx.arc(x + (i - 4) * dq * 6, y - dq * 24, 10 + ease.out(dq) * 26, 0, TAU); ctx.fill();
      }
    }
    // smoke
    const sq = clamp((p - 0.42) / 0.38);
    if (sq > 0 && sq < 1) {
      const RS = rand(41);
      for (let i = 0; i < 9; i++) {
        const ox = (RS() - 0.5) * 100, rise = 60 + RS() * 80, r0 = 14 + RS() * 16;
        ctx.globalAlpha = 0.5 * (1 - sq) * clamp(sq * 8);
        ctx.fillStyle = i % 3 ? '#94a3b8' : '#64748b';
        ctx.beginPath();
        ctx.arc(ex + ox * (0.5 + sq), ey - rise * ease.out(sq) + 20, r0 + sq * 40, 0, TAU);
        ctx.fill();
      }
    }
    // explosion
    const eq = clamp((p - 0.41) / 0.14);
    if (eq > 0 && eq < 1) {
      const R0 = 24 + ease.out(eq) * 110;
      ctx.globalAlpha = 1 - clamp((eq - 0.35) / 0.65);
      const rot = eq * 0.8;
      spiky(ex + s.sh, ey, R0, '#ff4d1a', 12, rot);
      spiky(ex + s.sh, ey, R0 * 0.72, '#ffb020', 12, rot + 0.25);
      ctx.fillStyle = '#fff7c2';
      ctx.beginPath(); ctx.arc(ex + s.sh, ey, R0 * 0.36, 0, TAU); ctx.fill();
      if (eq < 0.3) {
        ctx.globalAlpha = (1 - eq / 0.3) * 0.9;
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 8;
        ctx.beginPath(); ctx.arc(ex, ey, R0 * 1.2, 0, TAU); ctx.stroke();
      }
    }
    // debris
    const qd = clamp((p - 0.41) / 0.28);
    if (qd > 0 && qd < 1) {
      const RD = rand(93);
      const cols = ['#f59e0b', '#78350f', '#fde68a', '#475569', '#ef4444'];
      for (let i = 0; i < 18; i++) {
        const vx = (RD() - 0.5) * 420, vy = -(150 + RD() * 240), sz = 6 + RD() * 9, sp = (RD() - 0.5) * 20, ci = Math.floor(RD() * 5);
        const x = ex + vx * qd, y = ey + vy * qd + 450 * qd * qd;
        ctx.globalAlpha = 1 - clamp((qd - 0.7) / 0.3);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(sp * qd);
        ctx.fillStyle = cols[ci];
        ctx.fillRect(-sz / 2, -sz / 2, sz, sz * 0.7);
        ctx.restore();
      }
    }
    // sad faces (kept around Dubai, away from Europe)
    const faces = [[-60, -250, 30], [40, -200, 34], [-90, -150, 28], [75, -110, 26]];
    for (let j = 0; j < faces.length; j++) {
      const st = 0.57 + j * 0.05;
      const k = clamp((p - st) / 0.08);
      if (k <= 0 || fade <= 0) continue;
      const sc = ease.back(k) * (1 - ease.in(clamp((p - 0.86) / 0.07)));
      if (sc <= 0) continue;
      const [fx, fy, fr] = faces[j];
      const x = s.x + fx + Math.sin(TAU * (t * 2 + j * 0.3)) * 4;
      const y = s.y + fy - (p - st) * 50 + Math.sin(TAU * (t * 3 + j * 0.25)) * 5;
      ctx.globalAlpha = clamp(k * 3) * fade;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.sin(TAU * (t * 2 + j * 0.4)) * 0.12);
      ctx.scale(sc, sc);
      sadFace(0, 0, fr, (p * 12 + j * 0.3) % 1);
      ctx.restore();
    }
    ctx.restore();
  }
}