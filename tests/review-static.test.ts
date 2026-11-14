import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * The review UI is one plain script: a `$('id')` for an element that isn't in index.html throws
 * at load time and silently kills every handler registered after it. Catch that here.
 */
const STATIC = path.join(import.meta.dirname, '..', 'src', 'review', 'static');
const html = fs.readFileSync(path.join(STATIC, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(STATIC, 'app.js'), 'utf8');

describe('review UI static files', () => {
  it('the script parses', () => {
    expect(() => new vm.Script(js, { filename: 'app.js' })).not.toThrow();
  });

  // Chrome can suppress native dialogs for the page ("prevent additional dialogs", background tabs):
  // prompt() then returns null and confirm() false without showing anything, so buttons silently die.
  it('asks through the in-page dialog, never native prompt/confirm/alert', () => {
    expect(js.match(/\b(?:window\.)?(?:prompt|confirm|alert)\(/g) ?? []).toEqual([]);
    expect(html).toContain('id="askDialog"');
  });

  it('every element the script looks up by a literal id exists in the page', () => {
    const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!));
    const used = new Set([...js.matchAll(/\$\('([\w-]+)'\)/g)].map((m) => m[1]!));
    expect([...used].filter((id) => !ids.has(id))).toEqual([]);
  });
});
