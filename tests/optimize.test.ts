import { describe, expect, it } from 'vitest';
import { editsToPatch, snapCut, sourceContext, type Edits } from '../src/optimize.js';

const w = (word: string, start: number, end: number) => ({ w: word, start, end, p: 1 });
// Three sentences: 10-12, 12.5-15, 20-24 s.
const WORDS = [w('Hola', 10, 11), w('amigos.', 11, 12), w('Hoy', 12.5, 13), w('ganamos.', 13, 15), w('Un', 20, 21), w('millón.', 21, 24)];
const NONE: Edits = { reasoning: '', start: null, end: null, reframe: null, title: null, headline: null, banner: null, introEnabled: null, introText: null, introContext: null, hookText: null, ctaText: null, captions: null, broll: null, brollHook: null };

describe('optimize', () => {
  it('shows the source around the clip with times, marking the sentences in the cut', () => {
    const ctx = sourceContext(WORDS, 12.4, 15.2, 100);
    expect(ctx.split('\n')).toEqual(['  [10.00-12.00] Hola amigos.', '▶ [12.50-15.00] Hoy ganamos.', '  [20.00-24.00] Un millón.']);
  });

  it('snaps a proposed cut to sentence edges and keeps it long enough', () => {
    expect(snapCut(WORDS, 12.2, 23.5, 100)).toEqual({ start: 12.4, end: 24.25 });
    // Too short after snapping: stretched to the minimum length.
    expect(snapCut(WORDS, 20.1, 21, 100)).toEqual({ start: 19.9, end: 27.9 });
  });

  it('turns edits into a clip PATCH with only what changes', () => {
    expect(editsToPatch(NONE, null)).toEqual({});
    const patch = editsToPatch({ ...NONE, reframe: 'face_track', title: '  Un millón en un año ', introEnabled: true, introContext: 'Uno.\n\nDos.\nTres.', ctaText: 'Sígueme', captions: false }, { start: 12.4, end: 24.25 });
    expect(patch).toEqual({ start: 12.4, end: 24.25, reframe: 'face_track', title: 'Un millón en un año', mascotIntro: { enabled: true, context: 'Uno.\nDos.' }, overlays: { ctaText: 'Sígueme', enabled: true }, captions: false });
    // A headline is set with text and removed with "".
    expect(editsToPatch({ ...NONE, headline: ' +1.000 a [Andorra] ' }, null)).toEqual({ headline: '+1.000 a [Andorra]' });
    expect(editsToPatch({ ...NONE, headline: '' }, null)).toEqual({ headline: null });
  });
});
