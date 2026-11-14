import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { ProfileSchema } from '../src/config.js';
import { introAudioSource, type IntroRender } from '../src/mascot_intro.js';
import {
  contextLines,
  draftContext,
  ensureNarratedIntro,
  estimateNarratedS,
  hookTail,
  introContext,
  loadBrandVoice,
  loadPickedHooks,
  narratedScript,
  pickedHookFor,
  saveBrandVoice,
  talkPhase,
  topicWords,
  voiceEnvelope,
  type NarratedSpec,
  type OfficeHook,
} from '../src/narrated_intro.js';
import type { Clip } from '../src/boundaries.js';
import { loadMascotCode } from '../src/overlays.js';
import { clipNarratedIntro, narratedIntroWithSource, type PipelineContext } from '../src/pipeline.js';
import { projectSettings } from '../src/projects.js';
import { estimateTimeline } from '../src/reel.js';
import { ReelScene } from '../src/reel_scene.js';
import type { ReframePlan } from '../src/reframe/base.js';
import { renderArgs } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-narrated-'));
const ffmpeg = findBinary('ffmpeg');
const BRAND = 'ingenio-empresario-anime';
const code = loadMascotCode(BRAND);

const spec = (over: Partial<NarratedSpec> = {}): NarratedSpec => ({
  kind: 'narrated',
  brand: BRAND,
  language: 'es',
  hook: 'Cuánto cuesta montar una [lavandería]',
  context: ['Escucha lo que dice sobre [inversión] y [Europa].'],
  voice: { engine: 'elevenlabs', voice: 'voice1', speed: 1.1 },
  transition: 'punchslide',
  transitionS: 0.3,
  gapS: 0.15,
  poses: { hook: 'hook', context: 'present', handover: 'point' },
  palette: null,
  ...over,
});

/** 16-bit mono WAV: `silenceS` of silence then `toneS` of a loud 220 Hz tone. */
function wav(rate: number, silenceS: number, toneS: number): Buffer {
  const n = Math.round((silenceS + toneS) * rate);
  const pcm = Buffer.alloc(n * 2);
  for (let i = Math.round(silenceS * rate); i < n; i++) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * 16000), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8, 'ascii');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii');
  head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

describe('narrated intro: script', () => {
  it('drafts the context from the clip keywords (written as the transcript writes them), else from what is said', () => {
    const said = 'Yo creo que en Europa la inversión en vivienda va a seguir siendo muy segura.';
    expect(topicWords(['speech 0.70', '"inversión"', '"siempre"', '"europa"', '"vivienda"'], 'Dónde invertir en [vivienda]', said)).toEqual(['inversión', 'Europa']);
    expect(draftContext({ language: 'es', hook: 'Dónde invertir en [vivienda]', reasons: ['"inversión"', '"europa"', '"mercado"'], said })).toBe('Habla de [inversión] y [Europa].');
    expect(draftContext({ language: 'en', hook: 'x', reasons: ['"markets"', '"europe"', '"housing"'], said: '' })).toBe("It's about [markets] and [europe].");
    // A "claim… twist" hook: the spoken hook is the claim, the twist is the context (unless the hook already says it).
    const banner = 'En qué [lugar invertir] en vivienda los próximos años… y qué comprar en el más arriesgado';
    expect(hookTail(banner)).toBe('Y qué comprar en el más arriesgado.');
    expect(hookTail('Dos palabras… y nada')).toBeNull();
    expect(draftContext({ language: 'es', hook: 'En qué [lugar invertir] en vivienda los próximos años', banner, reasons: ['"inversión"', '"europa"'], said })).toBe('Y qué comprar en el más arriesgado.');
    expect(draftContext({ language: 'es', hook: banner, banner, reasons: ['"inversión"', '"europa"'], said })).toBe('Habla de [inversión] y [Europa].');
    expect(draftContext({ language: 'es', hook: 'x', reasons: [], said })).toBe('Yo creo que en Europa la inversión en vivienda va a seguir…');
    expect(draftContext({ language: 'es', hook: 'x', reasons: [], said: '' })).toBe('Mira lo que viene.');
    expect(contextLines(' una  línea \n\n otra \n tercera')).toEqual(['una línea', 'otra']);
    expect(contextLines(null)).toEqual([]);
  });

  it('is a reel script: the hook first with big words, the context with a checklist of its key words, the brand voice, no music', () => {
    const s = narratedScript(spec());
    expect(s.lines.map((l) => [l.text, l.pose])).toEqual([
      ['Cuánto cuesta montar una [lavandería]', 'hook'],
      ['Escucha lo que dice sobre [inversión] y [Europa].', 'present'],
    ]);
    expect(s.lines[0]!.big).toBe('[lavandería]');
    expect(s.lines[1]!.cards).toMatchObject([{ type: 'checklist', label: '// en este clip', items: ['inversión', 'Europa'] }]);
    expect(s).toMatchObject({ brand: BRAND, music: 'none', tts: { engine: 'elevenlabs', voice: 'voice1', speed: 1.1 }, sfx: true });
    // A long first bracket stays in the caption only; no context = the hook alone.
    expect(narratedScript(spec({ hook: 'Los [cuatro lugares donde invierten los que saben]', context: [] })).lines.map((l) => l.big)).toEqual([undefined]);
    // A context line without key words: its last words big, "?" marks on a teaser, no card.
    const teaser = narratedScript(spec({ context: ['Y qué comprar en el más arriesgado.'] })).lines[1]!;
    expect(teaser).toMatchObject({ big: '[más arriesgado]', qmarks: true, cards: [] });
    expect(narratedScript(spec({ context: ['Lo cuenta todo.'] })).lines[1]).toMatchObject({ big: '[cuenta todo]', qmarks: false });
    expect(estimateNarratedS(spec())).toBeGreaterThan(3);
    expect(estimateNarratedS(spec())).toBeLessThan(8);
  });

  it('defaults to the sticker look with a female ElevenLabs voice for the narrated one: Spain Spanish, English kept', () => {
    const p = ProfileSchema.parse({ name: 'x', detectors: {} });
    expect(p.mascot_intro.style).toBe('sticker');
    expect(p.mascot_intro.narrated).toMatchObject({
      brands: [BRAND, 'ingenio-empresario-v2b'],
      gap_s: 0.15,
      voice: { engine: 'elevenlabs', voice: '1eHrpOW5l98cxiSRjbzJ' },
      voices: { en: { engine: 'elevenlabs', voice: 'cgSgspJ2msm6clMCkdW9' } },
    });
    // The shipped podcast profile says the same.
    const podcast = ProfileSchema.parse(YAML.parse(fs.readFileSync(path.join('profiles', 'podcast.yaml'), 'utf8')));
    expect(podcast.mascot_intro.narrated.voice.voice).toBe('1eHrpOW5l98cxiSRjbzJ');
    expect(podcast.mascot_intro.narrated.voices.en!.voice).toBe('cgSgspJ2msm6clMCkdW9');
  });

  it("takes the context line from the clip's own lines, else its picked hook's (the hook writer's), else the draft", () => {
    const hook = (over: Partial<OfficeHook>): OfficeHook => ({ id: 'hook_a', text: 'Dónde invertir en vivienda… y qué evitar', title: '[4 lugares] para invertir en vivienda', status: 'picked', introContext: 'Uno crece [demasiado rápido].\nY te dice cuál.', ...over });
    const draft = () => 'Habla de [inversión] y [Europa].';
    expect(introContext({ own: 'Mi línea.', hook: hook({}), draft })).toEqual({ lines: ['Mi línea.'], from: 'own' });
    expect(introContext({ own: '  \n ', hook: hook({}), draft })).toEqual({ lines: ['Uno crece [demasiado rápido].', 'Y te dice cuál.'], from: 'hook', hookId: 'hook_a' });
    expect(introContext({ own: null, hook: hook({ introContext: '' }), draft })).toEqual({ lines: ['Habla de [inversión] y [Europa].'], from: 'draft' });
    expect(introContext({ hook: null, draft })).toMatchObject({ from: 'draft' });
    // Switched off: no lines at all, whatever the clip, the hook or the draft would say.
    expect(introContext({ own: 'Mi línea.', off: true, hook: hook({}), draft })).toEqual({ lines: [], from: 'off' });

    // The clip's hook: the picked one whose text or title is its banner (no brackets, case or accents); the one for this video wins.
    const hooks = [hook({ id: 'hook_old' }), hook({ id: 'hook_mine', forWhat: 'c04743 · clip #6 (work/7270fa200582, approved)' }), hook({ id: 'hook_later', forWhat: 'work/aaaaaaaaaaaa' })];
    expect(pickedHookFor(hooks, { texts: ['4 LUGARES para invertir en vivienda'], videoId: '7270fa200582', clipId: 'c04743' })?.id).toBe('hook_mine');
    expect(pickedHookFor(hooks, { texts: ['4 lugares para invertir en vivienda'] })?.id).toBe('hook_later');
    expect(pickedHookFor(hooks, { texts: ['Otro gancho'] })).toBeNull();

    // Read from the office brain: only picked hooks with a context line; a missing brain is no hook.
    const dir = tmp();
    const brain = path.join(dir, 'brain.json');
    fs.writeFileSync(brain, JSON.stringify({ hooks: [hook({ id: 'hook_p' }), hook({ id: 'hook_r', status: 'rejected' }), hook({ id: 'hook_n', introContext: undefined })] }));
    expect(loadPickedHooks(brain).map((h) => h.id)).toEqual(['hook_p']);
    expect(loadPickedHooks(path.join(dir, 'none.json'))).toEqual([]);
  });

  it('a narrated clip says its picked hook\'s context line unless the clip has its own', () => {
    const dir = tmp();
    const brain = path.join(dir, 'brain.json');
    const banner = 'Los [4 lugares] donde invertir en vivienda';
    fs.writeFileSync(brain, JSON.stringify({ hooks: [{ id: 'hook_x', text: 'Cuatro sitios seguros', title: banner, status: 'picked', introContext: 'Y uno con [letra pequeña].' }] }));
    const ctx = {
      video: { videoId: '7270fa200582' },
      profile: ProfileSchema.parse({ name: 'x', detectors: {}, language: 'es', mascot_intro: { style: 'narrated' } }),
      workDir: dir,
      project: { id: null, name: null, settings: projectSettings(null) },
      officeBrain: brain,
    } as unknown as PipelineContext;
    const clip = { id: 'c00010', start: 0, end: 30, peak: 10, score: 1, title: 't', banner, status: 'pending', reasons: [] } as unknown as Clip;
    const on = { enabled: true };
    expect(narratedIntroWithSource(ctx, clip, on)).toMatchObject({ spec: { context: ['Y uno con [letra pequeña].'] }, contextFrom: 'hook', contextHook: 'hook_x' });
    expect(clipNarratedIntro(ctx, clip, { ...on, context: 'Mi propia línea.' })!.context).toEqual(['Mi propia línea.']);
    expect(narratedIntroWithSource(ctx, { ...clip, banner: 'Otro gancho distinto' }, on)).toMatchObject({ contextFrom: 'draft', contextHook: null });
    // Context off: the hook alone, shorter, even with the clip's own lines kept for later.
    const off = narratedIntroWithSource(ctx, clip, { ...on, context: 'Mi propia línea.', contextOff: true })!;
    expect(off).toMatchObject({ spec: { context: [] }, contextFrom: 'off', contextHook: null });
    expect(narratedScript(off.spec).lines).toHaveLength(1);
    expect(estimateNarratedS(off.spec)).toBeLessThan(estimateNarratedS(clipNarratedIntro(ctx, clip, on)!));
    // The voice follows the clip's language (no brand voice.json here): Spain Spanish, English as before.
    if (!fs.existsSync(path.join('brands', BRAND, 'mascot', 'voice.json'))) {
      expect(clipNarratedIntro(ctx, clip, on)!.voice.voice).toBe('1eHrpOW5l98cxiSRjbzJ');
      const en = { ...ctx, profile: ProfileSchema.parse({ name: 'x', detectors: {}, language: 'en', mascot_intro: { style: 'narrated' } }) } as PipelineContext;
      expect(clipNarratedIntro(en, clip, on)!.voice.voice).toBe('cgSgspJ2msm6clMCkdW9');
    }
  });

  it("keeps the mascot's own voice next to it, validated", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, 'chispa', 'mascot'), { recursive: true });
    expect(loadBrandVoice('chispa', dir)).toBeNull();
    expect(saveBrandVoice('chispa', { engine: 'elevenlabs', voice: 'abc', speed: 1.05 }, dir)).toMatchObject({ voice: 'abc', speed: 1.05 });
    expect(loadBrandVoice('chispa', dir)).toMatchObject({ engine: 'elevenlabs', voice: 'abc', speed: 1.05 });
    expect(() => saveBrandVoice('chispa', { engine: 'elevenlabs', voice: 'bad id!' }, dir)).toThrow(/voice/);
    expect(() => saveBrandVoice('nomascot', { engine: 'elevenlabs', voice: 'abc' }, dir)).toThrow(/no mascot/);
    saveBrandVoice('chispa', null, dir);
    expect(loadBrandVoice('chispa', dir)).toBeNull();
  });
});

describe('narrated intro: the mascot talks with the voice', () => {
  it('opens the mouth once per syllable while a word is said and holds still between words', () => {
    const ph = talkPhase([
      { text: 'Hola', start: 0.1, end: 0.4 },
      { text: 'amigos', start: 0.6, end: 1.0 },
    ]);
    expect(ph(0)).toBeCloseTo(2 / 14);
    expect(ph(0.4)).toBeCloseTo(4 / 14); // "Ho-la": 2 syllables
    expect(ph(0.5)).toBeCloseTo(4 / 14); // the gap: no mouth movement
    expect(ph(0.8)).toBeCloseTo(5.5 / 14);
    expect(ph(2)).toBeCloseTo(9 / 14); // "a-mi-gos": 3, skipping the loop's breath + blink
    // A long run of syllables never plays the shut parts of the loop (ends, mid-loop breath).
    const long = talkPhase([{ text: 'a '.repeat(40).trim().replace(/ /g, '-'), start: 0, end: 10 }]);
    for (let t = 0; t < 10; t += 0.013) {
      const p = long(t) % 1;
      expect(p >= 2 / 14 - 1e-9 && p <= 12 / 14 + 1e-9 && !(p > 6 / 14 + 1e-9 && p < 8 / 14 - 1e-9)).toBe(true);
    }
  });

  it('follows the loudness of the voice track', () => {
    const env = voiceEnvelope(wav(24000, 0.5, 0.5), 30);
    expect(env.length).toBe(30);
    expect(Math.max(...env.slice(0, 14))).toBeLessThan(0.05);
    expect(Math.min(...env.slice(20))).toBeGreaterThan(0.6);
  });

  it.skipIf(!code)('talks in a line, gestures between lines and points at the clip after the voice, and shows the whole hook from frame 0', () => {
    const s = narratedScript(spec());
    const tl = estimateTimeline(s);
    const ctx = createCanvas(1080, 1920).getContext('2d');
    const end = tl.lines[1]!.end;
    const narrator = { talkPhase: talkPhase(tl.lines.flatMap((l) => l.words)), level: () => 0.5, handoverAt: end, handoverPose: 'point' };
    const scene = new ReelScene(s, tl, code, ctx, { readAhead: 'line', narrator });
    expect(scene.narratorPose(tl.lines[0]!.start + 0.2, narrator)).toMatchObject({ pose: 'talk', state: 'talk' });
    expect(scene.narratorPose((tl.lines[0]!.end + tl.lines[1]!.start) / 2, narrator)).toMatchObject({ pose: 'present', state: 'gesture' });
    expect(scene.narratorPose(end + 0.1, narrator)).toMatchObject({ pose: 'point', state: 'handover' });
    // Frame 0: every caption row of the hook is already drawn (muted read-ahead), not just its first word.
    const ink = (c: SKRSContext2D) => {
      const d = c.getImageData(80, 200, 900, 200).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i]! < 0xd0) n++;
      return n;
    };
    scene.draw(ctx, 0);
    const whole = ink(ctx);
    const word = new ReelScene(s, tl, code, ctx, { readAhead: 'word' });
    word.draw(ctx, 0);
    expect(whole).toBeGreaterThan(ink(ctx) * 2);
  });
});

describe('narrated intro: render', () => {
  const card = { x: 0, y: 0, w: 1080, h: 608 };
  const plain = { kind: 'filter', strategy: 'blur_pad', filtergraph: '[0:v]fps=30,scale=1080:1920,setsar=1,format=yuv420p[v]', card } as unknown as ReframePlan;

  it('mixes the intro voice from 0 and cuts it with a fade where the clip starts', () => {
    const intro: IntroRender = { file: 'C:\\w\\o\\c1-narrated-k.mp4', duration: 5.45, transition: 'punchslide', transitionS: 0.3, background: 'brand', backgroundColor: '#EDE3CF', dingAt: null, whooshAt: 5.04, audio: true };
    const args = renderArgs('src.mp4', { id: 'c1', start: 10, end: 40 }, plain, 'out.mp4', { intro, voiceChannels: 1 });
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain("movie='C\\:/w/o/c1-narrated-k.mp4'");
    expect(graph).toContain("amovie='C\\:/w/o/c1-narrated-k.mp4',aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=out:st=5.070:d=0.080,atrim=0:5.150[ivoice]");
    expect(graph).toContain('adelay=delays=5150:all=1[amain]');
    expect(graph).toMatch(/\[amain\]\[ivoice\]\[whoosh\]amix=inputs=3/);
    expect(args[args.indexOf('-t', args.indexOf('-filter_complex')) + 1]).toBe('35.150');
    expect(introAudioSource('a.mp4', 0.05)).toContain('afade=t=out:st=0.000:d=0.050');
  });

  it.skipIf(!ffmpeg || !code)('speaks the lines once (cached after), times the intro to the voice + gap + hand-over', async () => {
    const dir = tmp();
    const calls: string[] = [];
    // Fake ElevenLabs: 1 s per line (0.2 s silence, then a tone) and one timing per character over 0.2-0.9 s.
    const fetch = async (_url: string, init: { body?: string }) => {
      const body = JSON.parse(init.body ?? '{}') as { text: string };
      calls.push(body.text);
      const chars = [...body.text];
      const at = (i: number) => 0.2 + (0.7 * i) / chars.length;
      const alignment = { characters: chars, character_start_times_seconds: chars.map((_, i) => at(i)), character_end_times_seconds: chars.map((_, i) => at(i + 1)) };
      const pcm = readData(wav(24000, 0.2, 0.8));
      return { ok: true, status: 200, json: async () => ({ audio_base64: pcm.toString('base64'), alignment }), text: async () => '' };
    };
    const tools = { ffmpeg: ffmpeg!, tts: { fetch, env: { ELEVENLABS_API_KEY: 'test-key' } } };
    const r = await ensureNarratedIntro(spec(), dir, 'c1', code!, tools);
    expect(calls).toEqual(['Cuánto cuesta montar una LAVANDERÍA', 'Escucha lo que dice sobre INVERSIÓN y EUROPA.']);
    expect(r.spoken).toBe(2);
    // Line 2 starts after line 1 (1 s) + its 0.25 s pause; its last word ends 0.9 s in.
    expect(r.voiceEnd).toBeCloseTo(1 + 0.25 + 0.9, 2);
    expect(r.duration).toBeCloseTo(r.voiceEnd + 0.15 + 0.3, 2);
    expect(fs.existsSync(r.file)).toBe(true);
    const probe = await exec(ffmpeg!, ['-hide_banner', '-i', r.file]);
    expect(probe.stderr).toMatch(/Video: h264.*1080x1920/);
    expect(probe.stderr).toMatch(/Audio: aac/);
    // Same spec: the file is reused. New context: only that line is spoken again, the old file goes.
    expect(await ensureNarratedIntro(spec(), dir, 'c1', code!, tools)).toMatchObject({ file: r.file, spoken: 0 });
    const r2 = await ensureNarratedIntro(spec({ context: ['Y lo que [gana].'] }), dir, 'c1', code!, tools);
    expect(r2.spoken).toBe(1);
    expect(calls.length).toBe(3);
    expect(fs.existsSync(r.file)).toBe(false);
    // No context: the hook alone, from the cache; the voice ends with the hook and the hand-over follows it.
    const r3 = await ensureNarratedIntro(spec({ context: [] }), dir, 'c1', code!, tools);
    expect(r3.spoken).toBe(0);
    expect(r3.voiceEnd).toBeCloseTo(0.9, 2);
    expect(r3.duration).toBeCloseTo(r3.voiceEnd + 0.15 + 0.3, 2);
  }, 120_000);
});

/** The PCM samples of a WAV built by wav() (after its 44-byte header). */
const readData = (b: Buffer) => b.subarray(44);
