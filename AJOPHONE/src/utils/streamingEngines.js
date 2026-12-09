const HLS_PATTERNS = [/\.m3u8(?:$|\?)/i, /\/getm3u8\//i, /\/getstream\//i, /\/live\//i, /\/playlist/i];
const DASH_PATTERNS = [/\.mpd(?:$|\?)/i];
// v3.12.73: our own VPS movibox range proxy serves progressive MP4s — classify
// as direct video so the web <video> pipeline picks them (they carry no .mp4
// extension in the path, only inside the ?url= query param).
const VIDEO_PATTERNS = [/\.(mp4|m4v|webm|mkv)(?:$|\?)/i, /\/movibox\/stream/i];

// v3.12.20 FIX: purged dead providers, reordered by reliability.
// v3.17.59 (Dec 1 2026): REMOVED dead — vidsrc.pm (rebranded VidPrime), vidsrc.io/fyi/to/me/xyz/cc/net/in/pro,
// v2.vidsrc.me, rivestream, apiplayer, multiembed, videasy, vidjoy, vidbolt, vidlink.pro (404), smashystream (redirect).
// Confirmed alive: nontongo, vidfast, vidy.st (embed only), vidrift, 2embed.skin, 2embed.cc (IMDb), anyembed.
// Keep EMBED_PATTERNS in sync with nativePlayer.js EMBED_HOST_PATTERNS.
const EMBED_PATTERNS = [
  /vidfast\.vc/i,
  /nontongo\.win/i,
  /vidy\.st/i,
  /vidrift\.in/i,
  /2embed\.(cc|skin)/i,
  /anyembed\.(xyz|cc)/i,
  /\/embed\/?(\?|$)/i,
];

export function isSafeHttpUrl(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isEmbedUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return EMBED_PATTERNS.some(pattern => pattern.test(url));
}

export function detectStreamType(url, declaredType = '') {
  const cleanType = String(declaredType || '').toLowerCase();
  if (cleanType === 'm3u8' || cleanType === 'hls' || HLS_PATTERNS.some(pattern => pattern.test(url || ''))) return 'hls';
  if (cleanType === 'video' || cleanType === 'mp4' || VIDEO_PATTERNS.some(pattern => pattern.test(url || ''))) return 'video';
  if (cleanType === 'dash' || cleanType === 'mpd' || DASH_PATTERNS.some(pattern => pattern.test(url || ''))) return 'dash';
  if (cleanType === 'embed' || cleanType === 'iframe' || isEmbedUrl(url)) return 'embed';
  return 'unknown'; // Default unclassified URLs to unknown to skip non-HLS mirrors
}


/** Synchronous TMDB id lookup used when building the server list. */
function tmdbIdOf(item) {
  const id = Number(item?.tmdb_id || item?.movie_id);
  return Number.isFinite(id) && id > 0 ? id : null;
}


// v3.12.22: expanded dead host list based on live testing Sep 2026
// v3.17.50: re-probed Nov 7 2026 — vidsrc.to, nontongo.win, v2.vidsrc.me,
// smashystream.com and vidbinge.dev are ALL answering 200 again (they rotate
// domains and come back). Removed from the dead list and added to the chain.
// v3.17.57: re-probed Dec 1 2026 — vidsrc.io TIMEOUT, vidsrc.fyi CF challenge
// (1.8KB error page), superembed.stream 404, v2.vidsrc.me TIMEOUT, vidsrc.to
// TIMEOUT, vidbinge.dev ERROR. These are DEAD and removed from chain.
const DEAD_HOSTS = [
  /mainsstreaming\.info/i, /localhost/i, /127\.0\.0\.1/i, /0\.0\.0\.0/i,
  /moviesapi\.club/i, /embed\.su/i, /moviesapi\.online/i,
  /rivestream\.live/i,        // ECONNRESET
  /vidsrc\.cc/i,              // timeout / ECONNRESET
  /vidsrc\.xyz/i,             // still 000 Nov 7
  /vidsrc\.in/i,              // still 000 Nov 7
  /vidsrc\.pro/i,             // still 000 Nov 7
  /multiembed\.mov/i,         // 403
  /sus\.stream/i,             // ENOTFOUND
  /filmxy\.wafflehacker/i,    // ENOTFOUND
  // Dec 1 2026 live probe failures:
  /vidsrc\.io/i,              // TIMEOUT (12s) - dead
  /vidsrc\.fyi/i,             // CF challenge page (1.8KB) - dead
  /superembed\.stream/i,      // 404 Not Found - dead
  /v2\.vidsrc\.me/i,          // TIMEOUT - dead
  /vidsrc\.to/i,              // TIMEOUT - dead
  /vidbinge\.dev/i,           // ERROR - dead
];

export function isDeadHost(url) {
  if (!url || typeof url !== 'string') return true;
  return DEAD_HOSTS.some(pattern => pattern.test(url));
}

export function extractImdbId(item) {
  if (!item) return null;
  if (typeof item.imdb_id === 'string' && /^tt\d+/i.test(item.imdb_id)) return item.imdb_id;
  if (typeof item.imdb === 'string' && /^tt\d+/i.test(item.imdb)) return item.imdb;
  if (typeof item.id === 'string' && /^tt\d+/i.test(item.id)) return item.id;

  const playerList = Array.isArray(item.players)
    ? item.players
    : Array.isArray(item.player)
      ? item.player
      : [];

  for (const p of playerList) {
    const u = typeof p === 'string' ? p : p?.url;
    if (!u) continue;
    const match = u.match(/(?:f)?(tt\d+)/i);
    if (match && match[1]) return match[1];
  }
  return null;
}

export function generateUniversalServers(item, episodeInfo = null) {
  if (!item) return [];

  const raw = [];
  const declared = Array.isArray(item.players)
    ? item.players
    : Array.isArray(item.player)
      ? item.player
      : item.players || item.player
        ? [item.players || item.player]
        : [];

  raw.push(...declared);
  if (item.stream_url) raw.push({ url: item.stream_url, source: 'm3u8', quality: item.quality, name: item.server_name || 'Primary Stream' });
  if (item.url) raw.push({ url: item.url, source: 'm3u8', quality: item.quality, name: item.server_name || 'Direct Stream' });

  const imdbId = extractImdbId(item);
  let tmdbId = item.tmdb_id || episodeInfo?.tmdb_id || null;
  // v3.12.50: 'tmdb-ep-<seriesId>-<season>-<episode>' carries the episode position too.
  // Previously only the series id was mined, so opening an episode item directly (no
  // season/episode fields anywhere) silently fell back to S1E1 — the "S2E5 plays S1E1" bug.
  let idSeason = null;
  let idEpisode = null;
  const parseEpisodeId = (id) => {
    const parts = String(id).split('-');
    if (parts[2] && /^\d+$/.test(parts[2]) && !tmdbId) tmdbId = Number(parts[2]);
    if (parts[3] && /^\d+$/.test(parts[3])) idSeason = Number(parts[3]);
    if (parts[4] && /^\d+$/.test(parts[4])) idEpisode = Number(parts[4]);
  };
  if (!tmdbId && typeof item.id === 'string') {
    if (item.id.startsWith('tmdb-ep-')) {
      parseEpisodeId(item.id);
    } else if (item.id.startsWith('tmdb-')) {
      const parts = item.id.split('-');
      const candidate = parts[parts.length - 1];
      if (/^\d+$/.test(candidate)) tmdbId = Number(candidate);
    }
  }
  if (episodeInfo && typeof episodeInfo.id === 'string' && episodeInfo.id.startsWith('tmdb-ep-')) {
    parseEpisodeId(episodeInfo.id);
  }

  const isSeries = item.category === 'serials'
    || item.type === 'series'
    || item.type === 'serial'
    || item.type === 'tv'
    || Boolean(episodeInfo)
    || Boolean(item.season_number)
    || Boolean(item.episode_number)
    || (typeof item.id === 'string' && item.id.startsWith('tmdb-ep-'));

  const season = episodeInfo?.season_number
    || episodeInfo?.season_num
    || episodeInfo?.season
    || item.season_number
    || item.season_num
    || item.season
    || idSeason
    || 1;

  const episode = episodeInfo?.episode_number
    || episodeInfo?.episode_num
    || episodeInfo?.episode
    || item.episode_number
    || item.episode_num
    || item.episode
    || idEpisode
    || 1;

  const targetId = tmdbId || imdbId;

  // v3.17.57: chain is ONLY hosts that render-tested alive (Dec 1 2026):
  // vidlink.pro, nontongo.win, vidfast.vc, vidsrc.pm, vidy.st, vidrift.in,
  // 2embed.skin, smashystream for tmdb; 2embed.cc for imdb.
  // REMOVED dead (timeout/404/CF-challenge): vidsrc.io, vidsrc.fyi,
  // v2.vidsrc.me, vidsrc.to, vidbinge.dev, superembed.stream.
  const animeId = item.anime ? (item.bingr_id || item.mal_id || null) : null;
  if (animeId) {
    raw.push({ url: `https://embed.filmu.in/anime/${animeId}/${episode}`, name: 'Server 1: Filmu Anime (HD)', source: 'embed', quality: '1080p' });
    raw.push({ url: `https://vidbolt.xyz/anime/${animeId}/${episode}`, name: 'Server 2: Vidbolt Anime', source: 'embed', quality: '1080p' });
    raw.push({ url: `https://embed.vidrift.in/embed/anime/${animeId}/${episode}`, name: 'Server 3: Vidrift Anime', source: 'embed', quality: '1080p' });
    raw.push({ url: `https://www.vidy.st/anime/${animeId}/${episode}`, name: 'Server 4: Vidy Anime', source: 'embed', quality: '1080p' });
    raw.push({ url: `https://player.cinezo.live/embed/anime/${animeId}/${episode}?dub=true`, name: 'Server 5: Cinezo Anime (Dub)', source: 'embed', quality: '1080p' });
  }

  if (targetId) {
    if (isSeries) {
      if (tmdbId) {
        // v3.17.57: chain reordered by LIVE probe (Dec 1 2026) — REMOVED dead:
        // vidsrc.io TIMEOUT, vidsrc.fyi CF challenge, v2.vidsrc.me TIMEOUT,
        // vidsrc.to TIMEOUT, vidbinge.dev ERROR. Working: vidlink, nontongo,
        // vidfast, vidsrc.pm, vidy, 2embed.skin, smashystream.
        // vidlink.pro first — 112KB, fast, renders player markup.
        // v3.17.59 (Dec 1 2026): updated to working sources only
        raw.push({
          url: `https://vidfast.vc/tv/${tmdbId}/${season}/${episode}?autoPlay=true`,
          name: 'Server 1: VidFast (Instant HD)',
          source: 'embed',
          quality: '1080p'
        });
        raw.push({
          url: `https://www.vidy.st/tv/${tmdbId}/${season}/${episode}`,
          name: 'Server 2: Vidy (Multi-Server HD)',
          source: 'embed',
          quality: '1080p'
        });
        raw.push({
          url: `https://www.nontongo.win/embed/tv/${tmdbId}/${season}/${episode}`,
          name: 'Server 3: NontonGo (Multi-Server HD)',
          source: 'embed',
          quality: '1080p'
        });
        raw.push({
          url: `https://embed.vidrift.in/embed/tv/${tmdbId}/${season}/${episode}`,
          name: 'Server 4: Vidrift (HD)',
          source: 'embed',
          quality: '1080p'
        });
        // v3.9.55: Removed 2embed.skin (DNS dead) and anyembed.xyz (HTTP 451)
      }
      if (imdbId) {
        raw.push({
          url: `https://www.2embed.cc/embedtv/${imdbId}?s=${season}&e=${episode}`,
          name: 'Backup: 2Embed CC (IMDb Mirror)',
          source: 'embed',
          quality: '1080p'
        });
      }
    } else {
      if (tmdbId) {
        // v3.17.59 (Dec 1 2026): chain reordered by LIVE probe — REMOVED dead:
        // vidsrc.pm (rebranded VidPrime), vidsrc.io/fyi/to/me/xyz/cc/net/in/pro,
        // v2.vidsrc.me, rivestream, apiplayer, multiembed, videasy, vidjoy, vidbolt,
        // vidlink.pro (404), smashystream (redirect to anyembed).
        // Working: nontongo, vidfast, vidy.st (embed only), vidrift, 2embed.skin, anyembed.
        // NOTE: These are FALLBACK embeds only. The PRIMARY sources are the direct
        // HLS resolvers (Vidy, Vidrift) which run first and produce real playable URLs.
        // If all direct resolvers fail, these embeds are tried, but should rarely
        // trigger the native player's "content not indexed" message because the
        // direct sources work for most titles.
        // v3.17.60 live re-probe Dec 8 2026 (Nightborn/964849): VidFast is the only
        // embed that actually renders a playing <video>; Vidy plays but autostarts
        // paused; NontonGo renders a landing page with NO video in an iframe;
        // Vidrift embed 403s; 2embed.cc redirects to 2embed.skin (NXDOMAIN).
        raw.push({
          url: `https://vidfast.vc/movie/${tmdbId}?autoPlay=true`,
          name: 'Server 1: VidFast (Instant HD)',
          source: 'embed',
          quality: '1080p'
        });
        raw.push({
          url: `https://www.vidy.st/movie/${tmdbId}`,
          name: 'Server 2: Vidy (Multi-Server HD)',
          source: 'embed',
          quality: '1080p'
        });
        raw.push({
          url: `https://www.nontongo.win/embed/movie/${tmdbId}`,
          name: 'Server 3: NontonGo (Multi-Server HD)',
          source: 'embed',
          quality: '1080p'
        });
        raw.push({ url: `https://embed.vidrift.in/embed/movie/${tmdbId}`, name: 'Server 4: Vidrift (HD)', source: 'embed', quality: '1080p' });
        // v3.9.55: Removed 2embed.skin (DNS dead) and anyembed.xyz (HTTP 451)
      }
      if (imdbId) {
        raw.push({
          url: `https://www.2embed.cc/embed/${imdbId}`,
          name: 'Backup: 2Embed CC (IMDb Mirror)',
          source: 'embed',
          quality: '1080p'
        });
      }
    }
  }

  // Separate direct playable streams (HLS/MP4) from embed/iframe mirrors
  const directStreams = [];
  const embedStreams = [];

  raw.forEach(entry => {
    const url = typeof entry === 'string' ? entry : entry?.url;
    if (!isSafeHttpUrl(url) || isDeadHost(url)) return;
    let declaredSrc = typeof entry === 'object' ? String(entry.source || entry.type || '').toLowerCase() : '';

    // v3.9.55: Pikashow labels EVERY player as source:"iframe" even when the URL
    // is actually a playable HLS/MP4 stream. If the URL matches a known direct
    // pattern, upgrade the declared source so it routes to the native video
    // element instead of an iframe that never fires loadedmetadata.
    const urlLooksHls = HLS_PATTERNS.some(p => p.test(url));
    const urlLooksVideo = VIDEO_PATTERNS.some(p => p.test(url));
    if ((urlLooksHls || urlLooksVideo) && (declaredSrc === 'iframe' || declaredSrc === 'embed')) {
      declaredSrc = urlLooksHls ? 'hls' : 'mp4';
    }

    // Direct stream check
    const isDirect = (declaredSrc === 'm3u8' ||
                     declaredSrc === 'hls' ||
                     declaredSrc === 'mp4' ||
                     declaredSrc === 'video' ||
                     HLS_PATTERNS.some(p => p.test(url)) ||
                     VIDEO_PATTERNS.some(p => p.test(url))) &&
                     declaredSrc !== 'iframe' &&
                     declaredSrc !== 'embed' &&
                     !isEmbedUrl(url);

    if (isDirect) {
      directStreams.push(typeof entry === 'object' ? { ...entry, source: declaredSrc } : entry);
    } else {
      embedStreams.push(entry);
    }
  });

  // Put direct HLS first, then high-reliability embed mirrors
  const orderedList = [...directStreams, ...embedStreams];

  const seen = new Set();
  return orderedList.flatMap((entry, index) => {
    const url = typeof entry === 'string' ? entry : entry?.url;
    if (!isSafeHttpUrl(url) || isDeadHost(url) || seen.has(url)) return [];
    // v3.17.25: skip servers probed dead in the last 5 minutes
    // v3.17.51: use the SHARED healthKey — the prober writes under origin+first
    // path segment, so a bare-origin lookup never hit and dead mirrors stayed
    // in the chain.
    try {
      const cached = healthCache.get(healthKey(url));
      if (cached && !cached.alive && Date.now() - cached.at < 5 * 60 * 1000) return [];
    } catch {}
    seen.add(url);
    const type = detectStreamType(url, typeof entry === 'object' ? entry.source || entry.type : '');
    
    let name = entry?.name || entry?.translator;
    if (!name) {
      if (type === 'hls' || type === 'video') {
        name = `Server ${index + 1}: Direct HD (${type.toUpperCase()})`;
      } else {
        name = `Server ${index + 1}: High-Speed Stream Mirror`;
      }
    }

    return [{
      id: entry?.id || `source-${index + 1}`,
      name,
      url,
      source: type,
      type,
      quality: entry?.quality || 'Auto 1080p/720p',
      headers: entry?.headers || {},
      provider: entry?.provider || item.provider || item.network || 'AJO SuperCDN'
    }];
  });
}
// v3.17.25: Server health prober — MovieBox-style "verify everything before showing"
// HEAD-probes each server's base URL. Dead servers are marked and skipped in the chain.
// Cached for 5 minutes per session.
// v3.17.26: persistent health cache — survives app restarts so dead servers
// don't reappear after relaunch. localStorage with 24h TTL.
const HEALTH_STORAGE_KEY = 'ajo_server_health_v1';
const healthCache = new Map();
// v3.17.51: ONE cache key shape for both write (probeServerHealth) and read
// (generateUniversalServers). Key = origin + first path segment — probing a
// bare origin can pass while the embed path is dead, so the compound key is
// the more honest liveness signal.
function healthKey(url) {
  try {
    const u = new URL(url);
    return u.origin + u.pathname.split('/').slice(0, 2).join('/');
  } catch { return String(url || ''); }
}
try {
  const raw = localStorage.getItem(HEALTH_STORAGE_KEY);
  if (raw) {
    const parsed = JSON.parse(raw);
    const now = Date.now();
    for (const [origin, entry] of Object.entries(parsed)) {
      if (now - entry.at < 24 * 60 * 60 * 1000) healthCache.set(origin, entry);
    }
  }
} catch {}
function persistHealthCache() {
  try {
    const obj = {};
    for (const [k, v] of healthCache.entries()) obj[k] = v;
    localStorage.setItem(HEALTH_STORAGE_KEY, JSON.stringify(obj));
  } catch {}
}

export async function probeServerHealth(url) {
  if (!url) return false;
  try {
    const origin = healthKey(url);
    if (healthCache.has(origin)) {
      const cached = healthCache.get(origin);
      if (Date.now() - cached.at < 5 * 60 * 1000) return cached.alive;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(origin, { method: 'HEAD', signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    const alive = res.ok || res.status < 500;
    healthCache.set(origin, { alive, at: Date.now() });
    persistHealthCache();
    return alive;
  } catch {
    return false;
  }
}
