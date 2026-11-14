import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { loadMascotCode } from '../src/overlays.js';
import { alignWords, CardSchema, estimateTimeline, exportReel, lineWords, loadReelScript, parseReelScript, reelTimeline, reelVoiceFile, REELS_DIR, renderReel, sfxSamples, syllables, toSrt, toTranscriptTxt, voiceTimeline, type ReelCard } from '../src/reel.js';
import { CARD_MAX_W, CARD_WIDTH, cardSize, cardWidth, clip, ReelScene, typed } from '../src/reel_scene.js';
import { alignmentToWords, cachedVoice, speakScript, ttsGaps, ttsText, wavDurationS } from '../src/tts.js';
import { exec, findBinary } from '../src/tools.js';

const ffmpeg = findBinary('ffmpeg');
const ffprobe = findBinary('ffprobe');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-reel-'));

const MINI = `
id: mini
titles: ["Título A", "Título B"]
brand: ingenio-empresario-anime
lines:
  - text: Una [lavandería] cuesta [60.000 euros].
    pose: hook
    big: "[60-80k€]"
    cards: [{ type: stat, label: "// inversión", value: "60-80k€", icon: euro, chart: bars, badge: HOY }]
  - text: Primero, pensarás que es mucho.
    pose: thinking
    qmarks: true
    cards: [{ type: bubble, tag: "1 PRIMERO", label: "pensarás que", text: "es mucho" }]
  - text: Pero se recupera.
    pose: fistpump
    keep: true
    cards: [{ type: timeline, label: "// semana", items: [L, M, X, J, V, S, D], badge: CADA MAÑANA }]
  - text: Comenta [SÍ].
    pose: wave
    flash: true
    cards: [{ type: comment, value: "SÍ", items: ["sí", "no"] }]
`;

describe('reel script and timing', () => {
  it('parses the shipped scripts', () => {
    for (const f of fs.readdirSync(REELS_DIR).filter((x) => x.endsWith('.yaml'))) {
      const s = loadReelScript(path.join(REELS_DIR, f));
      expect(s.lines.length).toBeGreaterThan(3);
      const tl = estimateTimeline(s);
      expect(tl.duration).toBeGreaterThan(25);
      expect(tl.duration).toBeLessThan(60);
    }
  });

  it('rejects a bad script with the field name', () => {
    expect(() => parseReelScript('id: Bad Id\ntitles: [a]\nlines: [{ text: hola }]')).toThrow(/id/);
    expect(() => parseReelScript('id: x\ntitles: [a]\nlines: [{ text: hola, cards: [{ type: nope }] }]')).toThrow(/cards/);
  });

  it('marks [bracketed] words as key words', () => {
    expect(lineWords('Una [lavandería cara] hoy')).toEqual([
      { text: 'Una', hi: false },
      { text: 'lavandería', hi: true },
      { text: 'cara', hi: true },
      { text: 'hoy', hi: false },
    ]);
    // Punctuation after a bracket sticks to the word; without brackets the amounts are key words.
    expect(lineWords('Comenta [SÍ]. Ya')).toEqual([
      { text: 'Comenta', hi: false },
      { text: 'SÍ.', hi: true },
      { text: 'Ya', hi: false },
    ]);
    expect(lineWords('Cuesta 60.000 euros.').map((w) => w.hi)).toEqual([false, true, false]);
    expect(lineWords('Dime, ¿[madrugarías] hoy?')).toEqual([
      { text: 'Dime,', hi: false },
      { text: '¿madrugarías', hi: true },
      { text: 'hoy?', hi: false },
    ]);
  });

  it('counts numbers by how they are spoken', () => {
    expect(syllables('60.000')).toBe(4);
    expect(syllables('casa')).toBe(2);
    expect(syllables('80.000€')).toBeGreaterThan(syllables('80.000'));
  });

  it('estimates word times from frame 0, with a dark flash before a flash line', () => {
    const s = parseReelScript(MINI);
    const tl = estimateTimeline(s);
    expect(tl.lines[0]!.words[0]!.start).toBe(0);
    const all = tl.lines.flatMap((l) => l.words);
    for (let i = 1; i < all.length; i++) expect(all[i]!.start).toBeGreaterThanOrEqual(all[i - 1]!.end);
    const cta = tl.lines[3]!;
    expect(cta.flashAt).not.toBeNull();
    expect(cta.start - cta.flashAt!).toBeCloseTo(s.flashS, 3);
    expect(cta.flashAt!).toBeGreaterThan(tl.lines[2]!.end);
    expect(tl.duration).toBeCloseTo(cta.end + s.tail, 3);
    // ~165 wpm: 20 words in roughly 6-12 s.
    expect(tl.lines[3]!.end).toBeGreaterThan(5);
    expect(tl.lines[3]!.end).toBeLessThan(12);
  });

  it('aligns the script to what whisper heard and fills the gaps', () => {
    const heard = [
      { w: ' Una', start: 0.1, end: 0.3 },
      { w: ' lavanderia', start: 0.3, end: 0.9 },
      { w: ' cuesta', start: 1.0, end: 1.3 },
      { w: ' euros.', start: 2.2, end: 2.6 },
    ];
    const a = alignWords(['Una', 'lavandería', 'cuesta', '60.000', 'euros.'], heard);
    expect(a[1]).toEqual({ start: 0.3, end: 0.9 });
    expect(a[3]).toBeNull();
    expect(a[4]).toEqual({ start: 2.2, end: 2.6 });
    const s = parseReelScript('id: x\ntitles: [a]\nlines: [{ text: "Una [lavandería] cuesta 60.000 euros." }]');
    const tl = voiceTimeline(s, heard, 3);
    const w = tl.lines[0]!.words;
    expect(w[3]!.start).toBeCloseTo(1.3, 3);
    expect(w[3]!.end).toBeCloseTo(2.2, 3);
    expect(tl.source).toBe('voice');
    expect(tl.duration).toBeGreaterThanOrEqual(3);
  });

  it('writes an SRT cue and a timed transcript line per script line', () => {
    const tl = estimateTimeline(parseReelScript(MINI));
    const srt = toSrt(tl);
    expect(srt.startsWith('1\n00:00:00,000 --> 00:00:0')).toBe(true);
    expect(srt).toContain('Una lavandería cuesta 60.000 euros.');
    expect(srt.match(/-->/g)!.length).toBe(4);
    const txt = toTranscriptTxt(tl, 'es');
    expect(txt).toContain('[0:00.0] Una lavandería cuesta 60.000 euros.');
    expect(txt).toContain('estimated pace');
  });

  it('makes short pops and a thud as 16-bit samples', () => {
    const pcm = sfxSamples([{ t: 0.1, kind: 'pop' }, { t: 0.5, kind: 'thud' }], 1);
    expect(pcm.length).toBe(48000);
    expect(Math.max(...pcm.subarray(4800, 5500))).toBeGreaterThan(1000);
    expect(Math.max(...pcm.subarray(0, 4700).map(Math.abs))).toBe(0);
  });

  it('typed() reveals characters over time', () => {
    expect(typed('hola', 0, 0.2, 10)).toBe('');
    expect(typed('hola', 0.2, 0.2, 10)).toBe('h');
    expect(typed('hola', 1, 0.2, 10)).toBe('hola');
  });
});

describe('reel generated voice (tts)', () => {
  const TTS = `
id: tts-test
titles: [a]
tts: { engine: elevenlabs, voice: abc123, speed: 1.1 }
lines:
  - text: Una [lavandería cara].
  - text: Cuesta 60.000 euros.
`;
  /** A fake ElevenLabs answer: 0.5 s of silent 24 kHz PCM and one timing per character of the text sent. */
  type Call = { url: string; body: Record<string, unknown>; headers: Record<string, string> };
  const fakeEleven = (calls: Call[]) =>
    async (url: string, init: { headers: Record<string, string>; body?: string }) => {
      const body = JSON.parse(init.body ?? '{}') as { text: string };
      calls.push({ url, body, headers: init.headers });
      const chars = [...body.text];
      const alignment = { characters: chars, character_start_times_seconds: chars.map((_, i) => i * 0.02), character_end_times_seconds: chars.map((_, i) => i * 0.02 + 0.02) };
      const json = { audio_base64: Buffer.alloc(24000).toString('base64'), alignment, normalized_alignment: null };
      return { ok: true, status: 200, json: async () => json, text: async () => '' };
    };
  const env = { ELEVENLABS_API_KEY: 'test-key' };

  it('sends plain text with key words in capitals, one line per line break', () => {
    expect(ttsText([{ text: 'Una [lavandería cara].' }, { text: 'Dime, ¿[madrugarías] hoy?' }])).toBe('Una LAVANDERÍA CARA.\nDime, ¿MADRUGARÍAS hoy?');
  });

  it('turns per-character timings into words', () => {
    const chars = [...'Hola  mundo\nya'];
    const w = alignmentToWords({ characters: chars, character_start_times_seconds: chars.map((_, i) => i * 0.1), character_end_times_seconds: chars.map((_, i) => i * 0.1 + 0.1) });
    expect(w).toEqual([
      { w: 'Hola', start: 0, end: 0.4 },
      { w: 'mundo', start: 0.6, end: 1.1 },
      { w: 'ya', start: 1.2, end: 1.4 },
    ]);
  });

  it('speaks each line with ElevenLabs, joins them with a pause and times the words from it', async () => {
    const s = parseReelScript(TTS);
    const dir = tmp();
    const calls: Call[] = [];
    const notes: string[] = [];
    expect(cachedVoice(s, dir)).toBeNull();
    const tl = await reelTimeline(s, { ffmpeg: 'ffmpeg', tts: { fetch: fakeEleven(calls), env } }, dir, notes);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain('/v1/text-to-speech/abc123/with-timestamps');
    expect(calls[0]!.headers['xi-api-key']).toBe('test-key');
    // One line per request, with its neighbour as context for a continuous read.
    expect(calls[0]!.body).toMatchObject({ text: 'Una LAVANDERÍA CARA.', next_text: 'Cuesta 60.000 euros.', model_id: 'eleven_v4', voice_settings: { speed: 1.1 } });
    expect(calls[0]!.body.previous_text).toBeUndefined();
    expect(calls[1]!.body).toMatchObject({ text: 'Cuesta 60.000 euros.', previous_text: 'Una LAVANDERÍA CARA.' });
    expect(tl.source).toBe('tts');
    // Line 1 is 0.5 s of audio, then the 0.3 s pause: "Cuesta" starts at 0.8 s.
    expect(tl.lines[1]!.words[0]!.start).toBeCloseTo(0.8, 3);
    expect(tl.lines[0]!.words.map((w) => w.hi)).toEqual([false, true, true]);
    expect(fs.statSync(path.join(dir, 'tts.wav')).size).toBe(44 + 2 * 24000 + Math.round(0.3 * 24000) * 2);
    expect(reelVoiceFile(s, dir)).toBe(path.join(dir, 'tts.wav'));
    expect(notes.join(' ')).toMatch(/2 of 2 lines spoken/);
    expect(cachedVoice(s, dir)!.lines[1]).toEqual({ start: 0.8, end: 1.3 });

    // Same script: no new request.
    const again = await speakScript(s, dir, { fetch: fakeEleven(calls), env });
    expect(again).toMatchObject({ cached: true, spoken: 0 });
    expect(again.durationS).toBeCloseTo(1.3, 3);
    expect(calls).toHaveLength(2);
    // One line edited: only that line is spoken again (credits), the other comes from the cache.
    const edited = { ...s, lines: [s.lines[0]!, { ...s.lines[1]!, text: 'Cuesta [80.000 euros].' }] };
    const r = await speakScript(edited, dir, { fetch: fakeEleven(calls), env });
    expect(calls).toHaveLength(3);
    expect(calls[2]!.body.text).toBe('Cuesta 80.000 EUROS.');
    expect(r.lines.map((l) => l.cached)).toEqual([true, false]);
    // A different speed changes every line's voice.
    await speakScript({ ...s, tts: { ...s.tts!, speed: 0.9 } }, dir, { fetch: fakeEleven(calls), env });
    expect(calls).toHaveLength(5);
  });

  it('a flash line gets the flash time added to the pause before it', () => {
    expect(ttsGaps({ tts: null, flashS: 0.4, lines: [{ text: 'a' }, { text: 'b', flash: true }, { text: 'c' }] })).toEqual([0, 0.3 + 0.4, 0.3]);
    expect(ttsGaps({ tts: null, lines: [{ text: 'a', pause: 1 }, { text: 'b' }] })).toEqual([0, 1]);
  });

  it('a recorded voice wins over tts; a missing key is a clear error', async () => {
    const s = parseReelScript(`${TTS}voice: videos/nope/missing.wav\n`);
    const calls: Call[] = [];
    expect(reelVoiceFile(s, tmp())).toMatch(/missing\.wav$/);
    await expect(reelTimeline(s, { ffmpeg: 'ffmpeg', tts: { fetch: fakeEleven(calls), env } }, tmp(), [])).rejects.toThrow(/voice-over not found/);
    expect(calls).toHaveLength(0);
    await expect(speakScript(parseReelScript(TTS), tmp(), { fetch: fakeEleven(calls), env: {} })).rejects.toThrow(/ELEVENLABS_API_KEY is not set/);
  });

  it('Gemini: wraps raw PCM in a WAV and leaves the timing to whisper', async () => {
    const s = parseReelScript(TTS.replace('engine: elevenlabs, voice: abc123, speed: 1.1', 'engine: gemini, voice: Kore, style: calm'));
    let sent: Record<string, unknown> = {};
    const fetch = async (url: string, init: { body?: string }) => {
      sent = { url, ...(JSON.parse(init.body ?? '{}') as object) };
      const json = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=24000', data: Buffer.alloc(48000).toString('base64') } }] } }] };
      return { ok: true, status: 200, json: async () => json, text: async () => '' };
    };
    const dir = tmp();
    const r = await speakScript(s, dir, { fetch, env: { GEMINI_API_KEY: 'k' } });
    expect(r.words).toBeNull();
    // Two lines of 1 s each and the pause between them.
    expect(r.durationS).toBeCloseTo(2.3, 3);
    expect(String(sent.url)).toContain('/models/gemini-3.8-flash-tts:generateContent');
    expect(JSON.stringify(sent)).toContain('"style":"calm"');
    expect(wavDurationS(fs.readFileSync(r.wav))).toBeCloseTo(2.3, 3);
  });
});

describe('reel frames', () => {
  const s = parseReelScript(MINI);
  const tl = estimateTimeline(s);
  const code = loadMascotCode('ingenio-empresario-anime');

  it('draws the page, caption, cards and mascot; a dark frame during the flash', async () => {
    const canvas = createCanvas(1080, 1920);
    const ctx = canvas.getContext('2d');
    const scene = new ReelScene(s, tl, code, ctx);
    expect(scene.notes).toEqual([]);
    const px = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
    const out = tmp();
    for (const t of [0, 0.5, 1.5, tl.lines[1]!.start + 1, tl.lines[2]!.start + 2.2, tl.lines[3]!.start + 1.5]) {
      scene.draw(ctx, t);
      fs.writeFileSync(path.join(out, `t${t.toFixed(2)}.png`), await canvas.encode('png'));
    }
    scene.draw(ctx, 0.5);
    expect(px(1070, 10)).toEqual([0xed, 0xe3, 0xcf]);
    // First caption word drawn in ink at the top-left from frame 0.
    scene.draw(ctx, 0);
    const cap = ctx.getImageData(80, 200, 200, 80).data;
    let ink = 0;
    for (let i = 0; i < cap.length; i += 4) if (cap[i]! < 80 && cap[i + 1]! < 80) ink++;
    expect(ink).toBeGreaterThan(200);
    // Mascot at the bottom-left: something other than the page there.
    scene.draw(ctx, 1);
    const m = ctx.getImageData(150, 1500, 260, 300).data;
    let other = 0;
    for (let i = 0; i < m.length; i += 4) if (m[i] !== 0xed || m[i + 1] !== 0xe3) other++;
    expect(other).toBeGreaterThan(5000);
    const flash = tl.lines[3]!;
    scene.draw(ctx, (flash.flashAt! + flash.start) / 2);
    expect(px(540, 960)).toEqual([0x1c, 0x24, 0x33]);
    expect(px(10, 10)).toEqual([0x1c, 0x24, 0x33]);
    console.log('reel frames:', out);
  });

  it('frames are a pure function of time', () => {
    const a = createCanvas(1080, 1920);
    const b = createCanvas(1080, 1920);
    new ReelScene(s, tl, code, a.getContext('2d')).draw(a.getContext('2d'), 2.37);
    const sb = new ReelScene(s, tl, code, b.getContext('2d'));
    sb.draw(b.getContext('2d'), 5);
    sb.draw(b.getContext('2d'), 2.37);
    expect(Buffer.from(a.getContext('2d').getImageData(0, 0, 1080, 1920).data).equals(Buffer.from(b.getContext('2d').getImageData(0, 0, 1080, 1920).data))).toBe(true);
  });

  it('card width: natural by default, the human width within the type range, the phone keeps its shape', () => {
    const card = (type: ReelCard['type'], w?: number) => CardSchema.parse({ type, ...(w === undefined ? {} : { w }) });
    expect(cardSize(card('bubble'))).toEqual({ w: 780, h: 230 });
    expect(cardSize(card('phone'))).toEqual({ w: 330, h: 620 });
    expect(cardWidth(card('bubble', 900))).toBe(900);
    expect(cardWidth(card('bubble', 1080))).toBe(CARD_MAX_W);
    expect(cardWidth(card('comment', 200))).toBe(CARD_WIDTH.comment.min);
    const phone = cardSize(card('phone', 495));
    expect(phone.w / phone.h).toBeCloseTo(330 / 620, 2);
    // The YAML keeps the width; a script without one parses as before.
    expect(parseReelScript('id: x\ntitles: [a]\nlines: [{ text: hola, cards: [{ type: stat, w: 960 }] }]').lines[0]!.cards[0]!.w).toBe(960);
    expect(s.lines[0]!.cards[0]!.w).toBeUndefined();
  });

  it('full-width cards line up instead of zig-zagging; long text stays inside its card', () => {
    const yaml = (w: string) => `
id: wide
titles: [a]
lines:
  - text: Pero esa inversión se recupera en cuatro o cinco años.
    pose: talk
    cards:
      - { type: bubble, label: "pensarás que", text: "tardas media vida en recuperarlo y además nunca vuelves a ver ese dinero otra vez"${w} }
      - { type: stat, label: "// recuperas", value: "4-5", unit: años${w} }
`;
    const canvas = createCanvas(1080, 1920);
    const ctx = canvas.getContext('2d');
    const natural = parseReelScript(yaml(''));
    const t = 2;
    const zig = new ReelScene(natural, estimateTimeline(natural), null, ctx).cardBoxes(t);
    expect(zig.map((b) => b.type)).toEqual(['bubble', 'stat']);
    expect(zig[0]!.x).not.toBeCloseTo(zig[1]!.x, 0); // today's look: left, then right
    const wide = parseReelScript(yaml(', w: 960'));
    const scene = new ReelScene(wide, estimateTimeline(wide), null, ctx);
    const boxes = scene.cardBoxes(t);
    for (const b of boxes) {
      expect(b.x).toBeCloseTo(60, 0);
      expect(b.w).toBeCloseTo(960 * b.k, 0);
    }
    // The bubble's long text is cut with "…" inside the card: nothing drawn right of it but the page.
    for (const sc of [new ReelScene(natural, estimateTimeline(natural), null, ctx), scene]) {
      sc.draw(ctx, t);
      const b = sc.cardBoxes(t)[0]!;
      const x0 = Math.ceil(b.x + b.w + 12);
      if (x0 >= 1080) continue;
      const px = ctx.getImageData(x0, Math.round(b.y), 1080 - x0, Math.round(b.h)).data;
      let off = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] !== 0xed || px[i + 1] !== 0xe3 || px[i + 2] !== 0xcf) off++;
      expect(off).toBe(0);
    }
  });

  it('clip cuts text with an ellipsis only when it does not fit', () => {
    const ctx = createCanvas(8, 8).getContext('2d');
    ctx.font = 'bold 40px Arial';
    expect(clip(ctx, 'hola', 500)).toBe('hola');
    const cut = clip(ctx, 'una frase demasiado larga para esta caja', 200);
    expect(cut.endsWith('…')).toBe(true);
    expect(ctx.measureText(cut).width).toBeLessThanOrEqual(200);
  });

  it('reports poses the mascot lacks', () => {
    const odd = parseReelScript('id: x\ntitles: [a]\nlines: [{ text: hola, pose: moonwalk }]');
    const scene = new ReelScene(odd, estimateTimeline(odd), code, createCanvas(8, 8).getContext('2d'));
    expect(scene.notes.join(' ')).toMatch(/moonwalk/);
  });
});

describe.skipIf(!ffmpeg)('reel render and export', () => {
  it('renders a short reel with sound and exports it with the project naming rule', async () => {
    const short = parseReelScript(`
id: short-test
project: demo
titles: ["Mi título [uno]", "Mi título dos"]
brand: ingenio-empresario-anime
lines:
  - text: Una [lavandería].
    pose: hook
    cards: [{ type: phone, text: "¿Sí o no?" }]
  - text: Comenta.
    pose: wave
    flash: true
tail: 0.3
`);
    const dir = tmp();
    const r = await renderReel(short, { ffmpeg: ffmpeg!, ffprobe }, path.join(dir, 'work'));
    expect(fs.existsSync(r.mp4)).toBe(true);
    expect(fs.statSync(r.poster).size).toBeGreaterThan(1000);
    expect(r.notes.join(' ')).toMatch(/no voice-over/);
    if (ffprobe) {
      const p = await exec(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'csv=p=0', r.mp4]);
      expect(p.stdout).toContain('video,1080,1920');
      expect(p.stdout).toContain('audio');
    }

    // Project without variations: the script's titles, numbered; a re-export keeps its number.
    const projects = path.join(dir, 'projects.json');
    fs.writeFileSync(projects, JSON.stringify({ projects: [{ id: 'demo', name: 'Demo', createdAt: '' }] }));
    const root = path.join(dir, 'exports');
    const e1 = exportReel({ render: r, script: short, exportsRoot: root, projectsFile: projects });
    expect(e1.row.name).toBe('1- Mi título uno');
    expect(fs.readdirSync(e1.dir).sort()).toEqual(['1- Mi título uno.jpg', '1- Mi título uno.mp4', '1- Mi título uno.srt', '1- Mi título uno.txt', 'reels.json']);
    const e2 = exportReel({ render: r, script: { ...short, id: 'other' }, exportsRoot: root, projectsFile: projects });
    expect(e2.row.name).toBe('2- Mi título dos');
    expect(exportReel({ render: r, script: short, exportsRoot: root, projectsFile: projects }).row.n).toBe(1);

    // A project with variations: they win over the script's titles.
    fs.writeFileSync(projects, JSON.stringify({ projects: [{ id: 'demo', name: 'Demo', createdAt: '', settings: { titleVariants: ['Var A', 'Var B', 'Var C'] } }] }));
    const e3 = exportReel({ render: r, script: { ...short, id: 'third' }, exportsRoot: root, projectsFile: projects });
    expect(e3.row.name).toBe('3- Var C');
    expect(() => exportReel({ render: r, script: { ...short, project: 'nope' }, exportsRoot: root, projectsFile: projects })).toThrow(/unknown project/);
  }, 120_000);
});
