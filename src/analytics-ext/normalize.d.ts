/** Types for normalize.js (plain JS so the Chrome extension needs no build step). */

export type Platform = 'tiktok' | 'youtube';
export type FileKind = 'overview' | 'retention' | 'traffic' | 'raw' | 'metrics';

export interface Listing {
  video_id: string | null;
  caption: string | null;
  post_date: string | null;
  post_time?: string | null;
  length_s: number | null;
  thumbnail?: string | null;
  stats_href?: string | null;
  list_row?: ListRow | null;
}

/** What a content-list row showed (counts under their column headers; null when not found). */
export interface ListRow {
  caption_shown: string | null;
  date_shown: string | null;
  length_shown: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
}

export type ListCount = 'views' | 'likes' | 'comments';
export interface Span {
  left: number;
  right: number;
}

export interface Metrics {
  platform: string;
  video_id: string | null;
  clip_name: string | null;
  post_date: string | null;
  captured_at: string;
  age_days: number | null;
  length_s: number | null;
  views: number | null;
  avg_view_duration_s: number | null;
  avg_pct_viewed: number | null;
  stayed_1s_pct: number | null;
  stayed_3s_pct: number | null;
  viewed_vs_swiped_pct: number | null;
  completion_pct: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  follows_gained: number | null;
  traffic_sources: Record<string, number | null> | null;
  retention_curve: [number, number][] | null;
  pair_hint: { post_date: string | null; post_time: string | null; length_s: number | null; caption: string | null };
  list_row: ListRow | null;
}

export type JsonKeys = Partial<Record<string, string[]>>;

export const METRIC_FIELDS: string[];
export const JSON_KEYS: Record<Platform, JsonKeys>;
export const TEXT_LABELS: Record<string, { kind: string; labels: string[]; section?: string[] }>;
export const TRAFFIC_LABELS: Record<Platform, Record<string, string[]>>;
export const TRAFFIC_HEADINGS: string[];
export const RETENTION_HEADINGS: string[];

export function parseCount(text: unknown): number | null;
export function parsePercent(text: unknown): number | null;
export function parseDuration(text: unknown): number | null;
export function localDate(now: Date): string;
export function pendingPlatforms(lastRun: Partial<Record<string, string | null>> | null | undefined, today: string): Platform[];
export function parsePostDate(text: unknown, now?: Date): string | null;
export function ageDays(postDate: string | null | undefined, now: Date): number | null;
export function readText(platform: string, pageText: string): Record<string, unknown>;
export function findNumber(rawJsons: unknown[], keys: string[] | undefined): number | null;
export function findCurve(rawJsons: unknown[], keys: string[] | undefined): [number, number][] | null;
export function parseTooltip(text: string | null | undefined, t: number): number | null;
export function detectWall(url: string, pageText?: string, hasCaptchaElement?: boolean): string | null;
export function toMetrics(
  platform: string,
  rawJsons: unknown[],
  pageText: string,
  listing: Partial<Listing> | null,
  opts?: { now?: Date; tooltips?: Record<number, string | null>; jsonKeys?: JsonKeys },
): Metrics;
export const LIST_COLUMNS: Record<ListCount, string[]>;
export function countsByColumn(
  columns: Partial<Record<string, Span | null>> | null | undefined,
  cells: (Span & { text: string })[] | null | undefined,
): Record<ListCount, string | null>;
export function listingFromRow(
  row: {
    id?: string | null;
    statsHref?: string | null;
    title?: string | null;
    lines?: string[];
    thumbnail?: string | null;
    thumbText?: string | null;
    dateText?: string | null;
    columns?: Partial<Record<string, Span | null>> | null;
    countCells?: (Span & { text: string })[] | null;
  },
  now?: Date,
): Listing & { list_row: ListRow };
export function matchRow<T extends Partial<Listing>>(domRow: Partial<Listing> | null | undefined, items: T[] | null | undefined): T | null;

export interface ListSummary {
  seen: number;
  parsed: number;
  noId: number;
  noDate: number;
  tooNew: number;
  olderThanLastRun: number;
  eligible: number;
  nextEligibleDate: string | null;
}
export function stripQuery(url: unknown): string;
export function shiftDate(ymd: string, days: number): string;
export const LIST_DATE_RE: RegExp;
export function listingsFromJson(platform: string, json: unknown, now?: Date): Listing[];
export function mergeListing(fromJson: Listing | null | undefined, fromDom: Listing | null | undefined): Listing | null;
export function eligibleListings<T extends Partial<Listing>>(listings: T[], now: Date, minAge: number, boundary?: string | null): (T & { age_days: number })[];
export const MIN_AGE_DAYS: number;
export function minAgeFor(ignoreAge: unknown): number;
export function eligibleClips<T extends Partial<Listing>>(listings: T[], now: Date, minAge: number, maxClips: unknown, boundary?: string | null): (T & { age_days: number })[];
export const AGE_RULE_OFF: string;
export function listSummary(listings: Partial<Listing>[], now: Date, minAge: number, boundary?: string | null): ListSummary;
export function describeList(list: (ListSummary & { source?: string; minAge?: number; maxClips?: number }) | null | undefined): string;
export function listStopMessage(label: string, rowsSeen: number, matched: number): string;
export type KeyTree =string | KeyTree[] | { [key: string]: KeyTree };
export function keyTree(value: unknown, depth?: number): KeyTree;
export function analyticsPaths(text: unknown, max?: number): string[];
export function urlKeyPaths(value: unknown, max?: number, depth?: number): string[];
export interface PageDataScan {
  size: number;
  parsed: boolean;
  analytics_paths: string[];
  url_keys: string[] | null;
}
export function pageDataScan(text: unknown): PageDataScan | null;
export function statsAddress(platform: string, id: unknown): string | null;
export const STATS_PAGES: Record<Platform, { host: string }>;
export const STATS_PATH: Record<Platform, string>;
export const DENY: string;
export function isStatsUrl(platform: string, url: unknown, videoId: unknown): boolean;
export function hostPath(url: unknown): string;
export function landingNote(url: unknown): string;
export type Landing = 'stats' | 'public' | 'other';
export function landingVerdict(platform: string, url: unknown, videoId: unknown): Landing;
export const STATS_ICON: string;
export const DENY_ICONS: string;
export const DENY_TT: string;
export const STATS_TOOLTIPS: string[];
/** A list control as pageList describes it (see controlVerdict). */
export interface ControlDesc {
  tag?: string;
  text?: string;
  labels?: string | string[];
  tts?: string[];
  icons?: string[];
  popup?: boolean;
  insideLink?: string | null;
  tooltip?: string | null;
}
export function controlVerdict(desc: ControlDesc | null | undefined): { ok: boolean; how: 'icon' | 'tooltip' | null; reason: string };
export function looksLikeStatsPage(pageText: string): boolean;
/** One icon button of a list row's actions cell, as pageList reads it (debug sample too). */
export interface ActionButton {
  index?: number;
  tag?: string;
  text?: string;
  'aria-label'?: string;
  title?: string;
  'data-e2e'?: string;
  'data-tt'?: string;
  href?: string;
  icon?: string;
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
}
export function positionVerdict(buttons: ActionButton[] | null | undefined, opts?: { rightEnd?: boolean }): { index: 1 | null; reason: string };
export function pickByPosition(buttons: ActionButton[] | null | undefined, opts?: { rightEnd?: boolean }): 1 | null;
export type StatsPickHow = 'link' | 'icon' | 'label' | 'position' | 'none';
export function statsPick(
  row:
    | {
        statsHref?: string | null;
        statsIcon?: { desc: ControlDesc; sig?: string } | null;
        hasControl?: boolean;
        controlSays?: string | null;
        actions?: { rightEnd?: boolean; buttons?: ActionButton[] } | null;
      }
    | null
    | undefined,
  linkOk: boolean,
): { how: StatsPickHow; reason: string };
export function describeShow(counts: Partial<Record<'rows' | StatsPickHow, number>> | null | undefined): string;
export const DEFAULT_MAX_CLIPS: number;
export const MAX_CLIPS_LIMIT: number;
export function clampMaxClips(value: unknown): number;
export function isValidVideoId(id: unknown): boolean;
export function fileName(platform: string, video_id: string, kind: FileKind, n?: number): string;
