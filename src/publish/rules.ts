import { variantFor, type ProjectSettings } from '../projects.js';
import { youtubeTitle } from './youtube.js';

const tags = (list: string[], mark: string) => list.map((t) => `${mark}${t}`).join(' ');

/** Fill {name} placeholders; unknown ones are left as typed. */
const fillTemplate = (tpl: string, values: Record<string, string>) => tpl.replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m);

/** Clip n's title variation with its own placeholders ({mentions}, {hashtags}, {project}) filled in. */
export function clipVariant(rules: ProjectSettings, n: number, clipTitle: string, project: string | null): string {
  const v = variantFor(rules, n, clipTitle);
  return fillTemplate(v, { mentions: tags(rules.mentions, '@'), hashtags: tags(rules.hashtags, '#'), project: project ?? '' }).replace(/\s+/g, ' ').trim();
}

/** Export file name (without extension) for clip number n: the project's exportName template. */
export function exportBaseName(rules: ProjectSettings, input: { n: number; title: string; project: string | null; video: string; date?: string }): string {
  const values: Record<string, string> = {
    n: String(input.n),
    title: input.title.trim(),
    variant: clipVariant(rules, input.n, input.title.trim(), input.project),
    mentions: tags(rules.mentions, '@'),
    hashtags: tags(rules.hashtags, '#'),
    description: '',
    project: input.project ?? '',
    video: input.video,
    date: (input.date ?? new Date().toISOString()).slice(0, 10),
  };
  return fillTemplate(rules.exportName, values).replace(/\s+/g, ' ').trim() || values.variant!;
}

export interface UploadInput {
  /** The clip title as edited in the upload dialog. */
  title: string;
  /** The clip's number in the project's export folder (picks its title variation); default 1. */
  n?: number;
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
  const n = input.n ?? 1;
  const values: { [k: string]: string; title: string } = {
    title: input.title.trim(),
    variant: clipVariant(rules, n, input.title.trim(), input.project),
    n: String(n),
    description: input.description.trim(),
    hashtags: tags(hashtags, '#'),
    mentions: tags(rules.mentions, '@'),
    project: input.project ?? '',
    video: input.video,
    date: (input.date ?? new Date().toISOString()).slice(0, 10),
  };
  const fill = (tpl: string) => tidy(fillTemplate(tpl, values));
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
