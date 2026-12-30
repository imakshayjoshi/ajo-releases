import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { loadCatalog as loadPikashowCatalog, normalizeMediaItem, getLiveBroadcasts } from './api/pikashow';
import { getLiveChannels, isPopularLiveChannel, classifyLiveChannel, hasWorkingPlayer, applyLiveSourceOverride, probeLiveChannels, guessLiveLogo, squashLiveName } from './api/live';
import { LiveView } from './components/LiveView';
import { getLiveSportsEvents } from './api/sports';
import { getWatchHistory, saveProgress, getWatchProgress, deleteHistoryItem, filterAliveItems, syncContinueToNative, getFavorites, subscribeWatchlist, mergeWatchlistItems } from './api/history';
import { runStreamHealthSweep } from './utils/streamHealth';
import { checkForAppUpdates } from './api/otaUpdate';
import { getTmdbTrending, getTmdbCatalog, getTmdbCatalogDeep, getTmdbIndianMovies, getTmdbNowPlaying, getBecauseYouWatched } from './api/tmdb';
import { getRankedServers } from './api/mirrorHealth';
import { getBingrAnimeDeep } from './api/bingr';
import { getTamilmvLatest } from './api/tamilmv';
import { getAddonCatalogs, getAddonStreams } from './api/stremio';
import { GoogleTVHeader } from './components/GoogleTVHeader';
import { RegionalBrowseView } from './components/RegionalBrowseView';
import { HeroBanner } from './components/HeroBanner';
import { OtaBanner } from './components/OtaBanner';
import { SplashScreen } from './components/SplashScreen';
import { MediaRail } from './components/MediaRail';
import { MediaGridView } from './components/MediaGridView';
import { MediaDetailsModal } from './components/MediaDetailsModal';
import { SearchView } from './components/SearchView';
import { SettingsView } from './components/SettingsView';
import { EPGGuideView } from './components/EPGGuideView';
import { TVPlayer } from './components/TVPlayer';
import { ProviderRow, ProviderCatalog } from './components/ProviderCatalog';
import { useSpatialNavigation } from './hooks/useSpatialNavigation';
import { shouldPreferNativePlayer, playInNativePlayer, isNativePlaybackActive, nativePlayerControl, setNativePlaybackActive } from './utils/nativePlayer';
import { generateUniversalServers } from './utils/streamingEngines';
import { consumeDeepLink, onDeepLink } from './api/deepLink';
import { backSurface, buildEpisodeItem, createPlaybackRequestGate, mediaFocusKey, settleCatalogSources } from './utils/tvUx.js';
import { prepareTvPlayback, livePlayback, isLiveMedia, releaseNativePlayback } from './utils/tvPlaybackSession.js';
import { readTvCatalogCache, mergeCatalogItems, catalogSections } from './utils/tvCatalogSession.js';
import './components/TVBrowse.css';
// v3.9.0 PERF: castSync lazy-loaded — the 27KB module was parsed eagerly on
// every startup even though cast is only used when a phone is actually paired.

export default function App() {
  const [activeTab, setActiveTab] = useState(() => new URLSearchParams(window.location.search).get('tab') || 'home');
  const [activeSubTab, setActiveSubTab] = useState('trending');
  const [activeProvider, setActiveProvider] = useState(null);
  const [loading, setLoading] = useState(true);
  const [catalogError, setCatalogError] = useState(null);

  // Catalogs
  const [bollywoodItems, setBollywoodItems] = useState([]);
  const [hollywoodItems, setHollywoodItems] = useState([]);
  const [seriesItems, setSeriesItems] = useState([]);
  const [sportsItems, setSportsItems] = useState([]);
  const [marathiItems, setMarathiItems] = useState([]);
  const [continueWatching, setContinueWatching] = useState([]);
  const [tmdbTrending, setTmdbTrending] = useState([]);
  const [tmdbMovies, setTmdbMovies] = useState([]);
  const [tmdbSeries, setTmdbSeries] = useState([]);
  const [nowPlaying, setNowPlaying] = useState([]);
  const [animeItems, setAnimeItems] = useState([]);
  const [tamilmvItems, setTamilmvItems] = useState([]);
  // v3.11.0: IPTV (9+ playlists) is heavy — load it AFTER first paint so the
  // app opens fast on low-RAM Fire TV sticks instead of blocking on playlists.
  const [liveItems, setLiveItems] = useState([]);
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [addonCatalogItems, setAddonCatalogItems] = useState([]);
  const [moviboxItems, setMoviboxItems] = useState([]);
  const [becauseYouWatched, setBecauseYouWatched] = useState([]);
  const [watchlist, setWatchlist] = useState(getFavorites);
  const [preparingPlayback, setPreparingPlayback] = useState(null);
  const preparingPlaybackRef = useRef(null);
  const playbackGateRef = useRef(createPlaybackRequestGate());
  const playbackRetryRef = useRef(null);
  const catalogGenerationRef = useRef(0);
  const catalogTimersRef = useRef([]);
  const catalogRequestRef = useRef(createPlaybackRequestGate());
  const catalogHasItemsRef = useRef(false);


  // Active Modals / Player
  const [selectedItem, setSelectedItem] = useState(null);
  const [activePlayback, setActivePlayback] = useState(null); // { item, server, episodes, episodeIndex }
  const activePlaybackRef = useRef(null);
  activePlaybackRef.current = activePlayback;
  // v3.17.1: Netflix-style cold-start splash — once per process, any key skips
  const [showSplash, setShowSplash] = useState(() => !window.__ajoSplashShown && !window.__ajoIntroPlayed && !window.AjoStartup?.hasPlayedStartupIntro?.());
  // v3.17.24: exit confirmation dialog state
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const exitInvokerRef = useRef(null);
  const [liveViewMode, setLiveViewMode] = useState('grid'); // 'grid' (high performance default) | 'epg'
  const [otaPrompt, setOtaPrompt] = useState(null);
  // v3.17.52: downloadProgress moved INTO OtaBanner (percent ticks were
  // re-rendering the whole app). The update-check guard reads the window flag
  // the banner sets while a download is in flight.
  // v3.17.7: ajo:// deep links from the Home launcher
  const [searchPrefill, setSearchPrefill] = useState('');
  const pendingLiveRef = useRef(null);

  // v3.10.0: remember which card had focus before a modal/player opened so
  // closing it returns the user to the exact same spot instead of dumping
  // focus on the Home pill or the first card in the DOM.
  const lastFocusedBeforeOverlayRef = useRef(null);
  const restoreFocusTimerRef = useRef(null);
  const prevTabRef = useRef(null);

  const rememberFocus = useCallback(() => {
    clearTimeout(restoreFocusTimerRef.current);
    try {
      const el = document.activeElement;
      // A details button is not the card that opened details.
      if (el?.closest?.('.tv-modal-card, .tv-player-container, .tv-preparing-dialog') && lastFocusedBeforeOverlayRef.current) return;
      if (el && el !== document.body && el.focus) {
        lastFocusedBeforeOverlayRef.current = { element: el, key: el.getAttribute('data-focus-key') };
      }
    } catch {}
  }, []);

  const restoreFocus = useCallback(() => {
    const target = lastFocusedBeforeOverlayRef.current;
    lastFocusedBeforeOverlayRef.current = null;
    clearTimeout(restoreFocusTimerRef.current);
    restoreFocusTimerRef.current = setTimeout(() => {
      // A title can appear in several rails. Restore the actual invoking control
      // before a same-title key, which otherwise picks the first duplicate.
      const el = target?.element && document.contains(target.element) ? target.element
        : target?.key ? Array.from(document.querySelectorAll('[data-focus-key]')).find(node => node.getAttribute('data-focus-key') === target.key) : null;
      if (el) {
        try { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return; } catch {}
      }
      const fallback = document.querySelector('.tv-card, .tv-nav-pill.active, .tv-hero');
      if (fallback) { try { fallback.focus(); } catch {} }
    }, 60);
  }, []);

  const cancelPreparingPlayback = useCallback(() => {
    playbackGateRef.current.cancel();
    preparingPlaybackRef.current = null;
    playbackRetryRef.current = null;
    setPreparingPlayback(null);
    setSelectedItem(null);
    restoreFocus();
  }, [restoreFocus]);

  useEffect(() => subscribeWatchlist(setWatchlist), []);
  useEffect(() => () => {
    playbackGateRef.current.cancel();
    catalogRequestRef.current.cancel();
    catalogGenerationRef.current++;
    catalogTimersRef.current.forEach(clearTimeout);
    clearTimeout(restoreFocusTimerRef.current);
  }, []);

  // Primary catalog and saved cards paint independently of TMDB/proxy/live.
  // The old category wrappers awaited both primary + TMDB before returning.
  const loadData = useCallback(async () => {
    const generation = ++catalogGenerationRef.current;
    const request = catalogRequestRef.current.begin();
    const isCurrent = () => generation === catalogGenerationRef.current && request.isCurrent();
    catalogTimersRef.current.forEach(clearTimeout);
    catalogTimersRef.current = [];
    setLoading(!catalogHasItemsRef.current);
    setCatalogError(null);
    setContinueWatching(getWatchHistory() || []);
    let freshItems = false;
    const setters = { bolly: setBollywoodItems, trending: setTmdbTrending, movies: setTmdbMovies, series: setTmdbSeries, releases: setNowPlaying };
    const sweepPool = [];
    const merge = (setter, items) => { if (items.length) setter(previous => mergeCatalogItems(items, previous)); };
    const publishPrimary = catalog => {
      const sections = catalogSections(catalog);
      // Re-normalize saved metadata through the existing family-content filter.
      const clean = items => filterAliveItems(items.filter(item => item && typeof item === 'object').map(item => normalizeMediaItem(item, item.category || (item.type === 'series' ? 'serials' : 'movie'))).filter(Boolean));
      const all = clean(sections.all);
      if (!all.length) return false;
      merge(setBollywoodItems, clean(sections.bollywood));
      merge(setHollywoodItems, clean(sections.hollywood));
      merge(setSeriesItems, clean(sections.serials));
      merge(setTmdbMovies, clean(sections.movies));
      merge(setTmdbSeries, clean(sections.serials));
      // The Spotlight rail may use real primary items until TMDB trending lands.
      merge(setTmdbTrending, all.slice(0, 20));
      catalogHasItemsRef.current = true;
      setLoading(false);
      sweepPool.push(...all);
      return true;
    };
    const cached = readTvCatalogCache(localStorage);
    if (publishPrimary(cached)) setCatalogError('Showing saved catalog while sources refresh.');
    const later = (fn, delay) => catalogTimersRef.current.push(setTimeout(() => { if (isCurrent()) fn(); }, delay));
    later(() => {
      const publish = (load, setter) => settleCatalogSources([['optional', load]], {
        isCurrent, signal: request.signal, onReady() {}, onValue: (_, items) => { if (items.length) setter(items); },
      });
      publish(() => getBingrAnimeDeep(3), setAnimeItems);
      publish(() => getTamilmvLatest(3), setTamilmvItems);
      publish(getLiveSportsEvents, setSportsItems);
      publish(async () => (await getAddonCatalogs()).flatMap(catalog => catalog.items).slice(0, 30), setAddonCatalogItems);
      publish(() => getBecauseYouWatched(getWatchHistory() || []), setBecauseYouWatched);
      publish(async () => {
        const m = await import('./api/movibox');
        const items = await m.getMoviboxCatalog();
        return filterAliveItems((items || []).map(m.normalizeMovibox).filter(Boolean));
      }, setMoviboxItems);
    }, 1200);
    later(() => {
      getTmdbCatalogDeep('movie', 15, items => { if (isCurrent()) merge(setTmdbMovies, filterAliveItems(items)); }).catch(() => {});
      getTmdbCatalogDeep('tv', 15, items => { if (isCurrent()) merge(setTmdbSeries, filterAliveItems(items)); }).catch(() => {});
    }, 3000);
    await settleCatalogSources([
      ['primary', async () => [await loadPikashowCatalog()]],
      ['bolly', getTmdbIndianMovies], ['trending', () => getTmdbTrending('all', 'week')],
      ['movies', () => getTmdbCatalog('movie', 'popular')], ['series', () => getTmdbCatalog('tv', 'popular')],
      ['releases', () => getTmdbNowPlaying(20)],
    ], {
      isCurrent, signal: request.signal, timeoutMs: 10000,
      onReady: () => setLoading(false),
      onValue: (key, raw) => {
        let published;
        if (key === 'primary') published = publishPrimary(raw[0]);
        else {
          const items = filterAliveItems(raw);
          published = items.length > 0;
          if (published) {
            merge(setters[key], items);
            if (key === 'movies') merge(setHollywoodItems, items);
            if (key === 'series') merge(setSeriesItems, items);
            catalogHasItemsRef.current = true;
          }
        }
        if (published) { freshItems = true; setCatalogError(null); }
        return published;
      },
    });
    if (!isCurrent()) return;
    if (!freshItems) setCatalogError(catalogHasItemsRef.current
      ? 'Showing saved catalog. Refresh could not complete.'
      : 'Could not load the catalog. Check your connection and retry. Live TV, Search and Settings are still available.');
    later(() => { try { runStreamHealthSweep(sweepPool); } catch {} }, 1000);
  }, []);

  const cancelCatalogLoading = useCallback(() => {
    catalogGenerationRef.current++;
    catalogRequestRef.current.cancel();
    catalogTimersRef.current.forEach(clearTimeout);
    catalogTimersRef.current = [];
    setLoading(false);
    setCatalogError(catalogHasItemsRef.current ? 'Showing saved catalog. Refresh cancelled.' : 'Catalog loading cancelled. You can retry or browse another section.');
  }, []);

  const lastLaunchedItemRef = useRef(null);

  // v3.12.30: Save progress and refresh Continue Watching when native player closes
  useEffect(() => {
    const handleNativeClosed = (e) => {
      setNativePlaybackActive(false);
      const playback = lastLaunchedItemRef.current;
      lastLaunchedItemRef.current = null;
      const curTime = e?.detail?.currentTime || 0;
      const dur = e?.detail?.duration || 0;
      if (playback && curTime >= 5 && dur > 0) {
        saveProgress({ ...playback.item, serverUrl: e?.detail?.serverUrl || playback.server?.url }, curTime, dur);
        setContinueWatching(getWatchHistory() || []);
      }
      if (playback && !preparingPlaybackRef.current && lastFocusedBeforeOverlayRef.current) restoreFocus();
    };
    const handleHistoryUpdated = () => {
      setContinueWatching(getWatchHistory() || []);
    };
    window.addEventListener('ajo-native-player-closed', handleNativeClosed);
    window.addEventListener('ajo-watch-history-updated', handleHistoryUpdated);
    return () => {
      window.removeEventListener('ajo-native-player-closed', handleNativeClosed);
      window.removeEventListener('ajo-watch-history-updated', handleHistoryUpdated);
    };
  }, [restoreFocus]);

  // v3.11.0 PERF: IPTV (16 playlists) no longer blocks startup. Kick it off
  // 1.2s after first paint so the Home tab renders instantly on low-RAM Fire
  // TV sticks; the Live TV tab forces an immediate load when opened.
  // v3.17.52: in-flight guard. The 1.2s lazy timer AND the tab-open effect can
  // both fire while a slow load is running (liveLoaded only flips at the END)
  // — that double-loaded the wall and raced the probe writes.
  const liveLoadingRef = useRef(false);

  const loadLiveTV = useCallback(async (retryCount = 0) => {
    if (liveLoadingRef.current) return;
    liveLoadingRef.current = true;
    try {
    const [merged, legacy] = await Promise.allSettled([getLiveChannels(), getLiveBroadcasts()]);
    // v3.12.74 (Lumio crash hardening): a failed network boot used to render
    // an empty wall even though a retry one second later would succeed. Keep
    // the first paint alive and retry instead of dying on one failed fetch.
    if (retryCount < 2) {
      const aggEmpty = merged.status !== 'fulfilled' || !merged.value.length;
      const oldEmpty = legacy.status !== 'fulfilled' || !legacy.value.length;
      if (aggEmpty && oldEmpty) {
        setTimeout(() => loadLiveTV(retryCount + 1), 1000 * (retryCount + 1));
        return;
      }
    }
    try {
      // v3.12.75: ported from the Fire TV fork (v3.12.69) — strict
      // popular-only curation on BOTH sources. This tree previously merged
      // the legacy iptv-org list raw (~900 junk/foreign FAST channels on top
      // of the aggregator), which is why the wall showed ~1,000 channels.
      const agg = merged.status === 'fulfilled' ? merged.value : [];
      const oldRaw = legacy.status === 'fulfilled' ? legacy.value : [];
      const old = oldRaw.filter((ch) => isPopularLiveChannel({
        name: ch.title_en || ch.title || ch.name,
        lang: ch.lang || '',
      })).map((ch) => ({ ...ch, category: classifyLiveChannel(ch.title_en || ch.title || ch.name) }));
      const seen = new Map();
      const seenIds = new Set();
      const push = (ch, fallbackSource) => {
        // v3.17.15: squash-key dedupe — "Star Sports 1 HD Hindi" (aggregator,
        // jio official) and "Star Sports 1 Hindi HD" (legacy junk mirror) are
        // the SAME channel. Aggregator entries are pushed first and win.
        const nameKey = squashLiveName(ch.title_en || ch.title || ch.name || '');
        if (!nameKey) return;
        const id = String(ch.id || ch.name || nameKey).trim();
        // v3.12.66: duplicate ids (e.g. DisneyJunior.in@SD) broke React keys.
        // Keep the FIRST copy — feed order is trust order — and de-dupe by
        // title at the same time.
        if (seenIds.has(id) || seen.has(nameKey)) return;
        seenIds.add(id);
        seen.set(nameKey, ch.id ? ch : { ...ch, id, source: ch.source || fallbackSource });
      };
      for (const ch of agg) push(ch, 'ajo-live');
      // v3.12.70: drop channels whose every player sits on a dead host, and
      // swap in the probed-live HD mirror for Star channels where one exists.
      for (const ch of old) {
        if (!hasWorkingPlayer(ch)) continue;
        push(applyLiveSourceOverride(ch), 'legacy-live');
      }
      // v3.12.69: sort popular-first so the wall opens on Sony/Star/Zee/Colors
      // instead of whatever order the feeds merged in.
      const popularityRank = (ch) => {
        const n = String(ch.title_en || ch.title || ch.name || '').toLowerCase();
        if (n.includes('sony sports') || n.includes('star sports') || n.includes('ten 1') || n.includes('ten 2') || n.includes('ten 3')) return 0;
        if (n.includes('sony') || n.includes('star plus') || n.includes('star bharat') || n.includes('star pravah')) return 1;
        if (n.includes('colors')) return 2;
        if (n.includes('zee')) return 3;
        if (n.includes('aaj tak') || n.includes('ndtv') || n.includes('republic') || n.includes('abp')) return 4;
        if (n.includes('discovery') || n.includes('national geographic') || n.includes('history') || n.includes('animal planet') || n.includes('epic')) return 5;
        return 9;
      };
      const sorted = Array.from(seen.values()).sort((a, b) => {
        const pa = popularityRank(a);
        const pb = popularityRank(b);
        if (pa !== pb) return pa - pb;
        return String(a.title_en || a.title || '').localeCompare(String(b.title_en || b.title || ''));
      });
      // v3.12.84: fill missing logos from the channel NAME (tv-logos repo,
      // verified file list). The legacy/iptv sources carry no logo field, so
      // the wall opened on initials tiles for every Sony/Star/Colors/Zee.
      for (const ch of sorted) {
        if (!ch.logo) {
          const g = guessLiveLogo(ch.title_en || ch.title || ch.name || '');
          if (g) { ch.logo = g; ch.poster = ch.poster || g; }
        }
      }
      // v3.12.72: runtime liveness probe — static dead-lists can't keep up
      // with relays that 404 mid-week. Probe unique manifest URLs (30 min
      // cache) and drop channels with zero live players. Render the pre-probe
      // wall first, then re-render the pruned set so the tab never blocks.
      setLiveItems(sorted);
      probeLiveChannels(sorted)
        .then((alive) => {
          if (alive.length && alive.length < sorted.length) {
            console.info('[live] runtime probe dropped ' + (sorted.length - alive.length) + ' dead channels');
          }
          setLiveItems(alive.length ? alive : sorted);
        })
        .catch(() => {});
    } catch (e) {
      console.error('Error loading live TV:', e);
      setLiveItems(legacy.status === 'fulfilled' ? legacy.value : []);
    } finally {
      setLiveLoaded(true);
    }
    } finally {
      // v3.17.52: release the in-flight guard (the delayed retry path returns
      // early but still passes through here, so retries are not blocked).
      liveLoadingRef.current = false;
    }
  }, []);

  // v3.17.62: derive Marathi channels from the loaded live list. Elder users
  // get a dedicated Marathi tab — no need to hunt through the full Live TV wall.
  useEffect(() => {
    if (!liveItems.length) return;
    const MARATHI_BRANDS = [
      'zee marathi', 'colors marathi', 'sony marathi', 'star pravah', 'sun marathi',
      'dd sahyadri', 'zee talkies', 'shemaroo marathibana', 'fakt marathi', 'chumbak tv',
      'abp majha', 'tv9 marathi', 'zee 24 taas', 'news18 lokmat', 'saam tv', 'ndtv marathi',
      'jai maharashtra', 'lokshahi', 'pudhari', '9x jhakaas', 'sangeet marathi', 'maiboli',
      'think tv marathi', 'top news marathi', 'news marathi', 'marathi',
    ];
    const marathi = liveItems.filter((ch) => {
      const name = String(ch.title_en || ch.title || ch.name || '').toLowerCase();
      const lang = String(ch.lang || ch.language || '').toLowerCase();
      if (lang === 'mr' || lang === 'marathi') return true;
      return MARATHI_BRANDS.some((b) => name.includes(b));
    });
    setMarathiItems(marathi);
  }, [liveItems]);
  useEffect(() => {
    const t = setTimeout(() => { if (!liveLoaded) loadLiveTV(); }, 1200);
    return () => clearTimeout(t);
  }, [liveLoaded, loadLiveTV]);
  // User opened the Live TV tab before the lazy tick fired — load immediately.
  useEffect(() => {
    if ((activeTab === 'live' || activeTab === 'regional') && !liveLoaded) loadLiveTV();
  }, [activeTab, liveLoaded, loadLiveTV]);

  useEffect(() => {
    loadData();
    // v3.17.23: pre-warm the TMDB proxy on app start so the first catalog
    // fetch doesn't wait for Traefik → :3005 cold-start latency.
    fetch('https://new.ajo.co.in/tmdb/trending/all/day?api_key=5b458cad0b474d21129c717626038657', { method: 'HEAD' }).catch(() => {});
    // Check for updates in background, then re-check every 4h + on app resume
    const runUpdateCheck = () => {
      const targetType = 'android_tv';
      checkForAppUpdates(targetType).then((res) => {
        if (res && res.hasUpdate && !window.__ajoOtaDownloading) {
          // v3.17.34: don't show if user dismissed this version
          const dismissed = localStorage.getItem('ajo_update_dismissed');
          const dismissedCode = localStorage.getItem('ajo_update_dismissed_code');
          if (dismissed === res.latestVersion) return;
          if (res.targetCode && dismissedCode === String(res.targetCode)) return;
          if (res.targetSigning === 'release' && !res.isReleaseSigned) {
            res.needsReinstall = true;
          }
          setOtaPrompt(res);
        }
      }).catch(() => {});
    };
    runUpdateCheck();
    // v3.12.48: 4h like the Fire TV fork (was 3 min — 4 OTA requests + re-prompt
    // every tab change hammered the sources and nagged users).
    const updateInterval = setInterval(runUpdateCheck, 4 * 60 * 60 * 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') runUpdateCheck();
    };
    document.addEventListener('visibilitychange', onVisible);

    // v3.17.52: progress/status callbacks live in OtaBanner now.
    return () => {
      clearInterval(updateInterval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadData]);

  const dismissOtaPrompt = () => {
    if (otaPrompt?.latestVersion) {
      localStorage.setItem('ajo_update_dismissed', otaPrompt.latestVersion);
      // v3.17.47: also key the dismissal by build code so a re-check with a
      // different code can't resurrect a dismissed prompt.
      if (otaPrompt.targetCode) {
        localStorage.setItem('ajo_update_dismissed_code', String(otaPrompt.targetCode));
      }
    }
    setOtaPrompt(null);
  };

  // v3.17.52: the duplicate tab-change OTA check that used to live here is
  // REMOVED — it drifted from the primary check (wrong deps, stale
  // downloadProgress guard) and SettingsView runs its own check anyway.


  // Snapshot the OUTGOING web session before React removes its media element.
  // This also covers Next Episode, Live zapping, cast and deep-link replacement.
  const saveOutgoingPlayback = useCallback(() => {
    const outgoing = activePlaybackRef.current;
    if (!outgoing) return;
    const video = document.querySelector('.tv-player-container video') || document.querySelector('video');
    if (video) {
      const time = Number(video.currentTime), duration = Number(video.duration);
      if (!isLiveMedia(outgoing.item) && time >= 5 && Number.isFinite(time) && duration > 0 && Number.isFinite(duration)) {
        const currentUrl = /^https?:/.test(video.currentSrc || '') ? video.currentSrc : outgoing.server?.url;
        saveProgress({ ...outgoing.item, serverUrl: currentUrl }, time, duration);
        setContinueWatching(getWatchHistory() || []);
      }
      try { video.pause(); } catch {}
    }
    activePlaybackRef.current = null;
    setActivePlayback(null);
  }, []);

  // Every playback entry point shares one cancellable, latest-wins request.
  // Providers remain fail-soft, but every awaited stage has a deadline.
  const handleStartPlayback = useCallback(async (item, server = null, episodes = [], episodeIndex = 0, options = {}) => {
    if (!item) return;
    rememberFocus();
    const request = playbackGateRef.current.begin();
    const retry = { item, server, episodes, episodeIndex, options };
    playbackRetryRef.current = retry;
    preparingPlaybackRef.current = { requestId: request.id, item, status: 'loading' };
    setPreparingPlayback(preparingPlaybackRef.current);
    setShowExitConfirm(false);
    setSelectedItem(null);
    saveOutgoingPlayback();
    try {
      if (isNativePlaybackActive()) await releaseNativePlayback(request, window, () => nativePlayerControl('STOP'));
      if (!request.isCurrent()) return;
      let playback;
      if (isLiveMedia(item)) {
        playback = livePlayback(item, liveItems, server);
      } else if (item.source === 'tamilmv' && item.embedUrls?.length) {
        const sources = item.embedUrls.map((url, index) => ({ id: `webtor-${index}`, name: 'Torrent Stream (webtor.io)', url, source: 'embed', type: 'embed', quality: item.language || 'Auto', provider: 'webtor.io' }));
        playback = { item, server: server || sources[0], allServers: sources, episodes, episodeIndex, resumePosition: 0 };
      } else {
        playback = await prepareTvPlayback({ ...retry, request }, {
          generate: generateUniversalServers, rank: getRankedServers, progress: getWatchProgress, addons: getAddonStreams,
          enrich: async target => (await import('./api/tmdb')).enrichWithImdb(target),
          movibox: async (target, episode) => (await import('./api/movibox')).getMoviboxStreams(target, episode),
          direct: async (target, episodeInfo) => {
            const tmdbId = Number(target.tmdb_id || (String(target.id || '').match(/tmdb-(?:ep-)?(\d+)/) || [])[1]);
            if (!tmdbId || !Number.isFinite(tmdbId)) return [];
            const { resolveVidyDirect, resolveVidsrcDirect, resolveVidriftDirect } = await import('./api/directResolver');
            let hevcOk = true;
            try { hevcOk = !!window.MediaSource?.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"'); } catch {}
            const args = { tmdbId, mediaType: episodeInfo ? 'tv' : 'movie', season: target.season_number || target.season || 1, episode: target.episode_number || target.episode || 1 };
            return [
              resolveVidyDirect({ ...args, title: target.series_title || target.title_en || target.title || target.name || '', year: parseInt(target.year, 10) || '', imdbId: target.imdb_id || target.imdb || '' }),
              resolveVidriftDirect({ ...args, hevcOk }), resolveVidsrcDirect(args),
            ];
          },
          onStage: message => {
            if (request.isCurrent()) {
              preparingPlaybackRef.current = { requestId: request.id, item, status: 'loading', message };
              setPreparingPlayback(preparingPlaybackRef.current);
            }
          },
        });
      }
      // Restart is explicit for native AND TVPlayer (which reads history on mount).
      if (!request.isCurrent()) return;
      playback = { ...playback, requestId: request.id };
      if (options.restart) { deleteHistoryItem(playback.item); setContinueWatching(getWatchHistory() || []); }
      const title = playback.item.title_en || playback.item.title || playback.item.name || 'Video Stream';
      // Pass actual source objects. The existing bridge keeps each URL's own
      // headers/DRM; reducing to strings here discards required credentials.
      if (shouldPreferNativePlayer()) {
        if (!request.isCurrent()) return;
        const launched = playInNativePlayer(playback.server, title, isLiveMedia(playback.item), playback.allServers,
          playback.resumePosition * 1000, playback.channels || null, playback.channelIndex || 0);
        if (launched) {
          lastLaunchedItemRef.current = playback;
          preparingPlaybackRef.current = null;
          setPreparingPlayback(null);
          playbackRetryRef.current = null;
          return;
        }
      }
      // A failed/unavailable native bridge falls back without claiming a launch.
      if (!request.isCurrent()) return;
      lastLaunchedItemRef.current = null;
      activePlaybackRef.current = playback;
      setActivePlayback(playback);
      preparingPlaybackRef.current = null;
      setPreparingPlayback(null);
      playbackRetryRef.current = null;
    } catch (error) {
      if (!request.isCurrent()) return;
      preparingPlaybackRef.current = { requestId: request.id, item, status: 'error', message: error?.message || 'Playback could not be prepared. Try again.' };
      setPreparingPlayback(preparingPlaybackRef.current);
    }
  }, [rememberFocus, saveOutgoingPlayback, liveItems]);

  const retryPreparingPlayback = useCallback(() => {
    const retry = playbackRetryRef.current;
    if (retry) return handleStartPlayback(retry.item, retry.server, retry.episodes, retry.episodeIndex, retry.options);
  }, [handleStartPlayback]);

  // Live keeps its channel queue and bypasses VOD resolution, but never the gate.
  const handleItemClick = useCallback((item) => {
    if (!item) return;
    if (isLiveMedia(item) || (item.source === 'tamilmv' && item.embedUrls?.length)) return handleStartPlayback(item);
    rememberFocus();
    playbackGateRef.current.cancel();
    preparingPlaybackRef.current = null;
    setPreparingPlayback(null);
    playbackRetryRef.current = null;
    saveOutgoingPlayback();
    setSelectedItem(item);
  }, [handleStartPlayback, rememberFocus, saveOutgoingPlayback]);

  // v3.12.77: the details modal was staying MOUNTED under the native player
  // (the ghost-text bleed-through behind the OSD). Dismiss it the moment a
  // stream starts — on a TV, two stacked surfaces are a focus + render bug.
  useEffect(() => {
    if (activePlayback && selectedItem) setSelectedItem(null);
  }, [activePlayback]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleClosePlayer = useCallback((lastTime, duration) => {
    const playback = activePlaybackRef.current;
    if (playback && Number.isFinite(lastTime) && lastTime >= 5 && Number.isFinite(duration) && duration > 0) {
      saveProgress({ ...playback.item, serverUrl: playback.server?.url }, lastTime, duration);
      setContinueWatching(getWatchHistory() || []);
    } else {
      saveOutgoingPlayback();
    }
    playbackGateRef.current.cancel();
    preparingPlaybackRef.current = null;
    playbackRetryRef.current = null;
    setPreparingPlayback(null);
    activePlaybackRef.current = null;
    setActivePlayback(null);
    restoreFocus();
  }, [saveOutgoingPlayback, restoreFocus]);

  const stayInApp = useCallback(() => {
    setShowExitConfirm(false);
    const invoker = exitInvokerRef.current;
    exitInvokerRef.current = null;
    clearTimeout(restoreFocusTimerRef.current);
    restoreFocusTimerRef.current = setTimeout(() => {
      if (invoker && document.contains(invoker)) invoker.focus({ preventScroll: true });
    }, 0);
  }, []);

  useEffect(() => {
    const selector = preparingPlayback ? '.tv-preparing-dialog [data-preparation-action]'
      : showExitConfirm ? '.tv-exit-dialog button' : null;
    if (!selector) return;
    const timer = setTimeout(() => document.querySelector(selector)?.focus({ preventScroll: true }), 0);
    return () => clearTimeout(timer);
  }, [preparingPlayback?.requestId, preparingPlayback?.status, showExitConfirm]);

  // v3.17.7: ajo:// deep links from the Home launcher — live channel cards, Continue Watching
  // resume rows, and voice search. Cold links arrive via consumeDeepLink on mount, warm links via
  // window.__ajoOnDeepLink.
  const routeDeepLink = useCallback((dl) => {
    if (!dl || !dl.route) return;
    try {
      if (dl.route === 'search') {
        if (preparingPlaybackRef.current) cancelPreparingPlayback();
        setSearchPrefill(dl.q || '');
        setActiveTab('search');
        return;
      }
      if (dl.route === 'watch') {
        // Prefer the full history entry (keeps provider context + season/episode + resume point);
        // fabricate a minimal item only when history no longer has it.
        const norm = (s) => String(s || '');
        const found = getWatchHistory().find((h) =>
          (dl.id && norm(h.id) === norm(dl.id)) ||
          (dl.tmdb && norm(h.tmdb_id) === norm(dl.tmdb)) ||
          (dl.title && (h.title === dl.title || h.name === dl.title || h.title_en === dl.title)));
        const tmdbId = dl.tmdb || (String(dl.id || '').match(/tmdb-(?:ep-)?(\d+)/) || [])[1] || '';
        const item = found || {
          id: dl.id || (tmdbId ? `tmdb-${tmdbId}` : ''),
          tmdb_id: tmdbId || undefined,
          type: dl.type || '',
          title: dl.title || '',
          name: dl.title || '',
        };
        handleStartPlayback(item);
        return;
      }
      if (dl.route === 'live') {
        pendingLiveRef.current = dl;
        setActiveTab('live');
        if (!liveLoaded) loadLiveTV();
        const decode = (s) => { try { return decodeURIComponent(String(s || '')); } catch { return String(s || ''); } };
        const ch = (liveItems || []).find((c) =>
          (dl.id && (c.id === dl.id || decode(c.id) === dl.id || decode(c.id) === decode(dl.id))) ||
          (dl.name && (c.name === dl.name || c.title === dl.name || c.title_en === dl.name)));
        if (ch) { pendingLiveRef.current = null; handleItemClick(ch); }
      }
    } catch { /* a bad link must never break the app */ }
  }, [liveItems, liveLoaded, loadLiveTV, handleItemClick, handleStartPlayback, cancelPreparingPlayback]);

  // The live catalog may land after the link did.
  useEffect(() => {
    const dl = pendingLiveRef.current;
    if (!dl || !liveItems || liveItems.length === 0) return;
    const decode = (s) => { try { return decodeURIComponent(String(s || '')); } catch { return String(s || ''); } };
    const ch = liveItems.find((c) =>
      (dl.id && (c.id === dl.id || decode(c.id) === dl.id || decode(c.id) === decode(dl.id))) ||
      (dl.name && (c.name === dl.name || c.title === dl.name || c.title_en === dl.name)));
    if (ch) { pendingLiveRef.current = null; handleItemClick(ch); }
  }, [liveItems, handleItemClick]);

  useEffect(() => {
    const dl = consumeDeepLink();
    if (dl) routeDeepLink(dl);
    onDeepLink((link) => routeDeepLink(link));
    // Seed the Home rail with the existing watch history on every app start.
    syncContinueToNative();
  }, [routeDeepLink]);

  // One Back owner: preparation, confirmation/modal, player drawer/player,
  // provider/settings, then the ordinary navigation/exit path.
  const handleBack = useCallback(() => {
    const surface = backSurface({
      preparing: preparingPlaybackRef.current, exitConfirm: showExitConfirm,
      details: selectedItem, playerDrawer: activePlayback && window.__ajoPlayerDrawerOpen,
      player: activePlayback, ota: otaPrompt, provider: activeProvider, settings: activeTab === 'settings',
    });
    if (surface === 'cancel-preparing') { cancelPreparingPlayback(); return; }
    if (surface === 'stay') { stayInApp(); return; }
    if (surface === 'details') { setSelectedItem(null); restoreFocus(); return; }
    if (surface === 'player-drawer') return; // TVPlayer closes its own drawer.
    if (surface === 'player') { handleClosePlayer(); return; }
    if (surface === 'ota') { dismissOtaPrompt(); return; }
    if (surface === 'provider') { setActiveProvider(null); return; }
    if (surface === 'settings') { setActiveTab('home'); return; }
    if (activeTab === 'search') {
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) { try { ae.blur(); } catch {} return; }
    }
    if (activeTab !== 'home') { setActiveTab('home'); return; }
    // Keep the remote-first Home -> rail -> confirmation sequence.
    const focused = document.activeElement;
    const nav = document.querySelector('.tv-header');
    if (nav && (!focused || !nav.contains(focused))) {
      const target = nav.querySelector('.tv-nav-pill.active') || nav.querySelector('.tv-nav-pill');
      if (target) {
        try { target.focus({ preventScroll: true }); } catch { try { target.focus(); } catch (_) {} }
        return;
      }
    }
    exitInvokerRef.current = document.activeElement;
    setShowExitConfirm(true);
  }, [activePlayback, otaPrompt, selectedItem, activeTab, activeProvider, showExitConfirm, handleClosePlayer, restoreFocus, cancelPreparingPlayback, stayInApp]);

  // ---- CAST RECEIVER (bug fix): the TV app previously never listened for
  // cast messages, so the phone's "Play on TV" button did nothing. Handle
  // PLAY_MEDIA (play the exact item+server the phone sent), REMOTE_COMMAND
  // (play/pause/seek/back), NAV_TAB and UNPAIR.
  // v3.9.0 PERF: lazy-load castSync only when needed
  useEffect(() => {
    // v3.17.52: cancelled flag — without it, a handleBack identity change while
    // the dynamic import was still resolving leaked the subscription forever
    // (cleanup ran with unsubscribe=null; the stale-closure sub landed after).
    let cancelled = false;
    let unsubscribe = null;
    import('./api/castSync').then(({ castEngine, ensureTvRole, injectRemoteCommandKey }) => {
      if (cancelled) return;
      // v3.11.1: ALWAYS run as the TV-side cast peer with a persisted room
      // code (regardless of UA/display-mode detection) or phones can never
      // pair — the engine drops every inbound message if the room/role is
      // wrong, and this used to fail silently on some Fire TV WebViews.
      const bootRoom = new URLSearchParams(window.location.search).get('room');
      ensureTvRole(bootRoom || undefined);
      unsubscribe = castEngine.subscribe((msg) => {
        try {
          if (msg.type === 'PLAY_MEDIA' && msg.item) {
            const castItem = msg.item;
            // v3.12.50: the phone sends season/episode as top-level payload fields —
            // feed them into the engine so casting episode 8 rebuilds S8-exact
            // mirrors instead of silently falling back to Season 1 Episode 1.
            const castEpisode = (msg.seasonNumber || msg.episodeNumber)
              ? { season_number: Number(msg.seasonNumber) || 1, episode_number: Number(msg.episodeNumber) || 1, tmdb_id: msg.tmdbId || castItem.tmdb_id || null }
              : null;
            const target = castEpisode ? buildEpisodeItem(castItem, castEpisode) : { ...castItem };
            // The cast's selected source is explicitly for this requested episode;
            // keep its auth, not the previous episode URLs on the series object.
            if (msg.server?.url) target.players = [msg.server];
            handleStartPlayback(target, msg.server?.url ? msg.server : null, [], 0, { restart: Boolean(msg.restart) });
          } else if (msg.type === 'REMOTE_COMMAND') {
            const cmd = String(msg.command || '');
            // v3.11.1: when the native ExoPlayer owns playback, the WebView
            // <video> element isn't playing — route commands to the hardware
            // player through the Java bridge instead.
            if (isNativePlaybackActive()) {
              switch (cmd) {
                case 'PLAY': nativePlayerControl('PLAY'); break;
                case 'PAUSE': nativePlayerControl('PAUSE'); break;
                case 'PLAY_PAUSE': nativePlayerControl('PLAY_PAUSE'); break;
                case 'SEEK_FORWARD': nativePlayerControl('SEEK_FORWARD', 10); break;
                case 'SEEK_BACK': nativePlayerControl('SEEK_BACK', 10); break;
                case 'STOP': nativePlayerControl('STOP'); break;
                case 'BACK': nativePlayerControl('STOP'); break;
                // v3.12.50: D-pad & Home from the phone remote while ExoPlayer owns
                // the screen — map them to the media controls the Java bridge speaks.
                case 'DPAD_CENTER': nativePlayerControl('PLAY_PAUSE'); break;
                case 'DPAD_LEFT': nativePlayerControl('SEEK_BACK', 10); break;
                case 'DPAD_RIGHT': nativePlayerControl('SEEK_FORWARD', 10); break;
                case 'HOME': nativePlayerControl('STOP'); handleClosePlayer(); setActiveTab('home'); break;
                default: break;
              }
              return;
            }
            const video = document.querySelector('video');
            switch (cmd) {
              case 'PLAY': if (video) video.play().catch(() => {}); break;
              case 'PAUSE': if (video) video.pause(); break;
              case 'PLAY_PAUSE':
                if (video) { video.paused ? video.play().catch(() => {}) : video.pause(); }
                break;
              case 'SEEK_FORWARD': if (video) video.currentTime = Math.min((video.currentTime || 0) + 10, video.duration || Infinity); break;
              case 'SEEK_BACK': if (video) video.currentTime = Math.max((video.currentTime || 0) - 10, 0); break;
              case 'BACK': handleBack(); break;
              case 'STOP': handleClosePlayer(); break;
              case 'HOME': handleClosePlayer(); setActiveTab('home'); break;
              // v3.12.50: D-pad navigation and channel zapping used to fall into
              // `default:` and vanish — re-publish them as keyboard events so the
              // spatial navigator and TVPlayer react exactly like to a hardware remote.
              case 'DPAD_UP':
              case 'DPAD_DOWN':
              case 'DPAD_LEFT':
              case 'DPAD_RIGHT':
              case 'DPAD_CENTER':
              case 'CHANNEL_UP':
              case 'CHANNEL_DOWN':
                injectRemoteCommandKey(cmd);
                break;
              default: break;
            }
          } else if (msg.type === 'NAV_TAB' && msg.tab) {
            if (preparingPlaybackRef.current) cancelPreparingPlayback();
            setActiveTab(String(msg.tab));
          } else if (msg.type === 'WATCHLIST_SYNC' && Array.isArray(msg.items)) {
            setWatchlist(mergeWatchlistItems(msg.items));
          }
        } catch (err) {
          console.warn('[AJO-CAST] handler error:', err);
        }
      });
    }).catch(() => {});
    return () => { cancelled = true; if (unsubscribe) unsubscribe(); };
  }, [handleBack, handleStartPlayback, handleClosePlayer, cancelPreparingPlayback]);

  // Spatial Navigation Hook
  const hasAnyModal = Boolean(preparingPlayback || showExitConfirm || selectedItem || activePlayback || otaPrompt);
  const { focusInitial } = useSpatialNavigation({
    onBack: handleBack,
    isModalOpen: hasAnyModal,
    modalSelector: preparingPlayback ? '.tv-preparing-dialog' : showExitConfirm ? '.tv-exit-dialog'
      : selectedItem ? '.tv-modal-card' : activePlayback ? '.tv-player-container' : '.tv-modal-card, .modal-card, .worldwide-filter-modal-content',
  });

  // Focus initial element ONLY when the tab actually changed (v3.10.0).
  // Previously this fired whenever any modal/player closed too, yanking
  // focus away from the card being restored and onto the Home pill.
  useEffect(() => {
    if (prevTabRef.current === activeTab) return;
    prevTabRef.current = activeTab;
    if (!selectedItem && !activePlayback && !preparingPlayback && !showExitConfirm) {
      // v3.12.66: Search is a TYPE-FIRST screen — focus the input so typed
      // characters land in the field instead of vanishing into the page.
      if (activeTab === 'search') {
        focusInitial('.tv-search-input, .tv-nav-pill.active');
      } else {
        focusInitial('.tv-nav-pill.active, .tv-hero, .tv-card');
      }
    }
  }, [activeTab, selectedItem, activePlayback, preparingPlayback, showExitConfirm, focusInitial]);


  // Featured Spotlight Hero Items — MovieBox-style multi-item carousel
  const featuredItems = useMemo(() => {
    const pool = [];
    // Mix trending + now playing + popular for a diverse carousel
    if (tmdbTrending.length > 0) pool.push(...tmdbTrending.slice(0, 3));
    if (nowPlaying.length > 0) pool.push(...nowPlaying.slice(0, 2));
    if (bollywoodItems.length > 0) pool.push(bollywoodItems[0]);
    if (hollywoodItems.length > 0) pool.push(hollywoodItems[0]);
    // Deduplicate by title
    const seen = new Set();
    return pool.filter(item => {
      if (!item) return false;
      const key = (item.title_en || item.title || '').toLowerCase().trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 7);
  }, [tmdbTrending, nowPlaying, bollywoodItems, hollywoodItems]);


  // v3.12.83 (StreamFlix structure): the Home feed needs SEPARATE trending
  // movie + series rails (the reference mixes them). Split the blended
  // tmdbTrending list by resolved type so each rail shows the right content.
  const trendingMovies = useMemo(() => {
    return (tmdbTrending || []).filter(it => {
      if (it.type === 'series' || it.type === 'serial' || it.type === 'tv') return false;
      if (it.first_air_date && !it.release_date) return false;
      return true;
    });
  }, [tmdbTrending]);

  const trendingSeries = useMemo(() => {
    return (tmdbTrending || []).filter(it => {
      if (it.type === 'series' || it.type === 'serial' || it.type === 'tv') return true;
      if (it.first_air_date && !it.release_date) return true;
      return false;
    });
  }, [tmdbTrending]);

  // v3.9.0 PERF: removed YouTube trailer iframe from hero banner.
  // On Fire TV Stick 4K (1.5GB RAM) the iframe consumed ~150MB (Chromium
  // sub-renderer), competed for GPU with the WebView, and broke D-pad focus.

  // All Movies combined (upstream catalog + TMDB popular, strictly movies only)
  const allMovies = useMemo(() => {
    const seen = new Set();
    const merged = [];
    for (const item of [...moviboxItems, ...bollywoodItems, ...hollywoodItems, ...tmdbMovies]) {
      // v3.12.80: exclude anything series-shaped. Rely on the resolved TYPE
      // (not category) so a mislabeled 'Web Series' category can't leak a
      // movie in here, and a series can't slip past because its category
      // happened to be blank.
      const cat = String(item.category || '').toLowerCase();
      if (item.type === 'series' || item.type === 'serial' || item.type === 'tv') continue;
      if (cat === 'serials' || cat === 'series' || cat === 'web series') continue;
      if (Array.isArray(item.episodes) && item.episodes.length > 0) continue;
      const key = String(item.title_en || item.title || '').toLowerCase().trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged;
  }, [moviboxItems, bollywoodItems, hollywoodItems, tmdbMovies]);

  // Series: upstream + TMDB, strictly episodic/series only
  const allSeries = useMemo(() => {
    const seen = new Set();
    const merged = [];
    for (const item of [...moviboxItems, ...seriesItems, ...tmdbSeries]) {
      // v3.12.80: a card with a movie TYPE belongs in Movies even if it came
      // through the serials pipeline (mixed-up catalog). Only keep genuine
      // series/episodic entries.
      const isSeriesShape = item.type === 'series' || item.type === 'serial' || item.type === 'tv'
        || (Array.isArray(item.episodes) && item.episodes.length > 0);
      if (!isSeriesShape) continue;
      const key = String(item.title_en || item.title || '').toLowerCase().trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged;
  }, [moviboxItems, seriesItems, tmdbSeries]);

  return (
    <div className="tv-app">
      {showSplash && (
        <SplashScreen onDone={() => { window.__ajoSplashShown = true; setShowSplash(false); }} />
      )}
      {/* v3.17.53: fixed remote-first left navigation rail */}
      <div style={{ display: 'contents' }} inert={Boolean(preparingPlayback || selectedItem || activePlayback || showExitConfirm)}>
      <GoogleTVHeader
        activeTab={activeTab}
        onSelectTab={(tab) => {
          if (preparingPlaybackRef.current) cancelPreparingPlayback();
          setActiveTab(tab);
          setActiveProvider(null);
          // v3.12.88: every tab opens at its TOP. Without this the new page
          // kept the old scroll position (or auto-recover scrolled mid-page),
          // and content above the fold looked "hidden" (Settings' cast card).
          try {
            const sc = document.querySelector('.tv-main-content');
            if (sc) sc.scrollTop = 0;
          } catch (_) {}
        }}
        activeSubTab={activeSubTab}
        onSelectSubTab={(sub) => { setActiveSubTab(sub); setActiveProvider(null); }}
      />

      {/* OTA Update Toast Banner — v3.17.52: extracted; percent ticks no longer
          re-render the whole app tree. */}
      <OtaBanner otaPrompt={otaPrompt} onDismiss={dismissOtaPrompt} />

      {/* Main Content Area */}
      <main className="tv-main-content">
        {loading && !catalogHasItemsRef.current && ['home', 'movies', 'series'].includes(activeTab) ? (
          <div className="tv-center-state">
            <div className="tv-spinner" />
            <p role="status" style={{ fontWeight: 700, marginTop: 16 }}>Loading catalog…</p>
            <p style={{ fontSize: 18, color: '#cad9cf', marginTop: 12 }}>Live TV, Search and Settings remain available.</p>
            <button className="tv-btn-secondary" style={{ marginTop: 24 }} onClick={cancelCatalogLoading}>Cancel loading</button>
          </div>
        ) : (
          <>
            {catalogError && ['home', 'movies', 'series'].includes(activeTab) && <section role="status" style={{ padding: '20px 32px', color: '#cad9cf', fontSize: 18 }}>
              <p style={{ marginBottom: 12 }}>{catalogError}</p>
              <button className="tv-btn-secondary" onClick={loadData}>Retry catalog</button>
            </section>}
            {/* 🏠 HOME TAB — StreamFlix-style curated feed (v3.12.83): one
                cinematic hero banner, then clean content-type rails in
                engagement order. No cluttered sub-tab bar. */}
            {activeTab === 'home' && (
              <>
                {activeProvider ? (
                  <ProviderCatalog
                    provider={activeProvider}
                    onSelectItem={handleItemClick}
                    onBack={() => setActiveProvider(null)}
                  />
                ) : (
                  <>
                    {/* Cinematic hero banner (StreamFlix-style): one featured
                        title with metadata + Watch Now / More Info CTAs. */}
                    {featuredItems.length > 0 && (
                      <HeroBanner
                        items={featuredItems}
                        onPlay={(item) => handleStartPlayback(item)}
                        onSelectInfo={(item) => { rememberFocus(); setSelectedItem(item); }}
                      />
                    )}

                    {/* Continue Watching */}
                    {continueWatching.length > 0 && (
                      <MediaRail
                        title="Continue Watching"
                        items={continueWatching}
                        onSelectItem={handleItemClick}
                      />
                    )}

                    {/* Live TV */}
                    {liveItems.length > 0 && (
                      <MediaRail
                        title={`Live TV (${liveItems.length} channels)`}
                        items={liveItems.slice(0, 20)}
                        isLive={true}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('live')}
                      />
                    )}

                    {/* Trending Movies */}
                    {trendingMovies.length > 0 && (
                      <MediaRail
                        title="Trending Movies"
                        items={trendingMovies.slice(0, 20)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('movies')}
                      />
                    )}

                    {/* Popular Series */}
                    {trendingSeries.length > 0 && (
                      <MediaRail
                        title="Popular Series"
                        items={trendingSeries.slice(0, 20)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('series')}
                      />
                    )}

                    {/* Trending Anime (v3.14.0: bingr.one catalog) */}
                    {animeItems.length > 0 && (
                      <MediaRail
                        title="Trending Anime"
                        items={animeItems.slice(0, 20)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('anime')}
                      />
                    )}

                    {/* Because You Watched */}
                    {becauseYouWatched.length > 0 && (
                      <MediaRail
                        title={`Because you watched ${becauseYouWatched[0]?.becauseOf || 'recent titles'}`}
                        items={becauseYouWatched}
                        onSelectItem={handleItemClick}
                      />
                    )}

                    {/* My Watchlist */}
                    {watchlist.length > 0 && (
                      <MediaRail
                        title="My Watchlist"
                        items={watchlist}
                        onSelectItem={handleItemClick}
                      />
                    )}

                    {/* New Releases */}
                    {nowPlaying.length > 0 && (
                      <MediaRail
                        title="New Releases"
                        items={nowPlaying}
                        onSelectItem={handleItemClick}
                      />
                    )}

                    {/* Bollywood */}
                    {bollywoodItems.length > 0 && (
                      <MediaRail
                        title="Bollywood Blockbusters"
                        items={bollywoodItems.slice(0, 20)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('movies')}
                      />
                    )}

                    {/* Hollywood */}
                    {hollywoodItems.length > 0 && (
                      <MediaRail
                        title="Hollywood Cinema"
                        items={hollywoodItems.slice(0, 20)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('movies')}
                      />
                    )}

                    {/* Browse by Streaming Service */}
                    <ProviderRow
                      onSelectProvider={(p) => setActiveProvider(p)}
                      activeProviderId={null}
                    />
                  </>
                )}
              </>
            )}


            {/* 🏆 LIVE SPORTS — folded into Live TV tab (v3.12.83). Kept as a
                route alias in case a cast/old link sends 'sports': it renders
                the live wall. The standalone nav pill is gone from the header. */}
            {activeTab === 'sports' && (
              <MediaGridView
                title="Live Sports"
                items={sportsItems}
                isLive={true}
                onSelectItem={handleItemClick}
              />
            )}

            {/* 🇮🇳 MARATHI TAB (v3.17.62: dedicated tab for elder users) */}
            {activeTab === 'marathi' && (
              <MediaGridView
                title="🇮🇳 मराठी — Live Marathi Channels"
                items={marathiItems}
                isLive={true}
                onSelectItem={handleItemClick}
              />
            )}

            {/* 🌍 REGIONAL TAB — language picker grid (v3.17.64) */}
            {activeTab === 'regional' && (
              <RegionalBrowseView liveItems={marathiItems} onSelectItem={handleItemClick} />
            )}

            {/* 🎬 MOVIES TAB */}
            {activeTab === 'movies' && (
              <MediaGridView
                title="🎬 All Movies (Bollywood & Hollywood)"
                items={allMovies}
                onSelectItem={handleItemClick}
              />
            )}

            {/* 📺 WEB SERIES TAB */}
            {activeTab === 'series' && (
              <MediaGridView
                title="📺 Complete Web Series Vault"
                items={allSeries}
                onSelectItem={handleItemClick}
              />
            )}

            {/* ✨ ANIME TAB (v3.14.0: bingr.one catalog + mirrors) */}
            {activeTab === 'anime' && (
              <MediaGridView
                title="✨ Anime"
                items={animeItems}
                onSelectItem={handleItemClick}
              />
            )}

            {/* 🧲 TORRENTS TAB (v3.17.45: 1tamilmv + webtor.io embed streaming) */}
            {activeTab === 'torrents' && (
              <MediaGridView
                title="🧲 Latest Torrents (1tamilmv)"
                items={tamilmvItems}
                onSelectItem={handleItemClick}
              />
            )}

            {/* 🔴 LIVE TV TAB */}
            {activeTab === 'live' && (
              <>
                <div className="live-toolbar" style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '12px 32px 14px 32px',
                  borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                  marginBottom: '12px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '1.4rem' }}>📡</span>
                    <h2 style={{ fontSize: '1.35rem', fontWeight: 800, margin: 0, color: '#ffffff' }}>
                      Live Television ({liveItems.length} Channels)
                    </h2>
                  </div>

                  <div style={{ display: 'flex', gap: '10px' }}>
                    <button
                      tabIndex={0}
                      className={`tv-cat-btn ${liveViewMode === 'grid' ? 'active' : ''}`}
                      onClick={() => setLiveViewMode('grid')}
                      style={{
                        padding: '8px 18px',
                        fontSize: '0.9rem',
                        fontWeight: 800,
                        borderRadius: '20px',
                        border: liveViewMode === 'grid' ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.15)',
                        background: liveViewMode === 'grid' ? 'linear-gradient(135deg, #38bdf8, #0284c7)' : 'rgba(15, 23, 42, 0.85)',
                        color: liveViewMode === 'grid' ? '#06090e' : '#ffffff'
                      }}
                    >
                      ▦ All Channels (Grid)
                    </button>
                    <button
                      tabIndex={0}
                      className={`tv-cat-btn ${liveViewMode === 'epg' ? 'active' : ''}`}
                      onClick={() => setLiveViewMode('epg')}
                      style={{
                        padding: '8px 18px',
                        fontSize: '0.9rem',
                        fontWeight: 800,
                        borderRadius: '20px',
                        border: liveViewMode === 'epg' ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.15)',
                        background: liveViewMode === 'epg' ? 'linear-gradient(135deg, #38bdf8, #0284c7)' : 'rgba(15, 23, 42, 0.85)',
                        color: liveViewMode === 'epg' ? '#06090e' : '#ffffff'
                      }}
                    >
                      📅 TV Guide (EPG)
                    </button>
                  </div>
                </div>

                {liveLoaded && liveItems.length === 0 ? (
                  <div className="tv-empty-state" style={{ textAlign: 'center', marginTop: 80 }}>
                    <p style={{ color: '#9aa3b2', fontSize: 19, marginBottom: 20 }}>
                      Couldn't load channels right now. Check your internet and try again.
                    </p>
                    <button
                      className="tv-retry-btn"
                      style={{
                        padding: '12px 34px', fontSize: 18, fontWeight: 700,
                        background: '#e50914', color: '#fff', borderRadius: 8, border: 'none', cursor: 'pointer'
                      }}
                      onClick={() => { setLiveLoaded(false); loadLiveTV(); }}
                    >
                      ↻ Retry Loading Channels
                    </button>
                  </div>
                ) : liveViewMode === 'epg' ? (
                  <EPGGuideView
                    channels={liveItems}
                    onSelectChannel={handleItemClick}
                  />
                ) : (
                  <LiveView
                    channels={liveItems}
                    loading={!liveLoaded}
                    onSelectItem={handleItemClick}
                  />
                )}
              </>
            )}

            {/* 🔍 SEARCH TAB */}
            {activeTab === 'search' && (
              <SearchView onSelectItem={handleItemClick} initialQuery={searchPrefill} />
            )}

            {/* ⚙️ SETTINGS TAB */}
            {activeTab === 'movibox' && (
              <div style={{ 
                width: '100%', 
                height: 'calc(100vh - 120px)', 
                overflow: 'auto'
              }}>
                <iframe
                  src="https://movibox.xyz"
                  tabIndex={-1}
                  style={{ 
                    width: '100%', 
                    height: '100%', 
                    border: 'none',
                    display: 'block'
                  }}
                  allow="fullscreen; autoplay"
                  title="MovieBox"
                />
              </div>
            )}

            {activeTab === 'settings' && (
              <SettingsView />
            )}
          </>
        )}
      </main>
      </div>

      {/* Preparation owns focus and Back while providers are being resolved. */}
      {preparingPlayback && (
        <div className="tv-modal-overlay" style={{ zIndex: 1100 }}>
          <section className="tv-modal-card tv-title-details tv-preparing-dialog" role="dialog" aria-modal="true" aria-labelledby="tv-preparing-title" style={{ display: 'block', width: 'min(640px, 90vw)', padding: 32 }}>
            <h1 id="tv-preparing-title" style={{ fontSize: 28, marginBottom: 12 }}>
              {preparingPlayback.status === 'error' ? 'Playback unavailable' : 'Preparing playback'}
            </h1>
            <p style={{ fontSize: 21, marginBottom: 12 }}>{preparingPlayback.item.title_en || preparingPlayback.item.title || preparingPlayback.item.name}</p>
            <p role={preparingPlayback.status === 'error' ? 'alert' : 'status'} aria-live="polite" style={{ color: '#cad9cf', fontSize: 18, lineHeight: 1.5, marginBottom: 24 }}>
              {preparingPlayback.message || 'Finding available sources. Press Back to cancel.'}
            </p>
            <div style={{ display: 'flex', gap: 16 }}>
              {preparingPlayback.status === 'error' && <button className="tv-btn-primary" data-preparation-action="retry" onClick={retryPreparingPlayback}>Retry</button>}
              <button className="tv-btn-secondary" data-preparation-action="cancel" onClick={cancelPreparingPlayback}>Cancel</button>
            </div>
          </section>
        </div>
      )}

      {/* Media Details Popup Modal */}
      {selectedItem && (
        <MediaDetailsModal
          item={selectedItem}
          onClose={() => { setSelectedItem(null); restoreFocus(); }}
          onStartPlayback={handleStartPlayback}
        />
      )}

      {/* Fullscreen TV Player */}
      {activePlayback && (
        <TVPlayer
          key={activePlayback.requestId}
          item={activePlayback.item}
          server={activePlayback.server}
          allServers={activePlayback.allServers}
          channels={liveItems}
          episodes={activePlayback.episodes}
          currentEpisodeIndex={activePlayback.episodeIndex}
          onSelectEpisode={(ep, idx) => {
            const fullEpItem = buildEpisodeItem(activePlayback.item, ep, idx);
            handleStartPlayback(fullEpItem, null, activePlayback.episodes, idx);
          }}
          onSelectChannel={(ch) => handleItemClick(ch)}
          onClose={handleClosePlayer}
        />
      )}

      {/* Exit Confirmation Dialog (v3.17.24) */}
      {showExitConfirm && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(4, 8, 16, 0.85)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 1000
        }}>
          <div className="tv-title-details tv-exit-dialog" role="dialog" aria-modal="true" aria-labelledby="tv-exit-title" style={{
            background: '#16181f', border: '1px solid rgba(255,255,255,0.12)',
            borderRadius: '16px', padding: '32px 40px', textAlign: 'center',
            boxShadow: '0 20px 40px rgba(0,0,0,0.8)', maxWidth: '400px'
          }}>
            <div id="tv-exit-title" style={{ fontSize: 22, fontWeight: 800, color: '#fff', marginBottom: 8 }}>
              Exit AJO TV?
            </div>
            <div style={{ fontSize: 15, color: '#94a3b8', marginBottom: 24 }}>
              Press OK to exit, or Back to stay.
            </div>
            <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
              <button
                tabIndex={0}
                onClick={stayInApp}
                style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.25)', borderRadius: 10, padding: '12px 28px', color: '#e2e8f0', fontSize: 16, fontWeight: 700, cursor: 'pointer' }}
              >
                Stay
              </button>
              <button
                tabIndex={0}
                onClick={() => { setShowExitConfirm(false); if (window.AndroidNativePlayer?.exitApp) window.AndroidNativePlayer.exitApp(); }}
                style={{ background: '#ef4444', border: 'none', borderRadius: 10, padding: '12px 28px', color: '#fff', fontSize: 16, fontWeight: 800, cursor: 'pointer' }}
              >
                Exit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
