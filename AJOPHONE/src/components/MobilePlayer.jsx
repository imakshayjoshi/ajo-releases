import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Play, Pause, SkipBack, SkipForward, Volume2, VolumeX, Fullscreen, Minimize, Settings, ChevronLeft, Home, X, RotateCcw, List, PictureInPicture, Lock, Unlock, Sun, Check, SlidersHorizontal, Captions, Languages, Gauge, Scan, AlertCircle } from 'lucide-react';
import { isEmbedUrl, detectStreamType } from '../utils/streamingEngines';
import { isDirectMediaUrl } from '../utils/nativePlayer';
import { applyPendingResume } from '../utils/playbackResume';
import { usePlaybackGestures } from '../hooks/usePlaybackGestures';
import { EMPTY_HLS_TRACKS, EMPTY_NATIVE_TRACKS, readHlsTracks, observeHlsTracks, selectHlsQuality, selectHlsAudio, selectHlsSubtitle, readNativeTracks, selectNativeAudio, selectNativeSubtitle, normalizeExternalSubtitles, loadExternalSubtitle, readPlayerPreferences, writePlayerPreferences } from '../utils/playerTracks';
import './MobilePlayer.css';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const FITS = { Fit: 'contain', Zoom: 'cover', Stretch: 'fill' };
const finitePositive = value => Number.isFinite(value) && value > 0;
const storage = () => { try { return window.localStorage; } catch { return null; } };
const formatTime = seconds => {
  if (!finitePositive(seconds)) return '0:00';
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = Math.floor(seconds % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
// A server is a source/mirror, not a selectable encoding resolution.
const serverLabel = (value, index) => value?.name || value?.provider || `Server ${index + 1}`;

const MobilePlayer = ({ item, server, allServers = [], episodes = [], episodeIndex = 0,
  onClose, onEpisodeChange, onServerChange, onProgressSave, autoPlay = true,
  isLive = false, resumePosition = 0, playerRef = null }) => {
  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const iframeRef = useRef(null);
  const sheetRef = useRef(null);
  const externalTrackRef = useRef(null);
  const hlsRef = useRef(null);
  const hlsFatalRetriesRef = useRef(0);
  const failoverCountRef = useRef(0);
  const resumePositionRef = useRef(finitePositive(resumePosition) ? resumePosition : 0);
  // A consumed resume belongs to one load. UI renders never copy the prop back.
  const lastKnownRef = useRef({ currentTime: finitePositive(resumePosition) ? resumePosition : 0, duration: 0 });
  const controlsTimeoutRef = useRef(null);
  const subtitleRequestRef = useRef(null);
  const externalTrackTimerRef = useRef(null);
  const externalReadyRef = useRef(false);
  const subtitleChoiceRef = useRef('off');
  const closeHandledRef = useRef(false);
  const scrubRef = useRef(null);
  const autoPlayRef = useRef(autoPlay);
  autoPlayRef.current = autoPlay;
  const latestRef = useRef(null);
  latestRef.current = { onClose, onEpisodeChange, onServerChange, onProgressSave, allServers, episodes, isLive };

  const [selectedServer, setSelectedServer] = useState(server);
  const selectedServerRef = useRef(selectedServer);
  selectedServerRef.current = selectedServer;
  const [selectedEpisode, setSelectedEpisode] = useState(episodeIndex);
  const selectedEpisodeRef = useRef(selectedEpisode);
  selectedEpisodeRef.current = selectedEpisode;
  const [showControls, setShowControls] = useState(true);
  const [sheet, setSheet] = useState(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [videoFit, setVideoFit] = useState('Fit');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPip, setIsPip] = useState(false);
  const [pipSupported, setPipSupported] = useState(false);
  const [error, setError] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLocked, setIsLocked] = useState(false);
  const [hlsTracks, setHlsTracks] = useState(EMPTY_HLS_TRACKS);
  const [nativeTracks, setNativeTracks] = useState(EMPTY_NATIVE_TRACKS);
  const [subtitleChoice, setSubtitleChoice] = useState('off');
  const [subtitlePending, setSubtitlePending] = useState(null);
  const [subtitleError, setSubtitleError] = useState('');
  const [externalSubtitle, setExternalSubtitle] = useState(null);
  const [scrubPreview, setScrubPreview] = useState(null);
  const [notice, setNotice] = useState('');
  const [preferences, setPreferences] = useState(() => readPlayerPreferences(storage()));
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const visibilityRef = useRef(null);
  visibilityRef.current = { sheet, isLocked, isPlaying };

  // Derive from the CURRENT source. A mirror switch can cross native/embed kinds.
  const activeIsEmbed = isEmbedUrl(selectedServer?.url) ||
    (['embed', 'iframe'].includes(selectedServer?.source) && !isDirectMediaUrl(selectedServer?.url));
  const activeIsHls = !activeIsEmbed && detectStreamType(selectedServer?.url) === 'hls';
  const externalChoices = normalizeExternalSubtitles(selectedServer?.subtitles, selectedServer?.url);
  const title = item?.title_en || item?.title || item?.name || item?.series_title || 'Video';
  const identity = `${item?.id || item?.tmdbId || title}:${episodeIndex}`;
  const identityRef = useRef(identity);

  const gestures = usePlaybackGestures({
    containerRef, videoRef, locked: isLocked, seekEnabled: !isLive, mediaKey: selectedServer?.url,
    onSeek: value => { lastKnownRef.current.currentTime = value; setCurrentTime(value); },
    enabled: !activeIsEmbed && !error && !sheet,
    onWebVolumeChange: value => { setVolume(value); setIsMuted(value === 0); },
  });

  const rememberProgress = useCallback((video = videoRef.current, allowZero = false) => {
    const last = lastKnownRef.current;
    if (video) {
      if (finitePositive(video.duration)) last.duration = video.duration;
      if (finitePositive(video.currentTime) || (allowZero && video.currentTime === 0 && !resumePositionRef.current)) {
        last.currentTime = video.currentTime;
      }
    }
    return { ...last };
  }, []);
  const saveProgressNow = useCallback(() => {
    if (!preferencesRef.current.saveProgress || latestRef.current.isLive) return;
    const value = rememberProgress();
    if (value.currentTime > 5 && finitePositive(value.duration)) {
      latestRef.current.onProgressSave?.(value.currentTime, value.duration);
    }
  }, []);
  const setSubtitleSelection = value => { subtitleChoiceRef.current = value; setSubtitleChoice(value); };
  const cancelExternalSubtitle = () => {
    subtitleRequestRef.current?.abort(); subtitleRequestRef.current = null;
    clearTimeout(externalTrackTimerRef.current);
    setExternalSubtitle(null); setSubtitlePending(null);
  };
  const refreshNativeTracks = useCallback((video = videoRef.current) => {
    setNativeTracks(readNativeTracks(video, { hls: hlsRef.current, externalTrack: externalTrackRef.current?.track }));
  }, []);
  const refreshHlsTracks = () => { setHlsTracks(readHlsTracks(hlsRef.current)); refreshNativeTracks(); };

  const handleServerChange = (newServer, index, { automatic = false, notify = true } = {}) => {
    if (!newServer?.url) return;
    if (newServer.url === selectedServerRef.current?.url && !error) { setSheet(null); return; }
    const progress = rememberProgress();
    saveProgressNow();
    if (!isLive) resumePositionRef.current = progress.currentTime;
    if (!automatic) failoverCountRef.current = 0;
    hlsFatalRetriesRef.current = 0;
    cancelExternalSubtitle(); setSubtitleSelection('off'); setSubtitleError('');
    selectedServerRef.current = newServer;
    setSelectedServer(newServer); setSheet(null); setError(null); setIsLoading(true); setIsPlaying(false);
    setShowControls(true); setNotice(''); setCurrentTime(progress.currentTime); setDuration(progress.duration);
    if (notify) latestRef.current.onServerChange?.(newServer, index);
  };
  const failoverRef = useRef(null);
  failoverRef.current = reason => {
    const servers = latestRef.current.allServers;
    const index = servers.findIndex(value => value.url === selectedServerRef.current?.url);
    if (servers.length > 1 && failoverCountRef.current < servers.length - 1) {
      failoverCountRef.current++;
      const next = (Math.max(index, 0) + 1) % servers.length;
      handleServerChange(servers[next], next, { automatic: true });
    } else {
      const progress = rememberProgress();
      if (!isLive) resumePositionRef.current = progress.currentTime;
      setError(reason || 'Playback failed'); setIsLoading(false); setIsPlaying(false); setSheet(null);
    }
  };

  // Follow a new title/episode or an externally supplied server, not prop renders.
  useEffect(() => {
    if (identityRef.current !== identity) {
      identityRef.current = identity;
      resumePositionRef.current = finitePositive(resumePosition) ? resumePosition : 0;
      lastKnownRef.current = { currentTime: resumePositionRef.current, duration: 0 };
      failoverCountRef.current = 0; hlsFatalRetriesRef.current = 0; closeHandledRef.current = false;
      setSelectedEpisode(episodeIndex); setSelectedServer(server); setError(null); setSheet(null);
      setCurrentTime(resumePositionRef.current); setDuration(0); setIsLoading(true); setIsPlaying(false);
    } else if (server?.url && server.url !== selectedServerRef.current?.url) {
      handleServerChange(server, allServers.findIndex(value => value.url === server.url), { notify: false });
    }
  }, [identity, server?.url]);

  useEffect(() => {
    let lockedViaWeb = false, disposed = false;
    try { window.AndroidOrientation?.setLandscape?.(); } catch {}
    try {
      const promise = window.screen?.orientation?.lock?.('landscape');
      if (promise?.then) promise.then(() => {
        lockedViaWeb = true;
        if (disposed) window.screen?.orientation?.unlock?.();
      }).catch(() => {});
    } catch {}
    return () => {
      disposed = true;
      try { window.AndroidOrientation?.setAuto?.(); } catch {}
      if (lockedViaWeb) { try { window.screen?.orientation?.unlock?.(); } catch {} }
    };
  }, []);

  // One owner of the engine: changing quality, tracks, speed, fit or callbacks
  // never enters this effect. Metadata owns the one-shot resume, not HLS startPosition.
  useEffect(() => {
    const video = videoRef.current;
    setHlsTracks(EMPTY_HLS_TRACKS);
    if (!video || !activeIsHls || error) return;
    let disposed = false, hls = null, stopObserving = null, autoplayAttempted = false;
    setIsLoading(true);
    (async () => {
      try {
        const Hls = (await import('hls.js')).default;
        if (disposed || videoRef.current !== video) return;
        if (!Hls.isSupported()) {
          if (video.canPlayType?.('application/vnd.apple.mpegurl')) {
            video.src = selectedServer.url;
            if (autoPlayRef.current) video.play()?.catch(() => { setIsPlaying(false); setShowControls(true); });
          } else failoverRef.current('This browser cannot play this stream. Try another server.');
          return;
        }
        hls = new Hls({
          enableWorker: true, lowLatencyMode: false, liveSyncDurationCount: isLive ? 3 : undefined,
          liveMaxLatencyDurationCount: isLive ? 6 : undefined, startFragPrefetch: true,
          startLevel: -1, startPosition: isLive ? -1 : 0, capLevelToPlayerSize: true,
          backBufferLength: isLive ? 2 : 15, maxBufferLength: isLive ? 12 : 25,
          maxMaxBufferLength: isLive ? 20 : 45, maxBufferSize: 24 * 1024 * 1024,
          maxBufferHole: 0.5, highBufferWatchdogPeriod: 2, nudgeOffset: 0.2, nudgeMaxRetry: 5,
          fragLoadingTimeOut: 45000, manifestLoadingTimeOut: 45000, levelLoadingTimeOut: 30000,
          fragLoadingMaxRetry: 6, manifestLoadingMaxRetry: 6, levelLoadingMaxRetry: 6,
        });
        hlsRef.current = hls;
        hls.subtitleDisplay = false;
        stopObserving = observeHlsTracks(hls, Hls.Events, value => {
          if (disposed) return;
          setHlsTracks(value); refreshNativeTracks(video);
          if (subtitleChoiceRef.current.startsWith('hls:')) {
            setSubtitleSelection(value.selectedSubtitle >= 0 ? `hls:${value.selectedSubtitle}` : 'off');
          }
        });
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (disposed) return;
          if (!autoPlayRef.current || autoplayAttempted) return;
          autoplayAttempted = true;
          video.play()?.catch(() => {
            if (!disposed) { setIsPlaying(false); setIsLoading(false); setShowControls(true); setNotice('Tap Play to start.'); }
          });
        });
        // A downloaded fragment is not evidence that a waiting media element is playing.
        hls.on(Hls.Events.ERROR, (event, data) => {
          if (disposed || !data.fatal) return;
          rememberProgress(video); hlsFatalRetriesRef.current++;
          if (hlsFatalRetriesRef.current > 3) { failoverRef.current('Stream keeps failing. Try another server.'); return; }
          setIsLoading(true);
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
          else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          else failoverRef.current('Stream engine error. Try another server.');
        });
        hls.loadSource(selectedServer.url);
        hls.attachMedia(video);
      } catch {
        if (!disposed) failoverRef.current('Player engine could not load. Try another server.');
      }
    })();
    return () => {
      disposed = true; stopObserving?.();
      if (hls) { try { hls.destroy(); } catch {} }
      if (hlsRef.current === hls) hlsRef.current = null;
    };
  }, [selectedServer?.url, activeIsHls, isLive, error]);

  // Property effects cannot restart paused playback.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume; video.muted = isMuted; video.playbackRate = playbackRate;
  }, [volume, isMuted, playbackRate, activeIsEmbed, selectedServer?.url, error]);

  useEffect(() => {
    const video = videoRef.current;
    setNativeTracks(EMPTY_NATIVE_TRACKS); setPipSupported(false); setIsPip(false);
    if (!video || activeIsEmbed || error) return;
    let disposed = false;
    cancelExternalSubtitle(); setSubtitleSelection('off'); setSubtitleError('');
    selectNativeSubtitle(video, -1);
    const handleTimeUpdate = () => { const value = rememberProgress(video, true); setCurrentTime(value.currentTime); };
    const handleLoadedMetadata = () => {
      if (finitePositive(video.duration)) setDuration(video.duration);
      if (!isLive && applyPendingResume(video, resumePositionRef)) setCurrentTime(video.currentTime);
      rememberProgress(video); refreshNativeTracks(video);
      if (video.readyState >= 3 || !autoPlayRef.current) setIsLoading(false);
    };
    const handlePlay = () => setIsPlaying(true);
    const handlePlaying = () => { setIsPlaying(true); setIsLoading(false); setNotice(''); };
    const handlePause = () => { setIsPlaying(false); setShowControls(true); if (video.readyState >= 1) setIsLoading(false); };
    const handleWaiting = () => setIsLoading(true);
    const handleStalled = () => { if (!video.paused && video.readyState < 3) setIsLoading(true); };
    const handleCanPlay = () => setIsLoading(false);
    const handleError = () => {
      const value = rememberProgress(video);
      if (!isLive) resumePositionRef.current = value.currentTime;
      setError(video.error?.message || 'This source could not play. Try another server.');
      setIsLoading(false); setIsPlaying(false); setSheet(null);
    };
    const handleEnded = () => {
      rememberProgress(video, true); saveProgressNow(); setIsPlaying(false); setShowControls(true); setIsLoading(false);
      const next = selectedEpisodeRef.current + 1;
      if (preferencesRef.current.autoPlayNext && next < latestRef.current.episodes.length) {
        latestRef.current.onEpisodeChange?.(next);
      }
    };
    const syncPip = () => setIsPip(document.pictureInPictureElement === video);
    setPipSupported(Boolean(document.pictureInPictureEnabled && video.requestPictureInPicture && document.exitPictureInPicture));
    const events = { timeupdate: handleTimeUpdate, loadedmetadata: handleLoadedMetadata, durationchange: handleLoadedMetadata,
      play: handlePlay, playing: handlePlaying, pause: handlePause, error: handleError, ended: handleEnded,
      waiting: handleWaiting, stalled: handleStalled, canplay: handleCanPlay,
      enterpictureinpicture: syncPip, leavepictureinpicture: syncPip };
    Object.entries(events).forEach(([name, fn]) => video.addEventListener(name, fn));
    const tracksChanged = () => refreshNativeTracks(video);
    [video.audioTracks, video.textTracks].forEach(tracks => {
      ['addtrack', 'removetrack', 'change'].forEach(name => tracks?.addEventListener?.(name, tracksChanged));
    });
    refreshNativeTracks(video);
    if (!activeIsHls && autoPlayRef.current) video.play()?.catch(() => {
      if (!disposed) { setIsPlaying(false); setIsLoading(false); setShowControls(true); setNotice('Tap Play to start.'); }
    });
    return () => {
      disposed = true; rememberProgress(video);
      Object.entries(events).forEach(([name, fn]) => video.removeEventListener(name, fn));
      [video.audioTracks, video.textTracks].forEach(tracks => {
        ['addtrack', 'removetrack', 'change'].forEach(name => tracks?.removeEventListener?.(name, tracksChanged));
      });
      video.pause();
      subtitleRequestRef.current?.abort();
    };
  }, [selectedServer?.url, activeIsEmbed, activeIsHls, isLive, error]);

  useEffect(() => {
    if (!playerRef) return;
    const handle = {
      get currentTime() { return preferencesRef.current.saveProgress ? rememberProgress().currentTime : null; },
      get duration() { return preferencesRef.current.saveProgress ? rememberProgress().duration : 0; },
      videoRef,
    };
    playerRef.current = handle;
    return () => { if (playerRef.current === handle) playerRef.current = null; };
  }, [playerRef]);

  useEffect(() => {
    if (activeIsEmbed || isLive || error || !preferences.saveProgress) return;
    const interval = setInterval(saveProgressNow, 10000);
    const saveOnHidden = () => { if (document.visibilityState === 'hidden') saveProgressNow(); };
    window.addEventListener?.('pagehide', saveProgressNow);
    document.addEventListener('visibilitychange', saveOnHidden);
    return () => {
      clearInterval(interval); window.removeEventListener?.('pagehide', saveProgressNow);
      document.removeEventListener('visibilitychange', saveOnHidden);
    };
  }, [activeIsEmbed, isLive, error, preferences.saveProgress, selectedServer?.url]);

  useEffect(() => {
    const syncFullscreen = () => setIsFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);

  const hideControls = () => {
    clearTimeout(controlsTimeoutRef.current);
    controlsTimeoutRef.current = setTimeout(() => {
      const value = visibilityRef.current;
      if (!value.sheet && !value.isLocked && value.isPlaying) setShowControls(false);
    }, 3500);
  };
  const showControlsNow = () => { if (!isLocked) { setShowControls(true); hideControls(); } };
  useEffect(() => {
    if (showControls && isPlaying && !sheet && !isLocked && !activeIsEmbed) hideControls();
    return () => clearTimeout(controlsTimeoutRef.current);
  }, [showControls, isPlaying, sheet, isLocked, activeIsEmbed]);

  // One protected-focus sheet, outside the media surface's touch-action:none.
  useEffect(() => {
    if (!sheet) return;
    const previous = document.activeElement;
    sheetRef.current?.querySelector?.('[data-sheet-close]')?.focus?.();
    return () => { if (previous?.isConnected) previous.focus?.(); };
  }, [sheet]);
  const trapSheetFocus = event => {
    if (event.key !== 'Tab') return;
    const elements = Array.from(sheetRef.current?.querySelectorAll?.('button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href]') || []);
    const first = elements[0], last = elements[elements.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  const openSheet = value => { setSheet(value); setShowControls(true); setNotice(''); };
  const handleCloseWithSave = () => {
    if (closeHandledRef.current) return;
    closeHandledRef.current = true;
    gestures.restoreBrightness();
    const value = rememberProgress();
    if (document.pictureInPictureElement === videoRef.current && videoRef.current) {
      try { document.exitPictureInPicture()?.catch(() => {}); } catch {}
    }
    latestRef.current.onClose?.(preferencesRef.current.saveProgress ? value.currentTime : null,
      preferencesRef.current.saveProgress ? value.duration : 0);
  };
  const backRef = useRef(null);
  backRef.current = () => {
    if (sheet) setSheet(null);
    else if (isLocked) { setIsLocked(false); setShowControls(true); }
    else handleCloseWithSave();
  };
  useEffect(() => {
    const handleBack = event => { event.preventDefault(); backRef.current(); };
    document.addEventListener('ajo:player-back', handleBack);
    return () => document.removeEventListener('ajo:player-back', handleBack);
  }, []);

  const enterLandscapePlayback = () => {
    try { window.AndroidOrientation?.setLandscape?.(); } catch {}
    if (!window.matchMedia?.('(pointer: coarse)').matches) return;
    try {
      const request = !document.fullscreenElement ? containerRef.current?.requestFullscreen?.() : Promise.resolve();
      Promise.resolve(request).then(() => window.screen?.orientation?.lock?.('landscape')).catch(() => {});
    } catch {}
  };
  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    showControlsNow();
    if (video.paused) {
      enterLandscapePlayback();
      video.play()?.catch(() => { setIsPlaying(false); setIsLoading(false); setNotice('Playback could not start. Try another server.'); });
    } else video.pause();
  };
  const seek = value => {
    const video = videoRef.current;
    if (!video || isLive || !finitePositive(video.duration) || !Number.isFinite(value)) return;
    video.currentTime = Math.max(0, Math.min(value, video.duration));
    // An explicit seek to zero must not fall back to an older positive sample.
    resumePositionRef.current = 0; rememberProgress(video, true); setCurrentTime(video.currentTime);
  };
  const finishScrub = event => {
    if (scrubRef.current == null) return;
    const value = Number(event.currentTarget.value);
    scrubRef.current = null; setScrubPreview(null); seek(value);
  };
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement === containerRef.current) {
        await document.exitFullscreen(); try { window.screen?.orientation?.unlock?.(); } catch {}
      } else {
        if (!containerRef.current?.requestFullscreen) { setNotice('Fullscreen is not available in this browser.'); return; }
        await containerRef.current.requestFullscreen();
        try { await window.screen?.orientation?.lock?.('landscape'); } catch {}
      }
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    } catch { setNotice('Fullscreen could not open.'); }
  };
  const togglePip = async () => {
    const video = videoRef.current;
    if (!video || !pipSupported) { openSheet('pip'); return; }
    try {
      if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch { setNotice('Picture in Picture could not open. It may be disabled by this browser.'); }
    // Fulfilment alone is not success. Events and actual browser state are authoritative.
    setIsPip(document.pictureInPictureElement === video);
  };
  const handleEpisodeSelect = index => {
    if (index === selectedEpisode) { setSheet(null); return; }
    saveProgressNow(); resumePositionRef.current = 0;
    setSelectedEpisode(index); selectedEpisodeRef.current = index; setSheet(null);
    hlsFatalRetriesRef.current = 0; failoverCountRef.current = 0;
    latestRef.current.onEpisodeChange?.(index);
  };
  const changePreference = (key, checked) => {
    const value = { ...preferencesRef.current, [key]: checked };
    preferencesRef.current = value; setPreferences(value);
    if (!writePlayerPreferences(storage(), value)) setNotice('Preference applies for this session; storage is unavailable.');
  };
  const chooseSubtitle = async (kind, index) => {
    cancelExternalSubtitle(); setSubtitleError('');
    selectHlsSubtitle(hlsRef.current, -1); selectNativeSubtitle(videoRef.current, -1); setSubtitleSelection('off');
    if (kind === 'off') { refreshHlsTracks(); setSheet(null); return; }
    if (kind === 'hls') {
      if (selectHlsSubtitle(hlsRef.current, index)) { setSubtitleSelection(`hls:${index}`); refreshHlsTracks(); setSheet(null); }
      return;
    }
    if (kind === 'native') {
      if (selectNativeSubtitle(videoRef.current, index)) { setSubtitleSelection(`native:${index}`); refreshNativeTracks(); setSheet(null); }
      return;
    }
    const track = externalChoices.tracks.find(value => value.id === index);
    if (!track) return;
    const controller = new AbortController(); subtitleRequestRef.current = controller;
    setSubtitlePending(track.id);
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 15000);
    try {
      const vtt = await loadExternalSubtitle(track.url, { signal: controller.signal });
      if (controller.signal.aborted || subtitleRequestRef.current !== controller) return;
      externalReadyRef.current = false;
      setExternalSubtitle({ ...track, blobUrl: URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' })) });
    } catch (failure) {
      if (subtitleRequestRef.current !== controller || (controller.signal.aborted && !timedOut)) return;
      setSubtitlePending(null);
      setSubtitleError(timedOut ? 'Subtitle source timed out. Try another track.' : `Subtitles unavailable: ${failure.message || 'The source blocked this request.'}`);
    } finally { clearTimeout(timeout); }
  };
  useEffect(() => {
    if (!externalSubtitle) return;
    const url = externalSubtitle.blobUrl;
    const track = externalTrackRef.current?.track;
    if (track) track.mode = 'hidden'; // Request the Blob-backed track without displaying an unvalidated choice.
    externalTrackTimerRef.current = setTimeout(() => {
      if (!externalReadyRef.current) { setExternalSubtitle(null); setSubtitlePending(null); setSubtitleError('This browser could not load the subtitle track.'); }
    }, 10000);
    return () => { clearTimeout(externalTrackTimerRef.current); URL.revokeObjectURL(url); };
  }, [externalSubtitle?.blobUrl]);
  useEffect(() => () => { subtitleRequestRef.current?.abort(); clearTimeout(externalTrackTimerRef.current); }, []);
  const externalTrackLoaded = event => {
    if (!externalSubtitle || event.currentTarget.src !== externalSubtitle.blobUrl) return;
    externalReadyRef.current = true; clearTimeout(externalTrackTimerRef.current);
    selectNativeSubtitle(videoRef.current, -1); event.currentTarget.track.mode = 'showing';
    setSubtitleSelection(externalSubtitle.id); setSubtitlePending(null); setSheet(null);
  };

  const currentQuality = hlsTracks.qualities.find(value => value.index === hlsTracks.currentQuality);
  const chosenQuality = hlsTracks.qualities.find(value => value.index === hlsTracks.selectedQuality);
  const qualityLabel = hlsTracks.qualities.length
    ? hlsTracks.selectedQuality === -1 ? `Auto${currentQuality ? ` · ${currentQuality.label}` : ''}` : chosenQuality?.label || 'Source'
    : 'Source';
  const audioChoices = hlsTracks.audio.length ? hlsTracks.audio : nativeTracks.audio;
  const audioIndex = hlsTracks.audio.length ? hlsTracks.selectedAudio : nativeTracks.selectedAudio;
  const audioLabel = audioChoices.find(value => value.index === audioIndex)?.label || 'Default';
  const subtitleLabel = subtitleChoice.startsWith('hls:') ? hlsTracks.subtitles.find(value => `hls:${value.index}` === subtitleChoice)?.label
    : subtitleChoice.startsWith('native:') ? nativeTracks.subtitles.find(value => `native:${value.index}` === subtitleChoice)?.label
      : externalChoices.tracks.find(value => value.id === subtitleChoice)?.label;
  const shownTime = scrubPreview ?? currentTime;
  const sheetTitles = { quality: 'Quality', audio: 'Audio', subtitles: 'Subtitles', speed: 'Playback speed', fit: 'Video fit',
    settings: 'Settings', servers: 'Select Server', episodes: 'Episodes', volume: 'Volume', pip: 'Picture in Picture' };
  const choice = (label, detail, selected, action, key = label) => (
    <button type="button" key={key} className="ajo-player-choice" aria-label={label} aria-pressed={selected} onClick={action}>
      <span>{label}{detail && <small>{detail}</small>}</span>{selected && <Check size={20} aria-hidden="true" />}
    </button>
  );
  const volumeControl = <div className="ajo-player-volume">
    <button type="button" className="ajo-player-icon" aria-label={isMuted ? 'Unmute' : 'Mute'} onClick={() => setIsMuted(value => !value)}>
      {isMuted || volume === 0 ? <VolumeX size={24} /> : <Volume2 size={24} />}
    </button>
    <input type="range" min="0" max="1" step="0.05" value={isMuted ? 0 : volume} aria-label="Volume"
      onChange={event => { const value = Math.max(0, Math.min(1, Number(event.target.value))); setVolume(value); setIsMuted(value === 0); }} />
    <span>{Math.round((isMuted ? 0 : volume) * 100)}%</span>
  </div>;
  let sheetContent = null;
  if (sheet === 'quality') sheetContent = <>
    {hlsTracks.qualities.length ? <>
      <p className="ajo-player-help">Quality changes after the buffered video. Servers are separate sources, not resolutions.</p>
      {choice('Auto', currentQuality ? `Currently playing ${currentQuality.label}` : 'Adjusts to your connection', hlsTracks.selectedQuality === -1,
        () => { selectHlsQuality(hlsRef.current, -1); refreshHlsTracks(); setSheet(null); })}
      {hlsTracks.qualities.map(value => choice(value.label, value.detail, hlsTracks.selectedQuality === value.index,
        () => { selectHlsQuality(hlsRef.current, value.index); refreshHlsTracks(); setSheet(null); }, value.index))}
    </> : <p className="ajo-player-help">{isLoading && activeIsHls ? 'Waiting for stream details.' : 'This source does not expose selectable resolutions.'} Use Servers to choose a different source.</p>}
  </>;
  if (sheet === 'audio') sheetContent = audioChoices.length ? audioChoices.map(value => choice(value.label, value.detail, audioIndex === value.index,
    () => { if (hlsTracks.audio.length) selectHlsAudio(hlsRef.current, value.index); else selectNativeAudio(videoRef.current, value.index); refreshHlsTracks(); setSheet(null); }, value.index))
    : <p className="ajo-player-help">This source does not expose alternate audio tracks. Its original audio will play. Other languages may be available under Servers.</p>;
  if (sheet === 'subtitles') sheetContent = <>
    {choice('Off', 'Hide all subtitles and captions', subtitleChoice === 'off' && !subtitlePending, () => chooseSubtitle('off'))}
    {hlsTracks.subtitles.map(value => choice(value.label, value.detail, subtitleChoice === `hls:${value.index}`, () => chooseSubtitle('hls', value.index), `hls:${value.index}`))}
    {nativeTracks.subtitles.map(value => choice(value.label, value.detail, subtitleChoice === `native:${value.index}`, () => chooseSubtitle('native', value.index), `native:${value.index}`))}
    {externalChoices.tracks.map(value => choice(value.label, subtitlePending === value.id ? 'Loading subtitles…' : value.detail,
      subtitleChoice === value.id, () => chooseSubtitle('external', value.id), value.id))}
    {!hlsTracks.subtitles.length && !nativeTracks.subtitles.length && !externalChoices.tracks.length && <p className="ajo-player-help">No usable subtitle tracks are available for this source.</p>}
    {externalChoices.unavailable > 0 && <p className="ajo-player-help">{externalChoices.unavailable} supplied subtitle file(s) use unsupported URLs or formats. VTT and SRT are supported when their source permits access.</p>}
    {subtitleError && <p role="alert" className="ajo-player-help ajo-player-warning">{subtitleError}</p>}
  </>;
  if (sheet === 'speed') sheetContent = SPEEDS.map(value => choice(`${value}x`, value === 1 ? 'Normal speed' : '', playbackRate === value,
    () => { setPlaybackRate(value); setSheet(null); }));
  if (sheet === 'fit') sheetContent = Object.keys(FITS).map(value => choice(value,
    value === 'Fit' ? 'Entire picture · original proportions' : value === 'Zoom' ? 'Fill the screen · crop edges' : 'Fill the screen · change proportions',
    videoFit === value, () => { setVideoFit(value); setSheet(null); }));
  if (sheet === 'servers') sheetContent = <>
    <p className="ajo-player-help">Change source or language here. Resolution is controlled under Quality when the stream provides it.</p>
    {allServers.map((value, index) => choice(serverLabel(value, index), value.quality ? `Source label: ${value.quality}` : value.source || 'Streaming source',
      selectedServer?.url === value.url, () => handleServerChange(value, index), value.id || value.url || index))}
    {!allServers.length && <p className="ajo-player-help">No alternate servers are available.</p>}
  </>;
  if (sheet === 'episodes') sheetContent = episodes.map((value, index) => choice(value?.title_en || value?.title || `Episode ${index + 1}`,
    `Episode ${index + 1}`, index === selectedEpisode, () => handleEpisodeSelect(index), value?.id || index));
  if (sheet === 'volume') sheetContent = <>{volumeControl}<p className="ajo-player-help">Player volume. Swipe on the right of the video for device volume on supported phones; swipe on the left for brightness.</p></>;
  if (sheet === 'pip') sheetContent = <p className="ajo-player-help">{pipSupported ? 'Use the Picture in Picture button to open a floating video window.' : 'Picture in Picture is not available in this browser or WebView. AJO will not claim that a floating window opened.'}</p>;
  if (sheet === 'settings') sheetContent = <>
    {choice('Servers', `${allServers.length} available source(s)`, false, () => openSheet('servers'))}
    {episodes.length > 0 && choice('Episodes', `${episodes.length} episode(s)`, false, () => openSheet('episodes'))}
    {!activeIsEmbed && <>
      {choice('Volume', isMuted ? 'Muted' : `${Math.round(volume * 100)}% player volume`, false, () => openSheet('volume'))}
      {choice('Picture in Picture', pipSupported ? isPip ? 'Floating window open' : 'Supported by this browser' : 'Not available in this browser or WebView', false, togglePip)}
      <label className="ajo-player-setting"><span>Playback speed</span><select aria-label="Playback speed" value={playbackRate}
        onChange={event => setPlaybackRate(Number(event.target.value))}>{SPEEDS.map(value => <option key={value} value={value}>{value}x</option>)}</select></label>
    </>}
    <label className="ajo-player-setting"><span>Auto-play next episode<small>Start the next available episode when this one ends.</small></span>
      <input type="checkbox" aria-label="Auto-play next episode" checked={preferences.autoPlayNext} disabled={activeIsEmbed}
        onChange={event => changePreference('autoPlayNext', event.target.checked)} /></label>
    <label className="ajo-player-setting"><span>Save progress<small>Save this device's position, including when you close.</small></span>
      <input type="checkbox" aria-label="Save progress" checked={preferences.saveProgress} disabled={activeIsEmbed}
        onChange={event => changePreference('saveProgress', event.target.checked)} /></label>
    {activeIsEmbed && <p className="ajo-player-help">These preferences apply to AJO-controlled video only. An external player owns its playback and progress.</p>}
  </>;
  const sheetView = sheet && <div className="ajo-player-sheet-backdrop" data-gesture-ignore="true" onClick={event => {
    event.stopPropagation(); if (event.target === event.currentTarget) setSheet(null);
  }}>
    <section ref={sheetRef} className="ajo-player-sheet" role="dialog" aria-modal="true" aria-label={sheetTitles[sheet]}
      onKeyDown={trapSheetFocus} onClick={event => event.stopPropagation()}>
      <header><button type="button" className="ajo-player-settings-close" data-sheet-close="true" aria-label="Close sheet" onClick={() => setSheet(null)}><ChevronLeft size={24} /></button>
        <h2 className="ajo-player-settings-title">{sheetTitles[sheet]}</h2>{sheet === 'settings' && <button type="button" className="ajo-player-settings-home" aria-label="Home" onClick={() => openSheet('servers')}><Home size={22} /></button>}</header>
      <div className="ajo-player-sheet-body">{sheetContent}</div>
    </section>
  </div>;

  if (error) return sheetView || <div className="mobile-player-error" style={{ position: 'fixed', inset: 0 }}>
    <div className="ajo-player-error-content" role="dialog" aria-label="Playback error"><AlertCircle size={36} aria-hidden="true" /><h2>Unable to play this source</h2>
      <p>{error}</p><div className="ajo-player-error-actions">
        {allServers.length > 1 && <button type="button" className="ajo-player-primary" onClick={() => openSheet('servers')}>Try Another Server ({allServers.length})</button>}
        <button type="button" className="ajo-player-secondary" onClick={handleCloseWithSave}>Close</button>
      </div>
    </div>
  </div>;

  const toolbarButton = (label, value, Icon, action) => <button type="button" className="ajo-player-tool" aria-label={label} onClick={action}>
    <Icon size={19} aria-hidden="true" /><span>{label}<small>{value}</small></span>
  </button>;
  return <div ref={containerRef} className="mobile-player-container" data-player-mode={activeIsEmbed ? 'embed' : 'direct'}
    onClick={showControlsNow} onTouchStart={showControlsNow}>
    <div className="mobile-player-gesture-surface ajo-player-surface" style={gestures.gestureSurfaceStyle} {...gestures.gestureHandlers}>
      {activeIsEmbed ? <iframe ref={iframeRef} src={selectedServer?.url} className="ajo-player-iframe" allowFullScreen
        allow="autoplay; encrypted-media; fullscreen; picture-in-picture" title={title} />
        : <video ref={videoRef} src={activeIsHls ? undefined : selectedServer?.url} style={{ objectFit: FITS[videoFit] }}
          className="ajo-player-video" playsInline controls={false} disablePictureInPicture={false}>
          {externalSubtitle && <track ref={externalTrackRef} key={externalSubtitle.blobUrl} kind="subtitles" label={externalSubtitle.label}
            srcLang={externalSubtitle.language || undefined} src={externalSubtitle.blobUrl} onLoad={externalTrackLoaded}
            onError={() => { setExternalSubtitle(null); setSubtitlePending(null); setSubtitleSelection('off'); setSubtitleError('This browser could not display the subtitle file.'); }} />}
        </video>}
      <div {...gestures.brightnessOverlayProps} />
      {isLoading && !activeIsEmbed && <div className="ajo-player-buffering" data-player-buffering="true" role="status">
        <span className="ajo-player-spinner" /><span>{currentTime > 0 ? 'Buffering…' : 'Loading stream…'}</span>
      </div>}
    </div>
    {gestures.hud && <div {...gestures.hudProps} className="mobile-player-gesture-hud ajo-player-gesture-hud">
      {gestures.hud.kind === 'seek' ? gestures.hud.delta < 0 ? <SkipBack size={28} /> : <SkipForward size={28} />
        : gestures.hud.kind === 'brightness' ? <Sun size={28} /> : <Volume2 size={28} />}
      <span>{gestures.hud.label}</span><div className="ajo-player-gesture-meter"><div style={{ width: `${gestures.hud.percent}%` }} /></div>
    </div>}
    {(showControls || activeIsEmbed) && !isLocked && <>
      <header className="ajo-player-top" data-gesture-ignore="true">
        <button type="button" className="ajo-player-icon" aria-label="Close" onClick={handleCloseWithSave}><ChevronLeft size={26} /></button>
        <div className="ajo-player-title"><strong>{title}</strong><small>{episodes.length > 1
          ? episodes[selectedEpisode]?.title_en || episodes[selectedEpisode]?.title || `Episode ${selectedEpisode + 1}`
          : serverLabel(selectedServer, Math.max(0, allServers.findIndex(value => value.url === selectedServer?.url)))}</small></div>
        <div className="ajo-player-top-actions">
          {!activeIsEmbed && <>
            <button type="button" className="ajo-player-icon" aria-label="Volume controls" onClick={() => openSheet('volume')}><Volume2 size={22} /></button>
            <button type="button" className="ajo-player-icon" aria-label="Picture in Picture" aria-pressed={isPip}
              title={pipSupported ? 'Picture in Picture' : 'Picture in Picture unavailable in this browser'} onClick={togglePip}><PictureInPicture size={22} /></button>
          </>}
          <button type="button" className="ajo-player-icon" aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'} onClick={toggleFullscreen}>{isFullscreen ? <Minimize size={22} /> : <Fullscreen size={22} />}</button>
          <button type="button" className="ajo-player-icon" aria-label="Settings" title="Player options" onClick={() => openSheet('settings')}><Settings size={22} /></button>
        </div>
      </header>
      {!activeIsEmbed && !gestures.hud && !sheet && <div className="ajo-player-transport" data-gesture-ignore="true">
        <button type="button" aria-label="Rewind 10s" disabled={isLive || !duration} onClick={event => { event.stopPropagation(); seek(currentTime - 10); }}><SkipBack size={26} /><small>10</small></button>
        <button type="button" className="ajo-player-play" aria-label={isPlaying ? 'Pause' : 'Play'} onClick={event => { event.stopPropagation(); togglePlay(); }}>
          {isPlaying ? <Pause size={36} fill="currentColor" /> : <Play size={36} fill="currentColor" />}
        </button>
        <button type="button" aria-label="Forward 10s" disabled={isLive || !duration} onClick={event => { event.stopPropagation(); seek(currentTime + 10); }}><SkipForward size={26} /><small>10</small></button>
      </div>}
      <div className="ajo-player-bottom" data-gesture-ignore="true">
        {activeIsEmbed ? <div className="ajo-player-embed-notice"><p><strong>External player</strong>Use the video's own controls. AJO cannot control its quality, audio, subtitles, speed or progress.</p>
          <button type="button" className="ajo-player-secondary" aria-label="Servers" onClick={() => openSheet('servers')}><RotateCcw size={18} />Change source</button>
          {episodes.length > 0 && <button type="button" className="ajo-player-secondary" aria-label="Episodes" onClick={() => openSheet('episodes')}><List size={18} />Episodes</button>}
        </div> : <>
          <div className="ajo-player-timeline">
            <span>{isLive ? 'LIVE' : formatTime(shownTime)}</span>
            {!isLive && <input className="mobile-player-scrub" type="range" aria-label="Seek" min="0" max={duration || 1} step="0.1" value={Math.min(shownTime, duration || 0)} disabled={!duration}
              style={{ '--played': `${duration > 0 ? Math.min(100, shownTime / duration * 100) : 0}%` }}
              onPointerDown={event => { scrubRef.current = Number(event.currentTarget.value); event.currentTarget.setPointerCapture?.(event.pointerId); }}
              onChange={event => { const value = Number(event.target.value); if (scrubRef.current != null) { scrubRef.current = value; setScrubPreview(value); } else seek(value); }}
              onPointerUp={finishScrub} onPointerCancel={() => { scrubRef.current = null; setScrubPreview(null); }}
              onBlur={() => { scrubRef.current = null; setScrubPreview(null); }} />}
            <span>{isLive ? 'Live stream' : formatTime(duration)}</span>
          </div>
          <div className="ajo-player-tools">
            {toolbarButton('Quality', qualityLabel, SlidersHorizontal, () => openSheet('quality'))}
            {toolbarButton('Audio', audioLabel, Languages, () => openSheet('audio'))}
            {toolbarButton('Subtitles', subtitlePending ? 'Loading…' : subtitleLabel || 'Off', Captions, () => openSheet('subtitles'))}
            {toolbarButton('Speed', `${playbackRate}x`, Gauge, () => openSheet('speed'))}
            {toolbarButton('Fit', videoFit, Scan, () => openSheet('fit'))}
            {toolbarButton('Lock', 'Controls', Lock, () => { setSheet(null); setIsLocked(true); })}
            {allServers.length > 1 && toolbarButton('Servers', 'Change source', RotateCcw, () => openSheet('servers'))}
            {episodes.length > 1 && toolbarButton('Episodes', `${selectedEpisode + 1} / ${episodes.length}`, List, () => openSheet('episodes'))}
          </div>
        </>}
      </div>
    </>}
    {notice && <div className="ajo-player-notice" role="status">{notice}</div>}
    {isLocked && <button type="button" className="ajo-player-unlock" aria-label="Unlock controls" onClick={event => { event.stopPropagation(); setIsLocked(false); setShowControls(true); }}><Unlock size={22} />Unlock controls</button>}
    {sheetView}
  </div>;
};

export default MobilePlayer;
