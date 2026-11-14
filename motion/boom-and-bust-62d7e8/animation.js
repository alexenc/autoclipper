// title: Boom And Bust
const SECONDS = 8;

function draw(ctx, t, W, H, P) {
  const LON0 = -140, PX = 3.6, Y0 = 420, LAT0 = 78, LAT1 = -56;
  const SC = 1.5;
  const proj = (lo, la) => [(lo - LON0) * PX, Y0 + (LAT0 - la) * PX];
  const loc = (off) => (((t - off) % 1) + 1) % 1;
  const PI = Math.PI;

  // ---------- simplified world (lon, lat) ----------
  const RAW = [
    [[-140,60],[-140,70],[-125,70],[-110,73],[-95,72],[-85,70],[-80,63],[-90,58],[-82,52],[-78,58],[-70,60],[-62,58],[-56,52],[-60,46],[-66,44],[-70,42],[-74,40],[-76,37],[-81,31],[-80,26],[-82,26],[-84,30],[-90,30],[-95,29],[-97,26],[-97,21],[-91,19],[-87,21],[-88,16],[-84,15],[-83,10],[-79,9],[-77,8],[-80,7],[-86,11],[-92,15],[-98,16],[-105,20],[-106,23],[-110,27],[-114,31],[-117,32],[-121,35],[-124,40],[-124,46],[-125,50],[-133,56],[-138,59]],
    [[-52,60],[-43,60],[-22,70],[-18,77],[-30,83],[-60,82],[-72,78],[-58,72],[-54,66]],
    [[-24,64],[-14,64],[-14,66],[-22,66]],
    [[-77,8],[-72,12],[-63,11],[-55,6],[-50,0],[-44,-2],[-35,-6],[-37,-12],[-40,-20],[-48,-26],[-53,-33],[-58,-38],[-62,-40],[-65,-45],[-68,-52],[-70,-55],[-74,-52],[-75,-45],[-73,-37],[-71,-28],[-70,-18],[-76,-14],[-81,-6],[-80,-1],[-78,3]],
    [[-9,37],[-9,43],[-2,44],[-4,48],[2,51],[8,54],[8,57],[5,59],[6,62],[14,67],[20,70],[28,71],[40,67],[45,68],[60,69],[70,73],[80,73],[100,77],[115,73],[130,71],[150,71],[160,69],[160,60],[155,58],[142,59],[136,54],[140,48],[135,43],[128,40],[126,36],[121,31],[120,25],[115,22],[109,21],[106,17],[109,12],[105,9],[100,13],[100,8],[103,2],[98,8],[97,16],[92,22],[88,22],[80,15],[77,8],[73,18],[70,22],[66,25],[60,25],[57,26],[56,24],[59,22],[55,17],[45,13],[43,13],[39,20],[35,28],[34,31],[36,36],[30,36],[27,37],[26,40],[23,38],[22,37],[20,40],[19,42],[14,45],[13,44],[16,41],[18,40],[16,38],[12,42],[10,44],[6,43],[3,43],[0,39],[-2,37],[-5,36]],
    [[-17,21],[-16,28],[-10,30],[-6,36],[10,37],[11,33],[20,31],[30,31],[32,31],[34,28],[39,20],[43,12],[51,12],[48,5],[41,-2],[40,-10],[40,-15],[35,-22],[33,-27],[27,-34],[20,-35],[18,-31],[14,-22],[12,-15],[13,-6],[9,0],[9,4],[4,6],[-5,5],[-8,4],[-13,8],[-17,14]],
    [[-6,50],[1,51],[2,53],[-2,56],[-3,58],[-6,58],[-5,55],[-3,54]],
    [[114,-22],[118,-20],[122,-17],[126,-14],[131,-12],[137,-12],[136,-15],[140,-17],[142,-11],[145,-15],[146,-19],[150,-23],[153,-28],[150,-37],[146,-39],[140,-38],[138,-34],[131,-31],[124,-33],[115,-34],[114,-28]],
    [[130,31],[134,34],[140,35],[141,38],[142,41],[140,41],[139,38],[136,36],[131,34]],
    [[109,1],[117,7],[119,1],[116,-4],[110,-3]],
    [[95,5],[98,4],[106,-6],[102,-4]],
    [[132,-1],[141,-3],[150,-10],[141,-9],[137,-5]],
    [[44,-25],[47,-25],[50,-15],[49,-12],[44,-17]],
  ];
  const polys = RAW.map((pts) => {
    const b = [1e9, 1e9, -1e9, -1e9];
    for (const p of pts) {
      b[0] = Math.min(b[0], p[0]); b[1] = Math.min(b[1], p[1]);
      b[2] = Math.max(b[2], p[0]); b[3] = Math.max(b[3], p[1]);
    }
    return { pts, b };
  });
  const inPoly = (x, y, pts) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };

  // ---------- cities ----------
  const C = [
    { lo: -97, la: 39, off: 0, col: '#2F7BFF', seed: 1, main: { w: 44, n: 9, fh: 14, roof: 'ant' }, side: { dx: -36, w: 26, n: 5, fh: 14, col: '#6FA8FF' } },
    { lo: 10, la: 50, off: 0.25, col: '#9D4DFF', seed: 2, main: { w: 48, n: 7, fh: 14, roof: 'tri' }, side: { dx: 38, w: 28, n: 4, fh: 14, col: '#C79BFF' } },
    { lo: -64, la: -34, off: 0.5, col: '#11B8F5', seed: 3, main: { w: 42, n: 7, fh: 14, roof: 'flat' }, side: { dx: -32, w: 26, n: 4, fh: 14, col: '#8FE3FF' } },
    { lo: 55, la: 25, off: 0.75, col: '#FFB000', seed: 4, dubai: true },
  ];
  for (const c of C) { const p = proj(c.lo, c.la); c.x = p[0]; c.y = p[1]; c.L = loc(c.off); }
  const DUB = C[3];

  // ---------- screen shake on explosion ----------
  const ex = DUB.L - 0.36;
  let shx = 0, shy = 0;
  if (ex > 0 && ex < 0.12) {
    const a = 8 * (1 - ex / 0.12);
    shx = a * Math.sin(ex * TAU * 50);
    shy = a * Math.cos(ex * TAU * 41);
  }
  ctx.save();
  ctx.translate(shx, shy);

  // ---------- dot map ----------
  const S = 15, dots = [];
  for (let gy = Y0 + 6; gy <= Y0 + (LAT0 - LAT1) * PX; gy += S) {
    const la = LAT0 - (gy - Y0) / PX;
    for (let gx = S / 2; gx < W; gx += S) {
      const lo = gx / PX + LON0;
      for (const p of polys) {
        if (lo < p.b[0] || lo > p.b[2] || la < p.b[1] || la > p.b[3]) continue;
        if (inPoly(lo, la, p.pts)) { dots.push(gx, gy); break; }
      }
    }
  }
  const hi = [];
  ctx.fillStyle = '#26345E';
  ctx.beginPath();
  for (let i = 0; i < dots.length; i += 2) {
    const x = dots[i], y = dots[i + 1];
    const w = 0.5 + 0.5 * Math.sin(TAU * 2 * t - (x * 0.8 + y) * 0.011);
    const r = 2.4 + 1.8 * w;
    if (w > 0.8) { hi.push(x, y, r); continue; }
    ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
  ctx.fillStyle = '#4262B8';
  ctx.beginPath();
  for (let i = 0; i < hi.length; i += 3) { ctx.moveTo(hi[i] + hi[i + 2], hi[i + 1]); ctx.arc(hi[i], hi[i + 1], hi[i + 2], 0, TAU); }
  ctx.fill();

  // ---------- city glows ----------
  for (const c of C) {
    const L = c.L;
    const pres = clamp(L / 0.08) * (1 - clamp((L - 0.86) / 0.12));
    if (pres <= 0) continue;
    const col = c.dubai && L > 0.36 ? '#FF3B3B' : c.col;
    const g = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, 150);
    g.addColorStop(0, col + '70');
    g.addColorStop(1, col + '00');
    ctx.globalAlpha = pres;
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(c.x, c.y, 150, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // ---------- flight arcs ----------
  const pairs = [[0, 1], [1, 3], [0, 2], [2, 1]];
  ctx.lineWidth = 3; ctx.lineCap = 'round';
  ctx.setLineDash([1, 13]);
  ctx.lineDashOffset = -t * 14 * 6;
  ctx.strokeStyle = 'rgba(255,255,255,0.25)';
  const arcs = pairs.map(([a, b]) => {
    const A = C[a], B = C[b];
    const d = Math.hypot(B.x - A.x, B.y - A.y);
    return [A.x, A.y - 4, (A.x + B.x) / 2, Math.min(A.y, B.y) - d * 0.3, B.x, B.y - 4];
  });
  for (const q of arcs) {
    ctx.beginPath(); ctx.moveTo(q[0], q[1]); ctx.quadraticCurveTo(q[2], q[3], q[4], q[5]); ctx.stroke();
  }
  ctx.setLineDash([]);
  arcs.forEach((q, i) => {
    const u = (t * 2 + i * 0.25) % 1, v = 1 - u;
    const x = v * v * q[0] + 2 * v * u * q[2] + u * u * q[4];
    const y = v * v * q[1] + 2 * v * u * q[3] + u * u * q[5];
    const a = Math.sin(PI * u);
    ctx.globalAlpha = a * 0.35; ctx.fillStyle = '#FFFFFF';
    ctx.beginPath(); ctx.arc(x, y, 10, 0, TAU); ctx.fill();
    ctx.globalAlpha = a; ctx.beginPath(); ctx.arc(x, y, 4.5, 0, TAU); ctx.fill();
  });
  ctx.globalAlpha = 1;

  // ---------- helpers ----------
  function tower(x, w, n, fh, col, f, lit, seed, taper, i0, i1, roof, alpha) {
    for (let i = i0; i < i1; i++) {
      const k = clamp(f - i);
      if (k <= 0) break;
      const e = ease.out(k);
      const ww = w * (1 - (taper * i) / n);
      const y = -(i + 1) * fh - (1 - e) * 40;
      ctx.globalAlpha = alpha * Math.min(1, k * 2.5);
      ctx.fillStyle = col;
      ctx.fillRect(x - ww / 2, y, ww, fh - 2);
      const nw = Math.max(1, Math.round(ww / 13));
      const sp = ww / nw;
      for (let j = 0; j < nw; j++) {
        ctx.fillStyle = hash(seed * 97 + i * 13 + j * 3) < lit ? '#FFF27A' : 'rgba(255,255,255,0.32)';
        ctx.fillRect(x - ww / 2 + sp * (j + 0.5) - 2.5, y + 3, 5, fh - 8);
      }
    }
    if (i1 === n && roof) {
      const k = clamp(f - n);
      if (k > 0) {
        const e = Math.max(0, ease.back(k));
        const top = -n * fh;
        const ww = w * (1 - (taper * (n - 1)) / n);
        ctx.globalAlpha = alpha * Math.min(1, k * 2.5);
        ctx.fillStyle = col;
        if (roof === 'tri') {
          ctx.beginPath(); ctx.moveTo(x - ww / 2, top); ctx.lineTo(x + ww / 2, top); ctx.lineTo(x, top - 24 * e); ctx.closePath(); ctx.fill();
        } else if (roof === 'ant') {
          ctx.fillRect(x - 2, top - 26 * e, 4, 26 * e);
          ctx.fillStyle = '#FF4D6D';
          ctx.beginPath(); ctx.arc(x, top - 26 * e, 4.5, 0, TAU); ctx.fill();
        } else if (roof === 'spire') {
          ctx.beginPath(); ctx.moveTo(x - ww * 0.4, top); ctx.lineTo(x + ww * 0.4, top); ctx.lineTo(x, top - 46 * e); ctx.closePath(); ctx.fill();
        } else {
          ctx.fillRect(x - ww / 2 - 3, top - 6 * e, ww + 6, 6);
        }
      }
    }
    ctx.globalAlpha = alpha;
  }

  function pad(c, L, z, col) {
    const ps = Math.max(0, ease.back(clamp(L / 0.07))) * (1 - z);
    if (ps <= 0) return;
    ctx.globalAlpha = 0.9; ctx.fillStyle = col;
    ctx.beginPath(); ctx.ellipse(c.x, c.y + 2, 66 * ps, 13 * ps, 0, 0, TAU); ctx.fill();
    const b = clamp((L - 0.04) / 0.3);
    if (b > 0 && b < 1) {
      const rr = (b * 3) % 1;
      ctx.globalAlpha = (1 - rr) * 0.6; ctx.strokeStyle = col; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(c.x, c.y + 2, 66 + 60 * rr, 13 + 12 * rr, 0, 0, TAU); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function coin(x, y, r, spin, a) {
    const s = Math.cos(spin);
    ctx.save(); ctx.translate(x, y); ctx.scale(Math.max(0.12, Math.abs(s)), 1);
    ctx.globalAlpha = a;
    ctx.fillStyle = '#FFD400'; ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
    ctx.fillStyle = '#F2A900'; ctx.beginPath(); ctx.arc(0, 0, r * 0.74, 0, TAU); ctx.fill();
    if (Math.abs(s) > 0.45) {
      ctx.fillStyle = '#FFF3A0'; ctx.font = 'bold ' + Math.round(r * 1.3) + 'px Arial';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('$', 0, 1);
    }
    ctx.restore();
  }

  function bill(x, y, rot, a) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(1.3, 1.3); ctx.globalAlpha = a;
    ctx.fillStyle = '#2EE873'; ctx.fillRect(-18, -10, 36, 20);
    ctx.fillStyle = '#17B85A'; ctx.fillRect(-14, -6, 28, 12);
    ctx.fillStyle = '#2EE873'; ctx.beginPath(); ctx.arc(0, 0, 5, 0, TAU); ctx.fill();
    ctx.restore();
  }

  function face(x, y, r, rot, a, ph) {
    if (r <= 0.5) return;
    ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.globalAlpha = a;
    ctx.fillStyle = '#FFD93B'; ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
    ctx.fillStyle = '#3A2400';
    ctx.beginPath(); ctx.arc(-0.33 * r, -0.06 * r, 0.11 * r, 0, TAU); ctx.arc(0.33 * r, -0.06 * r, 0.11 * r, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#3A2400'; ctx.lineWidth = r * 0.11; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-0.52 * r, -0.28 * r); ctx.lineTo(-0.18 * r, -0.42 * r);
    ctx.moveTo(0.52 * r, -0.28 * r); ctx.lineTo(0.18 * r, -0.42 * r);
    ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0.68 * r, 0.32 * r, PI * 1.2, PI * 1.8); ctx.stroke();
    const ty = 0.08 * r + ph * 0.6 * r;
    ctx.globalAlpha = a * (1 - ph);
    ctx.fillStyle = '#3EC5FF';
    ctx.beginPath(); ctx.arc(-0.36 * r, ty, 0.1 * r, 0, PI); ctx.lineTo(-0.36 * r, ty - 0.2 * r); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  // ---------- money cities ----------
  function cityBuild(c) {
    const L = c.L;
    const b = clamp((L - 0.04) / 0.3);
    const z = ease.in(clamp((L - 0.9) / 0.08));
    const q = clamp((L - 0.34) / 0.12);
    const sq = 0.16 * Math.sin(q * TAU) * (1 - q);
    const lit = 0.12 + 0.75 * clamp((L - 0.36) / 0.2);
    pad(c, L, z, c.col);
    if (z >= 1 || b <= 0) return;
    ctx.save(); ctx.translate(c.x, c.y); ctx.scale(SC * (1 + sq * 0.6), SC * (1 - sq) * (1 - z));
    const s = c.side, m = c.main;
    tower(s.dx, s.w, s.n, s.fh, s.col, clamp(b * 1.25) * (s.n + 1), lit, c.seed + 10, 0, 0, s.n, 'flat', 1);
    tower(0, m.w, m.n, m.fh, c.col, b * (m.n + 1), lit, c.seed, 0, 0, m.n, m.roof, 1);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function moneyFx(c) {
    const L = c.L, m = (L - 0.36) / 0.4;
    if (m <= 0 || m >= 1) return;
    const cx = c.x, top = c.y - (c.main.n * c.main.fh + 10) * SC;
    // rings
    let k = clamp(m / 0.35);
    if (k < 1) {
      ctx.globalAlpha = 1 - k; ctx.strokeStyle = '#2EE873'; ctx.lineWidth = 9 * (1 - k) + 1;
      ctx.beginPath(); ctx.arc(cx, top, 16 + 130 * ease.out(k), 0, TAU); ctx.stroke();
    }
    k = clamp((m - 0.06) / 0.35);
    if (k > 0 && k < 1) {
      ctx.globalAlpha = 1 - k; ctx.strokeStyle = '#FFE600'; ctx.lineWidth = 6 * (1 - k) + 1;
      ctx.beginPath(); ctx.arc(cx, top, 12 + 90 * ease.out(k), 0, TAU); ctx.stroke();
    }
    // bills
    for (let i = 0; i < 5; i++) {
      const d = 0.08 + i * 0.07, tau = clamp((m - d) / 0.6);
      if (tau <= 0 || tau >= 1) continue;
      const x = cx + (i - 2) * 40 + Math.sin(tau * TAU * 1.2 + i) * 22;
      const y = top - 20 - 125 * ease.out(tau);
      bill(x, y, Math.sin(tau * TAU * 1.5 + i) * 0.5, clamp(tau * 5) * (1 - clamp((tau - 0.7) / 0.3)));
    }
    // coins
    const r = rand(c.seed * 13 + 5);
    for (let i = 0; i < 14; i++) {
      const a = -PI / 2 + (r() - 0.5) * 2.2, sp = 260 + r() * 120, d = r() * 0.15, s0 = r() * 6;
      const tau = clamp((m - d) / 0.75);
      if (tau <= 0 || tau >= 1) continue;
      const x = cx + Math.cos(a) * sp * tau * 0.75;
      const y = top + Math.sin(a) * sp * tau + 300 * tau * tau;
      coin(x, y, 15, s0 + tau * 14, 1 - clamp((tau - 0.7) / 0.3));
    }
    // badge + sparkles
    k = clamp(m / 0.18);
    const s = Math.max(0, ease.back(k));
    const fo = 1 - clamp((m - 0.75) / 0.25);
    const by = top - 78 - 30 * m;
    const sk = ease.out(clamp(m / 0.3));
    if (sk < 1) {
      ctx.globalAlpha = 1 - sk; ctx.strokeStyle = '#FFE600'; ctx.lineWidth = 5; ctx.lineCap = 'round';
      ctx.beginPath();
      for (let j = 0; j < 8; j++) {
        const an = (j * TAU) / 8, r0 = 40 + 40 * sk, r1 = r0 + 16 * (1 - sk);
        ctx.moveTo(cx + Math.cos(an) * r0, by + Math.sin(an) * r0);
        ctx.lineTo(cx + Math.cos(an) * r1, by + Math.sin(an) * r1);
      }
      ctx.stroke();
    }
    if (s > 0) {
      ctx.globalAlpha = fo;
      ctx.fillStyle = '#2EE873'; ctx.beginPath(); ctx.arc(cx, by, 38 * s, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(cx, by, 30 * s, 0, TAU); ctx.stroke();
      ctx.fillStyle = '#FFFFFF'; ctx.font = 'bold ' + Math.max(1, Math.round(44 * s)) + 'px Arial';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('$', cx, by + 2);
    }
    ctx.globalAlpha = 1;
  }

  // ---------- Dubai ----------
  const DN = 12, DFH = 12, DW = 40, DT = 0.62, BR = 5;
  function dubaiBuild(c) {
    const L = c.L, e = L - 0.36;
    const b = clamp((L - 0.04) / 0.27);
    const z = ease.in(clamp((L - 0.9) / 0.08));
    pad(c, L, z, e > 0 ? '#FF3B3B' : c.col);
    if (z >= 1 || b <= 0) return;
    let tx = 0;
    if (L > 0.31 && L < 0.36) tx = Math.sin(L * TAU * 90) * 4 * clamp((L - 0.31) / 0.05);
    ctx.save(); ctx.translate(c.x + tx, c.y); ctx.scale(SC, SC);
    if (e < 0) {
      tower(0, DW, DN, DFH, c.col, b * (DN + 1), 0.15, 7, DT, 0, DN, 'spire', 1);
    } else {
      ctx.scale(1, 1 - z);
      tower(0, DW, DN, DFH, '#A07A36', 99, 0, 7, DT, 0, BR, null, 1);
      const ww = DW * (1 - (DT * (BR - 1)) / DN);
      ctx.fillStyle = '#A07A36';
      ctx.beginPath(); ctx.moveTo(-ww / 2, -BR * DFH + 1);
      ctx.lineTo(-ww / 4, -BR * DFH - 9); ctx.lineTo(0, -BR * DFH - 2); ctx.lineTo(ww / 5, -BR * DFH - 11); ctx.lineTo(ww / 2, -BR * DFH + 1);
      ctx.closePath(); ctx.fill();
      const k = clamp(e / 0.22);
      const fa = 1 - clamp((e - 0.22) / 0.08);
      if (fa > 0) {
        ctx.save();
        ctx.beginPath(); ctx.rect(-500, -1000, 1000, 1000); ctx.clip();
        const ek = ease.in(k);
        const pw = (DW * (1 - (DT * BR) / DN)) / 2;
        ctx.translate(pw + ek * 30, -BR * DFH + ek * 50);
        ctx.rotate(ek * 1.5);
        ctx.translate(-pw, BR * DFH);
        tower(0, DW, DN, DFH, c.col, 99, 0.15, 7, DT, BR, DN, 'spire', fa);
        ctx.restore();
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function dubaiFx(c) {
    const L = c.L, e = L - 0.36;
    if (e <= 0) return;
    const bx = c.x, by = c.y - BR * DFH * SC;
    // smoke
    for (let j = 0; j < 6; j++) {
      const k = clamp((e - 0.03 - j * 0.035) / 0.4);
      if (k <= 0 || k >= 1) continue;
      ctx.globalAlpha = 0.4 * (1 - k) * Math.min(1, k * 6);
      ctx.fillStyle = '#5E6375';
      ctx.beginPath();
      ctx.arc(bx + Math.sin(k * 5 + j) * 14 + (j % 2 ? 10 : -10), by - 14 - k * 150, 14 + k * 30, 0, TAU);
      ctx.fill();
    }
    // landing dust
    const dk = clamp((e - 0.18) / 0.25);
    if (dk > 0 && dk < 1) {
      ctx.fillStyle = '#8A8FA3';
      for (let j = 0; j < 7; j++) {
        ctx.globalAlpha = 0.45 * (1 - dk);
        ctx.beginPath();
        ctx.arc(c.x + (20 + j * 24) * SC, c.y - 10 - dk * 20, (10 + (j % 3) * 5) * (0.5 + ease.out(dk)), 0, TAU);
        ctx.fill();
      }
    }
    // fireballs
    const cols = ['#FF3B3B', '#FF8A00', '#FFD400'];
    const r1 = rand(41);
    for (let j = 0; j < 9; j++) {
      const a = r1() * TAU, d = 35 + r1() * 60, rr = 22 + r1() * 26;
      const k = clamp((e - j * 0.006) / 0.17);
      if (k <= 0 || k >= 1) continue;
      const eo = ease.out(k);
      ctx.globalAlpha = 1 - k * 0.6;
      ctx.fillStyle = cols[j % 3];
      ctx.beginPath();
      ctx.arc(bx + Math.cos(a) * d * eo, by + Math.sin(a) * d * eo - k * 25, Math.max(0.1, rr * Math.sin(PI * k) + 5 * (1 - k)), 0, TAU);
      ctx.fill();
    }
    // flash
    let k = clamp(e / 0.07);
    if (k < 1) {
      ctx.globalAlpha = Math.pow(1 - k, 1.5); ctx.fillStyle = '#FFF6C2';
      ctx.beginPath(); ctx.arc(bx, by, 25 + 170 * ease.out(k), 0, TAU); ctx.fill();
    }
    // shockwave
    k = clamp(e / 0.15);
    if (k < 1) {
      ctx.globalAlpha = 1 - k; ctx.strokeStyle = '#FF5A36'; ctx.lineWidth = 10 * (1 - k) + 1;
      ctx.beginPath(); ctx.arc(bx, by, 25 + 240 * ease.out(k), 0, TAU); ctx.stroke();
    }
    // debris
    const r2 = rand(77);
    const tau = clamp(e / 0.34);
    for (let j = 0; j < 20; j++) {
      const a = -PI / 2 + (r2() - 0.5) * PI * 1.6, sp = 160 + r2() * 240, sz = 7 + r2() * 10, spn = (r2() - 0.5) * 20;
      if (tau >= 1) continue;
      ctx.save();
      ctx.translate(bx + Math.cos(a) * sp * tau, by + Math.sin(a) * sp * tau + 400 * tau * tau);
      ctx.rotate(spn * tau);
      ctx.globalAlpha = 1 - tau;
      ctx.fillStyle = j % 3 === 0 ? '#FFB000' : j % 3 === 1 ? '#FF8A00' : '#A07A36';
      ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    }
    // sad faces
    const FP = [[-90, -230, 32], [15, -290, 38], [125, -225, 30], [210, -135, 28], [250, -35, 26], [80, -145, 25]];
    const fo = 1 - clamp((L - 0.86) / 0.07);
    for (let j = 0; j < FP.length; j++) {
      const d = e - 0.15 - j * 0.035;
      if (d <= 0 || fo <= 0) continue;
      const s = Math.max(0, ease.back(clamp(d / 0.08)));
      face(
        c.x + FP[j][0] + Math.sin(d * TAU * 2 + j) * 7,
        c.y + FP[j][1] - d * 90,
        FP[j][2] * s,
        Math.sin(d * TAU * 1.5 + j) * 0.2,
        fo,
        (d * 2.2 + j * 0.3) % 1
      );
    }
    ctx.globalAlpha = 1;
  }

  // ---------- render buildings (back to front), then effects ----------
  const order = [1, 0, 3, 2];
  for (const i of order) {
    const c = C[i];
    if (c.dubai) dubaiBuild(c); else cityBuild(c);
  }
  for (const i of order) {
    const c = C[i];
    if (c.dubai) dubaiFx(c); else moneyFx(c);
  }

  ctx.restore();
  ctx.globalAlpha = 1;
}