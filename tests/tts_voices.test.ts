import { describe, expect, it } from 'vitest';
import { isSpainSpanish, listVoices } from '../src/tts.js';

/** Fake ElevenLabs: the account's voices and the library's es-ES voices; records the URLs asked. */
function fakeEleven(urls: string[], opts: { libraryFails?: boolean } = {}) {
  const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json, text: async () => '' });
  return async (url: string) => {
    urls.push(url);
    if (url.endsWith('/v1/voices')) {
      return ok({
        voices: [
          { voice_id: 'jessica', name: 'Jessica', category: 'premade', labels: { accent: 'american', gender: 'female' } },
          { voice_id: 'raquel', name: 'Raquel', category: 'professional', labels: { accent: 'peninsular', gender: 'female' } },
          { voice_id: 'latina', name: 'Valentina', category: 'professional', labels: { accent: 'latin american' } },
          { voice_id: 'vague', name: 'Vague', category: 'professional', labels: { accent: 'spanish' } },
          { voice_id: 'verified', name: 'Verified', category: 'premade', labels: {}, verified_languages: [{ language: 'es', locale: 'es-ES', accent: 'peninsular' }] },
        ],
      });
    }
    if (url.includes('/v1/shared-voices')) {
      if (opts.libraryFails) return { ok: false, status: 401, json: async () => ({}), text: async () => 'unauthorized' };
      return ok({
        voices: [
          { voice_id: 'raquel', name: 'Raquel', accent: 'peninsular', locale: 'es-ES', gender: 'female', age: 'young' },
          { voice_id: 'lucia', name: 'Lucía', accent: 'peninsular', locale: 'es-ES', gender: 'female', age: 'young', descriptive: 'bright', preview_url: 'https://example.com/l.mp3' },
          { voice_id: 'mex', name: 'Mex', accent: 'mexican', locale: 'es-MX' },
        ],
      });
    }
    throw new Error(`unexpected ${url}`);
  };
}

const env = { ELEVENLABS_API_KEY: 'k' };

describe('ElevenLabs voices for Spanish are Spain Spanish', () => {
  it('knows a Spain voice by its locale or accent, never by a bare "spanish" or a Latin American accent', () => {
    expect(isSpainSpanish({ locale: 'es-ES' })).toBe(true);
    expect(isSpainSpanish({ locale: 'es_es' })).toBe(true);
    expect(isSpainSpanish({ labels: { accent: 'Peninsular' } })).toBe(true);
    expect(isSpainSpanish({ accent: 'andalusian' })).toBe(true);
    expect(isSpainSpanish({ labels: { accent: 'castilian spanish' } })).toBe(true);
    expect(isSpainSpanish({ verified_languages: [{ language: 'es', locale: 'es-ES' }] })).toBe(true);
    expect(isSpainSpanish({ labels: { accent: 'spanish' } })).toBe(false);
    expect(isSpainSpanish({ labels: { accent: 'latin american' } })).toBe(false);
    expect(isSpainSpanish({ accent: 'mexican', locale: 'es-MX' })).toBe(false);
    expect(isSpainSpanish({ verified_languages: [{ language: 'en', accent: 'spain' }] })).toBe(false);
  });

  it('lang "es": the account Spain voices first, then the library es-ES ones, no duplicates', async () => {
    const urls: string[] = [];
    const v = await listVoices('elevenlabs', { fetch: fakeEleven(urls), env, language: 'es' });
    expect(v.map((x) => x.id)).toEqual(['raquel', 'verified', 'lucia']);
    expect(v[0]).toMatchObject({ source: 'account', labels: 'professional · peninsular · female' });
    expect(v[2]).toMatchObject({ source: 'library', name: 'Lucía', labels: 'library · peninsular · es-ES · female · young · bright', previewUrl: 'https://example.com/l.mp3' });
    const q = new URL(urls[1]!).searchParams;
    expect([q.get('language'), q.get('locale')]).toEqual(['es', 'es-ES']);
  });

  it('a failing library leaves the account Spain voices; other languages list every account voice once', async () => {
    expect((await listVoices('elevenlabs', { fetch: fakeEleven([], { libraryFails: true }), env, language: 'es' })).map((x) => x.id)).toEqual(['raquel', 'verified']);
    const urls: string[] = [];
    expect((await listVoices('elevenlabs', { fetch: fakeEleven(urls), env, language: 'en' })).map((x) => x.id)).toEqual(['jessica', 'raquel', 'latina', 'vague', 'verified']);
    expect((await listVoices('elevenlabs', { fetch: fakeEleven(urls), env })).length).toBe(5);
    expect(urls.every((u) => u.endsWith('/v1/voices'))).toBe(true);
  });
});
