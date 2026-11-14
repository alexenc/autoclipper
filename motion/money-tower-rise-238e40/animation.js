// title: Money Tower Rise
const SECONDS = 8;

function draw(ctx, t, W, H, P) {
  const pal = P.palette;
  const K = 4, FH = 130, SL = 14, BASE = 660;
  const BX0 = 240, BX1 = 800, BW = BX1 - BX0, BCX = (BX0 + BX1) / 2;
  const ROOF = BASE - FH;
  const MX = 850; // crane mast left x
  const JY = 300; // jib top y
  const segT = t * K;
  const i = Math.floor(segT);
  const u = segT - i;
  const scrollE = ease.inOut(clamp((u - 0.84) / 0.16));
  const c = i + scrollE;

  // ---------- background ----------
  const ga = 0.10 + 0.04 * wave(t, 4);
  const g = ctx.createRadialGradient(BCX, 520, 30, BCX, 520, 660);
  g.addColorStop(0, `rgba(46,204,113,${ga})`);
  g.addColorStop(1, 'rgba(46,204,113,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  const G = 54, sh = (c * 27) % G;
  for (let y = -G + sh; y < H + G; y += G) {
    const a = 0.08 * clamp((y - 180) / 160);
    if (a <= 0) continue;
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    for (let x = 27; x < W; x += G) ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
  }

  // ---------- crane ----------
  const craneCol = pal.accent;
  const JB = JY + 16;
  ctx.save();
  ctx.strokeStyle = craneCol;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 3;
  ctx.save();
  ctx.beginPath();
  ctx.rect(MX - 20, JB, 80, H);
  ctx.clip();
  const per = FH / 2;
  const mo = (c * FH) % per;
  ctx.beginPath();
  ctx.moveTo(MX, JB); ctx.lineTo(MX, H);
  ctx.moveTo(MX + 32, JB); ctx.lineTo(MX + 32, H);
  for (let y0 = JB + mo - per; y0 < H; y0 += per) {
    ctx.moveTo(MX, y0); ctx.lineTo(MX + 32, y0);
    ctx.lineTo(MX, y0 + per / 2); ctx.lineTo(MX + 32, y0 + per);
  }
  ctx.stroke();
  ctx.restore();
  ctx.beginPath();
  ctx.moveTo(250, JY); ctx.lineTo(1010, JY);
  ctx.moveTo(250, JB); ctx.lineTo(1010, JB);
  for (let x = 250; x < 1010; x += 24) {
    ctx.moveTo(x, JB); ctx.lineTo(x + 12, JY); ctx.lineTo(x + 24, JB);
  }
  const AX = MX + 16, AY = JY - 58;
  ctx.moveTo(MX, JY); ctx.lineTo(AX, AY); ctx.lineTo(MX + 32, JY);
  ctx.moveTo(AX, AY); ctx.lineTo(280, JY);
  ctx.moveTo(AX, AY); ctx.lineTo(1005, JY);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#3b4252';
  ctx.fillRect(966, JB + 2, 40, 30);
  ctx.fillStyle = craneCol;
  ctx.fillRect(MX + 2, JB + 2, 34, 24);
  ctx.fillStyle = 'rgba(20,24,30,0.8)';
  ctx.fillRect(MX + 18, JB + 6, 14, 12);
  ctx.restore();

  // ---------- floors ----------
  const step = (BW - 16) / 4;
  function floor(n, yb, p) {
    const yt = yb - FH;
    const nm = ((n % K) + K) % K;
    const fp = clamp((p - 0.3) / 0.12);
    if (fp > 0) {
      const fh = (FH - SL) * ease.out(fp);
      ctx.fillStyle = '#272c37';
      ctx.fillRect(BX0, yb - fh, BW, fh);
    }
    const wh = FH - SL - 36, wcy = yt + SL + 18 + wh / 2;
    const ww = step - 48;
    for (let w = 0; w < 4; w++) {
      const wp = clamp((p - 0.38 - w * 0.03) / 0.08);
      if (wp <= 0) continue;
      const s = ease.back(wp);
      const cx = BX0 + 8 + step / 2 + step * w;
      const h = hash(nm * 13 + w * 3 + 1);
      ctx.save();
      ctx.translate(cx, wcy);
      ctx.scale(s, s);
      if (h > 0.3) {
        ctx.globalAlpha = 0.55 + 0.25 * wave(t, 2, h);
        ctx.fillStyle = pal.accent;
      } else {
        ctx.fillStyle = '#363d4b';
      }
      ctx.fillRect(-ww / 2, -wh / 2, ww, wh);
      ctx.globalAlpha = 1;
      if (wp < 1) {
        ctx.globalAlpha = (1 - wp) * 0.8;
        ctx.fillStyle = pal.fg;
        ctx.fillRect(-ww / 2, -wh / 2, ww, wh);
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(-1.5, -wh / 2, 3, wh);
      ctx.restore();
    }
    ctx.fillStyle = '#3b4252';
    for (let k = 0; k < 5; k++) {
      const cp = clamp((p - k * 0.025) / 0.14);
      if (cp <= 0) continue;
      const h = (FH - SL) * ease.out(cp);
      ctx.fillRect(BX0 + k * step, yb - h, 16, h);
    }
    if (p >= 0.3) {
      ctx.fillStyle = '#4a5163';
      ctx.fillRect(BX0 - 10, yt, BW + 20, SL);
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.fillRect(BX0 - 10, yt, BW + 20, 2);
    }
  }
  for (let n = i; n >= i - 7; n--) {
    const yb = BASE + (c - n) * FH;
    if (yb - FH > H) break;
    floor(n, yb, n === i ? u : 1);
  }

  // ---------- crane hook & beam ----------
  const HUP = ROOF - 130, HDN = ROOF - 40, REST = 780;
  let tx, hy, beamA = 0;
  if (u < 0.15) { tx = lerp(REST, BCX, ease.inOut(u / 0.15)); hy = HUP; beamA = 1; }
  else if (u < 0.3) { tx = BCX; hy = lerp(HUP, HDN, ease.inOut((u - 0.15) / 0.15)); beamA = 1; }
  else if (u < 0.45) { tx = BCX; hy = lerp(HDN, HUP, ease.inOut((u - 0.3) / 0.15)); }
  else { tx = lerp(BCX, REST, ease.inOut(clamp((u - 0.45) / 0.2))); hy = HUP; beamA = ease.out(clamp((u - 0.68) / 0.14)); }
  const half = BW / 2 + 10;
  ctx.strokeStyle = 'rgba(220,225,235,0.7)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(tx, JB); ctx.lineTo(tx, hy);
  if (beamA > 0) {
    ctx.moveTo(tx, hy); ctx.lineTo(tx - half + 20, hy + 40);
    ctx.moveTo(tx, hy); ctx.lineTo(tx + half - 20, hy + 40);
  }
  ctx.stroke();
  ctx.fillStyle = craneCol;
  ctx.fillRect(tx - 12, JB - 2, 24, 8);
  ctx.fillStyle = '#cfd4de';
  ctx.fillRect(tx - 7, hy - 8, 14, 12);
  if (beamA > 0) {
    ctx.globalAlpha = beamA;
    ctx.fillStyle = '#4a5163';
    ctx.fillRect(tx - half, hy + 40, half * 2, SL);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(tx - half, hy + 40, half * 2, 2);
    ctx.globalAlpha = 1;
  }

  // ---------- bill ----------
  function bill(x, y, rot, sy, sc, a) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(sc, sc * sy);
    ctx.globalAlpha = a;
    ctx.fillStyle = sy > 0 ? '#2ECC71' : '#21A35A';
    ctx.fillRect(-24, -13, 48, 26);
    ctx.strokeStyle = '#17763F';
    ctx.lineWidth = 2;
    ctx.strokeRect(-19, -8, 38, 16);
    ctx.fillStyle = '#E9FFF1';
    ctx.beginPath();
    ctx.arc(0, 0, 7, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#17763F';
    ctx.font = 'bold 12px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('$', 0, 1);
    ctx.restore();
  }

  // ---------- worker ----------
  const WS = 1.15;
  const roofY = ROOF + scrollE * FH;
  const TH0 = 0.35;
  if (u > 0.47 && u < 0.97) {
    ctx.fillStyle = '#12151b';
    ctx.fillRect(BCX - 32, roofY + 2, 64, 7);
  }
  if (u > 0.5 && u < 0.94) {
    let off = (1 - ease.back(clamp((u - 0.5) / 0.08))) * 140;
    off += ease.in(clamp((u - 0.87) / 0.07)) * 140;
    let thL = TH0, thR = TH0, holdL = false, holdR = false, bob = 0;
    if (u < 0.58) {
      const ch = Math.sin(Math.PI * clamp((u - 0.5) / 0.08)) * 2.1;
      thL += ch; thR += ch;
    } else {
      const q = (u - 0.58) / 0.045;
      const j = Math.floor(q);
      if (j < 6) {
        const f = q - j;
        const a = Math.sin(Math.PI * f) * 2.25;
        bob = Math.sin(Math.PI * f) * 4;
        if (j % 2 === 0) { thR += a; holdR = f < 0.5; }
        else { thL += a; holdL = f < 0.5; }
      }
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, roofY + 2);
    ctx.clip();
    ctx.translate(BCX, roofY + off - bob);
    ctx.scale(WS, WS);
    ctx.fillStyle = '#2D4F86';
    ctx.fillRect(-15, -38, 12, 40);
    ctx.fillRect(3, -38, 12, 40);
    ctx.fillStyle = '#FF7A1A';
    ctx.fillRect(-20, -80, 40, 46);
    ctx.fillStyle = '#F4F4F4';
    ctx.fillRect(-20, -56, 40, 5);
    ctx.fillRect(-10, -80, 4, 46);
    ctx.fillRect(6, -80, 4, 46);
    const arm = (side, th, hold) => {
      const sx = side * 19, sy = -74;
      const ex = sx + side * Math.sin(th) * 30, ey = sy + Math.cos(th) * 30;
      ctx.strokeStyle = '#FF7A1A';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      if (hold) {
        ctx.save();
        ctx.translate(ex + side * 4, ey - 6);
        ctx.rotate(side * 0.5);
        ctx.fillStyle = '#2ECC71';
        ctx.fillRect(-12, -7, 24, 14);
        ctx.strokeStyle = '#17763F';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(-9, -4, 18, 8);
        ctx.restore();
      }
      ctx.fillStyle = '#F2C29B';
      ctx.beginPath();
      ctx.arc(ex, ey, 6, 0, TAU);
      ctx.fill();
    };
    arm(-1, thL, holdL);
    arm(1, thR, holdR);
    ctx.fillStyle = '#F2C29B';
    ctx.beginPath();
    ctx.arc(0, -96, 14, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#1a1d24';
    ctx.beginPath();
    ctx.arc(-5, -96, 2, 0, TAU);
    ctx.arc(5, -96, 2, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#1a1d24';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, -91, 5, 0.2, Math.PI - 0.2);
    ctx.stroke();
    ctx.fillStyle = pal.accent;
    ctx.beginPath();
    ctx.arc(0, -103, 16, Math.PI, 0);
    ctx.fill();
    ctx.fillRect(-22, -104, 44, 5);
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    ctx.fillRect(-2, -119, 4, 15);
    ctx.restore();
  }

  // ---------- money ----------
  const LIFE = 3.4;
  for (let s = 0; s < K; s++) {
    for (let j = 0; j < 6; j++) {
      const Ts = (s + 0.6025 + 0.045 * j) / K;
      const age = ((((t - Ts) % 1) + 1) % 1) * SECONDS;
      if (age > LIFE) continue;
      const cd = t >= Ts ? c - s : c + K - s;
      const dir = j % 2 === 0 ? 1 : -1;
      const x0 = BCX + dir * 40, y0 = ROOF - 113;
      for (let b = 0; b < 4; b++) {
        const r = rand(s * 100 + j * 10 + b + 7);
        const vx = dir * (90 + r() * 320);
        const vy0 = 350 + r() * 300;
        const vT = 230 + r() * 80;
        const swA = 20 + r() * 30, swF = 3 + r() * 3, ph = r() * TAU;
        const spin = (r() - 0.5) * 2, flF = 4 + r() * 5;
        const k = 2.2;
        const e = 1 - Math.exp(-k * age);
        const sw = Math.sin(swF * age + ph);
        const x = x0 + (vx * e) / k + swA * sw * e;
        const y = y0 + vT * age - ((vT + vy0) * e) / k + cd * FH;
        if (y > H + 40) continue;
        const rot = spin * age + 0.5 * sw;
        const sy = Math.cos(flF * age + ph);
        const sc = 0.4 + 0.6 * ease.out(clamp(age / 0.12));
        const a = clamp((LIFE - age) / 0.5);
        bill(x, y, rot, sy, sc, a);
      }
    }
  }
  ctx.globalAlpha = 1;
}