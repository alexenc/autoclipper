import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { TtsSchema } from './tts.js';
import { deepMerge, isPlainObject, sha1, stableStringify } from './util.js';

export class ConfigError extends Error {}

/** Per-detector settings: a weight plus detector-specific keys. */
const DetectorConfig = z.object({ weight: z.number().min(0) }).passthrough();

/**
 * Mascot overlay variations per moment of a clip (src/overlays.ts draws them). Kept here so the
 * profile schema can check names without loading the canvas code.
 */
export const OVERLAY_VARIANTS = {
  /** Second 0: the mascot flies in and says the hook. */
  intro: ['cometa', 'meteoro', 'espiral', 'rebote'],
  /** Mid-clip, near the key moment: asks for a comment. */
  mid: ['asomo', 'salto', 'pensando'],
  /** The last seconds: call to action (follow, comment, save). */
  outro: ['saludo', 'fiesta', 'senala'],
} as const;
export type OverlayMoment = keyof typeof OVERLAY_VARIANTS;

/** 'rotate' (varied per clip, stable across re-renders), 'none', or one variation by name. */
const overlayVariant = (moment: OverlayMoment) =>
  z
    .string()
    .refine((v) => v === 'rotate' || v === 'none' || (OVERLAY_VARIANTS[moment] as readonly string[]).includes(v), {
      message: `must be rotate, none or one of ${OVERLAY_VARIANTS[moment].join(', ')}`,
    })
    .default('rotate');

/**
 * Animated intro presets drawn over the clip's first 1-4 s (src/intro_anim.ts), picked in the
 * Animations studio and the clip panel. Kept here so the schema can check names without the canvas code.
 */
export const INTRO_ANIM_PRESETS = ['retencion'] as const;
export type IntroAnimPreset = (typeof INTRO_ANIM_PRESETS)[number];

/**
 * Hand-overs from the mascot intro to the clip (src/mascot_intro.ts). The first three are punchy
 * (zoom punch + push with a whip blur + white flash + whoosh, PUNCH_FX); the rest are plain ffmpeg xfades.
 */
export const INTRO_TRANSITIONS = ['punchslide', 'whipup', 'flashzoom', 'zoomin', 'fade', 'fadeblack', 'circleopen', 'wipeup', 'slideup', 'smoothup', 'pixelize'] as const;
export type IntroTransition = (typeof INTRO_TRANSITIONS)[number];

/**
 * The two mascot intro looks: `sticker` (the silent 1.5-3 s pre-roll, src/mascot_intro.ts) and
 * `narrated` (a 4-8 s mini-reel in the explainer-reel look where the mascot says the hook and what
 * the clip is about with an ElevenLabs voice, src/narrated_intro.ts).
 */
export const INTRO_STYLES = ['sticker', 'narrated'] as const;
export type IntroStyle = (typeof INTRO_STYLES)[number];

/**
 * The narrated intro's illustrations (src/intro_illustration.ts), the cartoon in the page's empty
 * middle: tree (crops: chopped, falls, money bursts out), house (real estate), chart (growth),
 * money (the fallback: the title's number counting up, or a money bag).
 */
export const ILLUSTRATION_KINDS = ['tree', 'house', 'chart', 'money'] as const;
export type IllustrationKind = (typeof ILLUSTRATION_KINDS)[number];
/** auto = picked from the title's words; none = the empty page (the look before illustrations). */
export const ILLUSTRATION_CHOICES = ['auto', 'none', ...ILLUSTRATION_KINDS] as const;
export type IllustrationChoice = (typeof ILLUSTRATION_CHOICES)[number];

/** Texts by language code (es, en...); one is picked per clip, in rotation. */
const overlayTexts = (defaults: Record<string, string[]>) => z.record(z.array(z.string().min(1).max(120)).min(1)).default(defaults);

export const ProfileSchema = z.object({
  name: z.string(),
  language: z.string().nullable().default(null),
  detectors: z.record(DetectorConfig),
  fusion: z
    .object({
      window_s: z.number().positive().default(5),
      min_peak_distance_s: z.number().positive().default(30),
    })
    .default({}),
  boundaries: z
    .object({
      /** transcript: start/end on sentence and pause boundaries; fixed: peak - pre_s .. peak + post_s; auto: transcript when available. */
      mode: z.enum(['auto', 'transcript', 'fixed']).default('auto'),
      pre_s: z.number().min(0).default(10),
      post_s: z.number().min(0).default(5),
      min_len_s: z.number().positive().default(8),
      max_len_s: z.number().positive().default(45),
      /** Preferred length in transcript mode; boundaries closer to it score slightly higher. */
      target_len_s: z.number().positive().optional(),
      snap_to_scene_cut: z.boolean().default(true),
      top_n: z.number().int().positive().default(10),
    })
    .default({}),
  judge: z.object({ enabled: z.boolean().default(false) }).passthrough().default({}),
  reframe: z
    .object({ strategy: z.enum(['blur_pad', 'ball_track', 'face_track', 'action_track', 'split', 'split_face']).default('blur_pad') })
    .passthrough()
    .default({}),
  captions: z
    .object({
      enabled: z.boolean().default(true),
      style: z.string().default('bold_center'),
      /** Colour for important words, #RRGGBB. */
      highlight_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#FFE600'),
      /** Roughly this share of caption lines get one highlighted word. */
      highlight_ratio: z.number().min(0).max(1).default(0.4),
      max_words_per_line: z.number().int().min(1).max(8).default(3),
      font: z.string().default('Arial Black'),
      font_size: z.number().positive().default(78),
      /** Distance of the text baseline from the bottom edge (px at 1080x1920); keeps clear of TikTok/Shorts UI. */
      margin_v: z.number().min(0).default(560),
      uppercase: z.boolean().default(false),
    })
    .default({}),
  broll: z
    .object({
      /** Stock cutaways over the video at topic words (per-clip switch in the review UI). */
      enabled: z.boolean().default(false),
      max_inserts: z.number().int().min(0).max(10).default(3),
      duration_s: z.number().min(1).max(6).default(2.5),
      /** Minimum time between two cutaways. */
      min_gap_s: z.number().min(1).default(8),
      /** No noun-timed cutaway before this (the hook cutaway below is placed on purpose). */
      skip_start_s: z.number().min(0).default(1.5),
      /**
       * A retention cutaway right after the opening line (2-3 s by default), on top of max_inserts.
       * It shows the most relevant noun spoken then, else in the first seconds, else in the whole clip;
       * clips with no matching noun get none.
       */
      hook: z
        .object({
          enabled: z.boolean().default(true),
          start_s: z.number().min(0).default(2),
          end_s: z.number().min(0.5).default(3),
        })
        .default({}),
      /** Caption size multiplier while a cutaway is on screen (captions also move to the centre). */
      caption_scale: z.number().min(1).max(2.5).default(1.4),
      /** How much a spoken verb outranks a noun when picking cutaway moments and footage ("verbs first, then nouns"). */
      verb_bonus: z.number().min(0).max(5).default(1),
      /**
       * What can trigger a cutaway, grouped by concept: nouns (ES + EN, singular and plural; matched
       * exactly, accent/case-insensitive) and verbs (Spanish infinitives are conjugated automatically:
       * "invertir" also matches "invertimos", "invertí", "invertirla"...; list irregular forms like
       * "invierto" too; English verbs also match -s/-ed/-ing). A concept matches stock clips tagged with
       * it (Pixabay tags / query, e.g. "mortgage") best, then any clip of its stock topic.
       */
      concepts: z
        .record(z.object({ topic: z.string(), nouns: z.array(z.string()).default([]), verbs: z.array(z.string()).default([]) }))
        .default({
          money: { topic: 'money', nouns: ['dinero', 'plata', 'pasta', 'efectivo', 'billete', 'billetes', 'euro', 'euros', 'dólar', 'dólares', 'money', 'cash', 'banknote', 'banknotes', 'dollar', 'dollars', 'currency'], verbs: ['cobrar', 'gastar', 'spend', 'spent'] },
          coins: { topic: 'money', nouns: ['moneda', 'monedas', 'coin', 'coins'], verbs: [] },
          savings: { topic: 'money', nouns: ['ahorro', 'ahorros', 'hucha', 'savings', 'piggy bank'], verbs: ['ahorrar', 'save'] },
          investment: { topic: 'investing', nouns: ['inversión', 'inversiones', 'inversor', 'inversores', 'cartera', 'carteras', 'fondo', 'fondos', 'fondo indexado', 'fondos indexados', 'activo', 'activos', 'investment', 'investments', 'investor', 'investors', 'portfolio', 'fund', 'funds', 'asset', 'assets'], verbs: ['invertir', 'invierto', 'inviertes', 'invierte', 'invierten', 'invirtió', 'invirtieron', 'invirtiendo', 'invierta', 'inviertan', 'invest'] },
          profit: { topic: 'money', nouns: ['rentabilidad', 'beneficio', 'beneficios', 'ganancia', 'ganancias', 'rendimiento', 'dividendo', 'dividendos', 'profit', 'profits', 'return', 'returns', 'dividend'], verbs: ['ganar', 'rentar', 'earn', 'gain', 'win', 'won'] },
          wealth: { topic: 'money', nouns: ['millón', 'millones', 'millonario', 'millonarios', 'riqueza', 'patrimonio', 'fortuna', 'million', 'millions', 'millionaire', 'wealth', 'fortune'], verbs: ['enriquecer', 'enriquecerse'] },
          bank: { topic: 'money', nouns: ['banco', 'bancos', 'bank', 'banks'], verbs: ['financiar', 'finance'] },
          market: { topic: 'investing', nouns: ['bolsa', 'mercado', 'mercados', 'acciones', 'acción', 'bursátil', 'gráfico', 'gráficos', 'índice', 'índices', 'trader', 'traders', 'stock market', 'stock exchange', 'wall street', 'market', 'stocks', 'shares', 'chart', 'charts', 'trading'], verbs: ['cotizar', 'especular', 'trade', 'traded'] },
          payment: { topic: 'money', nouns: ['pago', 'pagos', 'factura', 'facturas', 'impuesto', 'impuestos', 'payment', 'payments', 'bill', 'bills', 'tax', 'taxes'], verbs: ['pagar', 'pagué', 'pague', 'paguen', 'pagues', 'pay', 'paid'] },
          deal: { topic: 'houses', nouns: ['compra', 'compras', 'venta', 'ventas', 'operación', 'operaciones', 'purchase', 'sale', 'deal'], verbs: ['comprar', 'vender', 'buy', 'bought', 'sell', 'sold'] },
          contract: { topic: 'business', nouns: ['contrato', 'contratos', 'firma', 'escritura', 'escrituras', 'notario', 'contract', 'contracts', 'signature', 'deed'], verbs: ['firmar', 'sign'] },
          house: { topic: 'houses', nouns: ['casa', 'casas', 'hogar', 'vivienda', 'viviendas', 'chalet', 'house', 'houses', 'home', 'homes'], verbs: ['habitar'] },
          apartment: { topic: 'houses', nouns: ['piso', 'pisos', 'apartamento', 'apartamentos', 'apartment', 'apartments', 'flat', 'flats'], verbs: [] },
          building: { topic: 'houses', nouns: ['edificio', 'edificios', 'inmueble', 'inmuebles', 'propiedad', 'propiedades', 'obra', 'obras', 'construcción', 'reforma', 'reformas', 'building', 'buildings', 'property', 'properties', 'construction'], verbs: ['construir', 'construyo', 'construye', 'construyen', 'construyó', 'construyendo', 'reformar', 'rehabilitar', 'build', 'built', 'renovate'] },
          real_estate: { topic: 'houses', nouns: ['inmobiliaria', 'inmobiliarias', 'sector inmobiliario', 'mercado inmobiliario', 'real estate'], verbs: [] },
          rent: { topic: 'houses', nouns: ['alquiler', 'alquileres', 'inquilino', 'inquilinos', 'renta', 'rent', 'tenant', 'tenants'], verbs: ['alquilar', 'arrendar', 'rent', 'lease'] },
          mortgage: { topic: 'houses', nouns: ['hipoteca', 'hipotecas', 'préstamo', 'préstamos', 'mortgage', 'mortgages', 'loan', 'loans'], verbs: ['hipotecar', 'prestar', 'endeudar', 'endeudarse', 'borrow', 'lend'] },
          keys: { topic: 'houses', nouns: ['llave', 'llaves', 'key', 'keys'], verbs: ['mudar', 'mudarse', 'entrar', 'move'] },
          city: { topic: 'houses', nouns: ['ciudad', 'ciudades', 'barrio', 'barrios', 'city', 'cities', 'neighborhood'], verbs: [] },
          problem: { topic: 'frustration', nouns: ['problema', 'problemas', 'problem', 'problems'], verbs: ['complicar', 'struggle'] },
          stress: { topic: 'frustration', nouns: ['estrés', 'ansiedad', 'preocupación', 'preocupaciones', 'agobio', 'stress', 'anxiety', 'worry'], verbs: ['preocupar', 'preocuparse', 'estresar', 'agobiar', 'sufrir', 'worry', 'suffer'] },
          failure: { topic: 'frustration', nouns: ['fracaso', 'fracasos', 'error', 'errores', 'fallo', 'fallos', 'failure', 'mistake', 'mistakes'], verbs: ['fracasar', 'fallar', 'equivocar', 'equivocarse', 'arruinar', 'fail', 'ruin'] },
          fear: { topic: 'frustration', nouns: ['miedo', 'miedos', 'riesgo', 'riesgos', 'fear', 'risk', 'risks'], verbs: ['temer', 'arriesgar', 'fear', 'risk'] },
          loss: { topic: 'frustration', nouns: ['pérdida', 'pérdidas', 'deuda', 'deudas', 'crisis', 'quiebra', 'loss', 'losses', 'debt', 'debts'], verbs: ['perder', 'pierdo', 'pierdes', 'pierde', 'pierden', 'pierda', 'quebrar', 'lose', 'lost'] },
          frustration: { topic: 'frustration', nouns: ['frustración', 'frustration'], verbs: ['frustrar', 'frustrate'] },
          success: { topic: 'happiness', nouns: ['éxito', 'éxitos', 'logro', 'logros', 'success', 'achievement'], verbs: ['triunfar', 'lograr', 'conseguir', 'consigo', 'consigues', 'consigue', 'consiguen', 'consiguió', 'consiguieron', 'consiguiendo', 'consiga', 'alcanzar', 'succeed', 'achieve'] },
          happiness: { topic: 'happiness', nouns: ['felicidad', 'alegría', 'happiness', 'joy'], verbs: ['disfrutar', 'alegrar', 'enjoy'] },
          celebration: { topic: 'happiness', nouns: ['celebración', 'fiesta', 'celebration', 'party'], verbs: ['celebrar', 'brindar', 'celebrate', 'toast'] },
          freedom: { topic: 'happiness', nouns: ['libertad', 'jubilación', 'freedom', 'retirement'], verbs: ['jubilar', 'jubilarse', 'liberar', 'retire'] },
          dream: { topic: 'happiness', nouns: ['sueño', 'sueños', 'dream', 'dreams'], verbs: ['soñar', 'sueña', 'sueñan', 'sueñas', 'dream'] },
          goal: { topic: 'happiness', nouns: ['meta', 'metas', 'objetivo', 'objetivos', 'goal', 'goals'], verbs: [] },
          meeting: { topic: 'business', nouns: ['reunión', 'reuniones', 'socio', 'socios', 'equipo', 'empresa', 'empresas', 'negocio', 'negocios', 'cliente', 'clientes', 'acuerdo', 'meeting', 'team', 'company', 'business', 'client', 'partner', 'handshake'], verbs: ['reunir', 'reunirse', 'negociar', 'emprender', 'contratar', 'colaborar', 'negotiate', 'hire', 'meet', 'met', 'partner'] },
          technology: { topic: 'technology', nouns: ['tecnología', 'plataforma', 'plataformas', 'aplicación', 'app', 'internet', 'ordenador', 'móvil', 'tokenización', 'technology', 'platform', 'computer', 'smartphone'], verbs: ['digitalizar', 'programar', 'descargar', 'automatizar', 'digitize', 'download', 'automate'] },
          crypto: { topic: 'crypto', nouns: ['bitcoin', 'bitcoins', 'btc', 'ethereum', 'cripto', 'criptos', 'criptomoneda', 'criptomonedas', 'criptoactivo', 'criptoactivos', 'blockchain', 'token', 'tokens', 'satoshi', 'satoshis', 'halving', 'maximalista', 'maximalistas', 'wallet', 'crypto', 'cryptocurrency', 'cryptocurrencies', 'altcoin', 'altcoins'], verbs: ['minar', 'tokenizar', 'hodlear', 'mine', 'mined', 'tokenize'] },
          growth: { topic: 'growth', nouns: ['crecimiento', 'subida', 'revalorización', 'plusvalía', 'plusvalías', 'growth', 'increase', 'rise', 'appreciation'], verbs: ['crecer', 'crezco', 'subir', 'aumentar', 'escalar', 'revalorizar', 'revalorizarse', 'duplicar', 'multiplicar', 'grow', 'grew', 'rise', 'rose', 'increase', 'scale', 'double'] },
          time: { topic: 'time', nouns: ['reloj', 'plazo', 'plazos', 'futuro', 'calendario', 'clock', 'deadline', 'future', 'calendar'], verbs: ['esperar', 'tardar', 'wait'] },
          family: { topic: 'family', nouns: ['familia', 'familias', 'hijo', 'hijos', 'hija', 'hijas', 'padres', 'niños', 'herencia', 'family', 'kids', 'children', 'parents', 'inheritance'], verbs: ['heredar', 'criar', 'inherit'] },
          travel: { topic: 'travel', nouns: ['viaje', 'viajes', 'vacaciones', 'playa', 'avión', 'aeropuerto', 'travel', 'trip', 'vacation', 'beach', 'airport'], verbs: ['viajar', 'volar', 'vuelo', 'explorar', 'fly', 'flew', 'explore'] },
          work: { topic: 'work', nouns: ['trabajo', 'trabajos', 'empleo', 'sueldo', 'sueldos', 'salario', 'salarios', 'nómina', 'jefe', 'oficina', 'job', 'jobs', 'salary', 'boss', 'office', 'paycheck'], verbs: ['trabajar', 'currar', 'work'] },
          learning: { topic: 'learning', nouns: ['formación', 'curso', 'cursos', 'libro', 'libros', 'conocimiento', 'educación', 'universidad', 'course', 'book', 'books', 'education', 'knowledge'], verbs: ['aprender', 'estudiar', 'enseñar', 'formarse', 'learn', 'study', 'teach', 'taught'] },
          legal: { topic: 'legal', nouns: ['ley', 'leyes', 'gobierno', 'regulación', 'normativa', 'abogado', 'abogados', 'juez', 'tribunal', 'law', 'laws', 'government', 'regulation', 'lawyer', 'judge', 'court'], verbs: ['regular', 'legislar', 'demandar', 'regulate', 'sue'] },
        }),
    })
    .default({}),
  music: z
    .object({
      enabled: z.boolean().default(false),
      /** "auto" (varied per clip) or a file name from music/tracks.json. */
      track: z.string().default('auto'),
      /**
       * Mean bed level (dBFS) with nobody speaking; ducked a further ~10 dB under speech. Projects
       * and clips can raise or lower it (review UI). -35.7 = 30% louder than the first default (-38).
       */
      volume_db: z.number().min(-60).max(-10).default(-35.7),
      fade_s: z.number().min(0).max(5).default(1),
    })
    .default({}),
  /**
   * The brand mascot as an animated layer over the finished clip (on top of captions): it flies in
   * at second 0 with the hook in a speech bubble, comes back mid-clip asking for a comment, and
   * closes with a call to action. Off by default; per-clip switches count only with `per_clip`.
   */
  overlays: z
    .object({
      enabled: z.boolean().default(false),
      /**
       * Honour a clip's own on/off (clips.json `overlays.enabled`). false (default since 2026-11-04,
       * when the review UI's switch was removed) = `enabled` decides for every clip, so clips switched
       * on earlier don't keep them.
       */
      per_clip: z.boolean().default(false),
      /** brands/<brand>/mascot/mascot.js draws the character (poses fly/land are used when it has them). */
      brand: z.string().regex(/^[a-z0-9-]+$/).default('ingenio-empresario-v2b'),
      intro: z
        .object({
          enabled: z.boolean().default(true),
          variant: overlayVariant('intro'),
          /** On screen from 0 s; the bubble is fully readable by ~0.8 s and stays until the exit. */
          duration_s: z.number().min(1.5).max(5).default(3),
        })
        .default({}),
      mid: z
        .object({
          enabled: z.boolean().default(true),
          variant: overlayVariant('mid'),
          duration_s: z.number().min(1.5).max(5).default(2.6),
          /** Shorter clips get no mid-clip appearance. */
          min_clip_s: z.number().min(5).default(18),
          texts: overlayTexts({
            es: ['¿Tú qué harías? Te leo en [comentarios]', '¿Sí o no? [Coméntalo]', '¿Lo sabías? Comenta [SÍ o NO]'],
            en: ['What would you do? Tell me [below]', 'Yes or no? [Comment] below', 'Did you know? Comment [YES or NO]'],
          }),
        })
        .default({}),
      outro: z
        .object({
          enabled: z.boolean().default(true),
          variant: overlayVariant('outro'),
          /** Stays until the clip ends. */
          duration_s: z.number().min(1.5).max(5).default(3),
          texts: overlayTexts({
            es: ['Sigue para más [ideas que dan dinero]', '[Guárdalo] para cuando lo necesites', '[Comenta] qué harías tú'],
            en: ['Follow for more [ideas that make money]', '[Save this] for later', '[Comment] what you would do'],
          }),
        })
        .default({}),
    })
    .default({}),
  /**
   * Mascot intro (src/mascot_intro.ts): a 1.5-3 s pre-roll before the clip. The mascot flies in
   * next to the clip's topic in big text (on screen from the first frame), lands, then the reel
   * hands over to the clip with a quick transition; the clip starts duration - transition_s later.
   * Off by default; per-clip switches count only with `per_clip`. When it's on, the
   * overlay intro at second 0 (`overlays.intro`) is skipped so the mascot doesn't open twice.
   */
  mascot_intro: z
    .object({
      enabled: z.boolean().default(false),
      /** Honour a clip's own on/off (clips.json `mascotIntro.enabled`); false (default) = `enabled` decides for every clip. */
      per_clip: z.boolean().default(false),
      /** The first of these brands with a mascot draws it (colours/font from brands/<brand>/tokens.json when present). */
      brands: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1).default(['ingenio-empresario-v3', 'ingenio-empresario-v2b']),
      /** Whole intro, transition included. */
      duration_s: z.number().min(1.5).max(3).default(2),
      /**
       * The pose the mascot holds while presenting the topic (after it lands), by name from the
       * brand's mascot.js POSES. Missing in the mascot: talk, then point, then idle.
       */
      pose: z.string().regex(/^[a-z0-9_-]+$/).default('talk'),
      /**
       * punchslide (default): the intro punches in and is pushed off to the left by the clip, with a
       * whip blur, a white flash and a whoosh. whipup: the same, upwards. flashzoom: zoom through a
       * flash. The others are soft ffmpeg xfades (circleopen: the clip opens in a circle).
       */
      transition: z.enum(INTRO_TRANSITIONS).default('punchslide'),
      transition_s: z.number().min(0.1).max(0.8).default(0.3),
      /** Behind mascot and text: the clip's first frame blurred and darkened, or the brand colour. */
      background: z.enum(['frame', 'brand']).default('frame'),
      /**
       * A short "ding" when the mascot lands (and a whoosh on the punchy hand-overs); none = silent.
       * The music bed (if any) plays under the intro either way.
       */
      sound: z.enum(['ding', 'none']).default('ding'),
      /** sticker (default: the silent pre-roll above) | narrated (the mascot speaks the hook + context; `narrated` below). Each clip can pick its own. */
      style: z.enum(INTRO_STYLES).default('sticker'),
      /**
       * The narrated intro (src/narrated_intro.ts): the explainer-reel look (page, caption building
       * word by word, big words, a card, the mascot narrating), voiced by ElevenLabs. Its length is the
       * voice's (aim 4-7 s); `duration_s` and `pose` above are for the sticker only.
       */
      narrated: z
        .object({
          /** The first of these brands with a mascot narrates (the reels' anime mascot first). */
          brands: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1).default(['ingenio-empresario-anime', 'ingenio-empresario-v2b']),
          /**
           * Voice when the brand has none of its own (brands/<brand>/mascot/voice.json, set from the review UI)
           * and `voices` has none for the clip's language: ElevenLabs "Raquel", young and bright, Spain Spanish (es-ES).
           */
          voice: TtsSchema.default({ engine: 'elevenlabs', voice: '1eHrpOW5l98cxiSRjbzJ', speed: 1.1, stability: 0.45, style: '0.35' }),
          /** Voice per clip language (whisper's code, "en"), over `voice`: English keeps ElevenLabs "Jessica". */
          voices: z
            .record(z.string().regex(/^[a-z]{2}$/), TtsSchema)
            .default({ en: { engine: 'elevenlabs', voice: 'cgSgspJ2msm6clMCkdW9', speed: 1.1, stability: 0.45, style: '0.35' } }),
          /** Silence after the voice before the hand-over starts, so it never runs into the speaker. */
          gap_s: z.number().min(0).max(0.6).default(0.15),
          /** Poses (mascot POSES names) for the hook line, the context line(s) and the hand-over. */
          poses: z
            .object({ hook: z.string().default('hook'), context: z.string().default('present'), handover: z.string().default('point') })
            .default({}),
          /**
           * The cartoon in the page's empty middle while no card is up (src/intro_illustration.ts):
           * auto (default) = picked from the title's words (crops -> tree, real estate -> house,
           * growth -> chart, else money); a kind forces it; none = the empty page. Each clip can pick its own.
           */
          illustration: z.enum(ILLUSTRATION_CHOICES).default('auto'),
        })
        .default({}),
    })
    .default({}),
  /**
   * Animated intro over the speaker (src/intro_anim.ts), from frame 0 with no delay: the first
   * spoken line as kinetic text (numbers, money and places stressed), a punch-in on the video and
   * the project's mandatory items (mentions, YouTube channel). Normal captions start where it ends.
   * Off by default ('none'); each clip can pick a preset in the review UI.
   */
  intro_anim: z
    .object({
      preset: z.enum(['none', ...INTRO_ANIM_PRESETS]).default('none'),
      /** Length bounds; the intro ends at the first sentence end inside them. */
      min_s: z.number().min(1).max(4).default(1),
      max_s: z.number().min(1).max(4).default(4),
      /** A fixed length instead of the first sentence end (null = auto). */
      duration_s: z.number().min(1).max(4).nullable().default(null),
      /** Punch-in on the video at frame 0 and on stressed words (1 = none). */
      zoom: z.number().min(1).max(1.5).default(1.15),
      /** Show the project's mentions and YouTube channel during the intro. */
      items: z.boolean().default(true),
    })
    .default({}),
  whisper: z
    .object({
      model: z.string().default('ggml-large-v3-turbo.bin'),
      /** whisper.cpp DTW preset for better word timings (matches the model). */
      dtw: z.string().nullable().default('large.v3.turbo'),
      /**
       * Initial prompt. A short, well-punctuated text in the spoken language makes whisper keep
       * punctuating (on a Spanish podcast: 1 sentence end per ~11 words vs ~145 without).
       * "auto" = built-in prompt for the profile/sidecar language; null = none.
       */
      prompt: z.string().nullable().default('auto'),
      /**
       * Text context carried between 30 s windows (whisper.cpp -mc). 0 = none, so every window is
       * conditioned on the prompt; otherwise punctuation decays over long files (measured on a 2 h
       * podcast: 1 sentence end per 19 words in the first 10 min, 1 per 100-900 afterwards). -1 = unlimited.
       */
      max_context: z.number().int().min(-1).default(0),
    })
    .default({}),
});
export type Profile = z.infer<typeof ProfileSchema>;

/** Sidecar `videos/<stem>.yaml`: `profile` picks the base profile; every other key overrides it. */
const SidecarSchema = z.object({ profile: z.string().optional() }).passthrough();
export type Sidecar = z.infer<typeof SidecarSchema>;

export const DEFAULT_PROFILE = 'generic';

function readYaml(file: string): unknown {
  try {
    return YAML.parse(fs.readFileSync(file, 'utf8')) ?? {};
  } catch (err) {
    throw new ConfigError(`Could not parse ${file}: ${(err as Error).message}`);
  }
}

function formatZodError(err: z.ZodError, source: string): string {
  const lines = err.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
  return `Invalid config (${source}):\n${lines.join('\n')}`;
}

export function listProfiles(profilesDir: string): string[] {
  if (!fs.existsSync(profilesDir)) return [];
  return fs
    .readdirSync(profilesDir)
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => f.slice(0, -'.yaml'.length))
    .sort();
}

export function readSidecar(file: string): Sidecar {
  const raw = readYaml(file);
  const res = SidecarSchema.safeParse(raw);
  if (!res.success) throw new ConfigError(formatZodError(res.error, file));
  return res.data;
}

export function configHash(value: unknown): string {
  return sha1(stableStringify(value)).slice(0, 12);
}

export interface ResolvedConfig {
  profile: Profile;
  profileName: string;
  /** Where the profile name came from. */
  profileSource: 'cli' | 'sidecar' | 'default';
  sidecarPath: string | null;
  hash: string;
}

export function resolveConfig(opts: {
  profilesDir: string;
  profileFlag?: string;
  sidecarPath?: string | null;
}): ResolvedConfig {
  const sidecar = opts.sidecarPath ? readSidecar(opts.sidecarPath) : {};
  const { profile: sidecarProfile, ...overrides } = sidecar;

  const profileName = opts.profileFlag ?? sidecarProfile ?? DEFAULT_PROFILE;
  const profileSource = opts.profileFlag ? 'cli' : sidecarProfile ? 'sidecar' : 'default';

  const file = path.join(opts.profilesDir, `${profileName}.yaml`);
  if (!fs.existsSync(file)) {
    const available = listProfiles(opts.profilesDir).join(', ') || '(none)';
    throw new ConfigError(`Profile "${profileName}" not found at ${file}. Available: ${available}`);
  }
  const base = readYaml(file);
  if (!isPlainObject(base)) throw new ConfigError(`${file} must contain a YAML mapping`);

  const merged = deepMerge(base, overrides);
  const res = ProfileSchema.safeParse(merged);
  const source = opts.sidecarPath ? `${file} + ${opts.sidecarPath}` : file;
  if (!res.success) throw new ConfigError(formatZodError(res.error, source));

  return {
    profile: res.data,
    profileName,
    profileSource,
    sidecarPath: opts.sidecarPath ?? null,
    hash: configHash(res.data),
  };
}
