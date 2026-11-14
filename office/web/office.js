// The pixel office: drawn in code on a small canvas (640x216) scaled up with crisp pixels.
// Agents sit at their desks, type while Claude writes, walk to a colleague when they hand off
// work and to the inbox tray when they leave you something. Names and speech bubbles are HTML
// on top of the canvas so the text stays sharp.

export const W = 640;
export const H = 216;

const ROOMS = [
  { id: 'manager', label: 'Manager', x: 0, cx: 64 },
  { id: 'analyst', label: 'Analytics room', x: 128, cx: 192 },
  { id: 'hookmaster', label: 'Hook lab', x: 256, cx: 320 },
  { id: 'developer', label: 'Dev room', x: 384, cx: 448 },
  { id: 'artdirector', label: 'Art studio', x: 512, cx: 576 },
];
const WALL_Y = 40; // back wall bottom
const DIVIDE_Y = 148; // wall between rooms and hallway
const DESK_Y = 92; // desk top surface
const WALK_Y = 124; // where people walk inside a room
const HALL_Y = 176; // where people walk in the hallway
const TRAY = { x: 320, y: 192 };
const COOLER = { x: 22, y: 186 };

// Characters: frog people, 12 wide and 18 tall, facing you. s skin, w eye white, e pupil, l lips,
// t top, p pants, o shoes, c collar, r tie, k hoodie strings.
const HEAD = ['.ssss..ssss.', 'swwwwsswwwws', 'swweesswwees', 'ssssssssssss', 'ssssssssssss', 'slllllllllls', '.ssssssssss.', '..ssssssss..'];
const HEAD_H = HEAD.length;
const TORSO = ['..tttttttt..', '.tttttttttt.', '.tttttttttt.', '.tttttttttt.', '.stttttttts.'];
const LEGS = [
  ['..pppppppp..', '..ppp..ppp..', '..ppp..ppp..', '..ppp..ppp..', '..ooo..ooo..'],
  ['..pppppppp..', '..ppp..ppp..', '...pp..ppp..', '...pp..ppp..', '...oo..ooo..'],
  ['..pppppppp..', '..ppp..ppp..', '..ppp..pp...', '..ppp..pp...', '..ooo..oo...'],
];
const FROG = { s: '#5fa64a', w: '#f3f3ea', e: '#1b1b1b', l: '#a4543f', o: '#141418' };
const LOOKS = {
  // Pedro: business suit, white shirt, red tie.
  manager: { ...FROG, t: '#23314f', p: '#23314f', c: '#f4f4f4', r: '#d02a2a', torso: ['..ttcrrctt..', '.tttcrrcttt.', '.ttttrrtttt.', '.tttttrtttt.', '.stttttttts.'] },
  // Milkovich: white kippah.
  analyst: { ...FROG, t: '#3d5a80', p: '#3b3f4a', kippah: '#f7f7f7' },
  // Anna: pink shirt and a bow.
  hookmaster: { ...FROG, t: '#f28bb8', p: '#3a3a6a', bow: '#e2508f', lashes: true },
  // Alexey: hoodie.
  developer: { ...FROG, t: '#4a4f5c', p: '#2a2d36', k: '#e8e8e8', hood: '#3d424e', torso: ['..tttttttt..', '.tttkttkttt.', '.tttkttkttt.', '.tttttttttt.', '.stttttttts.'] },
  // Ksenia: beret and a striped top.
  artdirector: { ...FROG, t: '#1f2a44', k: '#f4f4f4', p: '#2b2b2b', beret: '#b0283a', torso: ['..tttttttt..', '.kkkkkkkkkk.', '.tttttttttt.', '.kkkkkkkkkk.', '.stttttttts.'] },
};
export class OfficeScene {
  constructor(canvas, overlay, { onAgentClick, onTrayClick, onScreenClick }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.overlay = overlay;
    this.onAgentClick = onAgentClick;
    this.onTrayClick = onTrayClick;
    this.onScreenClick = onScreenClick;
    this.scale = 3;
    this.t = 0;
    this.state = null;
    this.selected = null;
    // Per-agent animation state: where it is and the path it is walking.
    this.people = Object.fromEntries(
      ROOMS.map((r) => [r.id, { id: r.id, x: r.cx, y: WALK_Y, path: [], sitting: true, carrying: false, pauseUntil: 0, nextWander: performance.now() + 30000 + Math.random() * 60000, bubble: null }]),
    );
    this.labels = Object.fromEntries(
      ROOMS.map((r) => {
        const el = document.createElement('div');
        el.className = 'who';
        el.innerHTML = `<div class="bubble" hidden></div><div class="badge" hidden>!</div><div class="name"></div>`;
        overlay.appendChild(el);
        return [r.id, el];
      }),
    );
    this.roomLabels = ROOMS.map((r) => {
      const el = document.createElement('div');
      el.className = 'room-label';
      el.textContent = r.label;
      overlay.appendChild(el);
      return el;
    });
    this.trayLabel = document.createElement('div');
    this.trayLabel.className = 'tray-label';
    overlay.appendChild(this.trayLabel);
    canvas.addEventListener('click', (e) => this.click(e));
    canvas.addEventListener('mousemove', (e) => {
      const p = this.toWorld(e);
      canvas.style.cursor = this.hit(p) ? 'pointer' : 'default';
    });
    this.box = canvas.parentElement.parentElement; // the stage area the board is centred in
    new ResizeObserver(() => this.fit()).observe(this.box);
    this.fit();
    requestAnimationFrame((ts) => this.frame(ts));
  }

  fit() {
    const box = this.box.getBoundingClientRect();
    this.scale = Math.max(1, Math.floor(Math.min(box.width / W, box.height / H) * 2) / 2);
    this.canvas.width = W;
    this.canvas.height = H;
    this.canvas.style.width = `${W * this.scale}px`;
    this.canvas.style.height = `${H * this.scale}px`;
    this.overlay.style.setProperty('--s', String(this.scale));
    ROOMS.forEach((r, i) => {
      this.roomLabels[i].style.transform = `translate(${(r.x + 6) * this.scale}px, ${4 * this.scale}px)`;
    });
    this.trayLabel.style.transform = `translate(${(TRAY.x - 20) * this.scale}px, ${(TRAY.y + 6) * this.scale}px)`;
  }

  toWorld(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  }

  hit(p) {
    for (const person of Object.values(this.people)) {
      const top = person.sitting ? DESK_Y - 14 : person.y - 18;
      if (p.x >= person.x - 8 && p.x <= person.x + 8 && p.y >= top - 2 && p.y <= top + 19) return { agent: person.id };
    }
    if (Math.abs(p.x - TRAY.x) < 16 && p.y > TRAY.y - 14 && p.y < TRAY.y + 8) return { tray: true };
    if (p.x > 150 && p.x < 234 && p.y > 6 && p.y < 36) return { screen: true };
    return null;
  }

  click(e) {
    const h = this.hit(this.toWorld(e));
    if (h?.agent) this.onAgentClick(h.agent);
    else if (h?.tray) this.onTrayClick();
    else if (h?.screen) this.onScreenClick();
  }

  setState(s) {
    const prev = this.state;
    this.state = s;
    for (const a of s.agents) {
      const p = this.people[a.id];
      // A new summary: say it for a while.
      if (prev && a.said && a.said !== prev.agents.find((x) => x.id === a.id)?.said) p.bubble = { text: a.said, until: performance.now() + 9000 };
    }
  }

  // ---------------------------------------------------------------- walking

  roomOf(id) {
    return ROOMS.find((r) => r.id === id);
  }

  /** Walk from the desk to a point and back, pausing there. */
  errand(id, to, opts = {}) {
    const p = this.people[id];
    if (!p.sitting || p.path.length) return;
    const home = this.roomOf(id).cx;
    const out = [
      { x: home, y: WALK_Y },
      { x: home, y: HALL_Y },
    ];
    const dest = [];
    if (to.room) {
      const r = this.roomOf(to.room);
      dest.push({ x: r.cx, y: HALL_Y }, { x: r.cx, y: WALK_Y }, { x: r.cx + 16, y: WALK_Y - 4, wait: 1800 });
    } else {
      dest.push({ x: to.x, y: HALL_Y }, { x: to.x, y: to.y, wait: to.wait ?? 1400 });
    }
    const back = [...dest.slice(0, -1).reverse(), ...out.slice().reverse()];
    p.sitting = false;
    p.carrying = Boolean(opts.carry);
    p.path = [...out, ...dest, ...back, { x: home, y: WALK_Y, sit: true }];
  }

  handoff(from, to) {
    this.errand(from, { room: to }, { carry: true });
  }

  deliver(id) {
    const i = ROOMS.findIndex((r) => r.id === id);
    this.errand(id, { x: TRAY.x + (i - 2) * 8, y: TRAY.y - 4, wait: 1200 }, { carry: true });
  }

  step(p, dt, now) {
    if (!p.path.length) return;
    if (p.pauseUntil > now) return;
    const target = p.path[0];
    const dx = target.x - p.x;
    const dy = target.y - p.y;
    const d = Math.hypot(dx, dy);
    const speed = 42; // px per second
    if (d <= speed * dt) {
      p.x = target.x;
      p.y = target.y;
      p.path.shift();
      if (target.wait) {
        p.pauseUntil = now + target.wait;
        p.carrying = false; // handed over
      }
      if (target.sit) {
        p.sitting = true;
        p.carrying = false;
      }
    } else {
      p.x += (dx / d) * speed * dt;
      p.y += (dy / d) * speed * dt;
    }
    p.walking = d > 0.5;
  }

  // ---------------------------------------------------------------- drawing

  rect(x, y, w, h, c) {
    this.ctx.fillStyle = c;
    this.ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  sprite(rows, pal, x, y) {
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      for (let c = 0; c < row.length; c++) {
        const col = pal[row[c]];
        if (col) this.rect(x + c, y + r, 1, 1, col);
      }
    }
  }

  palette(id) {
    const l = LOOKS[id];
    return { s: l.s, w: l.w, e: l.e, l: l.l, t: l.t, p: l.p, o: l.o, c: l.c, r: l.r, k: l.k };
  }

  drawPerson(id, x, top, { sitting, frame, typing, blink }) {
    const pal = this.palette(id);
    const look = LOOKS[id];
    const head = HEAD.slice();
    if (blink) head[2] = head[2].replace(/[we]/g, 's'); // sleepy lids
    if (look.hood) {
      this.rect(x - 7, top + 1, 14, HEAD_H + 1, look.hood);
      this.rect(x - 6, top, 12, 1, look.hood);
    }
    this.sprite(head, pal, x - 6, top);
    if (look.kippah) {
      this.rect(x - 3, top - 1, 6, 1, look.kippah);
      this.rect(x - 2, top - 2, 4, 1, look.kippah);
    }
    if (look.beret) {
      this.rect(x - 5, top - 2, 10, 2, look.beret);
      this.rect(x - 3, top - 3, 6, 1, look.beret);
      this.rect(x, top - 4, 1, 1, look.beret);
    }
    if (look.bow) {
      this.rect(x + 2, top - 2, 2, 3, look.bow);
      this.rect(x + 6, top - 2, 2, 3, look.bow);
      this.rect(x + 4, top - 1, 2, 1, look.bow);
    }
    if (look.lashes && !blink) {
      this.rect(x - 6, top + 1, 1, 1, look.e);
      this.rect(x + 5, top + 1, 1, 1, look.e);
    }
    this.sprite(look.torso ?? TORSO, pal, x - 6, top + HEAD_H);
    if (sitting) {
      // Hands on the desk, moving while typing.
      const k = typing ? Math.floor(this.t * 8) % 2 : 0;
      this.rect(x - 5 + k, DESK_Y - 1, 2, 2, look.s);
      this.rect(x + 3 - k, DESK_Y - 1, 2, 2, look.s);
    } else {
      this.sprite(LEGS[frame], pal, x - 6, top + HEAD_H + 5);
    }
  }

  floor(x0, w, kind) {
    const ctx = this;
    for (let y = WALL_Y; y < DIVIDE_Y; y += 8) {
      for (let x = x0; x < x0 + w; x += 8) {
        const odd = ((x - x0) / 8 + (y - WALL_Y) / 8) % 2;
        if (kind === 'carpet') ctx.rect(x, y, 8, 8, odd ? '#6f3340' : '#683039');
        else if (kind === 'blue') ctx.rect(x, y, 8, 8, odd ? '#334f73' : '#2f496b');
        else if (kind === 'studio') ctx.rect(x, y, 8, 8, odd ? '#d8d2c6' : '#d1cabd');
        else if (kind === 'dark') ctx.rect(x, y, 8, 8, odd ? '#2c2f3a' : '#282b35');
        else ctx.rect(x, y, 8, 8, (y / 8) % 2 ? '#b07a45' : '#a87140');
      }
      if (kind === 'wood') for (let x = x0 + ((y / 8) % 2) * 12; x < x0 + w; x += 24) ctx.rect(x, y, 1, 8, '#8f5f33');
    }
  }

  drawRooms() {
    const s = this.state;
    const hour = new Date().getHours();
    const sky = hour >= 21 || hour < 6 ? '#1b2340' : hour < 8 || hour >= 19 ? '#e59a6b' : '#8fd0f2';
    // Back wall
    this.rect(0, 0, W, WALL_Y, '#e9ddc8');
    this.rect(0, WALL_Y - 3, W, 3, '#8d7b63');
    this.floor(0, 128, 'carpet');
    this.floor(128, 128, 'blue');
    this.floor(256, 128, 'wood');
    this.floor(384, 128, 'dark');
    this.floor(512, 128, 'studio');
    // Hallway
    for (let y = DIVIDE_Y; y < H; y += 12) for (let x = 0; x < W; x += 12) this.rect(x, y, 12, 12, ((x + y) / 12) % 2 ? '#cfcac0' : '#c6c1b6');
    // Walls between rooms (with a cap), and the wall to the hallway with doors
    for (const x of [126, 254, 382, 510]) {
      this.rect(x, 0, 4, DIVIDE_Y, '#d6c8af');
      this.rect(x, 0, 4, 2, '#b8a88d');
    }
    for (const r of ROOMS) {
      this.rect(r.x, DIVIDE_Y - 4, r.cx - 12 - r.x, 6, '#d6c8af');
      this.rect(r.cx + 12, DIVIDE_Y - 4, r.x + 128 - r.cx - 12, 6, '#d6c8af');
      this.rect(r.x, DIVIDE_Y - 4, r.cx - 12 - r.x, 1, '#b8a88d');
      this.rect(r.cx + 12, DIVIDE_Y - 4, r.x + 128 - r.cx - 12, 1, '#b8a88d');
    }

    // Manager: window, bookshelf, team board, plant
    this.window(14, 10, sky);
    this.bookshelf(88, 8);
    this.plant(8, 120);
    // Analytics: the wall screen with live bars
    this.wallScreen(150, 6, s);
    this.plant(240, 120);
    // Hook lab: window and the sticky-note board (one note per hook, picked ones green)
    this.window(334, 10, sky);
    this.noteBoard(266, 6, s);
    // Dev room: code on the wall and a server rack
    this.codeWall(394, 6, s);
    this.rack(488, 64, s);
    // Art studio: the brand's palette on the wall, an easel with the mascot sketch
    this.swatches(524, 8);
    this.easel(616, 98, s);
    // Hallway: water cooler, inbox tray, plants, couch
    this.cooler(COOLER.x, COOLER.y);
    this.tray(TRAY.x, TRAY.y, s);
    this.plant(120, 196);
    this.plant(390, 196);
    this.couch(440, 186);
    this.plant(518, 196);
    this.plant(628, 196);
  }

  window(x, y, sky) {
    this.rect(x - 2, y - 2, 38, 24, '#6d5a45');
    this.rect(x, y, 34, 20, sky);
    this.rect(x + 16, y, 2, 20, '#6d5a45');
    this.rect(x, y + 9, 34, 2, '#6d5a45');
    if (sky === '#1b2340') {
      this.rect(x + 5, y + 4, 1, 1, '#fff');
      this.rect(x + 24, y + 13, 1, 1, '#fff');
      this.rect(x + 28, y + 3, 2, 2, '#f4f1c9');
    }
  }

  bookshelf(x, y) {
    this.rect(x, y, 30, 30, '#6b4a2f');
    const colors = ['#c0392b', '#2980b9', '#27ae60', '#f39c12', '#8e44ad', '#d35400'];
    for (let shelf = 0; shelf < 3; shelf++) {
      this.rect(x + 2, y + 2 + shelf * 9, 26, 8, '#3e2a1a');
      for (let b = 0; b < 6; b++) this.rect(x + 3 + b * 4, y + 3 + shelf * 9 + (b % 3 === 0 ? 1 : 0), 3, 7 - (b % 3 === 0 ? 1 : 0), colors[(b + shelf * 2) % colors.length]);
    }
  }

  plant(x, y) {
    this.rect(x - 4, y, 8, 7, '#a0522d');
    this.rect(x - 5, y, 10, 2, '#b5643a');
    const sway = Math.round(Math.sin(this.t * 1.3 + x) * 0.6);
    for (const [dx, dy, w, h] of [[-5, -8, 4, 8], [1, -10, 4, 10], [-2, -13, 4, 9], [-7, -4, 3, 4], [4, -5, 3, 5]]) this.rect(x + dx + (dy < -9 ? sway : 0), y + dy, w, h, dy < -9 ? '#3f9b4a' : '#2f7d3a');
  }

  wallScreen(x, y, s) {
    this.rect(x, y, 84, 30, '#1a1a1f');
    this.rect(x + 2, y + 2, 80, 26, '#0e1a2b');
    const analyst = s?.agents.find((a) => a.id === 'analyst');
    const busy = analyst && analyst.state !== 'idle' && analyst.state !== 'error';
    const n = 9;
    for (let i = 0; i < n; i++) {
      const base = 4 + ((i * 7) % 11) + (s ? Math.min(6, s.counts.clips) : 0);
      const h = busy ? base + Math.round(Math.sin(this.t * 3 + i) * 3) : base;
      this.rect(x + 6 + i * 8, y + 26 - h, 5, h, i % 3 === 0 ? '#f4c542' : '#3fb6d8');
    }
    // trend line
    for (let i = 0; i < 70; i++) this.rect(x + 6 + i, y + 8 + Math.round(Math.sin(i / 9 + (busy ? this.t * 2 : 0)) * 3) - Math.floor(i / 14), 1, 1, '#7ef0a0');
  }

  noteBoard(x, y, s) {
    this.rect(x, y, 56, 30, '#9c7a54');
    this.rect(x + 2, y + 2, 52, 26, '#c9a77c');
    const hooks = s ? Math.min(24, s.counts.hooks) : 0;
    const colors = ['#fff176', '#ffb3c7', '#9be7ff', '#c5f7a1'];
    for (let i = 0; i < hooks; i++) {
      const cx = x + 4 + (i % 8) * 6;
      const cy = y + 4 + Math.floor(i / 8) * 8;
      this.rect(cx, cy, 5, 5, colors[i % colors.length]);
    }
  }

  codeWall(x, y, s) {
    this.rect(x, y, 70, 30, '#1a1a1f');
    this.rect(x + 2, y + 2, 66, 26, '#10161d');
    const dev = s?.agents.find((a) => a.id === 'developer');
    const busy = dev && (dev.state === 'thinking' || dev.state === 'writing');
    const scroll = busy ? Math.floor(this.t * 4) : 0;
    const colors = ['#7ee787', '#79c0ff', '#d2a8ff', '#ffa657', '#c9d1d9'];
    for (let i = 0; i < 8; i++) {
      const n = i + scroll;
      const indent = ((n * 5) % 4) * 3;
      const len = 10 + ((n * 37) % 38);
      this.rect(x + 5 + indent, y + 4 + i * 3, Math.min(len, 58 - indent), 1, colors[n % colors.length]);
    }
    if (busy && Math.floor(this.t * 2) % 2) this.rect(x + 5, y + 26, 3, 1, '#f0f0f0');
  }

  rack(x, y, s) {
    this.rect(x - 9, y, 18, 52, '#1c1d22');
    const dev = s?.agents.find((a) => a.id === 'developer');
    const busy = dev && dev.state !== 'idle';
    for (let i = 0; i < 6; i++) {
      this.rect(x - 7, y + 3 + i * 8, 14, 6, '#2b2d35');
      const on = busy ? Math.floor(this.t * 6 + i * 3) % 3 !== 0 : i % 2 === 0;
      this.rect(x + 3, y + 5 + i * 8, 2, 2, on ? '#46e07a' : '#1f5130');
      this.rect(x - 5, y + 5 + i * 8, 5, 1, '#454852');
    }
  }

  swatches(x, y) {
    // Ingenio Empresario: logo yellow, bill green, outline black, bulb glass, base steel
    const colors = ['#ffe600', '#3fbf4a', '#1b1b1b', '#fff7c2', '#6f7f99', '#e8a92c'];
    this.rect(x - 2, y - 2, 6 * 10 + 2, 16, '#f7f3ea');
    colors.forEach((c, i) => this.rect(x + i * 10, y, 8, 12, c));
  }

  easel(x, y, s) {
    const ks = s?.agents.find((a) => a.id === 'artdirector');
    const busy = ks && (ks.state === 'thinking' || ks.state === 'writing');
    // legs
    this.rect(x - 9, y + 4, 2, 30, '#7d5d3f');
    this.rect(x + 7, y + 4, 2, 30, '#7d5d3f');
    this.rect(x - 1, y + 2, 2, 32, '#6b4a2f');
    // canvas with the mascot: a little light bulb that bobs while she paints
    this.rect(x - 12, y - 22, 24, 26, '#fbfaf5');
    this.rect(x - 12, y + 4, 24, 2, '#7d5d3f');
    const bob = busy ? Math.round(Math.sin(this.t * 5)) : 0;
    this.rect(x - 4, y - 17 + bob, 8, 8, '#ffe600');
    this.rect(x - 5, y - 15 + bob, 10, 4, '#ffe600');
    this.rect(x - 2, y - 9 + bob, 4, 3, '#6f7f99');
    this.rect(x - 2, y - 15 + bob, 1, 1, '#1b1b1b');
    this.rect(x + 1, y - 15 + bob, 1, 1, '#1b1b1b');
    this.rect(x - 1, y - 13 + bob, 3, 1, '#3fbf4a');
  }

  cooler(x, y) {
    this.rect(x - 5, y - 6, 10, 14, '#dfe8ef');
    this.rect(x - 4, y - 16, 8, 10, '#7fc4f0');
    this.rect(x - 4, y - 16, 8, 2, '#a8dcf8');
    this.rect(x + 2, y, 2, 2, '#4a6b80');
  }

  couch(x, y) {
    this.rect(x, y - 6, 44, 8, '#5b6f8f');
    this.rect(x, y + 2, 44, 8, '#4c5f7d');
    this.rect(x - 3, y - 2, 4, 12, '#465774');
    this.rect(x + 43, y - 2, 4, 12, '#465774');
  }

  tray(x, y, s) {
    const open = s ? s.inbox.length : 0;
    this.rect(x - 14, y - 6, 28, 10, '#7a5b3d');
    this.rect(x - 13, y + 4, 2, 8, '#5d4430');
    this.rect(x + 11, y + 4, 2, 8, '#5d4430');
    this.rect(x - 11, y - 9, 22, 3, '#4b4b55');
    for (let i = 0; i < Math.min(open, 7); i++) this.rect(x - 9 + (i % 2), y - 10 - i * 2, 18, 2, i % 2 ? '#f5f5f0' : '#e8e8e0');
    if (open) {
      const glow = 0.35 + 0.25 * Math.sin(this.t * 4);
      this.ctx.globalAlpha = glow;
      this.rect(x - 16, y - 12 - Math.min(open, 7) * 2, 32, 4, '#ffd54a');
      this.ctx.globalAlpha = 1;
    }
  }

  desk(r, agent) {
    const x = r.cx;
    // chair back (behind the person)
    this.rect(x - 7, DESK_Y - 10, 14, 12, '#2b2b33');
    this.rect(x - 6, DESK_Y - 9, 12, 10, '#3a3a45');
    return () => {
      this.rect(x - 22, DESK_Y, 44, 6, '#c49a6c');
      this.rect(x - 22, DESK_Y + 6, 44, 12, '#9c7550');
      this.rect(x - 20, DESK_Y + 18, 3, 6, '#7d5d3f');
      this.rect(x + 17, DESK_Y + 18, 3, 6, '#7d5d3f');
      // monitor at the side, screen lit while working
      const busy = agent && (agent.state === 'thinking' || agent.state === 'writing');
      this.rect(x + 9, DESK_Y - 10, 12, 9, '#1c1c22');
      const screen = !agent ? '#2a3442' : agent.state === 'error' ? '#b23a3a' : busy ? '#3f8fd8' : '#2a3442';
      this.rect(x + 10, DESK_Y - 9, 10, 7, screen);
      if (agent?.state === 'writing') for (let i = 0; i < 3; i++) this.rect(x + 11, DESK_Y - 8 + i * 2, 2 + ((Math.floor(this.t * 6) + i * 3) % 7), 1, '#d8ecff');
      this.rect(x + 14, DESK_Y - 1, 2, 2, '#1c1c22');
      // papers / mug
      this.rect(x - 18, DESK_Y + 1, 8, 4, '#f2f0e6');
      this.rect(x - 8, DESK_Y - 2, 3, 3, '#e05a47');
    };
  }

  frame(ts) {
    const now = ts;
    const dt = Math.min(0.05, (now - (this.last ?? now)) / 1000);
    this.last = now;
    this.t += dt;
    const s = this.state;
    const byId = Object.fromEntries((s?.agents ?? []).map((a) => [a.id, a]));

    // Idle people stretch their legs now and then (never while paused or working).
    for (const p of Object.values(this.people)) {
      const a = byId[p.id];
      if (s && !s.paused && a?.state === 'idle' && p.sitting && !p.path.length && now > p.nextWander) {
        this.errand(p.id, Math.random() < 0.6 ? { x: COOLER.x + 12, y: COOLER.y, wait: 2500 } : { x: 430 + Math.random() * 60, y: 182, wait: 3000 });
        p.nextWander = now + 60000 + Math.random() * 90000;
      }
      this.step(p, dt, now);
    }

    this.drawRooms();
    const deskFronts = ROOMS.map((r) => this.desk(r, byId[r.id]));
    // Seated people (behind their desks), then desks, then walkers by depth.
    for (const r of ROOMS) {
      const p = this.people[r.id];
      const a = byId[r.id];
      if (p.sitting) this.drawPerson(r.id, r.cx, DESK_Y - 14, { sitting: true, typing: a?.state === 'writing', blink: Math.floor(this.t * 10 + r.cx) % 47 === 0 });
    }
    deskFronts.forEach((f) => f());
    const walkers = Object.values(this.people)
      .filter((p) => !p.sitting)
      .sort((a, b) => a.y - b.y);
    for (const p of walkers) {
      const moving = p.path.length && p.pauseUntil <= now;
      const frame = moving ? [0, 1, 0, 2][Math.floor(this.t * 8) % 4] : 0;
      this.drawPerson(p.id, p.x, p.y - 18, { sitting: false, frame, blink: false });
      if (p.carrying) {
        this.rect(p.x + 4, p.y - 9, 6, 7, '#f2c14e');
        this.rect(p.x + 4, p.y - 9, 6, 1, '#c99a2e');
      }
    }
    if (s?.paused) {
      this.ctx.globalAlpha = 0.18;
      this.rect(0, 0, W, H, '#1b2340');
      this.ctx.globalAlpha = 1;
    }
    this.drawOverlay(byId, now);
    requestAnimationFrame((t2) => this.frame(t2));
  }

  drawOverlay(byId, now) {
    const s = this.state;
    for (const [id, el] of Object.entries(this.labels)) {
      const p = this.people[id];
      const a = byId[id];
      const top = p.sitting ? DESK_Y - 14 : p.y - 18;
      el.style.transform = `translate(${p.x * this.scale}px, ${(top - 2) * this.scale}px)`;
      el.classList.toggle('selected', this.selected === id);
      const name = el.querySelector('.name');
      if (a && name.textContent !== `${a.name} · ${a.role}`) name.textContent = `${a.name} · ${a.role}`;
      const badge = el.querySelector('.badge');
      badge.hidden = !(a && a.waiting > 0);
      const bubble = el.querySelector('.bubble');
      let text = '';
      let cls = 'bubble';
      if (a?.state === 'thinking') {
        text = '<span class="dots"><i></i><i></i><i></i></span>';
        cls += ' think';
      } else if (a?.state === 'writing') {
        text = `✎ ${a.chars >= 1000 ? `${(a.chars / 1000).toFixed(1)}k` : a.chars}`;
        cls += ' write';
      } else if (a?.state === 'error') {
        text = '⚠ failed';
        cls += ' err';
      } else if (s?.paused && a?.state === 'idle') {
        text = 'z z';
        cls += ' zz';
      } else if (p.bubble && p.bubble.until > now) {
        text = escapeHtml(p.bubble.text.length > 90 ? `${p.bubble.text.slice(0, 88)}…` : p.bubble.text);
        cls += ' say';
      }
      if (bubble.className !== cls) bubble.className = cls;
      if (bubble.innerHTML !== text) bubble.innerHTML = text;
      bubble.hidden = !text;
    }
    const open = s ? s.inbox.length : 0;
    const label = open ? `📥 Inbox · ${open}` : '📥 Inbox';
    if (this.trayLabel.textContent !== label) this.trayLabel.textContent = label;
    this.trayLabel.classList.toggle('hot', open > 0);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
