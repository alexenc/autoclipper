import readline from 'node:readline/promises';
import type { VideoEntry } from './catalog.js';

export class SelectionError extends Error {}

export type Selection =
  | { kind: 'selected'; entries: VideoEntry[] }
  | { kind: 'prompt' }
  | { kind: 'empty' };

/**
 * Match `--video` against, in order: exact filename, video_id (or a unique prefix of >= 6 chars),
 * 1-based catalog index (bare digits), then filename stem.
 */
export function matchVideo(entries: VideoEntry[], sel: string): VideoEntry {
  const s = sel.trim();
  const lower = s.toLowerCase();

  const byName = entries.find((e) => e.filename.toLowerCase() === lower);
  if (byName) return byName;

  const byId = entries.find((e) => e.videoId === lower);
  if (byId) return byId;
  if (lower.length >= 6) {
    const byPrefix = entries.filter((e) => e.videoId.startsWith(lower));
    if (byPrefix.length === 1) return byPrefix[0]!;
  }

  // Bare digits mean the index shown by `scan`; `2.mp4` still matches by filename above.
  if (/^\d+$/.test(s)) {
    const byIndex = entries.find((e) => e.index === Number(s));
    if (byIndex) return byIndex;
  }

  const byStem = entries.filter((e) => e.stem.toLowerCase() === lower);
  if (byStem.length === 1) return byStem[0]!;
  if (byStem.length > 1) {
    throw new SelectionError(`"${s}" is ambiguous: ${byStem.map((e) => e.filename).join(', ')}. Use the full filename.`);
  }

  throw new SelectionError(`No video matches "${s}". Run \`clipper scan\` to list filenames, ids and indexes.`);
}

/** Precedence: --all / --video flag, then the single available video, else ask. */
export function resolveSelection(entries: VideoEntry[], opts: { video?: string; all?: boolean }): Selection {
  if (opts.video && opts.all) throw new SelectionError('Use either --video or --all, not both.');
  if (entries.length === 0) return { kind: 'empty' };
  if (opts.all) return { kind: 'selected', entries };
  if (opts.video) return { kind: 'selected', entries: [matchVideo(entries, opts.video)] };
  if (entries.length === 1) return { kind: 'selected', entries };
  return { kind: 'prompt' };
}

export async function promptSelection(entries: VideoEntry[]): Promise<VideoEntry> {
  if (!process.stdin.isTTY) {
    throw new SelectionError(
      'Several videos found, no --video given, and stdin is not interactive. Pass --video <filename|video_id|index> or --all.',
    );
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const ans = (await rl.question(`Select a video [1-${entries.length}] (q to quit): `)).trim();
      if (ans.toLowerCase() === 'q') throw new SelectionError('Aborted.');
      const idx = Number(ans);
      const hit = Number.isInteger(idx) ? entries.find((e) => e.index === idx) : undefined;
      if (hit) return hit;
      console.log(`  "${ans}" is not a valid index.`);
    }
  } finally {
    rl.close();
  }
}
