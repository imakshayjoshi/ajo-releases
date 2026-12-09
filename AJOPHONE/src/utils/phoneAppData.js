import { bounded, abortError, liveServersFor } from './phonePlaybackSession.js';
import { normalizeLiveChannel } from '../api/live.js';

/** Primary/cached content owns first paint. Optional TMDB fallback runs only if empty. */
export async function loadPhoneCatalog(deps, { signal, timeoutMs = 9000 } = {}) {
  const catalog = await bounded(() => deps.loadCatalog(), { signal, timeoutMs, fallback: null, optional: true });
  if (signal?.aborted) throw abortError();
  const all = Array.isArray(catalog?.all) ? catalog.all : [];
  if (all.length) {
    const series = all.filter(item => ['series', 'serial', 'tv'].includes(item.type));
    const movies = all.filter(item => !['series', 'serial', 'tv', 'live'].includes(item.type));
    return {
      trending: [...movies.slice(0, 20), ...series.slice(0, 20)], movies, series,
      nowPlaying: movies.slice(20, 40),
      bollywood: movies.filter(item => item.category === 'bollywood').slice(0, 30),
      hollywood: movies.filter(item => item.category === 'hollywood').slice(0, 30),
    };
  }
  const fallback = fn => bounded(() => fn(), { signal, timeoutMs: 4500, fallback: [], optional: true });
  const [trending, movies, series] = await Promise.all([
    fallback(() => deps.getTmdbTrending('all', 'week')),
    fallback(() => deps.getTmdbIndianMovies()),
    fallback(() => deps.getTmdbCatalog('tv', 'popular')),
  ]);
  if (signal?.aborted) throw abortError();
  const array = value => Array.isArray(value) ? value : [];
  return { trending: array(trending), movies: array(movies), series: array(series), nowPlaying: [], bollywood: [], hollywood: [] };
}

async function liveFeed(url, { fetchImpl, signal, timeoutMs }) {
  return bounded(async requestSignal => {
    const response = await fetchImpl(url, { signal: requestSignal, cache: 'no-store' });
    if (!response.ok) return [];
    const data = await response.json(); // Exactly once, including the emptiness decision.
    const rows = data.channels || data.items || data;
    return Array.isArray(rows) ? rows : [];
  }, { signal, timeoutMs, fallback: [], optional: true });
}

/** Merge duplicate channels without throwing away their alternate source metadata. */
export function mergePhoneLiveChannels(rows) {
  const channels = new Map();
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const title = String(raw.title_en || raw.title || raw.name || '').trim();
    if (!title) continue;
    const primary = raw.url || raw.players?.[0]?.url || raw.player?.[0]?.url;
    const channel = normalizeLiveChannel({ ...raw, name: title, url: primary });
    if (!channel) continue;
    channel.players = liveServersFor({ ...raw, ...channel });
    channel.player = channel.players;
    const key = title.toLowerCase();
    const previous = channels.get(key);
    if (previous) {
      previous.players = liveServersFor({ ...previous, players: [...previous.players, ...channel.players], player: [] });
      previous.player = previous.players;
    } else channels.set(key, channel);
  }
  return [...channels.values()];
}

export async function loadPhoneLive({ signal, fetchImpl = fetch, timeoutMs = 8000, fallback } = {}) {
  const feeds = await Promise.all([
    liveFeed('https://new.ajo.co.in/live/channels.json', { fetchImpl, signal, timeoutMs }),
    liveFeed('https://new.ajo.co.in/api/live?limit=500', { fetchImpl, signal, timeoutMs }),
  ]);
  if (signal?.aborted) throw abortError();
  let channels = mergePhoneLiveChannels(feeds.flat());
  if (!channels.length && fallback) {
    const rows = await bounded(() => fallback(), { signal, timeoutMs, fallback: [], optional: true });
    channels = mergePhoneLiveChannels(rows);
  }
  if (signal?.aborted) throw abortError();
  return channels;
}
