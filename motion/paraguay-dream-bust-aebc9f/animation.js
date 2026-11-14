// title: Paraguay Dream Bust
const SECONDS = 8;

const _LL = (p) => [(p[0] + 180) / 360 * 1000, (90 - p[1]) / 180 * 500];
const _CONT = [
  [[-168,65],[-150,71],[-125,70],[-95,72],[-80,64],[-62,56],[-66,45],[-75,38],[-81,31],[-80,25],[-90,29],[-97,26],[-97,19],[-87,21],[-83,10],[-77,8],[-80,7],[-92,14],[-105,20],[-112,30],[-118,34],[-124,41],[-125,49],[-136,58],[-152,59],[-165,60]],
  [[-55,82],[-25,82],[-20,70],[-44,60],[-54,68]],
  [[-77,8],[-72,12],[-62,10.5],[-52,5],[-50,0],[-35,-5],[-39,-13],[-41,-22],[-48,-26],[-53,-34],[-58,-38],[-65,-41],[-66,-47],[-69,-52],[-72,-54],[-75,-50],[-73,-40],[-71,-30],[-70,-18],[-76,-14],[-81,-5],[-80,0]],
  [[-10,36],[-9,43],[-2,44],[-5,48],[5,52],[8,55],[10,58],[5,62],[15,69],[28,71],[45,68],[70,73],[100,77],[140,72],[180,68],[170,60],[160,60],[140,52],[130,42],[122,40],[122,30],[110,20],[105,10],[100,3],[100,13],[95,16],[90,22],[80,15],[77,8],[73,20],[66,25],[57,25],[55,17],[44,12],[35,28],[33,31],[28,37],[20,39],[15,38],[12,44],[5,43],[-2,37]],
  [[-17,21],[-10,30],[-5,36],[10,37],[20,32],[32,31],[35,28],[43,12],[51,12],[40,-5],[40,-15],[35,-24],[28,-33],[19,-35],[15,-27],[12,-15],[13,-5],[9,2],[5,5],[-8,5],[-15,11],[-17,15]],
  [[114,-22],[122,-18],[130,-12],[137,-12],[142,-11],[146,-19],[153,-26],[150,-37],[140,-38],[131,-31],[115,-34]],
  [[-5,50],[1,51],[-2,56],[-6,58],[-5,54]],
  [[95,5],[105,-6],[120,-9],[140,-8],[130,-2],[118,2],[108,2]]
].map(c => c.map(_LL));
const _PYG = [[-62.65,-22.25],[-62.3,-21.0],[-62.25,-20.5],[-61.75,-19.65],[-60.0,-19.3],[-59.1,-19.35],[-58.2,-19.8],[-58.15,-20.2],[-57.85,-20.75],[-57.95,-21.6],[-57.85,-22.1],[-56.9,-22.25],[-56.4,-22.1],[-55.75,-22.4],[-55.6,-23.0],[-55.4,-24.0],[-54.6,-23.85],[-54.3,-24.1],[-54.5,-25.0],[-54.6,-25.6],[-54.75,-26.4],[-55.7,-27.4],[-56.4,-27.5],[-57.2,-27.4],[-58.6,-27.3],[-58.2,-26.6],[-57.8,-25.9],[-57.6,-25.4],[-58.5,-24.9],[-59.3,-24.5],[-60.0,-24.0],[-61.0,-23.6],[-62.0,-22.8]].map(_LL);
const _BORDERS = [
  [[-58.2,-19.8],[-58.4,-17.5],[-60.2,-16.2],[-60.5,-13.8],[-65.3,-10.9]],
  [[-62.65,-22.25],[-64.3,-22.8],[-66.2,-21.8],[-68.2,-21.5]],
  [[-54.6,-25.6],[-53.7,-26.2],[-55.8,-28.0],[-57.6,-30.2]]
].map(c => c.map(_LL));
const _PYC = _LL([-58.4, -23.4]);

function _smooth(ctx, pts) {
  const n = pts.length, m = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const s = m(pts[n - 1], pts[0]);
  ctx.moveTo(s[0], s[1]);
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = m(p, pts[(i + 1) % n]);
    ctx.quadraticCurveTo(p[0], p[1], q[0], q[1]);
  }
  ctx.closePath();
}
function _rr(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function _circ(ctx, x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); }
function _qb(a, c, b, u) {
  const v = 1 - u;
  return [v * v * a[0] + 2 * v * u * c[0] + u * u * b[0], v * v * a[1] + 2 * v * u * c[1] + u * u * b[1]];
}
function _cam(t) {
  let k = 0;
  if (t >= 0.08 && t < 0.2) k = ease.inOut((t - 0.08) / 0.12);
  else if (t >= 0.2 && t < 0.86) k = 1;
  else if (t >= 0.86 && t < 0.98) k = 1 - ease.inOut((t - 0.86) / 0.12);
  const S0 = 1.06, S1 = 40;
  const s = S0 * Math.pow(S1 / S0, k);
  const px = lerp((_PYC[0] - 500) * S0 + 540, 632, k);
  const py = lerp((_PYC[1] - 215) * S0 + 580, 890, k);
  return { k, s, px, py, X: (wx) => (wx - _PYC[0]) * s + px, Y: (wy) => (wy - _PYC[1]) * s + py };
}
function _puff(ctx, x, y, s, col, sh) {
  const shape = (dy) => {
    _circ(ctx, x - 30 * s, y + dy, 22 * s); _circ(ctx, x, y - 12 * s + dy, 30 * s); _circ(ctx, x + 30 * s, y + dy, 22 * s);
    _rr(ctx, x - 52 * s, y - 6 * s + dy, 104 * s, 28 * s, 14 * s); ctx.fill();
  };
  ctx.fillStyle = sh; shape(6 * s);
  ctx.fillStyle = col; shape(0);
}
function _plane(ctx, x, y, ang, a, sc) {
  ctx.save(); ctx.globalAlpha = a; ctx.translate(x, y); ctx.rotate(ang); ctx.scale(sc, sc);
  ctx.fillStyle = '#E0234A';
  ctx.beginPath(); ctx.moveTo(4, 0); ctx.lineTo(-8, -22); ctx.lineTo(-15, -22); ctx.lineTo(-8, 0); ctx.lineTo(-15, 22); ctx.lineTo(-8, 22); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(-18, 0); ctx.lineTo(-26, -10); ctx.lineTo(-30, -10); ctx.lineTo(-26, 0); ctx.lineTo(-30, 10); ctx.lineTo(-26, 10); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#FF3B5C'; ctx.beginPath(); ctx.ellipse(-4, 0, 26, 7, 0, 0, TAU); ctx.fill();
  ctx.fillStyle = '#FFFFFF'; _circ(ctx, 14, 0, 3);
  ctx.restore();
}
function _paper(ctx, x, y, rot, sc) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(sc, sc);
  ctx.fillStyle = 'rgba(30,42,74,0.18)'; _rr(ctx, -26, -32, 60, 76, 6); ctx.fill();
  ctx.fillStyle = '#FFFFFF'; _rr(ctx, -30, -38, 60, 76, 6); ctx.fill();
  ctx.strokeStyle = '#C5D0E6'; ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.beginPath();
  for (let k = 0; k < 3; k++) { ctx.moveTo(-18, -24 + k * 12); ctx.lineTo(k === 2 ? 4 : 18, -24 + k * 12); }
  ctx.stroke();
  ctx.strokeStyle = '#FF3B5C'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.arc(4, 18, 14, 0, TAU); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-4, 10); ctx.lineTo(12, 26); ctx.moveTo(12, 10); ctx.lineTo(-4, 26); ctx.stroke();
  ctx.restore();
}
function _floor(ctx, x, y, rot, sc, i, alpha, crack, roof, t) {
  const BW = 210, FH = 62;
  ctx.save(); ctx.globalAlpha = alpha; ctx.translate(x, y); ctx.rotate(rot); ctx.scale(sc, sc);
  if (roof > 0) {
    ctx.save(); ctx.globalAlpha = alpha * clamp(roof);
    const top = -FH / 2 - 12 - 70 * roof;
    ctx.strokeStyle = '#1E2A4A'; ctx.lineWidth = 5; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(60, -FH / 2 - 12); ctx.lineTo(60, top); ctx.stroke();
    const w = Math.sin(TAU * t * 16) * 5, cols = ['#E8102E', '#FFFFFF', '#2B59C3'];
    for (let s = 0; s < 3; s++) {
      const y0 = top + s * 10;
      ctx.fillStyle = cols[s]; ctx.beginPath(); ctx.moveTo(62, y0);
      ctx.quadraticCurveTo(88, y0 + w, 114, y0); ctx.lineTo(114, y0 + 10);
      ctx.quadraticCurveTo(88, y0 + 10 + w, 62, y0 + 10); ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = '#1E2A4A'; _rr(ctx, -BW / 2 - 8, -FH / 2 - 12, BW + 16, 14, 5); ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = i % 2 ? '#2F6BEF' : '#3D7BFF'; _rr(ctx, -BW / 2, -FH / 2, BW, FH, 6); ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.13)'; ctx.fillRect(-BW / 2 + 6, FH / 2 - 7, BW - 12, 7);
  for (let j = 0; j < 3; j++) {
    ctx.fillStyle = hash(i * 7 + j) > 0.4 ? '#FFE36E' : '#DCE8FF';
    _rr(ctx, -84 + j * 63, -14, 42, 28, 5); ctx.fill();
  }
  if (crack > 0) {
    ctx.globalAlpha = alpha * crack; ctx.strokeStyle = '#1E2A4A'; ctx.lineWidth = 4; ctx.lineJoin = 'round';
    const c0 = (hash(i * 3.3 + 1) - 0.5) * 120;
    ctx.beginPath(); ctx.moveTo(c0, -FH / 2); ctx.lineTo(c0 + 10, -FH / 2 + 14); ctx.lineTo(c0 - 6, -4);
    ctx.lineTo(c0 + 12, 10); ctx.lineTo(c0 + 2, FH / 2); ctx.stroke();
  }
  ctx.restore();
}
function _man(ctx, x, o, t) {
  const NAVY = '#1E2A4A', G = 800, lift = o.lift || 0;
  ctx.save(); ctx.translate(x, G);
  ctx.fillStyle = 'rgba(30,42,74,0.2)'; ctx.beginPath(); ctx.ellipse(0, 0, 42 - lift * 0.4, 10, 0, 0, TAU); ctx.fill();
  ctx.scale(o.dir, 1);
  const sw = o.walking ? Math.sin(o.walk * TAU) : 0;
  const bob = o.walking ? Math.abs(Math.cos(o.walk * TAU)) * 6 : 0;
  ctx.translate(0, -bob - lift);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = NAVY; ctx.lineWidth = 16;
  const f1 = -5 + sw * 18, f2 = 5 - sw * 18, fy = bob - 6;
  ctx.beginPath(); ctx.moveTo(-5, -60); ctx.lineTo(f1, fy); ctx.lineTo(f1 + 8, fy);
  ctx.moveTo(5, -60); ctx.lineTo(f2, fy); ctx.lineTo(f2 + 8, fy); ctx.stroke();
  ctx.save(); ctx.translate(0, -60); ctx.rotate(o.lean || 0);
  const arm = (a, col) => {
    const L = 40, ex = Math.sin(a) * L, ey = -52 + Math.cos(a) * L;
    ctx.strokeStyle = col; ctx.lineWidth = 13;
    ctx.beginPath(); ctx.moveTo(0, -52); ctx.lineTo(ex, ey); ctx.stroke();
    ctx.fillStyle = '#FFC49B'; _circ(ctx, ex, ey, 7.5);
    return [ex, ey];
  };
  arm(o.aB, '#D63C63');
  ctx.fillStyle = '#FF4F7B'; _rr(ctx, -21, -68, 42, 70, 16); ctx.fill();
  ctx.fillStyle = '#2F6BEF'; _rr(ctx, -21, -18, 42, 20, 8); ctx.fill();
  const hx = 3, hy = -92 + (o.headDrop || 0);
  ctx.fillStyle = o.mood === 'angry' ? '#FF8E7A' : '#FFC49B'; _circ(ctx, hx, hy, 25);
  ctx.fillStyle = '#FF9F1C';
  ctx.beginPath(); ctx.arc(hx, hy - 5, 27, Math.PI, TAU); ctx.closePath(); ctx.fill();
  _rr(ctx, hx - 28, hy - 9, 66, 8, 4); ctx.fill();
  ctx.fillStyle = NAVY; ctx.strokeStyle = NAVY; ctx.lineWidth = 3.5;
  const m = o.mood;
  _circ(ctx, hx + 6, hy + 2, m === 'worried' ? 4.5 : 3.5); _circ(ctx, hx + 17, hy + 2, m === 'worried' ? 4.5 : 3.5);
  ctx.beginPath();
  if (m === 'happy') ctx.arc(hx + 12, hy + 8, 8, 0.1 * Math.PI, 0.9 * Math.PI);
  else if (m === 'worried') ctx.arc(hx + 12, hy + 15, 4, 0, TAU);
  else ctx.arc(hx + 12, hy + 20, 7, 1.15 * Math.PI, 1.85 * Math.PI);
  ctx.stroke();
  if (m === 'angry') {
    ctx.beginPath(); ctx.moveTo(hx + 1, hy - 9); ctx.lineTo(hx + 9, hy - 4); ctx.moveTo(hx + 23, hy - 9); ctx.lineTo(hx + 14, hy - 4); ctx.stroke();
  } else if (m === 'sad') {
    ctx.beginPath(); ctx.moveTo(hx + 1, hy - 4); ctx.lineTo(hx + 9, hy - 9); ctx.moveTo(hx + 14, hy - 9); ctx.lineTo(hx + 22, hy - 4); ctx.stroke();
    const ph = (t * 6) % 1;
    ctx.save(); ctx.globalAlpha = 1 - ph; ctx.fillStyle = '#3DA5FF';
    const ty = hy + 6 + ph * 26;
    ctx.beginPath(); ctx.moveTo(hx + 20, ty - 9); ctx.lineTo(hx + 24.5, ty); ctx.arc(hx + 20, ty, 4.5, 0, Math.PI); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  const e = arm(o.aF, '#FF7AA0');
  if (o.hammer) {
    ctx.save(); ctx.translate(e[0], e[1]); ctx.rotate(-o.aF);
    ctx.strokeStyle = '#A0662B'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, 30); ctx.stroke();
    ctx.fillStyle = '#56607A'; _rr(ctx, -14, 26, 28, 13, 3); ctx.fill();
    ctx.restore();
  }
  ctx.restore(); ctx.restore();
}

function draw(ctx, t, W, H, P) {
  const NAVY = '#1E2A4A', RED = '#FF3B5C', YEL = '#FFD23F', LAND = '#DDF4E3';
  const G = 800, BX = 690, BW = 210, FH = 62, NF = 5, MX = 520;
  const sq = (a, b) => clamp((t - a) / (b - a));

  // ocean
  ctx.fillStyle = '#BFEBFF'; ctx.fillRect(0, 0, W, H);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 4;
  for (let r = 0; r < 12; r++) {
    const y = 205 + r * 64, off = ((t * 2 + r * 0.37) % 1) * 120, dir = r % 2 ? 1 : -1;
    ctx.beginPath();
    for (let c = -1; c < 11; c++) {
      const x = c * 120 + dir * off + (r % 2) * 60;
      ctx.moveTo(x - 14, y); ctx.quadraticCurveTo(x - 7, y - 8, x, y); ctx.quadraticCurveTo(x + 7, y + 8, x + 14, y);
    }
    ctx.stroke();
  }

  // map
  const C = _cam(t);
  const A1 = _LL([-4, 40]), C1 = [395, 55], A2 = _LL([-100, 45]), C2 = [300, 150];
  const uIn = ease.inOut(sq(0.02, 0.14)), uOut = ease.inOut(sq(0.86, 0.97));
  ctx.save();
  ctx.translate(C.px, C.py); ctx.scale(C.s, C.s); ctx.translate(-_PYC[0], -_PYC[1]);
  ctx.fillStyle = '#8FD0F0';
  ctx.save(); ctx.translate(0, 8 / C.s);
  for (const c of _CONT) { ctx.beginPath(); _smooth(ctx, c); ctx.fill(); }
  ctx.restore();
  ctx.fillStyle = LAND;
  for (const c of _CONT) { ctx.beginPath(); _smooth(ctx, c); ctx.fill(); }
  // neighbour borders
  ctx.strokeStyle = '#A9D9B6'; ctx.lineWidth = 5 / C.s;
  for (const b of _BORDERS) {
    ctx.beginPath(); b.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
  }
  // Paraguay
  ctx.beginPath(); _PYG.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.closePath();
  ctx.fillStyle = YEL; ctx.fill();
  ctx.lineWidth = 6 / C.s; ctx.strokeStyle = '#F5A300'; ctx.stroke();
  const trail = (a, c, b, u, al) => {
    if (al <= 0 || u <= 0) return;
    ctx.save(); ctx.globalAlpha = al; ctx.strokeStyle = RED; ctx.lineWidth = 4 / C.s;
    ctx.setLineDash([12 / C.s, 12 / C.s]); ctx.lineDashOffset = -t * 240 / C.s;
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) { const p = _qb(a, c, b, u * i / 40); i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); }
    ctx.stroke(); ctx.restore();
  };
  trail(A1, C1, _PYC, uIn, sq(0.02, 0.03) * (1 - sq(0.15, 0.2)));
  trail(_PYC, C2, A2, uOut, sq(0.86, 0.87) * (1 - sq(0.95, 0.98)));
  ctx.restore();

  // pin on Paraguay (world view)
  if (C.k < 0.99) {
    const a = 1 - C.k, sx = C.X(_PYC[0]), sy = C.Y(_PYC[1]);
    ctx.save();
    for (let j = 0; j < 2; j++) {
      const u = (t * 4 + j * 0.5) % 1;
      ctx.globalAlpha = a * (1 - u); ctx.strokeStyle = RED; ctx.lineWidth = 4 * (1 - u) + 1;
      ctx.beginPath(); ctx.ellipse(sx, sy, 10 + 50 * u, (10 + 50 * u) * 0.5, 0, 0, TAU); ctx.stroke();
    }
    ctx.globalAlpha = a;
    const by = sy - 4 - Math.abs(Math.sin(TAU * t * 2)) * 14;
    ctx.fillStyle = RED; ctx.beginPath(); ctx.arc(sx, by - 30, 17, Math.PI * 0.8, Math.PI * 2.2); ctx.lineTo(sx, by); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#FFFFFF'; _circ(ctx, sx, by - 30, 6);
    ctx.restore();
  }

  // planes
  const plane = (a, c, b, u, al) => {
    if (al <= 0) return;
    const p = _qb(a, c, b, u), p1 = _qb(a, c, b, Math.max(0, u - 0.01)), p2 = _qb(a, c, b, Math.min(1, u + 0.01));
    _plane(ctx, C.X(p[0]), C.Y(p[1]), Math.atan2(p2[1] - p1[1], p2[0] - p1[0]), al, 1.2 + C.k * 0.8);
  };
  plane(A1, C1, _PYC, uIn, sq(0.02, 0.035) * (1 - sq(0.125, 0.14)));
  plane(_PYC, C2, A2, uOut, sq(0.86, 0.875) * (1 - sq(0.95, 0.97)));

  // drifting sky clouds
  for (let i = 0; i < 4; i++) {
    const sp = i % 2 ? 1 : 2;
    const x = ((hash(i * 3.1 + 0.5) + t * sp) % 1) * (W + 360) - 180;
    _puff(ctx, x, 228 + hash(i * 7.7 + 2) * 100, 0.6 + hash(i * 5.3 + 1) * 0.4, '#FFFFFF', 'rgba(110,180,225,0.45)');
  }

  // ---------- story scene ----------
  let M = null;
  if (t >= 0.185 && t < 0.3) {
    const u = sq(0.19, 0.3), sw = Math.sin(t * 44 * TAU);
    M = { x: lerp(-120, MX, 1 - Math.pow(1 - u, 1.5)), dir: 1, walking: u < 1, walk: t * 44, mood: 'happy', aF: sw * 0.6, aB: -sw * 0.6, hammer: true };
  } else if (t >= 0.3 && t < 0.53) {
    M = { x: MX, dir: 1, mood: 'happy', aF: 1.7 + 0.8 * Math.sin(TAU * t * 36), aB: -0.2, hammer: true };
  } else if (t >= 0.53 && t < 0.585) {
    M = { x: MX, dir: 1, mood: 'happy', lift: Math.abs(Math.sin(Math.PI * (t - 0.53) / 0.0275)) * 30, aF: 2.7 + 0.2 * Math.sin(TAU * t * 30), aB: 3.0, hammer: true };
  } else if (t >= 0.585 && t < 0.615) {
    M = { x: MX, dir: 1, mood: 'worried', aF: 0.3, aB: -0.2, hammer: true };
  } else if (t >= 0.615 && t < 0.72) {
    M = { x: MX + Math.sin(TAU * t * 70) * 4, dir: 1, mood: 'angry', aF: 2.6 + 0.35 * Math.sin(TAU * t * 30), aB: 2.6 + 0.35 * Math.sin(TAU * t * 30 + Math.PI), hammer: false };
  } else if (t >= 0.72 && t < 0.735) {
    M = { x: MX, dir: -1, mood: 'sad', aF: 0.05, aB: -0.05, lean: 0.12, headDrop: 6 };
  } else if (t >= 0.735 && t < 0.87) {
    const sw = Math.sin(t * 30 * TAU);
    M = { x: lerp(MX, -160, sq(0.735, 0.87)), dir: -1, walking: true, walk: t * 30, mood: 'sad', aF: sw * 0.25, aB: -sw * 0.25, lean: 0.18, headDrop: 7 };
  }

  const stormOn = t >= 0.575 && t < 0.76;
  const scx = lerp(1300, BX - 20, ease.out(sq(0.575, 0.61))), scy = 340, sAl = 1 - sq(0.72, 0.76);

  if (stormOn) {
    ctx.save(); ctx.strokeStyle = '#5B8DEF'; ctx.lineWidth = 4;
    for (let i = 0; i < 16; i++) {
      const rx = scx - 110 + (i / 15) * 220 + hash(i + 1) * 10;
      const ph = (hash(i + 7) + t * 10) % 1, y = 380 + ph * (G - 400);
      ctx.globalAlpha = sAl * 0.75 * Math.sin(Math.PI * ph);
      ctx.beginPath(); ctx.moveTo(rx, y); ctx.lineTo(rx - 4, y + 22); ctx.stroke();
    }
    ctx.restore();
  }

  // building
  if (t > 0.31 && t < 0.82) {
    const wob = Math.sin(TAU * t * 40) * 0.045 * sq(0.63, 0.66);
    const cc = sq(0.665, 0.715), fade = 1 - sq(0.75, 0.81), crack = sq(0.64, 0.66);
    // ground shadow
    ctx.save(); ctx.globalAlpha = 0.2 * sq(0.31, 0.34) * fade; ctx.fillStyle = NAVY;
    ctx.beginPath(); ctx.ellipse(BX, G + 2, BW * 0.62, 12, 0, 0, TAU); ctx.fill(); ctx.restore();
    for (let i = 0; i < NF; i++) {
      const tb = 0.31 + i * 0.042, u = sq(tb, tb + 0.035);
      if (u <= 0) continue;
      const h0 = i * FH + FH / 2 - (1 - ease.back(u)) * 420;
      const x0 = BX - Math.sin(wob) * h0, y0 = G - Math.cos(wob) * h0;
      const ci = clamp(cc * 1.5 - (NF - 1 - i) * 0.1);
      const tx = BX + (i - 2) * 80 + (hash(i + 3) - 0.5) * 40, ty = G - 19 + sq(0.75, 0.81) * 20;
      const rr = (hash(i * 5 + 2) - 0.5) * 1.4;
      const x = lerp(x0, tx, ease.out(ci)), y = lerp(y0, ty, ease.in(ci));
      _floor(ctx, x, y, lerp(wob, rr, ci), lerp(1, 0.6, ci), i, clamp(u * 3) * fade, crack,
        i === NF - 1 ? ease.back(sq(0.515, 0.535)) : 0, t);
      const d = (t - tb - 0.035) / 0.03;
      if (d > 0 && d < 1) {
        ctx.save(); ctx.globalAlpha = 1 - d; ctx.strokeStyle = '#FFB000'; ctx.lineWidth = 5;
        const fy = G - i * FH;
        ctx.beginPath();
        for (let s = -1; s <= 1; s += 2) for (let k = 0; k < 3; k++) {
          const an = (s < 0 ? Math.PI : 0) + s * (0.6 - k * 0.6);
          const cx = BX + s * BW / 2;
          ctx.moveTo(cx + Math.cos(an) * (10 + 30 * d), fy - 10 + Math.sin(an) * (10 + 30 * d));
          ctx.lineTo(cx + Math.cos(an) * (22 + 44 * d), fy - 10 + Math.sin(an) * (22 + 44 * d));
        }
        ctx.stroke(); ctx.restore();
      }
    }
  }

  // collapse dust
  if (t > 0.695 && t < 0.77) {
    const u = sq(0.695, 0.77);
    ctx.save(); ctx.fillStyle = '#FFFFFF';
    for (let j = 0; j < 7; j++) {
      ctx.globalAlpha = (1 - u) * 0.85;
      _circ(ctx, BX + (j - 3) * 55 + (j - 3) * 30 * u, G - 10 - 20 * u, 15 + 45 * u * (0.7 + hash(j + 9) * 0.6));
    }
    ctx.restore();
  }

  // bureaucracy papers
  if (t > 0.6 && t < 0.735) {
    const pos = [[300, 440], [880, 400], [220, 620], [940, 630], [450, 350], [860, 530]];
    for (let i = 0; i < pos.length; i++) {
      const tp = 0.6 + i * 0.01;
      const sc = ease.back(sq(tp, tp + 0.025)) * (1 - ease.in(sq(0.705, 0.735)));
      if (sc <= 0.01) continue;
      _paper(ctx, pos[i][0], pos[i][1] - sq(0.705, 0.735) * 60, (hash(i * 4.1 + 3) - 0.5) * 0.7 + Math.sin(TAU * t * 8 + i) * 0.06, sc);
    }
  }

  if (M) _man(ctx, M.x, M, t);

  // storm cloud + lightning
  if (stormOn) {
    ctx.save(); ctx.globalAlpha = sAl;
    _puff(ctx, scx, scy + Math.sin(TAU * t * 6) * 4, 1.7, '#5E6A85', '#3E475C');
    if (t >= 0.635 && t < 0.65) {
      ctx.strokeStyle = '#FFD23F'; ctx.lineWidth = 9;
      const bx0 = scx + 10, by0 = 385, bx1 = BX + 40, by1 = G - NF * FH - 14;
      ctx.beginPath(); ctx.moveTo(bx0, by0);
      ctx.lineTo(lerp(bx0, bx1, 0.35) - 18, lerp(by0, by1, 0.4));
      ctx.lineTo(lerp(bx0, bx1, 0.6) + 14, lerp(by0, by1, 0.55));
      ctx.lineTo(bx1, by1); ctx.stroke();
      ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 3; ctx.stroke();
    }
    ctx.restore();
  }

  // anger scribble + steam
  if (M && M.mood === 'angry') {
    const ax = M.x, ay = G - 228;
    ctx.save(); ctx.strokeStyle = RED; ctx.lineWidth = 4;
    ctx.beginPath();
    for (let k = 0; k <= 36; k++) {
      const an = k * 0.85 + t * TAU * 6, r = 13 + 7 * Math.sin(k * 1.3 + t * TAU * 4);
      const px = ax + Math.cos(an) * r * 1.5 + (k - 18) * 0.8, py = ay + Math.sin(an) * r;
      k ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    for (let j = 0; j < 2; j++) {
      const u = (t * 10 + j * 0.5) % 1, side = j ? 1 : -1;
      ctx.globalAlpha = (1 - u) * 0.9;
      _circ(ctx, ax + side * (32 + 12 * u), G - 185 - 40 * u, 7 + 10 * u);
    }
    ctx.restore();
  }

  // little rain cloud over the sad man
  if (M && M.mood === 'sad') {
    const cx = M.x - 6, cy = G - 280, ap = sq(0.72, 0.735);
    ctx.save();
    ctx.strokeStyle = '#5B8DEF'; ctx.lineWidth = 3.5;
    for (let i = 0; i < 6; i++) {
      const ph = (hash(i + 20) + t * 9) % 1, rx = cx - 40 + i * 16, y = cy + 20 + ph * 50;
      ctx.globalAlpha = ap * Math.sin(Math.PI * ph);
      ctx.beginPath(); ctx.moveTo(rx, y); ctx.lineTo(rx - 2, y + 12); ctx.stroke();
    }
    ctx.globalAlpha = ap;
    _puff(ctx, cx, cy + Math.sin(TAU * t * 8) * 3, 0.85, '#7A859E', '#555F77');
    ctx.restore();
  }

  // celebration confetti
  if (t > 0.535 && t < 0.61) {
    const u = (t - 0.535) / 0.075, R = rand(77);
    const cols = ['#FF3B5C', '#3D7BFF', '#22C55E', '#FFB000', '#A855F7'];
    for (let i = 0; i < 24; i++) {
      const a = -Math.PI / 2 + (R() - 0.5) * 2.6, v = 280 + 380 * R(), spin = (R() - 0.5) * 20;
      const x = BX + Math.cos(a) * v * u, y = 460 + Math.sin(a) * v * u + 520 * u * u;
      ctx.save(); ctx.globalAlpha = 1 - u * u; ctx.translate(x, y); ctx.rotate(spin * u);
      ctx.fillStyle = cols[i % 5]; ctx.fillRect(-7, -4, 14, 8); ctx.restore();
    }
  }
}