import type { Profile } from './config.js';

/**
 * Per-project interest weights: what makes a moment worth a clip. Each topic scores 0-10, where 5
 * is the profile's normal strength, 0 turns it off and 10 doubles it.
 *
 * - expressiveness: how much loud, animated speech counts (audio energy + speech-rate spikes).
 * - hooks: the profile's attention words ("importante", "secreto", "nadie te dice"...).
 * - the other built-ins match their own word lists in the transcript; custom topics use only the
 *   words given. `keywords` on a built-in adds words to its list.
 */
export interface Interest {
  topic: string;
  weight: number;
  keywords?: string[];
}

interface BuiltinTopic {
  label: string;
  hint: string;
  keywords: string[];
  /** Match words exactly (no typo tolerance): place names are short and look like other words. */
  exact?: boolean;
  /** Also count numbers, amounts and percentages. */
  numbers?: boolean;
}

export const BUILTIN_TOPICS: Record<string, BuiltinTopic> = {
  expressiveness: { label: 'Expressiveness', hint: 'loud, animated, fast speech', keywords: [] },
  hooks: { label: 'Hooks', hint: 'the profile\'s attention words ("importante", "secreto", "nadie te dice")', keywords: [] },
  stories: {
    label: 'Stories',
    hint: 'personal stories and anecdotes',
    keywords: [
      'te cuento', 'os cuento', 'te voy a contar', 'una vez', 'me acuerdo', 'recuerdo', 'me pasó', 'la primera vez', 'de pequeño',
      'hace años', 'cuando era', 'cuando yo', 'mi padre', 'mi madre', 'mi abuelo', 'mi hermano', 'empecé', 'anécdota', 'historia',
      'once', 'i remember', 'when i was', 'my father', 'my mother', 'story', 'the first time',
    ],
  },
  facts: {
    label: 'Facts & numbers',
    hint: 'figures, amounts, percentages, data',
    numbers: true,
    keywords: ['por ciento', 'porcentaje', 'millones', 'millón', 'mil millones', 'dato', 'datos', 'estadística', 'percent', 'million', 'billion', 'data'],
  },
  economy: {
    label: 'Economy',
    hint: 'interest rates, inflation, markets, money examples',
    keywords: [
      'economía', 'económico', 'económica', 'inflación', 'interés', 'intereses', 'tipo de interés', 'tipos de interés', 'hipoteca', 'hipotecas',
      'rentabilidad', 'rentable', 'inversión', 'inversiones', 'invertir', 'inversor', 'inversores', 'mercado', 'mercados', 'precio', 'precios',
      'deuda', 'banco', 'bancos', 'crédito', 'préstamo', 'euros', 'dólares', 'pib', 'crecimiento', 'desarrollo', 'impuestos', 'salario',
      'alquiler', 'vivienda', 'inmobiliario', 'inmobiliaria', 'capital', 'beneficio', 'beneficios', 'dividendos', 'bolsa', 'devaluación',
      'moneda', 'recesión', 'crisis', 'financiación', 'apalancamiento', 'liquidez', 'revalorización', 'plusvalía',
      'economy', 'inflation', 'interest rate', 'mortgage', 'market', 'debt', 'investment', 'growth', 'taxes', 'dollars',
    ],
  },
  places: {
    label: 'Places',
    hint: 'countries, regions and cities',
    exact: true,
    keywords: [
      'españa', 'méxico', 'mexico', 'paraguay', 'uruguay', 'argentina', 'chile', 'perú', 'colombia', 'venezuela', 'ecuador', 'bolivia',
      'brasil', 'panamá', 'costa rica', 'guatemala', 'honduras', 'el salvador', 'nicaragua', 'cuba', 'república dominicana', 'puerto rico',
      'estados unidos', 'eeuu', 'canadá', 'portugal', 'francia', 'italia', 'alemania', 'reino unido', 'inglaterra', 'londres', 'irlanda',
      'suiza', 'andorra', 'dubái', 'dubai', 'emiratos', 'china', 'japón', 'india', 'rusia', 'europa', 'latinoamérica', 'latam', 'américa',
      'madrid', 'barcelona', 'valencia', 'sevilla', 'málaga', 'bilbao', 'zaragoza', 'alicante', 'murcia', 'mallorca', 'ibiza', 'canarias',
      'marbella', 'galicia', 'cataluña', 'andalucía', 'asturias', 'miami', 'nueva york', 'new york', 'florida', 'texas', 'california',
      'asunción', 'buenos aires', 'montevideo', 'santiago', 'lima', 'bogotá', 'medellín', 'ciudad de méxico', 'cancún', 'tulum',
      'guadalajara', 'monterrey', 'lisboa', 'parís', 'roma', 'berlín',
      'spain', 'united states', 'usa', 'germany', 'france', 'italy', 'london', 'europe',
    ],
  },
};

/** Today's behaviour: profile weights and keywords only. */
export const DEFAULT_INTERESTS: Interest[] = [
  { topic: 'expressiveness', weight: 5 },
  { topic: 'hooks', weight: 5 },
  { topic: 'stories', weight: 0 },
  { topic: 'facts', weight: 0 },
  { topic: 'economy', weight: 0 },
  { topic: 'places', weight: 0 },
];

/** A topic as the transcript detector uses it (weight 1 = normal strength). */
export interface TopicConfig {
  name: string;
  weight: number;
  keywords: string[];
  exact?: boolean;
  numbers?: boolean;
}

/** Built-ins in their fixed order first, then custom topics; missing built-ins take their default. */
export function normalizeInterests(list: Interest[] | undefined): Interest[] {
  const given = new Map((list ?? []).map((i) => [i.topic, i]));
  const builtins = DEFAULT_INTERESTS.map((d) => ({ ...d, ...(given.get(d.topic) ?? {}) }));
  const custom = (list ?? []).filter((i) => !(i.topic in BUILTIN_TOPICS));
  return [...builtins, ...custom];
}

const isDefault = (list: Interest[]) =>
  normalizeInterests(list).every((i) => {
    const d = DEFAULT_INTERESTS.find((x) => x.topic === i.topic);
    return d && d.weight === i.weight && !(i.keywords ?? []).length;
  });

/**
 * The profile with a project's interests applied: expressiveness scales the audio_energy weight
 * and the speech-rate share; every keyword topic becomes a weighted topic of the transcript
 * detector. With the default interests the profile comes back unchanged, so nothing is re-analysed.
 */
export function applyInterests(profile: Profile, list: Interest[] | undefined): Profile {
  if (!list || isDefault(list)) return profile;
  const interests = normalizeInterests(list);
  const expr = (interests.find((i) => i.topic === 'expressiveness')?.weight ?? 5) / 5;
  const detectors = { ...profile.detectors };
  if (detectors.audio_energy) detectors.audio_energy = { ...detectors.audio_energy, weight: detectors.audio_energy.weight * expr };
  const transcript = detectors.transcript;
  if (transcript) {
    const profileKeywords = Array.isArray(transcript.keywords) ? (transcript.keywords as string[]) : [];
    const topics: TopicConfig[] = interests
      .filter((i) => i.topic !== 'expressiveness' && i.weight > 0)
      .map((i) => {
        const b = BUILTIN_TOPICS[i.topic];
        const base = i.topic === 'hooks' ? profileKeywords : (b?.keywords ?? []);
        return { name: i.topic, weight: i.weight / 5, keywords: [...new Set([...base, ...(i.keywords ?? [])])], exact: b?.exact, numbers: b?.numbers };
      })
      .filter((t) => t.keywords.length || t.numbers);
    detectors.transcript = { ...transcript, topics, rate_weight: expr };
  }
  return { ...profile, detectors };
}
