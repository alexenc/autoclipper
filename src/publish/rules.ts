import type { ProjectSettings } from '../projects.js';
import { youtubeTitle } from './youtube.js';

export interface UploadInput {
  /** The clip title as edited in the upload dialog. */
  title: string;
  description: string;
  /** Extra hashtags for this upload (with or without #). */
  tags: string[];
  project: string | null;
  video: string;
  /** ISO date (tests pin it). */
  date?: string;
}

export interface UploadTexts {
  youtube: { title: string; description: string; tags: string[]; titleCut: boolean };
  tiktok: { caption: string };
  hashtags: string[];
}

const tidy = (s: string) =>
  s
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/**
 * The final title / description / caption per platform: the project's templates filled in, its
 * hashtags merged with this upload's (deduplicated, project ones first). YouTube titles are cut to
 * 100 chars (titleCut says so) and #Shorts is added to the description when missing.
 */
export function applyUploadRules(rules: ProjectSettings, input: UploadInput): UploadTexts {
  const clean = (t: string) => t.replace(/^#+/, '').replace(/\s+/g, '').trim();
  const hashtags = [...new Set([...rules.hashtags, ...input.tags].map(clean).filter(Boolean))].slice(0, 30);
  const values: { [k: string]: string; title: string } = {
    title: input.title.trim(),
    description: input.description.trim(),
    hashtags: hashtags.map((t) => `#${t}`).join(' '),
    project: input.project ?? '',
    video: input.video,
    date: (input.date ?? new Date().toISOString()).slice(0, 10),
  };
  const fill = (tpl: string) => tidy(tpl.replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m));
  const rawTitle = fill(rules.youtubeTitle).replace(/\n/g, ' ') || values.title;
  const title = youtubeTitle(rawTitle);
  let description = fill(rules.youtubeDescription);
  if (!/#shorts\b/i.test(description)) description = tidy(`${description}\n\n#Shorts`);
  return {
    youtube: { title, description: description.slice(0, 5000), tags: hashtags, titleCut: title !== rawTitle.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim() },
    tiktok: { caption: fill(rules.tiktokCaption).slice(0, 2200) },
    hashtags,
  };
}
