import { deleteTokens, loadTokens, pkce, randomState, saveTokens, SECRETS_DIR, startLoopback, type FetchLike, type Platform, type TokenSet } from './oauth.js';
import { tiktokAuthUrl, tiktokCreatorInfo, tiktokExchange, tiktokRefresh, tiktokUpload, type TiktokCreds, type TiktokMode } from './tiktok.js';
import { YOUTUBE_PRIVACY, youtubeAuthUrl, youtubeExchange, youtubeRefresh, youtubeUpload, type YoutubeCreds, type YoutubePrivacy } from './youtube.js';

export { PLATFORMS, type Platform } from './oauth.js';

export interface AccountInfo {
  platform: Platform;
  /** API credentials are in .env. */
  configured: boolean;
  connected: boolean;
  account: string | null;
  privacyOptions: string[];
  /** TikTok: direct post or inbox draft. */
  mode?: TiktokMode;
  /** A browser sign-in is in progress. */
  pending: boolean;
  /** Last connect / account error. */
  error: string | null;
  /** What to put in .env when not configured. */
  needs?: string[];
}

export interface PublishRequest {
  file: string;
  title: string;
  description: string;
  tags: string[];
  privacy: string;
  language?: string;
  onProgress?: (f: number, label: string) => void;
}

/** One upload outcome, as written to publish_log.jsonl. */
export interface PublishRecord {
  platform: Platform;
  ok: boolean;
  account: string | null;
  privacy: string;
  id?: string;
  url?: string;
  status?: string;
  error?: string;
}

/**
 * Connects YouTube / TikTok accounts (browser OAuth with PKCE on a loopback redirect; the user
 * signs in on the platform's own page) and uploads clips with the saved tokens.
 */
export class Publisher {
  private readonly fetchImpl: FetchLike;
  private readonly secretsDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly pending = new Map<Platform, () => void>();
  private readonly errors = new Map<Platform, string>();
  private creatorCache: { at: number; options: string[]; account: string | null } | null = null;

  constructor(opts: { fetchImpl?: FetchLike; secretsDir?: string; env?: NodeJS.ProcessEnv } = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.secretsDir = opts.secretsDir ?? SECRETS_DIR;
    this.env = opts.env ?? process.env;
  }

  private youtubeCreds(): YoutubeCreds | null {
    const { YOUTUBE_CLIENT_ID: clientId, YOUTUBE_CLIENT_SECRET: clientSecret } = this.env;
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }

  private tiktokCreds(): TiktokCreds | null {
    const { TIKTOK_CLIENT_KEY: clientKey, TIKTOK_CLIENT_SECRET: clientSecret } = this.env;
    return clientKey && clientSecret ? { clientKey, clientSecret } : null;
  }

  tiktokMode(): TiktokMode {
    return this.env.TIKTOK_POST_MODE === 'inbox' ? 'inbox' : 'direct';
  }

  async accounts(): Promise<AccountInfo[]> {
    const yt = loadTokens('youtube', this.secretsDir);
    const tt = loadTokens('tiktok', this.secretsDir);
    let ttOptions: string[] = [];
    let ttAccount = tt?.account ?? null;
    if (tt && this.tiktokCreds()) {
      if (this.tiktokMode() === 'inbox') ttOptions = ['draft'];
      else {
        try {
          if (!this.creatorCache || Date.now() - this.creatorCache.at > 60_000) {
            const info = await tiktokCreatorInfo(this.fetchImpl, await this.accessToken('tiktok'));
            this.creatorCache = { at: Date.now(), options: info.privacy_level_options, account: info.creator_nickname ?? info.creator_username ?? null };
          }
          ttOptions = this.creatorCache.options;
          ttAccount = this.creatorCache.account ?? ttAccount;
        } catch (err) {
          this.errors.set('tiktok', (err as Error).message);
        }
      }
    }
    return [
      {
        platform: 'youtube',
        configured: Boolean(this.youtubeCreds()),
        connected: Boolean(yt),
        account: yt?.account ?? null,
        privacyOptions: yt ? [...YOUTUBE_PRIVACY] : [],
        pending: this.pending.has('youtube'),
        error: this.errors.get('youtube') ?? null,
        ...(this.youtubeCreds() ? {} : { needs: ['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'] }),
      },
      {
        platform: 'tiktok',
        configured: Boolean(this.tiktokCreds()),
        connected: Boolean(tt),
        account: ttAccount,
        privacyOptions: ttOptions,
        mode: this.tiktokMode(),
        pending: this.pending.has('tiktok'),
        error: this.errors.get('tiktok') ?? null,
        ...(this.tiktokCreds() ? {} : { needs: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'] }),
      },
    ];
  }

  /**
   * Start a browser sign-in: returns the platform's consent URL for the user to open. The code
   * exchange finishes in the background (`done`); accounts() shows pending / connected / error.
   */
  async connect(platform: Platform): Promise<{ authUrl: string; done: Promise<TokenSet> }> {
    this.pending.get(platform)?.();
    this.errors.delete(platform);
    const { verifier, challengeB64, challengeHex } = pkce();
    const state = randomState();
    let authUrl: string;
    let exchange: (code: string, redirectUri: string) => Promise<TokenSet>;
    let loop: Awaited<ReturnType<typeof startLoopback>>;
    if (platform === 'youtube') {
      const creds = this.youtubeCreds();
      if (!creds) throw new Error('YouTube is not configured: add YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET to .env');
      loop = await startLoopback({ host: '127.0.0.1', callbackPath: '/callback/', state });
      authUrl = youtubeAuthUrl(creds, loop.redirectUri, state, challengeB64);
      exchange = (code, uri) => youtubeExchange(this.fetchImpl, creds, code, uri, verifier);
    } else {
      const creds = this.tiktokCreds();
      if (!creds) throw new Error('TikTok is not configured: add TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET to .env');
      loop = await startLoopback({ host: 'localhost', callbackPath: '/callback/', state });
      authUrl = tiktokAuthUrl(creds, loop.redirectUri, state, challengeHex);
      exchange = (code, uri) => tiktokExchange(this.fetchImpl, creds, code, uri, verifier);
    }
    this.pending.set(platform, loop.cancel);
    const done = loop.code
      .then((code) => exchange(code, loop.redirectUri))
      .then((tokens) => {
        saveTokens(platform, tokens, this.secretsDir);
        if (platform === 'tiktok') this.creatorCache = null;
        return tokens;
      })
      .catch((err: Error) => {
        this.errors.set(platform, err.message);
        throw err;
      })
      .finally(() => {
        if (this.pending.get(platform) === loop.cancel) this.pending.delete(platform);
      });
    done.catch(() => {});
    return { authUrl, done };
  }

  disconnect(platform: Platform): void {
    this.pending.get(platform)?.();
    deleteTokens(platform, this.secretsDir);
    this.errors.delete(platform);
    if (platform === 'tiktok') this.creatorCache = null;
  }

  /** A valid access token, refreshed (and re-saved) when it expires within a minute. */
  async accessToken(platform: Platform): Promise<string> {
    const tokens = loadTokens(platform, this.secretsDir);
    if (!tokens) throw new Error(`${platform} is not connected`);
    if (tokens.expiresAt - Date.now() > 60_000) return tokens.accessToken;
    const fresh =
      platform === 'youtube'
        ? await youtubeRefresh(this.fetchImpl, this.need(this.youtubeCreds(), platform), tokens)
        : await tiktokRefresh(this.fetchImpl, this.need(this.tiktokCreds(), platform), tokens);
    saveTokens(platform, fresh, this.secretsDir);
    return fresh.accessToken;
  }

  private need<T>(creds: T | null, platform: Platform): T {
    if (!creds) throw new Error(`${platform} is not configured in .env`);
    return creds;
  }

  /** Upload one clip to one platform. Never throws: failures come back as { ok: false, error }. */
  async publish(platform: Platform, req: PublishRequest, extra: { pollMs?: number } = {}): Promise<PublishRecord> {
    const account = loadTokens(platform, this.secretsDir)?.account ?? null;
    try {
      const token = await this.accessToken(platform);
      if (platform === 'youtube') {
        if (!(YOUTUBE_PRIVACY as readonly string[]).includes(req.privacy)) throw new Error(`YouTube privacy must be one of ${YOUTUBE_PRIVACY.join(', ')}`);
        const r = await youtubeUpload(this.fetchImpl, token, { ...req, privacy: req.privacy as YoutubePrivacy });
        return { platform, ok: true, account, privacy: r.privacy, id: r.id, url: r.url, status: r.uploadStatus };
      }
      const mode = this.tiktokMode();
      const caption = [req.title, req.tags.map((t) => `#${t.replace(/\s+/g, '')}`).join(' ')].filter(Boolean).join(' ');
      const r = await tiktokUpload(this.fetchImpl, token, { file: req.file, title: caption, privacy: req.privacy, mode, onProgress: req.onProgress, pollMs: extra.pollMs });
      return { platform, ok: true, account, privacy: r.privacy, id: r.postId ?? r.publishId, status: r.status, ...(r.url ? { url: r.url } : {}) };
    } catch (err) {
      return { platform, ok: false, account, privacy: req.privacy, error: (err as Error).message };
    }
  }
}
