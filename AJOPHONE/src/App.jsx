import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Capacitor } from '@capacitor/core';
import { MobileHeader } from './components/MobileHeader';
import { MobileBottomNav } from './components/MobileBottomNav';
import { RegionalBrowseView } from './components/RegionalBrowseView';
import { MobileHeroBanner } from './components/MobileHeroBanner';
import { MobileMediaRail } from './components/MobileMediaRail';
import { MobileMediaGrid, MobileResponsiveGrid } from './components/MobileMediaGrid';
import { MobileMediaCard, MobileLandscapeCard } from './components/MobileMediaCard';
import MobilePlayer from './components/MobilePlayer';
import { MediaDetailsModal } from './components/MediaDetailsModal';
import { SettingsView } from './components/SettingsView';
import { SearchView } from './components/SearchView';
import { DownloadsView } from './components/DownloadsView';
import { EPGGuideView } from './components/EPGGuideView';
import { CatchupDrawer } from './components/CatchupDrawer';
import { QRScannerSheet } from './components/QRScannerSheet';
import { SplashScreen } from './components/SplashScreen';
import { OtaBanner } from './components/OtaBanner';
import { ProviderCatalog, ProviderRow } from './components/ProviderCatalog';
import { isEmbedUrl } from './utils/streamingEngines';
import { createPreparationOwner, preparePhonePlayback, readSessionPosition, downloadPhoneFile, delegatePlayerBack, pairPhoneWithRoom, loadPhoneCastApi, isLiveItem } from './utils/phonePlaybackSession';
import { loadPhoneCatalog, loadPhoneLive } from './utils/phoneAppData';
import { startOfflineDownload } from './api/offlineDownloads';
import { getLiveChannels } from './api/live';
import { enrichWithImdb, getTmdbTrending, getTmdbIndianMovies, getTmdbCatalog } from './api/tmdb';
import { getWatchProgress, saveProgress, getWatchHistory, getFavorites, subscribeFavorites, filterAliveItems } from './api/history';
import { checkForAppUpdates } from './api/otaUpdate';
import { getRankedServers } from './api/mirrorHealth';
import { getAddonStreams } from './api/stremio';
import { getMoviboxStreams } from './api/movibox';
import { loadCatalog as loadPikashowCatalog, normalizeMediaItem } from './api/pikashow';
import { playInNativePlayer, shouldPreferNativePlayer } from './utils/nativePlayer';
import { consumeDeepLink } from './api/deepLink';

const PHONE_TABS = ['home', 'movies', 'shows', 'downloads', 'epg', 'remote', 'search'];

function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('home');
  const [activeSubTab, setActiveSubTab] = useState(null);
  const [activeProvider, setActiveProvider] = useState(null);
  const [liveViewMode, setLiveViewMode] = useState('grid');
  const [prevTab, setPrevTab] = useState('home');

  // Data state
  const [tmdbTrending, setTmdbTrending] = useState([]);
  const [tmdbMovies, setTmdbMovies] = useState([]);
  const [tmdbSeries, setTmdbSeries] = useState([]);
  const [nowPlaying, setNowPlaying] = useState([]);
  const [bollywoodItems, setBollywoodItems] = useState([]);
  const [hollywoodItems, setHollywoodItems] = useState([]);
  const [seriesItems, setSeriesItems] = useState([]);
  const [animeItems, setAnimeItems] = useState([]);
  const [tamilmvItems, setTamilmvItems] = useState([]);
  const [moviboxItems, setMoviboxItems] = useState([]);
  const [liveItems, setLiveItems] = useState([]);
  const [sportsItems, setSportsItems] = useState([]);
  const [marathiItems, setMarathiItems] = useState([]);
  const [continueWatching, setContinueWatching] = useState([]);
  const [watchlist, setWatchlist] = useState([]);
  const [becauseYouWatched, setBecauseYouWatched] = useState([]);
  const [liveLoaded, setLiveLoaded] = useState(false);

  // Playback state
  const [selectedItem, setSelectedItem] = useState(null);
  const [activePlayback, setActivePlayback] = useState(null);
  const [liveLoading, setLiveLoading] = useState(false);
  const liveLoadingRef = useRef(false);
  const [preparation, setPreparation] = useState(null);
  const preparationOwnerRef = useRef(null);
  const preparationRequestRef = useRef(null);
  if (!preparationOwnerRef.current) preparationOwnerRef.current = createPreparationOwner(setPreparation);
  const activePlaybackRef = useRef(null);
  const playerRef = useRef(null);
  const liveLoadedRef = useRef(false);
  const liveControllerRef = useRef(null);
  const mountedRef = useRef(true);
  const castApiRef = useRef(null);
  const castUnsubscribeRef = useRef(null);
  const pairingAttemptRef = useRef(0);
  const [pairingInfo, setPairingInfo] = useState(null);
  const [pairingError, setPairingError] = useState(null);

  // OTA
  const [otaPrompt, setOtaPrompt] = useState(null);

  // Deep linking
  const [showCatchup, setShowCatchup] = useState(false);
  const [catchupChannel, setCatchupChannel] = useState(null);
  const [showQRScanner, setShowQRScanner] = useState(false);
  const [deepLinkHandled, setDeepLinkHandled] = useState(false);

  // Cached/primary catalog owns first paint; optional fallbacks cannot hold it hostage.
  const loadData = useCallback(async (signal) => {
    try {
      const data = await loadPhoneCatalog({ loadCatalog: loadPikashowCatalog, getTmdbTrending, getTmdbIndianMovies, getTmdbCatalog }, { signal });
      if (signal.aborted) return;
      setTmdbTrending(data.trending);
      setTmdbMovies(data.movies);
      setTmdbSeries(data.series);
      setSeriesItems(data.series);
      setNowPlaying(data.nowPlaying);
      setBollywoodItems(data.bollywood);
      setHollywoodItems(data.hollywood);
      setContinueWatching(getWatchHistory() || []);
    } catch (error) {
      if (error.name !== 'AbortError') console.error('Error loading data:', error);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  const loadLiveTV = useCallback(async () => {
    if (liveLoadingRef.current || liveLoadedRef.current) return;
    const controller = new AbortController();
    liveControllerRef.current = controller;
    liveLoadingRef.current = true;
    setLiveLoading(true);
    try {
      const channels = await loadPhoneLive({ signal: controller.signal, fetchImpl: fetch, fallback: getLiveChannels });
      if (controller.signal.aborted) return;
      setLiveItems(channels);
      liveLoadedRef.current = true;
      setLiveLoaded(true);
    } catch (error) {
      if (error.name !== 'AbortError') console.error('Error loading live TV:', error);
    } finally {
      if (!controller.signal.aborted) setLiveLoading(false);
      if (liveControllerRef.current === controller) liveLoadingRef.current = false;
    }
  }, []);

  // v3.9.64: derive Marathi channels from the loaded live list. Elder users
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
    const controller = new AbortController();
    mountedRef.current = true;
    loadData(controller.signal);
    const timer = setTimeout(loadLiveTV, 1200);
    return () => {
      mountedRef.current = false;
      castUnsubscribeRef.current?.();
      castUnsubscribeRef.current = null;
      controller.abort(); liveControllerRef.current?.abort();
      preparationOwnerRef.current.cancel();
      clearTimeout(timer);
    };
  }, [loadData, loadLiveTV]);

  useEffect(() => subscribeFavorites(setWatchlist), []);

  useEffect(() => {
    if ((activeTab === 'epg' || activeTab === 'regional') && !liveLoaded) loadLiveTV();
  }, [activeTab, liveLoaded, loadLiveTV]);

  // Dynamic subscriptions must not land after this view has already closed.
  useEffect(() => {
    if (activeTab !== 'remote') return;
    let cancelled = false, unsubscribe;
    loadPhoneCastApi().then(api => {
      if (cancelled) return;
      castApiRef.current = api;
      unsubscribe = api.castEngine.subscribeState(setPairingInfo);
    }).catch(error => { if (!cancelled) setPairingError(error.message || 'TV pairing is unavailable.'); });
    return () => { cancelled = true; unsubscribe?.(); };
  }, [activeTab]);

  // OTA check
  useEffect(() => {
    const runUpdateCheck = async () => {
      const targetType = 'phone';
      const res = await checkForAppUpdates(targetType);
      if (res && res.hasUpdate && !window.__ajoOtaDownloading) {
        const dismissed = localStorage.getItem('ajo_update_dismissed');
        const dismissedCode = localStorage.getItem('ajo_update_dismissed_code');
        if (dismissed === res.latestVersion) return;
        if (res.targetCode && dismissedCode === String(res.targetCode)) return;
        if (res.targetSigning === 'release' && !res.isReleaseSigned) {
          res.needsReinstall = true;
        }
        setOtaPrompt(res);
      }
    };
    runUpdateCheck();
    const interval = setInterval(runUpdateCheck, 4 * 60 * 60 * 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') runUpdateCheck(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  // Deep link handling
  useEffect(() => {
    if (deepLinkHandled) return;
    const dl = consumeDeepLink();
    if (dl?.route) {
      setDeepLinkHandled(true);
      if (dl.route === 'catchup' && dl.channel) {
        setCatchupChannel(dl.channel);
        setShowCatchup(true);
      } else if (dl.route === 'watch' && dl.item) {
        handleStartPlayback(dl.item);
      } else if (dl.route === 'tab') {
        setActiveTab(dl.tab);
      }
    }
  }, [deepLinkHandled]);

  // Native Escape delegates to the player's top sheet before closing its session.
  const handleBack = useCallback(() => {
    if (preparation) { preparationOwnerRef.current.cancel(); return true; }
    if (showQRScanner) { setShowQRScanner(false); return true; }
    if (showCatchup) { setShowCatchup(false); setCatchupChannel(null); return true; }
    if (activePlaybackRef.current) {
      if (!delegatePlayerBack(document)) {
        const handle = playerRef.current;
        const position = readSessionPosition(handle, activePlaybackRef.current);
        handleClosePlayer(handle?.currentTime === null ? null : position.currentTime, position.duration);
      }
      return true;
    }
    if (selectedItem) { setSelectedItem(null); return true; }
    if (activeProvider) { setActiveProvider(null); setActiveSubTab(null); return true; }
    if (activeSubTab) { setActiveSubTab(null); return true; }
    if (activeTab !== 'home') { setActiveTab('home'); return true; }
    return false;
  }, [preparation, showCatchup, showQRScanner, selectedItem, activePlayback, activeProvider, activeSubTab, activeTab]);

  useEffect(() => {
    const onBack = () => { if (!handleBack()) navigator.app?.exitApp?.(); };
    const onKeyDown = event => {
      if (event.key === 'Escape' && !event.defaultPrevented && handleBack()) { event.preventDefault(); event.stopPropagation(); }
    };
    document.addEventListener('backbutton', onBack, false);
    window.addEventListener('popstate', onBack);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('backbutton', onBack); window.removeEventListener('popstate', onBack);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [handleBack]);

  // Direct live playback retains every source and its own headers; VOD opens details.
  const handleItemClick = useCallback((item) => {
    if (!item) return;
    if (item.source === 'tamilmv' && item.embedUrls?.length) {
      return handleStartPlayback(item, { id: 'webtor-0', name: 'Torrent Stream (webtor.io)', url: item.embedUrls[0], source: 'embed', provider: 'webtor.io' });
    }
    if (isLiveItem(item)) return handleStartPlayback(item);
    setSelectedItem(item);
  }, []);

  // Every launch, including episodes and offline files, shares one latest-wins owner.
  const launchPlayback = useCallback(async (request) => {
    preparationRequestRef.current = request;
    setSelectedItem(null);
    return preparationOwnerRef.current.run(request.item, signal => preparePhonePlayback(request, {
      enrichWithImdb, getWatchProgress, getMoviboxStreams, getAddonStreams, getRankedServers,
      resolveDirect: async (item, episode, signal) => {
        const { resolveVidyDirect, resolveVidsrcDirect, resolveVidriftDirect } = await import('./api/directResolver');
        if (signal.aborted) return [];
        const tmdbId = Number(item.tmdb_id || (String(item.id || '').match(/tmdb-(?:ep-)?(\d+)/) || [])[1]);
        const mediaType = ['series', 'serial', 'tv'].includes(item.type) || item.category === 'serials' ? 'tv' : 'movie';
        const params = { title: item.series_title || item.title_en || item.title || item.name || '',
          year: parseInt(item.year, 10) || '', tmdbId, imdbId: item.imdb_id || item.imdb || '', mediaType,
          season: episode.season_number || episode.season || 1, episode: episode.episode_number || episode.episode || 1 };
        let hevcOk = false;
        try { hevcOk = !!window.MediaSource?.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90"'); } catch {}
        const results = await Promise.allSettled([
          resolveVidyDirect(params), resolveVidriftDirect({ ...params, hevcOk }), resolveVidsrcDirect(params),
        ]);
        if (signal.aborted) return [];
        return results.flatMap(result => result.status === 'fulfilled' && Array.isArray(result.value) ? result.value : [])
          .map((source, index) => ({ ...source, id: source.id || `direct-${index}`, name: source.label || source.name || 'Direct source' }));
      },
    }, signal), session => {
      if (!mountedRef.current) return;
      if (session.server?.url && shouldPreferNativePlayer()) {
        const started = playInNativePlayer(session.server.url, session.item.title_en || session.item.title || session.item.name || 'Video',
          session.isLive, session.allServers, session.resumePosition * 1000, [], 0, session.server.drm, session.server.headers);
        if (started) return;
      }
      activePlaybackRef.current = session;
      setActivePlayback(session);
    });
  }, []);

  const handleStartPlayback = useCallback((item, server = null, episodes = [], episodeIndex = 0, options = {}) =>
    launchPlayback({ item, server, episodes, episodeIndex, ...options }), [launchPlayback]);

  const handleProgressSave = useCallback((currentTime, duration) => {
    const session = activePlaybackRef.current;
    if (!session || session.isLive || !Number.isFinite(currentTime) || currentTime <= 5 || !Number.isFinite(duration) || duration <= 0) return;
    session.lastTime = currentTime; session.lastDuration = duration;
    saveProgress({ ...session.item, server: session.server }, currentTime, duration);
  }, []);

  const handleClosePlayer = useCallback((lastTime, duration) => {
    preparationOwnerRef.current.cancel();
    handleProgressSave(lastTime, duration);
    activePlaybackRef.current = null;
    setActivePlayback(null);
    setContinueWatching(getWatchHistory() || []);
  }, [handleProgressSave]);

  const handleEpisodeChange = useCallback(async (index) => {
    const session = activePlaybackRef.current;
    if (!session || !Number.isInteger(index) || !session.episodes?.[index]) return;
    const position = readSessionPosition(playerRef.current, session);
    // A null handle time is the player's explicit save-progress opt-out.
    if (playerRef.current?.currentTime !== null) handleProgressSave(position.currentTime, position.duration);
    return launchPlayback({ item: session.item, episodes: session.episodes, episodeIndex: index, transition: true, autoPlay: session.autoPlay });
  }, [launchPlayback, handleProgressSave]);

  const handleServerChange = useCallback((server) => {
    const session = activePlaybackRef.current;
    if (!session) return;
    const next = { ...session, server };
    activePlaybackRef.current = next; setActivePlayback(next);
  }, []);

  const handleDownload = useCallback((item, server) => downloadPhoneFile(item, server, {
    startOfflineDownload, bridge: window.AndroidDownloader,
  }), []);

  const handleOfflinePlay = useCallback((item, server) => {
    if (!server?.url) return;
    const url = /^(file:|content:|\/)/.test(server.url) ? Capacitor.convertFileSrc(server.url) : server.url;
    return launchPlayback({ item, server: { ...server, url, source: 'mp4' }, offline: true });
  }, [launchPlayback]);

  const handlePairCode = useCallback(async (code) => {
    const attempt = ++pairingAttemptRef.current;
    setShowQRScanner(false); setActiveSubTab(null); setActiveTab('remote'); setPairingError(null);
    try {
      const api = castApiRef.current || await loadPhoneCastApi();
      if (!mountedRef.current || attempt !== pairingAttemptRef.current) return;
      castApiRef.current = api;
      if (!castUnsubscribeRef.current && api.castEngine?.subscribeState) {
        castUnsubscribeRef.current = api.castEngine.subscribeState(state => { if (mountedRef.current) setPairingInfo(state); });
      }
      const engine = await pairPhoneWithRoom(code, api);
      if (mountedRef.current && attempt === pairingAttemptRef.current) setPairingInfo(engine.getState());
    } catch (error) {
      if (mountedRef.current && attempt === pairingAttemptRef.current) setPairingError(error.message || 'TV pairing failed. Try scanning again.');
    }
  }, []);

  // Dismiss OTA
  const dismissOtaPrompt = useCallback(() => {
    if (otaPrompt?.latestVersion) {
      localStorage.setItem('ajo_update_dismissed', otaPrompt.latestVersion);
      if (otaPrompt.targetCode) localStorage.setItem('ajo_update_dismissed_code', String(otaPrompt.targetCode));
    }
    setOtaPrompt(null);
  }, [otaPrompt]);

  // Tab change handler
  const onTabChange = useCallback((tab) => {
    if (PHONE_TABS.includes(tab)) { setActiveSubTab(null); setActiveProvider(null); setActiveTab(tab); }
    else if (tab === 'settings') setActiveSubTab('settings');
    else if (tab === 'cast') setShowQRScanner(true);
  }, []);

  // Memoized content sections
  const featuredItems = useMemo(() => {
    const pool = [];
    if (tmdbTrending.length > 0) pool.push(...tmdbTrending.slice(0, 3));
    if (nowPlaying.length > 0) pool.push(...nowPlaying.slice(0, 2));
    if (bollywoodItems.length > 0) pool.push(bollywoodItems[0]);
    if (hollywoodItems.length > 0) pool.push(hollywoodItems[0]);
    const seen = new Set();
    return pool.filter(item => {
      if (!item) return false;
      const key = (item.title_en || item.title || '').toLowerCase().trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 5);
  }, [tmdbTrending, nowPlaying, bollywoodItems, hollywoodItems]);

  const trendingMovies = useMemo(() => (tmdbTrending || []).filter(it => {
    if (it.type === 'series' || it.type === 'serial' || it.type === 'tv') return false;
    if (it.first_air_date && !it.release_date) return false;
    return true;
  }), [tmdbTrending]);

  const trendingSeries = useMemo(() => (tmdbTrending || []).filter(it => {
    if (it.type === 'series' || it.type === 'serial' || it.type === 'tv') return true;
    if (it.first_air_date && !it.release_date) return true;
    return false;
  }), [tmdbTrending]);

  const allMovies = useMemo(() => {
    const seen = new Set();
    const merged = [];
    for (const item of [...moviboxItems, ...bollywoodItems, ...hollywoodItems, ...tmdbMovies]) {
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

  const allSeries = useMemo(() => {
    const seen = new Set();
    const merged = [];
    for (const item of [...moviboxItems, ...seriesItems, ...tmdbSeries]) {
      const isSeriesShape = item.type === 'series' || item.type === 'serial' || item.type === 'tv' || (Array.isArray(item.episodes) && item.episodes.length > 0);
      if (!isSeriesShape) continue;
      const key = String(item.title_en || item.title || '').toLowerCase().trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    return merged;
  }, [moviboxItems, seriesItems, tmdbSeries]);

  return (
    <div className="mobile-app">
      {showSplash && <SplashScreen onDone={() => { window.__ajoSplashShown = true; setShowSplash(false); }} />}

      <MobileHeader activeTab={activeSubTab === 'settings' ? 'settings' : activeTab} onTabChange={onTabChange} />

      <OtaBanner otaPrompt={otaPrompt} onDismiss={dismissOtaPrompt} />

      <main style={styles.main}>
        {loading ? (
          <div style={styles.loading}>
            <div className="mobile-spinner" style={styles.spinner} />
            <p style={styles.loadingText}>Loading...</p>
          </div>
        ) : activeSubTab === 'settings' ? (
          <SettingsView onClose={() => setActiveSubTab(null)} />
        ) : (
          <>
            {activeTab === 'home' && (
              <>
                {activeProvider ? (
                  <ProviderCatalog provider={activeProvider} onSelectItem={handleItemClick} onBack={() => setActiveProvider(null)} />
                ) : (
                  <>
                    {featuredItems.length > 0 && (
                      <MobileHeroBanner
                        items={featuredItems}
                        onPlay={handleStartPlayback}
                        onSelectInfo={(item) => { setSelectedItem(item); }}
                      />
                    )}

                    {continueWatching.length > 0 && (
                      <MobileMediaRail
                        title="Continue Watching"
                        items={continueWatching}
                        onSelectItem={handleItemClick}
                      />
                    )}

                    {liveItems.length > 0 && (
                      <MobileMediaRail
                        title={`Live TV (${liveItems.length} channels)`}
                        items={liveItems.slice(0, 15)}
                        isLive={true}
                        onSelectItem={handleItemClick}
                        variant="landscape"
                        onSeeAll={() => setActiveTab('epg')}
                      />
                    )}

                    {trendingMovies.length > 0 && (
                      <MobileMediaRail
                        title="Trending Movies"
                        items={trendingMovies.slice(0, 15)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('movies')}
                      />
                    )}

                    {trendingSeries.length > 0 && (
                      <MobileMediaRail
                        title="Popular Series"
                        items={trendingSeries.slice(0, 15)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('shows')}
                      />
                    )}

                    {animeItems.length > 0 && (
                      <MobileMediaRail
                        title="Trending Anime"
                        items={animeItems.slice(0, 15)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('shows')}
                      />
                    )}

                    {becauseYouWatched.length > 0 && (
                      <MobileMediaRail
                        title={`Because you watched ${becauseYouWatched[0]?.becauseOf || 'recent titles'}`}
                        items={becauseYouWatched}
                        onSelectItem={handleItemClick}
                      />
                    )}

                    {watchlist.length > 0 && (
                      <MobileMediaRail
                        title="My Watchlist"
                        items={watchlist}
                        onSelectItem={handleItemClick}
                      />
                    )}

                    {nowPlaying.length > 0 && (
                      <MobileMediaRail
                        title="New Releases"
                        items={nowPlaying}
                        onSelectItem={handleItemClick}
                      />
                    )}

                    {bollywoodItems.length > 0 && (
                      <MobileMediaRail
                        title="Bollywood Blockbusters"
                        items={bollywoodItems.slice(0, 15)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('movies')}
                      />
                    )}

                    {hollywoodItems.length > 0 && (
                      <MobileMediaRail
                        title="Hollywood Cinema"
                        items={hollywoodItems.slice(0, 15)}
                        onSelectItem={handleItemClick}
                        onSeeAll={() => setActiveTab('movies')}
                      />
                    )}

                    <ProviderRow
                      onSelectProvider={(p) => setActiveProvider(p)}
                      activeProviderId={null}
                    />
                  </>
                )}
              </>
            )}

            {activeTab === 'movies' && (
              <MobileResponsiveGrid
                title="All Movies"
                items={allMovies}
                onSelectItem={handleItemClick}
                minCardWidth={140}
              />
            )}

            {activeTab === 'shows' && (
              <MobileResponsiveGrid
                title="All Series"
                items={allSeries}
                onSelectItem={handleItemClick}
                minCardWidth={140}
              />
            )}

            {activeTab === 'epg' && (
              <EPGGuideView
                channels={liveItems}
                onSelectChannel={handleItemClick}
                onClose={() => setActiveTab('home')}
              />
            )}

            {/* 🇮🇳 MARATHI TAB (v3.9.64: dedicated tab for elder users) */}
            {activeTab === 'regional' && (
              <RegionalBrowseView liveItems={liveItems.filter((ch) => {
                const name = String(ch.title_en || ch.title || ch.name || '').toLowerCase();
                const lang = String(ch.lang || ch.language || '').toLowerCase();
                return lang === 'mr' || lang === 'marathi' || /marathi|star pravah|abp majha|tv9 marathi|zee 24 taas|saam tv/.test(name);
              })} onSelectItem={handleItemClick} />
            )}

            {activeTab === 'marathi' && (
              <MobileResponsiveGrid
                title="🇮🇳 मराठी — Live Marathi Channels"
                items={marathiItems}
                isLive={true}
                onSelectItem={handleItemClick}
                minCardWidth={140}
              />
            )}

            {activeTab === 'downloads' && (
              <DownloadsView onBack={() => setActiveTab('home')} onPlayMedia={handleOfflinePlay} />
            )}

            {activeTab === 'remote' && (
              <div style={styles.remoteView}>
                <h2 style={styles.remoteTitle}>TV Cast & Remote</h2>
                <p style={styles.remoteDesc}>
                  Connect to your Android TV or Fire TV to use this phone as a remote,
                  cast content, and sync your watchlist.
                </p>
                {pairingError && <p role="alert">{pairingError}</p>}
                {pairingInfo && <p role="status">{pairingInfo.session ? 'TV connection confirmed.' : 'Pairing requested. Confirm the connection on your TV.'}</p>}
                <button
                  onClick={() => setShowQRScanner(true)}
                  style={styles.remoteBtn}
                >
                  Scan QR Code to Pair
                </button>
              </div>
            )}

            {activeTab === 'search' && (
              <SearchView onSelectItem={handleItemClick} onClose={() => setActiveTab('home')} />
            )}
          </>
        )}
      </main>

      <MobileBottomNav activeTab={activeTab} onTabChange={onTabChange} />

      {preparation && <div className="mobile-detail-overlay" style={{ zIndex: 2200, alignItems: 'center', padding: 20 }}>
        <section role="dialog" aria-modal="true" aria-labelledby="phone-preparation-title" style={{ width: '100%', maxWidth: 440, padding: 24, borderRadius: 12, background: '#18201c' }}>
          <h2 id="phone-preparation-title">{preparation.status === 'error' ? 'Could not start playback' : 'Preparing playback'}</h2>
          <p style={{ color: '#d0ded5', margin: '12px 0', lineHeight: 1.5 }} role={preparation.status === 'error' ? 'alert' : 'status'}>
            {preparation.message || preparation.item?.series_title || preparation.item?.title_en || preparation.item?.title || preparation.item?.name || 'Finding a playable source…'}
          </p>
          <div style={{ display: 'flex', gap: 12 }}>
            {preparation.status === 'error' && <button className="mobile-primary-action" onClick={() => launchPlayback(preparationRequestRef.current)}>Try again</button>}
            <button autoFocus className="mobile-secondary-action" onClick={() => preparationOwnerRef.current.cancel()}>{preparation.status === 'error' ? 'Close' : 'Cancel'}</button>
          </div>
        </section>
      </div>}

      {selectedItem && (
        <MediaDetailsModal
          item={selectedItem}
          onClose={() => setSelectedItem(null)}
          onStartPlayback={handleStartPlayback}
          onDownload={handleDownload}
        />
      )}

      {activePlayback && (
        <MobilePlayer
          key={`${activePlayback.item.id || activePlayback.item.url}:${activePlayback.sessionId || activePlayback.episodeIndex || 0}`}
          item={activePlayback.item}
          server={activePlayback.server}
          allServers={activePlayback.allServers || []}
          episodes={activePlayback.episodes || []}
          episodeIndex={activePlayback.episodeIndex || 0}
          onClose={handleClosePlayer}
          onProgressSave={handleProgressSave}
          isLive={activePlayback.isLive}
          autoPlay={activePlayback.autoPlay !== false}
          headers={activePlayback.server?.headers || {}}
          isEmbedStream={activePlayback.isEmbedStream}
          resumePosition={activePlayback.resumePosition || 0}
          playerRef={playerRef}
          onEpisodeChange={handleEpisodeChange}
          onServerChange={handleServerChange}
        />
      )}

      {showCatchup && catchupChannel && (
        <CatchupDrawer
          channel={catchupChannel}
          onClose={() => { setShowCatchup(false); setCatchupChannel(null); }}
        />
      )}

      {showQRScanner && (
        <QRScannerSheet onCode={handlePairCode} onClose={() => setShowQRScanner(false)} />
      )}
    </div>
  );
}

const styles = {
  main: {
    flex: 1,
    overflowY: 'auto',
    paddingBottom: 90,
    background: '#06090e',
    minHeight: '100vh',
  },
  loading: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    height: '60vh',
    gap: 16,
  },
  spinner: {
    width: 36,
    height: 36,
    border: '3px solid rgba(255,255,255,0.15)',
    borderTopColor: '#38bdf8',
    borderRadius: '50%',
    animation: 'spin 1s linear infinite',
  },
  loadingText: {
    color: '#94a3b8',
    fontSize: 14,
  },
  remoteView: {
    padding: '40px 20px',
    textAlign: 'center',
    color: '#94a3b8',
  },
  remoteTitle: {
    color: '#ffffff',
    fontSize: 22,
    fontWeight: 800,
    marginBottom: 12,
  },
  remoteDesc: {
    fontSize: 15,
    lineHeight: 1.6,
    marginBottom: 24,
    maxWidth: 320,
    marginLeft: 'auto',
    marginRight: 'auto',
  },
  remoteBtn: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 10,
    padding: '14px 28px',
    borderRadius: 12,
    background: 'linear-gradient(135deg, #38bdf8, #0284c7)',
    border: 'none',
    color: '#06090e',
    fontSize: 15,
    fontWeight: 800,
    cursor: 'pointer',
  },
};

export default App;
