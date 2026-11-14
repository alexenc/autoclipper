/**
 * Runs in the page's own world (world: MAIN, document_start) on the two Studio sites, because
 * ordinary content scripts can't see network responses. It wraps fetch and XMLHttpRequest and,
 * when a response URL looks like analytics or like the content list, or a TikTok response's
 * content looks like list data (a creation time and an item id, see listByContent), copies the
 * response text to relay.js with window.postMessage, tagged kind 'analytics' or 'list'. It runs
 * in every Studio frame (all_frames), in case the list is drawn in an iframe. It never changes a request
 * or a response: the page gets the original promise / XHR back, we only read a clone. The URL is
 * sent without its query string, so page tokens (msToken, key...) never leave the page.
 *
 * It also keeps, in the page only, a rolling list (last 200) of every response whose content type
 * is JSON in window.__clipper_seen__: method, URL with the query values removed (parameter names
 * kept), status, size in characters and the top-level keys (plus, for a TikTok item_list, the key
 * names of its first item). Nothing is sent: the popup's 'Save
 * debug sample' reads it, so a list that reads 0 clips shows which endpoints the page really used.
 */
(() => {
  /** Content-list responses (checked first). UNVERIFIED endpoint names, so deliberately broad. */
  const LIST_PATTERNS = [
    /item_list|post_list|video_list|creator\/manage|\/content\/list|aweme\/v\d+\/post/i, // TikTok
    /\/youtubei\/v1\/creator\/list_creator_videos/i, // YouTube Studio
  ];
  /** Which analytics response URLs to copy. Broad on purpose: the real endpoints are not verified yet. */
  const PATTERNS = [
    /\/youtubei\/v1\/yta_web\//i,
    /\/youtubei\/v1\/analytics/i,
    /\/tiktokstudio\/api\//i,
    /\/aweme\/v\d+\/data\//i,
    /\/api\/.*(analytics|insight|stat|retention|metric)/i,
    /analytics|insight|retention/i,
  ];
  /** Never these (ad/tracking beacons that also say "analytics"). */
  const IGNORE = [/google-analytics\.com/i, /doubleclick\.net/i, /googletagmanager\.com/i, /\/log\b|\/monitor\b|\/collect\b|mcs\.|\/slardar\//i];
  /**
   * TikTok list data recognised by its content, whatever the endpoint is called: JSON from
   * www.tiktok.com holding a creation time and an item id. It is posted as 'list' as well as
   * under its address kind, so an analytics response that names its video still reaches the
   * clip's raw files.
   */
  const LIST_HOST = 'www.tiktok.com';
  const LIST_TIME = /"(?:create_time|createTime)"\s*:/;
  const LIST_ID = /"(?:item_id|aweme_id|itemId|id|video_id)"\s*:/;
  const TAG = '__clipper_analytics_ext__';
  const MAX_CHARS = 8 * 1024 * 1024;

  const SEEN = '__clipper_seen__';
  const SEEN_MAX = 200;

  if (window[TAG]) return;
  window[TAG] = true;
  const seen = (window[SEEN] = []);

  /** 'list', 'analytics' or null (not copied). */
  const kindOf = (url) => {
    if (typeof url !== 'string' || IGNORE.some((re) => re.test(url))) return null;
    if (LIST_PATTERNS.some((re) => re.test(url))) return 'list';
    return PATTERNS.some((re) => re.test(url)) ? 'analytics' : null;
  };
  /** True for TikTok list-shaped JSON (see LIST_TIME / LIST_ID) not already tagged 'list' by its address. */
  const listByContent = (url, text, kind) => {
    if (kind === 'list' || typeof text !== 'string' || text.length > MAX_CHARS) return false;
    try {
      const u = new URL(url, location.href);
      if (u.hostname !== LIST_HOST || IGNORE.some((re) => re.test(u.href))) return false;
    } catch {
      return false;
    }
    return LIST_TIME.test(text) && LIST_ID.test(text);
  };
  /** Same as normalize.js stripQuery (this page-world script can't import it). */
  const stripQuery = (url) => String(url ?? '').split(/[?#]/)[0];
  const emit = (url, text, kind) => {
    if (!kind || typeof text !== 'string' || !text || text.length > MAX_CHARS) return;
    // Some endpoints prefix JSON with )]}' to stop script inclusion. That guard is the only
    // thing removed (the server only accepts JSON that parses); the rest stays byte-for-byte.
    const body = text.replace(/^\)\]\}'\s*/, '');
    try {
      JSON.parse(body);
    } catch {
      return;
    }
    window.postMessage({ tag: TAG, kind, url: stripQuery(url), text: body }, location.origin);
  };

  const isJsonType = (contentType) => /json/i.test(String(contentType || ''));
  /** The URL with its query values removed: "https://x/api?aid=1&msToken=S" -> "https://x/api?aid&msToken". */
  const queryNames = (url) => {
    const s = String(url ?? '').split('#')[0];
    const i = s.indexOf('?');
    if (i < 0) return s;
    const names = s.slice(i + 1).split('&').map((p) => p.split('=')[0].slice(0, 40)).filter(Boolean).slice(0, 30);
    return names.length ? `${s.slice(0, i)}?${names.join('&')}` : s.slice(0, i);
  };
  /** Same as normalize.js keyTree (key names down to `depth`, no values). */
  const keyTree = (value, depth = 3) => {
    if (value === null) return 'null';
    if (Array.isArray(value)) return value.length ? [`array(${value.length})`, keyTree(value[0], depth)] : ['array(0)'];
    if (typeof value !== 'object') return typeof value;
    if (depth <= 0) return 'object';
    const out = {};
    for (const k of Object.keys(value).slice(0, 60)) out[k] = keyTree(value[k], depth - 1);
    return out;
  };
  /**
   * Add one JSON response to window.__clipper_seen__ (no values, only its top-level keys). A
   * TikTok list response (a non-empty item_list) also keeps item_keys, the key tree of its first
   * item down to 4 levels, so the debug sample shows whether an item carries a stats or share link.
   */
  const remember = (method, url, status, text) => {
    try {
      let keys = null;
      let itemKeys = null;
      if (typeof text === 'string' && text && text.length <= MAX_CHARS) {
        try {
          const v = JSON.parse(text.replace(/^\)\]\}'\s*/, ''));
          keys = Array.isArray(v) ? [`array(${v.length})`] : v && typeof v === 'object' ? Object.keys(v).slice(0, 40) : [typeof v];
          if (v && Array.isArray(v.item_list) && v.item_list.length) itemKeys = keyTree(v.item_list[0], 4);
        } catch {
          keys = ['(not JSON)'];
        }
      }
      seen.push({
        method: String(method || 'GET').toUpperCase(),
        url: queryNames(url),
        status: Number(status) || 0,
        size: typeof text === 'string' ? text.length : null,
        keys,
        ...(itemKeys ? { item_keys: itemKeys } : {}),
      });
      if (seen.length > SEEN_MAX) seen.splice(0, seen.length - SEEN_MAX);
    } catch {
      /* never disturb the page */
    }
  };

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const p = origFetch.apply(this, args);
      p.then((res) => {
        try {
          const url = res.url || (args[0] && (args[0].url || String(args[0])));
          const kind = kindOf(url);
          const json = isJsonType(res.headers && typeof res.headers.get === 'function' && res.headers.get('content-type'));
          if (!kind && !json) return;
          const method = (args[1] && args[1].method) || (args[0] && typeof args[0] === 'object' && args[0].method) || 'GET';
          res.clone().text().then((t) => {
            if (kind) emit(url, t, kind);
            if (listByContent(url, t, kind)) emit(url, t, 'list');
            if (json) remember(method, url, res.status, t);
          }, () => {});
        } catch {
          /* never disturb the page */
        }
      }, () => {});
      return p;
    };
  }

  const XHR = window.XMLHttpRequest;
  if (XHR) {
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;
    XHR.prototype.open = function (method, url, ...rest) {
      try {
        this.__clipperUrl = String(url);
        this.__clipperMethod = String(method);
      } catch {
        /* ignore */
      }
      return origOpen.call(this, method, url, ...rest);
    };
    XHR.prototype.send = function (...args) {
      try {
        const kind = kindOf(this.__clipperUrl);
        this.addEventListener('load', () => {
          try {
            const url = this.responseURL || this.__clipperUrl;
            let text = null;
            if (this.responseType === '' || this.responseType === 'text') text = this.responseText;
            else if (this.responseType === 'json' && this.response != null) text = JSON.stringify(this.response);
            const json = isJsonType(this.getResponseHeader('content-type'));
            if (kind && text !== null) emit(url, text, kind);
            if ((kind || json) && listByContent(url, text, kind)) emit(url, text, 'list');
            if (json) remember(this.__clipperMethod, url, this.status, text);
          } catch {
            /* ignore */
          }
        });
      } catch {
        /* ignore */
      }
      return origSend.apply(this, args);
    };
  }
})();
