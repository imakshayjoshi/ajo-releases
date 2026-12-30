/**
 * Bridge helpers for the native AndroidX Media3 / ExoPlayer activity
 * (com.pikashow.tv.PlayerActivity) exposed by MainActivity as
 * window.AndroidNativePlayer.
 *
 * Why: on legacy Fire OS / Android TV WebViews, inline <video> + MSE (Hls.js)
 * does not hole-punch the hardware video plane — audio plays while the surface
 * stays pitch black. When a native player is available we hand the stream off
 * to it instead of fighting the WebView compositor.
 */

// Mirrors the EMBED_PATTERNS set in streamingEngines.js, kept inline so this
// module has no runtime dependency on the streaming engine (which would cycle
// back to nativePlayer through the player UI). Keep both in sync.
//
// v3.8.2 CRITICAL FIX: removed /\/play\//i from this list. It matched ANY url
// containing "/play/" — including legitimate direct streams like
// https://host/play/stream.m3u8 — so those got classified as iframe embeds,
// skipped for the native player, and the UI showed "Not supported on TV" for
// every movie whose mirrors used that path shape.
//
// v3.17.59 (Dec 1 2026): synced with streamingEngines.js — REMOVED dead:
// vidlink.pro, vidsrc.pm, autoembed, vidjoy, vidsrc.*, rivestream, apiplayer,
// smashystream, multiembed, videasy, vidbinge.
// ADDED: vidy.st, vidrift, anyembed.
const EMBED_HOST_PATTERNS = [
  /vidfast\.vc/i,
  /nontongo\.win/i,
  /vidy\.st/i,
  /vidrift\.in/i,
  /2embed\.(cc|skin)/i,
  /anyembed\.(xyz|cc)/i,
  /\/embed(\/|\?|$)/i,
  /webtor\.io/i,
  // v3.17.61: FMHY drop-in mirrors added Dec 30 2026
  /mapple\.fun/i,
  /flixheaven\.com/i,
  /thugtv\.cc/i,
  /dulo\.foo/i,
  /kdesa\.stream/i,
  /aether\.st/i,
  /cinelite\.st/i,
  /vivarium\.st/i,
  /catflix\.mov/i,
  /spacedom\.live/i,
  /basementx\.pro/i,
  /cinefork\.net/i,
  /sweetfox\.st/i,
  /atlantic\.st/i,
  /cinebros\.net/i,
  /kinora\.lol/i,
  /cineruv\.website/i,
  /tung\.download/i,
];

// v3.12.22: expanded dead host list based on live testing Sep 2026
// v3.17.59 (Dec 1 2026): added dead hosts confirmed non-working
const DEAD_HOST_PATTERNS = [
  /mainsstreaming\.info/i,
  /localhost/i,
  /127\.0\.0\.1/i,
  /0\.0\.0\.0/i,
  /moviesapi\.club/i,
  /embed\.su/i,
  /moviesapi\.online/i,
  /rivestream\.live/i,
  /vidsrc\.cc/i,
  /vidsrc\.xyz/i,
  /vidsrc\.in/i,
  /vidsrc\.pro/i,
  /vidsrc\.pm/i,
  /apiplayer\.ru/i,
  /multiembed\.mov/i,
  /sus\.stream/i,
  /filmxy\.wafflehacker/i,
  /vidlink\.pro/i,
  /autoembed\.(co|cc)/i,
  /vidjoy\.pro/i,
  /videasy\.net/i,
  /vidbinge\.dev/i,
  /vidbolt\.net/i,
  /smashystream/i,
];

function bridge() {
  if (typeof window === 'undefined') return null;
  const api = window.AndroidNativePlayer;
  if (!api || typeof api.playStream !== 'function') return null;
  return api;
}

/** True when the native ExoPlayer activity can be launched at all. */
export function hasNativePlayer() {
  return Boolean(bridge());
}

/**
 * True when playback should bypass the WebView entirely. Decision order:
 * 1. Bridge `preferNative()` if exposed.
 * 2. Bridge `isFireTv()` if exposed.
 * 3. Fire TV / Android TV user-agent sniff (last resort for old builds).
 * 4. Default false (stay on the web pipeline).
 *
 * The bridge may throw on legacy firmware — treat that as "no signal".
 */
export function shouldPreferNativePlayer() {
  const api = bridge();
  if (!api) return false;
  try {
    if (typeof api.preferNative === 'function') {
      const flag = api.preferNative();
      if (typeof flag === 'boolean') return flag;
    }
    if (typeof api.isFireTv === 'function') {
      const flag = api.isFireTv();
      if (typeof flag === 'boolean') return flag;
    }
  } catch {
    // Bridge died; fall through to UA detection.
  }
  try {
    const ua = String((typeof navigator !== 'undefined' && navigator.userAgent) || '').toLowerCase();
    if (!ua) return false;
    // Amazon Fire TV (AFT* model OR Fire OS / Silk)
    if (/aft[a-z0-9]+|fire\s?tv|firetv|silk-accelerated/.test(ua)) return true;
    // Android TV / Google TV leanback hint
    if (/android\s?tv|google\s?tv/.test(ua)) return true;
    if (/;\s*([a-z0-9_-]+)\s+build\/.*(ns[0-9]+|aft[a-z0-9]+)/i.test(ua)) return true;
  } catch {
    return false;
  }
  return false;
}

// v3.10.1: embed preflight registry. The native bridge fetches the embed
// page's HTML and reports whether it is a broken server-error page; the React
// player skips broken mirrors BEFORE mounting the iframe (no error-page flash).
const preflightPending = new Map();

/** Result hook, called by MainActivity.preflightEmbed via evaluateJavascript. */
export function __ajoEmbedPreflightResult(urlB64, ok) {
  let url = '';
  try {
    url = atob(urlB64.replace(/-/g, '+').replace(/_/g, '/'));
  } catch { return; }
  const resolve = preflightPending.get(url);
  if (resolve) {
    preflightPending.delete(url);
    resolve(ok ? 'ok' : 'error');
  }
}
if (typeof window !== 'undefined') {
  window.__ajoEmbedPreflightResult = __ajoEmbedPreflightResult;
}

/**
 * Ask the native layer whether an embed URL currently serves a broken
 * server-error page (Vercel "Application error", 52x, 50x, CF interstitial).
 * Resolves:
 *   'ok'    — page looks healthy
 *   'error' — page is a server-error page or unreachable
 *   null    — bridge unavailable (caller should proceed optimistically)
 */
export function preflightEmbedUrl(url) {
  const api = bridge();
  if (!url || typeof api?.preflightEmbed !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    preflightPending.set(url, resolve);
    try {
      api.preflightEmbed(String(url));
    } catch {
      preflightPending.delete(url);
      resolve(null);
    }
    setTimeout(() => {
      if (preflightPending.has(url)) {
        preflightPending.delete(url);
        resolve(null); // timed out — treat as unknown, allow the attempt
      }
    }, 8000);
  });
}

/** Short device description for diagnostics / settings screens. */
export function nativeDeviceInfo() {
  const api = bridge();
  if (!api || typeof api.getDeviceInfo !== 'function') return '';
  try {
    return String(api.getDeviceInfo() || '');
  } catch {
    return '';
  }
}

const DIRECT_MEDIA_EXT_RE = /\.(m3u8|mp4|m4v|mkv|webm|mpd)($|\?)/i;

export function isDirectMediaUrl(url) {
  if (!url || typeof url !== 'string') return false;
  if (!/^https?:\/\//i.test(url)) return false;
  for (const pattern of EMBED_HOST_PATTERNS) {
    if (pattern.test(url)) return false;
  }
  for (const pattern of DEAD_HOST_PATTERNS) {
    if (pattern.test(url)) return false;
  }
  if (/\/play\//i.test(url) && !DIRECT_MEDIA_EXT_RE.test(url)) return false;
  return true;
}

export function isNativePlayableUrl(url) {
  if (!isDirectMediaUrl(url)) return false;
  // Use the same complete iframe host contract as direct-source detection.
  // Some providers use /movie/, not /embed/; launching them into Java yields an
  // empty native queue and closes with "No video URL provided".
  for (const pattern of EMBED_HOST_PATTERNS) {
    if (pattern.test(url)) return false;
  }
  // v3.17.42: embed pages (HTML iframes) are NOT native-playable — ExoPlayer
  // can't play an HTML page as video. These must go through the WebView player.
  if (/\/embed\//i.test(url)) return false;
  if (/vidsrc\.(fyi|pm|io|xyz|cc|to|in)/i.test(url)) return false;
  if (/vidy\.st/i.test(url)) return false;
  if (/vidrift\.in/i.test(url)) return false;
  if (/vidlink\.pro/i.test(url)) return false;
  if (/superembed\.stream/i.test(url)) return false;
  if (/2embed\.cc/i.test(url)) return false;
  if (/autoembed/i.test(url)) return false;
  // v3.17.47: webtor.io is an HTML app (torrent player UI), not a media file.
  if (/webtor\.io/i.test(url)) return false;
  for (const pattern of DEAD_HOST_PATTERNS) {
    if (pattern.test(url)) return false;
  }
  return true;
}

/**
 * Hand a stream to the native hardware player with optional failover servers.
 * Returns true when the native activity was launched.
 *
 * v3.9.1 FIX: filter fallbackUrls to only pass native-playable (direct HLS/MP4)
 * URLs to the Java serverQueue. Embed URLs in the fallback list previously caused
 * the Java side to route them through the WebView engine, showing captcha when
 * ExoPlayer failed over to an iframe mirror.
 */
// v3.11.1: module-level flag so the cast/remote handler can route commands to
// the native ExoPlayer surface (WebView <video> isn't playing during native
// playback). Set true by playInNativePlayer; cleared when the native activity
// closes (App listens for 'ajo-native-player-closed').
let nativePlaybackActive = false;

/** True while the native ExoPlayer activity owns playback. */
export function isNativePlaybackActive() {
  return nativePlaybackActive;
}

/** Route a remote command (PLAY/PAUSE/PLAY_PAUSE/SEEK_FORWARD/SEEK_BACK/SEEK/STOP) to the native player. */
export function nativePlayerControl(cmd, arg = 0) {
  const api = bridge();
  if (!api || typeof api.nativePlayerCommand !== 'function') return false;
  try {
    api.nativePlayerCommand(String(cmd), Number(arg) || 0);
    return true;
  } catch (e) {
    console.warn('Native player command failed:', e);
    return false;
  }
}

/**
 * v3.12.64: live channel with ClearKey DRM + per-channel headers.
 * drm: {type:'clearkey', keys:[[kidHex,keyHex],...]}, headers:{...} — both
 * from the VPS live aggregator (jio/zee/hotstar feeds). Falls back to the
 * plain native path when the bridge is old or the channel is not DRM'd.
 */
export function playInNativePlayerWithDrm(url, title, isLive, fallbackUrls, drm, headers, startPositionMs = 0) {
  return playInNativePlayer(url, title, isLive, fallbackUrls, startPositionMs, null, 0, drm, headers);
}

// Metadata is keyed by exact media URL. Never copy a primary's Cookie/DRM to
// unrelated mirrors. Header names are case-insensitive at both bridge ends.
function mergeSourceHeaders(...layers) {
  const values = new Map();
  const canonical = { 'user-agent': 'User-Agent', referer: 'Referer', origin: 'Origin', cookie: 'Cookie' };
  for (const layer of layers) {
    if (!layer || typeof layer !== 'object') continue;
    for (const [name, value] of Object.entries(layer)) {
      if (value == null || value === '' || /[\r\n]/.test(name + String(value))) continue;
      const key = name.toLowerCase();
      values.set(key, [canonical[key] || name, String(value)]);
    }
  }
  return Object.fromEntries(values.values());
}

function sourceMetadata(source) {
  if (typeof source === 'string') return { url: source };
  if (!source || typeof source.url !== 'string') return null;
  const headers = mergeSourceHeaders({
    ...(source.userAgent || source.useragent || source.user_agent ? { 'User-Agent': source.userAgent || source.useragent || source.user_agent } : {}),
    ...(source.referer || source.referrer ? { Referer: source.referer || source.referrer } : {}),
    ...(source.origin ? { Origin: source.origin } : {}),
  }, source.drm?.headers, source.headers);
  const keys = Array.isArray(source.keys) ? source.keys : source.drm?.keys;
  return {
    url: source.url,
    ...(Object.keys(headers).length ? { headers } : {}),
    ...(Array.isArray(keys) && keys.length ? { keys } : {}),
    ...(source.label || source.name || source.server ? { label: String(source.label || source.name || source.server) } : {}),
  };
}

/** Mark native playback state (used by the player lifecycle bridges). */
export function setNativePlaybackActive(active) {
  nativePlaybackActive = Boolean(active);
}

export function playInNativePlayer(url, title, isLive, fallbackUrls = [], startPositionMs = 0, channels = null, channelIndex = 0, tappedDrm = null, tappedHeaders = null) {
  const api = bridge();
  const primary = sourceMetadata(url);
  if (!api || !primary || !isNativePlayableUrl(primary.url)) return false;
  url = primary.url;
  try {
    const sourcesByUrl = new Map();
    for (const raw of Array.isArray(fallbackUrls) ? fallbackUrls : []) {
      const source = sourceMetadata(raw);
      if (!source || !isNativePlayableUrl(source.url)) continue;
      const previous = sourcesByUrl.get(source.url);
      sourcesByUrl.set(source.url, { ...previous, ...source, headers: mergeSourceHeaders(previous?.headers, source.headers) });
    }
    // Match by exact URL, not channelIndex (a filtered rail can have another index).
    const cur = Array.isArray(channels) ? channels.find(ch => ch?.url === url) || {} : {};
    const channelMetadata = sourceMetadata({ ...cur, url });
    const selected = sourcesByUrl.get(url) || {};
    const headers = mergeSourceHeaders(channelMetadata?.headers, tappedDrm?.headers, tappedHeaders, selected.headers, primary.headers);
    const keys = primary.keys || selected.keys || tappedDrm?.keys || channelMetadata?.keys;
    const first = { ...selected, ...primary,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(Array.isArray(keys) && keys.length ? { keys } : {}),
    };
    sourcesByUrl.delete(url);
    const sources = [first, ...sourcesByUrl.values()];
    const nativeFallbacks = sources.slice(1).map(source => source.url);
    const urlsJson = nativeFallbacks.length ? JSON.stringify(nativeFallbacks) : '';
    const channelsJson = Array.isArray(channels) && channels.length ? JSON.stringify(channels) : '';
    const hasMetadata = sources.some(source => source.keys?.length || Object.keys(source.headers || {}).length);
    // Additive payload on the existing bridge: old receivers still see the primary
    // keys/headers and a plain URL fallback list; the upgraded native receiver also
    // sees exact per-source metadata. MainActivity forwards this string verbatim.
    const drmJson = hasMetadata ? JSON.stringify({
      ...(first.keys ? { keys: first.keys } : {}),
      ...(first.headers ? { headers: first.headers } : {}), sources,
    }) : '';
    const position = !isLive && Number.isFinite(Number(startPositionMs)) ? Math.max(0, Number(startPositionMs)) : 0;
    const label = String(title || (isLive ? 'Live Channel' : 'Video Stream'));

    if (drmJson && typeof api.playLiveStreamWithChannelsAndDrm === 'function') {
      api.playLiveStreamWithChannelsAndDrm(String(url), label, Boolean(isLive), urlsJson,
        position, channelsJson, Number(channelIndex) || 0, drmJson);
    } else if (drmJson && typeof api.playStreamWithDrm === 'function' && position === 0 && !channelsJson) {
      api.playStreamWithDrm(String(url), label, Boolean(isLive), urlsJson, drmJson);
    } else if (drmJson) {
      // Silently dropping required authentication/DRM would launch a broken stream.
      return false;
    } else if (channelsJson && typeof api.playLiveStreamWithChannels === 'function') {
      api.playLiveStreamWithChannels(String(url), label, Boolean(isLive), urlsJson,
        position, channelsJson, Number(channelIndex) || 0);
    } else if (typeof api.playStreamWithFallbacksAndPosition === 'function') {
      api.playStreamWithFallbacksAndPosition(String(url), label, Boolean(isLive), urlsJson, position);
    } else if (typeof api.playStreamWithFallbacks === 'function') {
      api.playStreamWithFallbacks(String(url), label, Boolean(isLive), urlsJson);
    } else {
      api.playStream(String(url), label, Boolean(isLive));
    }
    nativePlaybackActive = true;
    return true;
  } catch (error) {
    console.warn('Native player launch failed:', error);
    return false;
  }
}
