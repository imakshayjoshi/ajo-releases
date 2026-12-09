import { getIPTVChannels, LOGO_OVERRIDES, normalizeChannelKey } from './iptv.js';
import { isSafeHttpUrl, generateUniversalServers, detectStreamType } from '../utils/streamingEngines.js';
import { filterAliveItems } from './history.js';

const BASE_URL = 'https://mapi.elochkaigolochla.com/api/v1';
const CACHE_KEY = 'ajo_catalog_v6';
const CACHE_TTL = 30 * 60 * 1000;
let memoryCatalog = null;

// v3.17.50: mapi NOW sends `access-control-allow-origin: *` (verified Nov 7
// 2026) and answers in ~1.6s. The VPS proxy takes ~7s and its backend is
// flapping (502s on /health.json + /live/channels.json). Direct is now primary;
// the proxy remains as a fallback for networks where mapi is blocked.
const MAPI_PROXY = 'https://new.ajo.co.in/channels/fetch?u=';
async function fetchJson(url, timeout = 8000) {
  const isMapi = url && url.startsWith('https://mapi.elochkaigolochla.com');
  const candidates = isMapi
    ? [url, MAPI_PROXY + encodeURIComponent(url)]
    : [url];
  let lastError = null;
  for (const candidate of candidates) {
    // v3.17.51: fresh controller per candidate — a shared one meant the proxy
    // fallback inherited an already-expired timer after a slow direct attempt.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(candidate, {
        signal: controller.signal,
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) { lastError = new Error(`HTTP ${response.status}`); continue; }
      return await response.json();
    } catch (e) {
      lastError = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error('fetch failed');
}

export function normalizeMediaItem(item, category = 'movie') {
  if (!item) return null;
  // v3.17.59: Adult content filter — NEVER show adult/porn items (user rule)
  if (isAdultContent(item)) return null;
  
  const live = category === 'live' || item.is_live || item.type === 'live' || item.type === 'broadcast' || item.year === 'LIVE';
  
  let title = item.title_en || item.title || item.title_ru || item.name || '';
  if (typeof title === 'object' && title !== null) {
    title = title.en || title.ru || title.name || title.title || '';
  }
  title = String(title || '').trim();
  if (!title) return null;

  const rawPlayers = Array.isArray(item.players) ? item.players
    : Array.isArray(item.player) ? item.player : [];
  
  const firstUrl = rawPlayers[0]?.url || (typeof item.url === 'string' ? item.url : '') || (typeof item.stream_url === 'string' ? item.stream_url : '');
  const hasPlayableSource = isSafeHttpUrl(firstUrl) || Boolean(item.tmdb_id || item.movie_id || item.imdb_id);

  let poster = item.poster_url || item.poster || item.logo || '';
  if (typeof poster === 'object' && poster !== null) {
    poster = poster.url || poster.src || poster.poster || '';
  }
  poster = String(poster || '').trim();

  if (live) {
    const key = normalizeChannelKey(title);
    if (LOGO_OVERRIDES[key]) {
      poster = LOGO_OVERRIDES[key];
    }
  }

  let desc = item.description || item.overview || item.plot || '';
  if (typeof desc === 'object' && desc !== null) {
    desc = desc.en || desc.ru || desc.text || '';
  }
  desc = String(desc || '').trim();

  let yearStr = null;
  if (item.year && item.year !== 'LIVE') {
    yearStr = String(item.year).trim();
  }

  let ratingStr = '';
  if (item.ratings) {
    const rawR = item.ratings.imdb || item.ratings.kinopoisk || item.ratings.rating || '';
    if (typeof rawR === 'object' && rawR !== null) {
      ratingStr = String(rawR.rating || rawR.score || rawR.imdb || '');
    } else {
      ratingStr = String(rawR || '');
    }
  } else if (typeof item.rating === 'string' || typeof item.rating === 'number') {
    ratingStr = String(item.rating);
  }
  if (ratingStr === '[object Object]') ratingStr = '';

  const rawType = String(item.type || '').toLowerCase();
  const isSeries = rawType === 'serial' || rawType === 'series' || rawType === 'tv' || (Array.isArray(item.episodes) && item.episodes.length > 0);

  return {
    ...item,
    id: String(item.id || item.tmdb_id || item.kinopoisk_id || item.movie_id || `${category}:${title}`),
    title,
    title_en: title,
    poster,
    poster_url: poster,
    backdrop_url: typeof item.backdrop_url === 'string' ? item.backdrop_url : poster,
    url: firstUrl,
    stream_url: firstUrl,
    playable: hasPlayableSource,
    is_live: live,
    type: live ? 'live' : isSeries ? 'series' : 'movie',
    category: (() => {
      let c = item.category || category;
      if (typeof c === 'object' && c !== null) {
        if (Array.isArray(c) && c.length > 0) {
          c = typeof c[0] === 'object' ? c[0]?.name || c[0]?.title || '' : String(c[0]);
        } else {
          c = c.name || c.title || c.label || c.slug || '';
        }
      }
      c = String(c || '').trim();
      if (!c || c === '[object Object]') {
        return category === 'bollywood' ? 'Bollywood' : category === 'hollywood' ? 'Hollywood' : category === 'serials' ? 'Web Series' : 'HD';
      }
      // v3.12.80 (mixed-category fix): the caller's fetch bucket (serials /
      // hollywood / bollywood) must NOT pin the item's type. A movie that
      // landed in the serials feed was labeled 'serials' and then leaked into
      // the Series tab. Re-stamp category from the resolved type whenever the
      // two disagree, so Movies/Series grids stay clean.
      const lower = c.toLowerCase();
      const saysSeries = lower === 'serials' || lower === 'series' || lower === 'web series' || lower === 'tv';
      const saysMovie = lower === 'movie' || lower === 'movies' || lower === 'hollywood' || lower === 'bollywood';
      if (isSeries && saysMovie) return 'Web Series';
      if (!isSeries && saysSeries) return 'HD';
      return c;
    })(),
    players: rawPlayers.length > 0 ? rawPlayers.map(p => {
      // v3.9.55: Pikashow marks every player as source:"iframe" but some URLs
      // are actually HLS (m3u8) or direct video. Re-detect from the URL so the
      // streaming engine routes them to the native video element instead of an
      // iframe that never fires loadedmetadata (causes "stuck at Loading").
      const u = typeof p === 'string' ? p : p?.url || p?.src || p?.file || '';
      if (!u) return { ...p, source: 'embed', type: 'embed' };
      // Re-detect from the URL alone (NOT the declared type, which is often a
      // stale 'iframe'). Mirrors what generateUniversalServers will decide.
      const t = detectStreamType(u);
      if (t === 'hls' || t === 'video' || t === 'dash') {
        return { ...p, url: u, source: t, type: t };
      }
      return { ...p, url: u };
    }) : (firstUrl ? [{ name: 'Stream', url: firstUrl, source: 'hls', type: 'hls', quality: 'Auto' }] : []),
    player: rawPlayers.length > 0 ? rawPlayers.map(p => {
      const u = typeof p === 'string' ? p : p?.url || p?.src || p?.file || '';
      if (!u) return { ...p, source: 'embed', type: 'embed' };
      const t = detectStreamType(u);
      if (t === 'hls' || t === 'video' || t === 'dash') {
        return { ...p, url: u, source: t, type: t };
      }
      return { ...p, url: u };
    }) : (firstUrl ? [{ name: 'Stream', url: firstUrl, source: 'hls', type: 'hls', quality: 'Auto' }] : []),
    ratings: ratingStr ? { imdb: ratingStr } : null,
    rating: ratingStr,
    genres: Array.isArray(item.genres) ? item.genres.map(g => typeof g === 'object' ? g?.name || '' : String(g)) : [],
    year: yearStr,
    duration: typeof item.duration === 'string' || typeof item.duration === 'number' ? String(item.duration) : null,
    description: desc,
    provider: typeof item.provider === 'string' ? item.provider : null
  };
}

function isAdultContent(item) {
  if (!item) return false;
  const title = String(item.title || item.name || '').toLowerCase();
  const desc = String(item.description || item.overview || item.plot || '').toLowerCase();
  const genres = Array.isArray(item.genres)
    ? item.genres.map(g => typeof g === 'object' ? (g?.name || '').toLowerCase() : String(g).toLowerCase())
    : [];
  const allText = [title, desc, ...genres].join(' ');

  // Known adult titles/keywords (Indonesian + English)
  const adultKeywords = [
    'tante siska', 'tante girang', 'bokep', 'memek', 'kontol', 'ngentot', 'colmek',
    'porn', 'xxx', 'adult', 'erotic', 'sex', 'nude', 'naked', 'uncensored',
    'jav', 'av idol', 'hentai', 'ecchi', 'softcore', 'hardcore',
    'blue film', 'bokep indo', 'video mesum', 'film dewasa',
    'lonte', 'pelacur', 'sundal', 'binal', 'cabul', 'mesum'
  ];

  // Check title/description for adult keywords
  for (const kw of adultKeywords) {
    if (allText.includes(kw)) return true;
  }

  // Check genres for adult categories
  const adultGenres = ['adult', 'erotic', 'pornographic', 'xxx', '18+'];
  for (const g of genres) {
    if (adultGenres.includes(g)) return true;
  }

  // TMDB adult flag (if present)
  if (item.adult === true) return true;

  return false;
}

function readCachedCatalog() {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (cached && Date.now() - cached.savedAt < CACHE_TTL) {
      return (memoryCatalog = cached.data);
    }
  } catch {}
  return null;
}

export async function loadCatalog() {
  const cached = readCachedCatalog();
  if (cached) return cached;

  const payload = await fetchJson(BASE_URL + '/catalog');
  const sections = payload?.result?.full || payload?.full || [];
  const result = { all: [], bollywood: [], hollywood: [], serials: [] };
  const seen = new Set();

  for (const section of sections) {
    const name = String(section.name || '').toLowerCase();
    // Content filter: skip adult sections entirely (user-facing family app)
    if (/erotic|adult|porn|18\+|xxx/.test(name)) continue;
    for (const raw of section.movies || section.items || []) {
      // v3.17.59: Adult content filter — NEVER show adult/porn items (user rule)
      if (isAdultContent(raw)) continue;
      
      const rawType = String(raw.type || '').toLowerCase();
      const isRawSerial = rawType === 'serial' || rawType === 'series' || rawType === 'tv' || raw.is_serial || Array.isArray(raw.episodes);
      const isRawMovie = rawType === 'movie' || raw.is_movie;

      let category;
      if (isRawSerial) {
        category = 'serials';
      } else if (isRawMovie) {
        category = name.includes('hollywood') ? 'hollywood' : 'bollywood';
      } else if (name.includes('hollywood')) {
        category = 'hollywood';
      } else if ((name.includes('series') || name.includes('serial') || name.includes('tv show')) && !name.includes('movie')) {
        category = 'serials';
      } else {
        category = 'bollywood';
      }

      const item = normalizeMediaItem(raw, category);
      const key = item ? String(item.id) + ':' + item.url : '';
      if (!item?.playable || seen.has(key)) continue;
      seen.add(key);

      result.all.push(item);
      result[category].push(item);
    }
  }

  memoryCatalog = result;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt: Date.now(), data: result }));
  } catch {}
  return result;
}

export async function getLiveBroadcasts() {
  const groups = await Promise.allSettled([
    fetchJson(BASE_URL + '/new-broadcasts'),
    getIPTVChannels()
  ]);

  const raw = [];
  if (groups[0].status === 'fulfilled') {
    raw.push(...(Array.isArray(groups[0].value) ? groups[0].value : groups[0].value?.results || groups[0].value?.result || []));
  }
  if (groups[1].status === 'fulfilled') {
    raw.push(...groups[1].value);
  }

  // v3.8.2: dedupe by URL, not by title. iptv-org carries many distinct
  // channels whose display titles collide after lowercase ("Sony TV" etc),
  // so title-keyed dedup silently dropped hundreds of real channels.
  // URL is the identity of a channel; same URL = same channel.
  // v3.9 CURATION: the VPS broadcast catalog must pass the SAME language
  // filter as our playlists — previously it re-introduced Bangla/Telugu/
  // Tamil feeds and floated unranked channels above the priority brands.


  const { isBlockedChannelTitle, channelPriority, normalizeChannelKey: normalizeTitleKey, isAllowedLanguageChannel } = await import('./iptv.js');
  const seenMap = new Map();
  raw.forEach((entry) => {
    const item = normalizeMediaItem(entry, 'live');
    if (!item?.playable) return;
    if (isAllowedLanguageChannel && !isAllowedLanguageChannel(item)) return;
    const titleKey = normalizeTitleKey(item.title_en || item.title);
    if (!titleKey || isBlockedChannelTitle(item.title_en || item.title)) return;
    
    if (seenMap.has(titleKey)) {
      const existing = seenMap.get(titleKey);
      if (item.players && item.players.length > 0) {
        const newUrl = item.players[0].url;
        // only add if this URL isn't already in the existing players list
        if (!existing.players.some(p => p.url === newUrl)) {
          existing.players.push(item.players[0]);
          existing.player = existing.players;
        }
      }
    } else {
      seenMap.set(titleKey, item);
    }
  });
  const merged = Array.from(seenMap.values());
  return merged.sort((a, b) => {
    const pa = channelPriority(a.title_en || a.title);
    const pb = channelPriority(b.title_en || b.title);
    if (pa !== pb) return pa - pb;
    return String(a.title_en || a.title).localeCompare(String(b.title_en || b.title));
  });
}

export async function getBollywoodCatalog() {
  try {
    const [mapiRes, tmdbRes] = await Promise.allSettled([
      loadCatalog().then(c => c.bollywood),
      import('./tmdb.js').then(m => m.getTmdbIndianMovies())
    ]);
    const mapiList = mapiRes.status === 'fulfilled' && Array.isArray(mapiRes.value) ? mapiRes.value : [];
    const tmdbList = tmdbRes.status === 'fulfilled' && Array.isArray(tmdbRes.value) ? tmdbRes.value : [];
    
    // Merge TMDB Indian movies (such as Bandar) with mapi catalog
    const seen = new Set();
    const merged = [];
    for (const item of [...tmdbList, ...mapiList]) {
      const key = (item.title || '').toLowerCase().trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged;
  } catch {
    return [];
  }
}

export async function getHollywoodCatalog() {
  try {
    const [mapiRes, tmdbRes] = await Promise.allSettled([
      loadCatalog().then(c => c.hollywood),
      import('./tmdb.js').then(m => m.getTmdbCatalog('movie', 'popular'))
    ]);
    const mapiList = mapiRes.status === 'fulfilled' && Array.isArray(mapiRes.value) ? mapiRes.value : [];
    const tmdbList = tmdbRes.status === 'fulfilled' && Array.isArray(tmdbRes.value) ? tmdbRes.value : [];
    
    const seen = new Set();
    const merged = [];
    for (const item of [...tmdbList, ...mapiList]) {
      const key = (item.title || '').toLowerCase().trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged;
  } catch {
    return [];
  }
}

export async function getSerialsCatalog() {
  try {
    const [mapiRes, tmdbRes] = await Promise.allSettled([
      loadCatalog().then(c => c.serials),
      import('./tmdb.js').then(m => m.getTmdbCatalog('tv', 'popular'))
    ]);
    const mapiList = mapiRes.status === 'fulfilled' && Array.isArray(mapiRes.value) ? mapiRes.value : [];
    const tmdbList = tmdbRes.status === 'fulfilled' && Array.isArray(tmdbRes.value) ? tmdbRes.value : [];
    
    const seen = new Set();
    const merged = [];
    for (const item of [...tmdbList, ...mapiList]) {
      const key = (item.title || '').toLowerCase().trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged;
  } catch {
    return [];
  }
}


export async function getSeriesEpisodes(movieId) {
  if (!movieId) return [];
  try {
    const data = await fetchJson(BASE_URL + '/serial/episodes/' + encodeURIComponent(movieId));
    const raw = Array.isArray(data) ? data : data?.results || data?.result || [];
    return raw.flatMap((episode, index) => {
      // v3.12.50: PIKASHOW episode rows often omit season/episode per row — bind
      // explicit numbers (falling back to list order) BEFORE building mirrors, or
      // every episode bakes the same Season 1 Episode 1 embed URL ("episode 8
      // streams episode 1").
      const numbered = {
        ...episode,
        season_number: Number(episode.season_number || episode.season_num || episode.season || 1) || 1,
        episode_number: Number(episode.episode_number || episode.episode_num || episode.episode || index + 1) || index + 1
      };
      const sources = generateUniversalServers(numbered);
      return sources.length ? [{
        ...numbered,
        id: String(episode.id || `${movieId}:${index + 1}`),
        episode: String(numbered.episode_number),
        players: sources,
        player: sources,
        url: sources[0].url,
        playable: true
      }] : [];
    });
  } catch {
    return [];
  }
}

// Dead PikaShow vestiges removed in v3.9.0
export function getFallbackCatalog() { return []; }
export function getFallbackLiveChannels() { return []; }
