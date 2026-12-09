/**
 * Watch History, Media Favorites, Channel Favorites & Personalization Manager
 */

const HISTORY_KEY = 'ajo_watch_history_v1';
const FAVORITES_KEY = 'ajo_favorites_v1';
const LEGACY_WATCHLIST_KEY = 'ajo_watchlist';
const WATCHLIST_MIGRATED_KEY = 'ajo_watchlist_migrated_v1';
const FAV_CHANNELS_KEY = 'ajo_fav_channels_v1';
const SLEEP_TIMER_KEY = 'ajo_sleep_timer_state';

function normalizeTitle(t) {
  return String(t || '').toLowerCase().trim().replace(/[^a-z0-9]/g, '');
}

// ==========================================
// CONTINUE WATCHING -> HOME LAUNCHER BRIDGE
// ==========================================
// The Home launcher's Continue Watching rail reads content://com.ajo.androidtv/continue,
// which serves exactly what we push here on every history change.
function continuePosterOf(it) {
  return it.poster || it.posterUrl || it.poster_url || it.backdrop || it.image || it.logo || '';
}

function continueIdOf(it) {
  return it.id || it.tmdb_id || it.imdb_id || '';
}

export function syncContinueToNative() {
  try {
    if (typeof window === 'undefined' || !window.AjoLink || !window.AjoLink.setContinueJson) return;
    const items = getWatchHistory().slice(0, 12).map((h) => {
      const title = h.title_en || h.title || h.name || '';
      const id = continueIdOf(h);
      const tmdb = h.tmdb_id || (String(id).match(/tmdb-(?:ep-)?(\d+)/) || [])[1] || '';
      const subTitle = h.season_number
        ? `S${h.season_number} E${h.episode_number || 1}`
        : (h.year ? String(h.year) : '');
      return {
        title,
        subTitle,
        poster: continuePosterOf(h),
        deepLink: `ajo://watch/${encodeURIComponent(id)}?type=${encodeURIComponent(h.type || '')}&title=${encodeURIComponent(title)}&tmdb=${encodeURIComponent(tmdb)}`,
        package: 'com.ajo.androidtv',
        updatedAt: h.lastWatched || Date.now(),
        progress: h.duration > 0 ? Math.min(1, h.currentTime / h.duration) : -1,
        source: 'AJO TV'
      };
    }).filter((i) => i.title && !i.deepLink.includes('watch/?') && !i.deepLink.endsWith('watch/'));
    window.AjoLink.setContinueJson(JSON.stringify({ items }));
  } catch { /* bridge absent on web builds */ }
}


export function matchMediaItem(a, b) {
  if (!a || !b) return false;
  const idA = a.id || a.tmdb_id || a.imdb_id || a.kinopoisk_id || a.movie_id;
  const idB = b.id || b.tmdb_id || b.imdb_id || b.kinopoisk_id || b.movie_id;
  if (idA && idB && String(idA) === String(idB)) return true;

  const titleA = normalizeTitle(a.title_en || a.title || a.name);
  const titleB = normalizeTitle(b.title_en || b.title || b.name);
  if (titleA && titleB && titleA === titleB) return true;
  return false;
}

// ==========================================
// WATCH PROGRESS & CONTINUE WATCHING
// ==========================================
function episodePosition(item) {
  const id = String(item?.id || '').match(/^tmdb-ep-\d+-(\d+)-(\d+)/);
  const episode = Number(item?.episode_number || item?.episode_num || item?.episode || id?.[2]);
  return episode > 0 ? { season: Number(item?.season_number || item?.season_num || item?.season || id?.[1]) || 1, episode } : null;
}

function seriesIdentity(item) {
  return String(item?.series_id || item?.tmdb_id || item?.moviboxId
    || (String(item?.id || '').match(/^tmdb-ep-(\d+)-/) || [])[1] || item?.id || '');
}

// Favorites remain title-scoped; watch positions must not leak between episodes.
export function matchWatchHistoryItem(a, b) {
  const first = episodePosition(a), second = episodePosition(b);
  if (first && second && (first.season !== second.season || first.episode !== second.episode)) return false;
  if ((first || second) && seriesIdentity(a) && seriesIdentity(a) === seriesIdentity(b)) return true;
  return matchMediaItem(a, b);
}

export function saveProgress(item, currentTime, duration) {
  if (!item || !Number.isFinite(currentTime) || !Number.isFinite(duration) || duration <= 0) return;
  const isLive = Boolean(item.is_live || item.type === 'live' || item.year === 'LIVE' || item.category === 'Live TV' || item.category === 'Sports' || item.category === 'News');
  if (isLive) return;

  const percentage = Math.min(100, Math.max(0, Math.round((currentTime / duration) * 100)));

  // If content is finished (>92%), remove from Continue Watching
  if (percentage >= 92) {
    deleteHistoryItem(item);
    return;
  }

  // Any real playback > 5 seconds counts
  if (currentTime < 5) return;

  try {
    const history = getWatchHistory();
    const existingIndex = history.findIndex(h => matchWatchHistoryItem(h, item));

    const historyEntry = {
      ...item,
      currentTime: Math.floor(currentTime),
      duration: Math.floor(duration),
      percentage,
      serverUrl: item?.server?.url || item?.url || '',
      lastWatched: Date.now()
    };

    if (existingIndex !== -1) {
      history.splice(existingIndex, 1);
    }
    history.unshift(historyEntry);

    localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 30)));
    syncContinueToNative();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ajo-watch-history-updated', { detail: historyEntry }));
    }
  } catch (err) {
    console.warn("Failed to save progress:", err);
  }
}

export function getWatchHistory() {
  try {
    const data = localStorage.getItem(HISTORY_KEY);
    const parsed = data ? JSON.parse(data) : [];
    // v3.17.51: a corrupted entry (object instead of array) used to make every
    // downstream findIndex/map throw — progress silently stopped saving.
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

export function getWatchProgress(item) {
  if (!item) return null;
  const isLive = Boolean(item.is_live || item.type === 'live' || item.year === 'LIVE');
  if (isLive) return null;
  try {
    const history = getWatchHistory();
    const entry = history.find(h => matchWatchHistoryItem(h, item));
    if (entry && entry.currentTime >= 5 && entry.percentage < 92) {
      return entry;
    }
  } catch {}
  return null;
}

export function deleteHistoryItem(item) {
  if (!item) return;
  try {
    const history = getWatchHistory();
    const filtered = history.filter(h => !matchWatchHistoryItem(h, item));
    localStorage.setItem(HISTORY_KEY, JSON.stringify(filtered));
    syncContinueToNative();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ajo-watch-history-updated'));
    }
  } catch (err) {}
}


// ==========================================
// MY WATCHLIST & MOVIE/SHOW FAVORITES
// ==========================================
export function getFavorites() {
  try {
    const readArray = key => {
      try { const value = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : []; }
      catch { return []; }
    };
    const favorites = readArray(FAVORITES_KEY);
    if (!localStorage.getItem(WATCHLIST_MIGRATED_KEY)) {
      for (const item of readArray(LEGACY_WATCHLIST_KEY)) {
        if (!favorites.some(existing => matchMediaItem(existing, item))) favorites.push(item);
      }
      // Keep legacy bytes intact. The marker prevents removed items reappearing.
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
      localStorage.setItem(WATCHLIST_MIGRATED_KEY, '1');
    }
    return favorites;
  } catch (err) {
    return [];
  }
}

export function subscribeFavorites(callback) {
  const refresh = () => callback(getFavorites());
  const onStorage = event => {
    if (!event.key || event.key === FAVORITES_KEY || event.key === LEGACY_WATCHLIST_KEY) refresh();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('ajo-favorites-updated', refresh);
    window.addEventListener('storage', onStorage);
  }
  refresh();
  return () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('ajo-favorites-updated', refresh);
      window.removeEventListener('storage', onStorage);
    }
  };
}

export function isFavorite(item) {
  if (!item) return false;
  const favs = getFavorites();
  return favs.some(f => matchMediaItem(f, item));
}

export function toggleFavorite(item) {
  if (!item) return false;
  try {
    const favs = getFavorites();
    const index = favs.findIndex(f => matchMediaItem(f, item));

    let isNowFav = false;
    if (index !== -1) {
      favs.splice(index, 1);
      isNowFav = false;
    } else {
      favs.unshift({
        ...item,
        addedAt: Date.now()
      });
      isNowFav = true;
    }

    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favs));
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new Event('ajo-favorites-updated'));
    }
    return isNowFav;
  } catch (err) {
    console.warn("Failed to toggle favorite:", err);
    return false;
  }
}

// ==========================================
// CHANNEL FAVORITES & PINNING
// ==========================================
export function getFavoriteChannels() {
  try {
    const data = localStorage.getItem(FAV_CHANNELS_KEY);
    return data ? JSON.parse(data) : [];
  } catch (err) {
    return [];
  }
}

export function isFavoriteChannel(channel) {
  if (!channel) return false;
  const favChannels = getFavoriteChannels();
  const chId = channel.id || channel.title;
  return favChannels.some(c => (c.id || c.title) === chId);
}

export function toggleFavoriteChannel(channel) {
  if (!channel) return false;
  try {
    const favChannels = getFavoriteChannels();
    const chId = channel.id || channel.title;
    const index = favChannels.findIndex(c => (c.id || c.title) === chId);

    let isNowFav = false;
    if (index !== -1) {
      favChannels.splice(index, 1);
      isNowFav = false;
    } else {
      favChannels.unshift({
        ...channel,
        is_favorite: true,
        favoritedAt: Date.now()
      });
      isNowFav = true;
    }

    localStorage.setItem(FAV_CHANNELS_KEY, JSON.stringify(favChannels));
    return isNowFav;
  } catch (err) {
    console.warn("Failed to toggle favorite channel:", err);
    return false;
  }
}

// ==========================================
// BEDTIME SLEEP TIMER
// ==========================================
let sleepTimerTimeout = null;


// v3.12.93 / phone v3.4.1: dead-item blocklist — when every stream source for
// a title fails, the title stops appearing in catalogs and search until its
// TTL expires (sources recover all the time). Delivers "only show thumbnails
// that actually stream" reactively, without probing thousands of items.
const DEAD_ITEMS_KEY = 'ajo_dead_items_v1';
const DEAD_ITEM_TTL = 14 * 24 * 60 * 60 * 1000;

function readDeadItemMap() {
  try {
    const raw = localStorage.getItem(DEAD_ITEMS_KEY);
    const map = raw ? JSON.parse(raw) : {};
    const now = Date.now();
    const pruned = {};
    for (const [id, ts] of Object.entries(map)) {
      if (now - Number(ts) < DEAD_ITEM_TTL) pruned[id] = ts;
    }
    return pruned;
  } catch { return {}; }
}

export function markItemDead(itemId) {
  if (!itemId) return;
  try {
    const map = readDeadItemMap();
    map[String(itemId)] = Date.now();
    // bound the map so years of failures can't grow localStorage forever
    const entries = Object.entries(map);
    if (entries.length > 500) {
      entries.sort((a, b) => b[1] - a[1]);
      const trimmed = Object.fromEntries(entries.slice(0, 500));
      localStorage.setItem(DEAD_ITEMS_KEY, JSON.stringify(trimmed));
      return;
    }
    localStorage.setItem(DEAD_ITEMS_KEY, JSON.stringify(map));
  } catch {}
}

export function getDeadItemIds() {
  return new Set(Object.keys(readDeadItemMap()));
}


/** Filter helper for catalog/search arrays. */
export function filterAliveItems(items) {
  if (!Array.isArray(items) || !items.length) return items || [];
  const dead = getDeadItemIds();
  if (!dead.size) return items;
  return items.filter((i) => i && !dead.has(String(i.id)));
}
