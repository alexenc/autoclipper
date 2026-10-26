import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { deepMerge, isPlainObject, sha1, stableStringify } from './util.js';

export class ConfigError extends Error {}

/** Per-detector settings: a weight plus detector-specific keys. */
const DetectorConfig = z.object({ weight: z.number().min(0) }).passthrough();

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
    .object({ strategy: z.enum(['blur_pad', 'ball_track', 'face_track']).default('blur_pad') })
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
