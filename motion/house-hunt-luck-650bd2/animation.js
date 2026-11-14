// title: House Hunt Luck
const SECONDS = 16;

function draw(ctx, t, W, H, P) {
  t = ((t % 1) + 1) % 1; // t = 1 is exactly t = 0
  const G = 790, F = 834;
  const INK = '#2B2D42', SKIN = '#FFD7B5';
  const PI = Math.PI;
  const S = 1.2; // character scale
  const seg = (a, b) => clamp((t - a) / (b - a));

  const rr = (x, y, w, h, r) => {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };
  const fs = (fill, lw = 5) => {
    ctx.fillStyle = fill; ctx.fill();
    ctx.lineWidth = lw; ctx.strokeStyle = INK; ctx.lineJoin = 'round'; ctx.stroke();
  };
  const circ = (x, y, r) => { ctx.beginPath(); ctx.arc(x, y, Math.max(0.01, r), 0, TAU); };
  const L = (a, b, c, d) => { ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c, d); ctx.stroke(); };
  const limb = (x1, y1, cx, cy, x2, y2, col, w) => {
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.quadraticCurveTo(cx, cy, x2, y2);
    ctx.lineCap = 'round'; ctx.strokeStyle = INK; ctx.lineWidth = w + 9; ctx.stroke();
    ctx.strokeStyle = col; ctx.lineWidth = w; ctx.stroke();
  };

  // ---------- camera / timeline ----------
  const moves = [[0.0, 0.08, 0, 900], [0.2, 0.27, 900, 1800], [0.37, 0.44, 1800, 2700]];
  let cam = 0, walk = 0;
  for (const m of moves) {
    if (t >= m[0]) {
      const u = seg(m[0], m[1]);
      cam = lerp(m[2], m[3], ease.inOut(u));
      if (u > 0 && u < 1) walk = Math.min(1, Math.sin(PI * u) * 3);
    }
  }
  const b = (t - 0.44) / 0.2;   // scene B: grandpa
  const sc = (t - 0.64) / 0.31; // scene C: dream house
  const cryA = t > 0.088 && t < 0.198, cryB = t > 0.278 && t < 0.368;
  let mood = 'worry';
  if (cryA || cryB) mood = 'cry';
  if (b >= 0 && b < 1) mood = b < 0.27 ? 'hope' : b < 0.8 ? 'shock' : 'worry';
  if (sc >= 0) mood = sc < 0.16 ? 'shock' : 'happy';

  // ---------- sky ----------
  const sky = ctx.createLinearGradient(0, 0, 0, G);
  sky.addColorStop(0, '#FFF4E6'); sky.addColorStop(1, '#FFDDE8');
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);

  // sun
  ctx.save(); ctx.translate(860, 310); ctx.rotate(TAU * t * 2);
  ctx.strokeStyle = '#FFD23F'; ctx.lineWidth = 10; ctx.lineCap = 'round';
  for (let i = 0; i < 12; i++) {
    const a = i * TAU / 12, l = 18 + 8 * Math.sin(TAU * t * 8 + i);
    L(Math.cos(a) * 90, Math.sin(a) * 90, Math.cos(a) * (90 + l), Math.sin(a) * (90 + l));
  }
  ctx.restore();
  circ(860, 310, 68 + 3 * Math.sin(TAU * t * 4)); ctx.fillStyle = '#FFD23F'; ctx.fill();

  // clouds
  const cloud = (x, y, s, col) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    for (const c of [[-50, 0, 34], [0, -20, 48], [52, 0, 32]]) {
      ctx.moveTo(x + c[0] * s + c[2] * s, y + c[1] * s);
      ctx.arc(x + c[0] * s, y + c[1] * s, c[2] * s, 0, TAU);
    }
    ctx.fill();
    rr(x - 84 * s, y - 4 * s, 168 * s, 38 * s, 19 * s); ctx.fill();
  };
  for (let i = 0; i < 4; i++) {
    const k = (i % 2) + 1;
    const x = ((i * 0.27 + t * k) % 1) * (W + 500) - 250;
    const y = 225 + i * 52 + Math.sin(TAU * (t * 2 + i * 0.3)) * 8;
    cloud(x, y, 0.75 + 0.12 * i, '#FFFFFF');
  }

  // hills
  const hill = (base, amp, par, col, f) => {
    ctx.beginPath(); ctx.moveTo(0, G + 2);
    for (let x = 0; x <= W; x += 24) {
      const u = x + cam * par;
      ctx.lineTo(x, base + amp * Math.sin(u / f) + amp * 0.5 * Math.sin(u / (f * 0.47) + 1.3));
    }
    ctx.lineTo(W, G + 2); ctx.closePath(); ctx.fillStyle = col; ctx.fill();
  };
  hill(G - 150, 30, 0.15, '#E4F6D8', 210);
  hill(G - 80, 26, 0.35, '#C5EEB6', 150);

  // ground
  ctx.fillStyle = '#8EE07E'; ctx.fillRect(0, G, W, H - G);
  ctx.fillStyle = '#74D069'; ctx.fillRect(0, G, W, 8);
  ctx.fillStyle = '#FFE6B8'; ctx.fillRect(0, F - 22, W, 44);
  ctx.strokeStyle = '#F2CF95'; ctx.lineWidth = 4;
  for (let x = -(cam % 120); x < W; x += 120) L(x, F - 20, x - 10, F + 20);
  ctx.strokeStyle = '#62C25A'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  for (let i = 0; i < 13; i++) {
    const x = ((i * 97 - cam) % 1260 + 1260) % 1260 - 90, y = 895 + (i % 3) * 22;
    L(x, y, x - 8, y - 16); L(x, y, x + 2, y - 20); L(x, y, x + 10, y - 14);
  }

  // bushes
  const bush = (x) => {
    const cs = [[-42, -24, 30], [0, -40, 42], [44, -26, 30]];
    ctx.fillStyle = INK; for (const c of cs) { circ(x + c[0], G + c[1], c[2] + 5); ctx.fill(); }
    ctx.fillStyle = '#5ED16E'; for (const c of cs) { circ(x + c[0], G + c[1], c[2]); ctx.fill(); }
  };
  for (let i = 0; i < 11; i++) {
    const sx = 200 + i * 430 - cam;
    if (sx > -150 && sx < W + 150) bush(sx);
  }

  // houses
  const house = (x, w, h, body, roof, yo) => {
    ctx.save(); ctx.translate(x, G + (yo || 0));
    rr(w * 0.18, -h - h * 0.55, 40, h * 0.5, 4); fs(roof);
    rr(-w / 2, -h, w, h, 6); fs(body);
    ctx.beginPath(); ctx.moveTo(-w / 2 - 28, -h + 6); ctx.lineTo(0, -h - h * 0.62); ctx.lineTo(w / 2 + 28, -h + 6); ctx.closePath();
    fs(roof);
    circ(0, -h - h * 0.24, 19); fs('#BFEFFF', 4);
    ctx.beginPath(); ctx.moveTo(-33, 0); ctx.lineTo(-33, -88); ctx.arc(0, -88, 33, PI, 0); ctx.lineTo(33, 0); ctx.closePath();
    fs('#5B5F97');
    circ(18, -56, 5); ctx.fillStyle = '#FFD23F'; ctx.fill();
    for (const s of [-1, 1]) {
      const wx = s * w * 0.3, wy = -h * 0.62;
      rr(wx - 32, wy - 32, 64, 64, 6); fs('#BFEFFF', 5);
      ctx.lineWidth = 4; L(wx, wy - 32, wx, wy + 32); L(wx - 32, wy, wx + 32, wy);
    }
    ctx.restore();
  };
  const sign = (x, s, rot) => {
    ctx.save(); ctx.translate(x, G + 24); ctx.rotate(rot); ctx.scale(s, s);
    rr(-7, -150, 14, 150, 4); fs('#C98B5B', 4);
    rr(-88, -230, 176, 92, 16); fs('#FFFFFF');
    ctx.fillStyle = '#FF4D5A'; ctx.font = 'bold 60px Impact'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('$$$$', 0, -182);
    ctx.restore();
  };
  const homes = [
    [1720, '#4DD6C6', '#FF6B6B', 0.075, cryA],
    [2620, '#A98BFF', '#FFD23F', 0.265, cryB],
  ];
  for (const hm of homes) {
    const sx = hm[0] - cam;
    if (sx < -400 || sx > W + 400) continue;
    house(sx, 330, 215, hm[1], hm[2], 0);
  }
  for (const hm of homes) {
    const sx = hm[0] - 250 - cam;
    if (sx < -200 || sx > W + 200) continue;
    const p = seg(hm[3], hm[3] + 0.025);
    const s = 0.65 + 0.5 * ease.back(p);
    sign(sx, s, hm[4] ? Math.sin(TAU * t * 24) * 0.06 : 0);
  }

  // dream house (scene C)
  const dhx = 3590 - cam;
  if (sc > 0) {
    const r = clamp(sc / 0.18);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, G); ctx.clip();
    const br = 1 + 0.015 * Math.sin(TAU * t * 8);
    ctx.translate(dhx, G); ctx.scale(br, 1 / br); ctx.translate(-dhx, -G);
    house(dhx, 340, 230, '#FFD23F', '#FF6B6B', (1 - ease.out(r)) * 480);
    ctx.restore();
    if (r < 1) {
      ctx.fillStyle = '#F3E3D3';
      ctx.globalAlpha = 1 - r;
      for (let k = 0; k < 6; k++) {
        const s = k < 3 ? -1 : 1, j = k % 3;
        circ(dhx + s * (160 + j * 45 + r * 60), G - 10 - j * 12, 18 + 30 * r + j * 6); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
  }

  // ---------- person ----------
  function face(md) {
    ctx.strokeStyle = INK; ctx.fillStyle = INK; ctx.lineCap = 'round'; ctx.lineWidth = 4;
    for (const s of [-1, 1]) {
      const ex = s * 15, ey = 6;
      ctx.fillStyle = INK; ctx.strokeStyle = INK; ctx.lineWidth = 4;
      if (md === 'cry') { L(s * 8, ey, s * 22, ey - 6); L(s * 8, ey, s * 22, ey + 6); L(s * 6, -12, s * 24, -4); }
      else if (md === 'worry') { circ(ex, ey, 5); ctx.fill(); L(s * 7, -10, s * 23, -5); }
      else if (md === 'hope') { circ(ex, ey, 5); ctx.fill(); }
      else if (md === 'shock') {
        circ(ex, ey, 9); ctx.fillStyle = '#FFFFFF'; ctx.fill(); ctx.lineWidth = 3; ctx.stroke();
        circ(ex, ey + 1, 4); ctx.fillStyle = INK; ctx.fill();
        ctx.lineWidth = 4; L(s * 8, -14, s * 23, -18);
      }
      else if (md === 'happy') { ctx.beginPath(); ctx.arc(ex, ey + 4, 7, PI * 1.15, PI * 1.85); ctx.stroke(); }
      else if (md === 'dead') { L(ex - 6, ey - 6, ex + 6, ey + 6); L(ex - 6, ey + 6, ex + 6, ey - 6); }
    }
    ctx.fillStyle = INK; ctx.strokeStyle = INK; ctx.lineWidth = 4;
    if (md === 'worry') { ctx.beginPath(); ctx.arc(0, 36, 11, PI * 1.2, PI * 1.8); ctx.stroke(); }
    else if (md === 'hope') { ctx.beginPath(); ctx.arc(0, 18, 11, PI * 0.2, PI * 0.8); ctx.stroke(); }
    else if (md === 'cry') {
      ctx.beginPath(); ctx.ellipse(0, 27, 14, 10 + 2 * Math.sin(TAU * t * 20), 0, 0, TAU); ctx.fill();
      ctx.fillStyle = '#FF6B81'; ctx.beginPath(); ctx.ellipse(0, 32, 7, 3, 0, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#4FC3F7'; ctx.lineWidth = 6;
      for (const s of [-1, 1]) L(s * 15, 12, s * 17, 32);
      ctx.fillStyle = '#4FC3F7';
      for (const s of [-1, 1]) for (let k = 0; k < 5; k++) {
        const q = (t * 36 + k / 5 + (s > 0 ? 0.1 : 0)) % 1;
        ctx.globalAlpha = 1 - q * q;
        circ(s * (20 + q * 85), 4 - 45 * q + 170 * q * q, 7.5 * (1 - 0.35 * q)); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    else if (md === 'shock') { ctx.beginPath(); ctx.ellipse(0, 28, 8, 11, 0, 0, TAU); ctx.fill(); }
    else if (md === 'happy') {
      ctx.beginPath(); ctx.moveTo(16, 18); ctx.arc(0, 18, 16, 0, PI); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#FF6B81'; ctx.beginPath(); ctx.ellipse(0, 28, 7, 4, 0, 0, TAU); ctx.fill();
      ctx.globalAlpha = 0.5; ctx.fillStyle = '#FF8FA3';
      circ(-27, 18, 7); ctx.fill(); circ(27, 18, 7); ctx.fill(); ctx.globalAlpha = 1;
    }
    else if (md === 'dead') {
      L(-10, 28, 10, 28);
      circ(4, 33, 5); ctx.fillStyle = '#FF6B81'; ctx.fill();
    }
  }

  function person(x, feet, o) {
    const ph = o.phase || 0, wk = o.walk || 0, md = o.mood, st = o.style;
    const HY = -198;
    ctx.save();
    ctx.translate(x, feet - (o.lift || 0));
    ctx.rotate(o.rot || 0);
    ctx.scale(S, S);
    const sw = Math.sin(ph) * 20 * wk;
    const lf = Math.max(0, Math.cos(ph)) * 12 * wk, rf = Math.max(0, -Math.cos(ph)) * 12 * wk;
    limb(-14, -64, -14 + sw * 0.4, -32, -14 + sw, -6 - lf, o.pants, 12);
    limb(14, -64, 14 - sw * 0.4, -32, 14 - sw, -6 - rf, o.pants, 12);
    ctx.fillStyle = INK;
    ctx.beginPath(); ctx.ellipse(-18 + sw, -5 - lf, 15, 8, 0, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.ellipse(18 - sw, -5 - rf, 15, 8, 0, 0, TAU); ctx.fill();
    if (o.cane && md !== 'dead') {
      ctx.strokeStyle = '#A0643C'; ctx.lineWidth = 8; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-58, -2); ctx.lineTo(-54, -100); ctx.arc(-42, -100, 12, PI, 0); ctx.stroke();
    }
    if (st === 'girl') { rr(-50, HY - 36, 100, 118, 46); fs(o.hair); }
    if (st === 'girl') {
      ctx.beginPath(); ctx.moveTo(-26, -152); ctx.lineTo(26, -152); ctx.lineTo(50, -52); ctx.lineTo(-50, -52); ctx.closePath();
      fs(o.shirt);
    } else { rr(-36, -154, 72, 100, 26); fs(o.shirt); }

    // head
    ctx.save(); ctx.translate(0, HY); ctx.rotate(o.headRot || 0);
    if (st === 'girl') { circ(0, -46, 18); fs(o.hair); }
    circ(0, 0, 40); fs(SKIN);
    if (st !== 'old') {
      ctx.beginPath(); ctx.arc(0, 0, 43, PI, TAU); ctx.quadraticCurveTo(0, -34, -43, 0); ctx.closePath();
      fs(o.hair);
    } else {
      circ(-37, -4, 13); fs(o.hair, 4); circ(37, -4, 13); fs(o.hair, 4);
    }
    face(md);
    if (st === 'old') {
      ctx.strokeStyle = INK; ctx.lineWidth = 3;
      circ(-15, 6, 12); ctx.stroke(); circ(15, 6, 12); ctx.stroke(); L(-3, 6, 3, 6);
      ctx.beginPath(); ctx.ellipse(0, 19, 18, 6, 0, 0, TAU); fs(o.hair, 3);
    }
    ctx.restore();

    // arms
    for (const s of [-1, 1]) {
      const sx = s * 30, sy = -136;
      let hx = s * (44 + sw * 0.7), hy = -80, cx, cy;
      if (md === 'cry') { hx = s * 20 + Math.sin(TAU * t * 40) * 3; hy = HY + 4; cx = s * 58; cy = -120; }
      else if (md === 'shock') { hx = s * 46; hy = HY + 14; cx = s * 64; cy = -120; }
      else if (md === 'happy') { hx = s * 74; hy = -262 + Math.sin(TAU * t * 20 + s) * 8; cx = s * 70; cy = -170; }
      else if (md === 'dead') { hx = s * 66; hy = -250; }
      if (o.wave && s === 1 && md !== 'dead') { hx = 70 + Math.sin(TAU * t * 24) * 14; hy = -240; cx = 62; cy = -160; }
      if (o.cane && s === -1 && md !== 'dead') { hx = -48; hy = -98; cx = undefined; }
      if (cx === undefined) { cx = (sx + hx) / 2 + s * 10; cy = (sy + hy) / 2; }
      limb(sx, sy, cx, cy, hx, hy, o.shirt, 12);
      circ(hx, hy, 10); fs(SKIN, 4);
    }
    ctx.restore();
  }

  // ---------- grave scene ----------
  const gx = 3340 - cam;
  if (gx > -200 && gx < W + 200) {
    const open = clamp((b - 0.28) / 0.08) - clamp((b - 0.54) / 0.06);
    if (open > 0.01) {
      ctx.beginPath(); ctx.ellipse(gx, F + 4, 92 * open, 22 * open, 0, 0, TAU); fs('#3B2A20', 4);
    }
    if (b < 0.56) {
      const dead = b >= 0.27;
      const wob = dead && b < 0.42 ? Math.sin(TAU * t * 30) * 0.12 : 0;
      const drop = ease.in(clamp((b - 0.4) / 0.14)) * 400;
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, F + 4); ctx.clip();
      person(gx, F + drop, {
        style: 'old', shirt: '#A98BFF', pants: '#5A5F8A', hair: '#ECECF4',
        mood: dead ? 'dead' : 'happy', rot: wob, cane: true, wave: true,
      });
      ctx.restore();
    }
    const m = clamp((b - 0.52) / 0.08);
    const ts = ease.back(clamp((b - 0.58) / 0.1));
    if (ts > 0.01) {
      ctx.save(); ctx.translate(gx, F + 4); ctx.scale(ts * 1.1, ts * 1.1);
      ctx.beginPath(); ctx.moveTo(-44, 0); ctx.lineTo(-44, -96); ctx.arc(0, -96, 44, PI, TAU); ctx.lineTo(44, 0); ctx.closePath();
      fs('#D5D9E8');
      ctx.fillStyle = INK; ctx.font = 'bold 32px Impact'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('RIP', 0, -96);
      ctx.restore();
    }
    if (m > 0.01) {
      ctx.beginPath(); ctx.ellipse(gx, F + 8, 92 * m, 30 * m, 0, PI, TAU); ctx.closePath(); fs('#C68B59');
      for (const s of [-1, 1]) {
        const fx = gx + s * 60 * m, fy = F - 6;
        circ(fx, fy, 9 * m); fs(s < 0 ? '#FF7EB6' : '#4D96FF', 3);
        circ(fx, fy, 3.5 * m); ctx.fillStyle = '#FFD23F'; ctx.fill();
      }
    }
  }

  // sparkles around dream house
  const star = (x, y, s, col) => {
    ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
    ctx.beginPath(); ctx.moveTo(0, -20);
    ctx.quadraticCurveTo(0, 0, 20, 0); ctx.quadraticCurveTo(0, 0, 0, 20);
    ctx.quadraticCurveTo(0, 0, -20, 0); ctx.quadraticCurveTo(0, 0, 0, -20);
    ctx.fillStyle = col; ctx.fill(); ctx.restore();
  };
  if (sc > 0.14) {
    const sa = clamp((sc - 0.14) / 0.06);
    const spots = [[-200, -320], [190, -350], [-215, -130], [205, -160], [0, -430], [125, -470]];
    spots.forEach((p, i) => {
      const s = wave(t, 8, i / 6) * 1.3 * sa;
      if (s > 0.02) star(dhx + p[0], G + p[1], s, i % 2 ? '#FF9F1C' : '#FF6B6B');
    });
  }

  // ---------- couple ----------
  const ph = cam / 45;
  const sob = mood === 'cry' ? Math.abs(Math.sin(TAU * t * 48)) * 4 : 0;
  const jump = (k) => mood === 'happy' ? Math.abs(Math.sin(TAU * t * 20 + k)) * 40 : 0;
  person(235, F, { phase: ph, walk, mood, style: 'guy', shirt: '#4D96FF', pants: '#3A3F6B', hair: '#2B2D42', lift: jump(0) + sob });
  person(380, F, { phase: ph + 1.4, walk, mood, style: 'girl', shirt: '#FF7EB6', pants: '#3A3F6B', hair: '#8A4B2A', lift: jump(1.1) + sob });

  // sad rain cloud
  const ca = clamp((t - 0.085) / 0.012) * clamp((0.2 - t) / 0.012) + clamp((t - 0.275) / 0.012) * clamp((0.37 - t) / 0.012);
  if (ca > 0.01) {
    ctx.globalAlpha = ca;
    const cy = 420 + Math.sin(TAU * t * 12) * 6;
    ctx.strokeStyle = '#7FB8F0'; ctx.lineWidth = 5; ctx.lineCap = 'round';
    for (let k = 0; k < 7; k++) {
      const q = (t * 40 + k / 7) % 1;
      const x = 252 + k * 18, y = cy + 20 + q * 80;
      ctx.globalAlpha = ca * (1 - q);
      L(x, y, x - 4, y + 14);
    }
    ctx.globalAlpha = ca;
    cloud(307, cy, 0.85, '#9AA3C7');
    ctx.globalAlpha = 1;
  }

  // exclamation marks
  if (mood === 'shock') {
    const s = 1.1 + 0.1 * Math.sin(TAU * t * 16);
    for (const [x, y] of [[290, 525], [326, 513]]) {
      ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
      rr(-7, -50, 14, 36, 7); fs('#FF6B6B', 4); circ(0, -2, 8); fs('#FF6B6B', 4);
      ctx.restore();
    }
  }

  // ghost
  const gg = clamp((b - 0.6) / 0.4);
  if (gg > 0 && gg < 1) {
    ctx.save(); ctx.globalAlpha = Math.sin(PI * gg);
    ctx.translate(gx + Math.sin(gg * TAU * 1.5) * 25, F - 100 - gg * 320);
    ctx.scale(1.15, 1.15);
    ctx.beginPath(); ctx.moveTo(-34, 30); ctx.lineTo(-34, -10); ctx.arc(0, -10, 34, PI, TAU); ctx.lineTo(34, 30);
    for (let k = 0; k < 4; k++) ctx.quadraticCurveTo(34 - (k + 0.5) * 17, 30 + (k % 2 ? -12 : 12), 34 - (k + 1) * 17, 30);
    ctx.closePath(); fs('#FFFFFF', 4);
    ctx.fillStyle = INK; circ(-11, -12, 4); ctx.fill(); circ(11, -12, 4); ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 2, 14, 5, 0, 0, TAU); ctx.fillStyle = '#D5D9E8'; ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, -58, 24, 7, 0, 0, TAU); ctx.strokeStyle = '#FFC21A'; ctx.lineWidth = 5; ctx.stroke();
    ctx.restore();
  }

  // hearts
  if (mood === 'happy') {
    ctx.fillStyle = '#FF5C8A';
    for (let i = 0; i < 5; i++) {
      const q = (t * 8 + i / 5) % 1;
      const x = 307 + (hash(i + 3) - 0.5) * 240 + Math.sin(TAU * (q + i * 0.2)) * 18;
      const y = 490 - q * 180, s = 0.8 + 0.35 * hash(i + 9);
      ctx.globalAlpha = Math.sin(PI * q);
      ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
      ctx.beginPath(); ctx.moveTo(0, 10);
      ctx.bezierCurveTo(-26, -8, -12, -26, 0, -12);
      ctx.bezierCurveTo(12, -26, 26, -8, 0, 10);
      ctx.fill(); ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  // money rain
  const ma = clamp((sc - 0.15) / 0.08);
  if (ma > 0) {
    const r = rand(7);
    for (let i = 0; i < 28; i++) {
      const x0 = r() * W, off = r(), k = r() < 0.5 ? 6 : 8;
      const q = (t * k + off) % 1;
      const x = x0 + Math.sin(TAU * (q * 2 + off)) * 30;
      const y = 200 + q * (H - 150);
      ctx.save();
      ctx.globalAlpha = ma * clamp(q / 0.1);
      ctx.translate(x, y); ctx.rotate(Math.sin(TAU * (q * 1.5 + off)) * 0.6);
      ctx.scale(0.3 + 0.7 * Math.abs(Math.cos(TAU * (q * 2 + off))), 1);
      rr(-36, -20, 72, 40, 6); fs('#3DDC84', 3);
      circ(0, 0, 11); ctx.fillStyle = '#B8F5CF'; ctx.fill();
      ctx.fillStyle = '#1E7A47'; ctx.font = 'bold 18px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('$', 0, 1);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  // ---------- iris transition (seam): fully closed at t = 0 and t -> 1 ----------
  let ir = 1;
  if (t < 0.05) ir = clamp(ease.out(clamp(t / 0.05)));
  else if (t > 0.95) ir = clamp(1 - ease.in(clamp((t - 0.95) / 0.05)));
  if (ir < 1) {
    const R = ir * 1400, cx = 307, cy = 600;
    ctx.beginPath(); ctx.rect(0, 0, W, H);
    if (R > 0.5) { ctx.moveTo(cx + R, cy); ctx.arc(cx, cy, R, 0, TAU); }
    ctx.fillStyle = '#FFF1E0'; ctx.fill('evenodd');
    if (R > 0.5) { circ(cx, cy, R); ctx.strokeStyle = '#FF6B6B'; ctx.lineWidth = 14; ctx.stroke(); }
    const k = 1 - ir;
    if (k > 0.02) {
      ctx.save(); ctx.translate(cx, cy); ctx.scale(k * 1.4, k * 1.4);
      rr(-40, -40, 80, 70, 8); fs('#FFD23F');
      ctx.beginPath(); ctx.moveTo(-56, -36); ctx.lineTo(0, -82); ctx.lineTo(56, -36); ctx.closePath(); fs('#FF6B6B');
      ctx.beginPath(); ctx.moveTo(-12, 30); ctx.lineTo(-12, 0); ctx.arc(0, 0, 12, PI, TAU); ctx.lineTo(12, 30); ctx.closePath(); fs('#5B5F97', 4);
      ctx.restore();
    }
  }
}