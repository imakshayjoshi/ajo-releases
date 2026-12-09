import { detectStreamType, generateUniversalServers, isEmbedUrl, isSafeHttpUrl } from './streamingEngines.js';

export function abortError() {
  const error = new Error('Preparation cancelled');
  error.name = 'AbortError';
  return error;
}

/** Own the deadline AND cancellation, including a response body that never settles.
 * Legacy resolvers may ignore the signal: their late results are still discarded.
 */
export function bounded(task, { signal, timeoutMs = 3500, fallback, optional = false } = {}) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let settled = false, timer;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (error) reject(error); else resolve(value);
    };
    const cancel = () => { controller.abort(); finish(abortError()); };
    if (signal?.aborted) { cancel(); return; }
    signal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => {
      controller.abort();
      finish(optional ? null : new Error('Preparation timed out. Please try again.'), fallback);
    }, timeoutMs);
    Promise.resolve().then(() => {
      if (controller.signal.aborted) throw abortError();
      return task(controller.signal);
    }).then(value => finish(null, value), error => {
      if (signal?.aborted) finish(abortError());
      else finish(optional ? null : error, fallback);
    });
  });
}

/** A single latest-wins owner for preparing/committing phone playback. */
export function createPreparationOwner(onChange = () => {}) {
  let current = null, sequence = 0;
  const cancel = () => {
    const previous = current;
    current = null;
    previous?.controller.abort();
    onChange(null);
  };
  return {
    cancel,
    async run(item, prepare, commit) {
      current?.controller.abort();
      const ticket = { id: ++sequence, controller: new AbortController() };
      current = ticket;
      onChange({ item, status: 'preparing' });
      try {
        const result = await bounded(signal => prepare(signal), { signal: ticket.controller.signal, timeoutMs: 15000 });
        if (current !== ticket || ticket.controller.signal.aborted) return null;
        current = null;
        onChange(null);
        const session = { ...result, sessionId: ticket.id };
        commit(session);
        return session;
      } catch (error) {
        if (current !== ticket || error.name === 'AbortError') return null;
        current = null;
        onChange({ item, status: 'error', message: error.message || 'Could not prepare this title.' });
        return null;
      }
    },
  };
}

export function isLiveItem(item) {
  return Boolean(item?.is_live || item?.type === 'live' || item?.year === 'LIVE');
}
const streamFields = ['players', 'player', 'url', 'stream_url', 'server', 'serverUrl', 'headers', 'subtitles', 'drm', 'quality'];
function positive(value, fallback) { return Number(value) > 0 ? Number(value) : fallback; }

/** Episode metadata must replace, never inherit, the previous episode's URLs. */
export function buildEpisodeItem(base, episode, index = 0) {
  const metadata = { ...base };
  for (const field of streamFields) delete metadata[field];
  const season = positive(episode.season_number || episode.season_num || episode.season, positive(base.season_number || base.season, 1));
  const number = positive(episode.episode_number || episode.episode_num || episode.episode, index + 1);
  const parsedSeries = String(base.id || '').match(/^tmdb-ep-(\d+)-/);
  const seriesId = base.series_id || base.tmdb_id || base.moviboxId || parsedSeries?.[1] || base.id;
  const seriesTitle = base.series_title || base.seriesTitle || base.title_en || base.title || base.name || 'Series';
  const label = `${seriesTitle} - S${season}E${number}`;
  return {
    ...metadata, ...episode,
    id: episode.id || `${seriesId}:s${season}:e${number}`,
    series_id: seriesId, series_title: seriesTitle,
    title: label, title_en: label,
    episode_title: episode.title_en || episode.title || episode.name || '',
    season, season_number: season, episode: number, episode_number: number,
    type: 'series', category: base.category || 'serials',
    tmdb_id: base.tmdb_id || episode.tmdb_id,
    imdb_id: base.imdb_id || episode.imdb_id,
  };
}

export function normalizePhoneServers(servers, item = {}) {
  const seen = new Set();
  return (servers || []).flatMap((value, index) => {
    const server = typeof value === 'string' ? { url: value } : value;
    if (!server?.url || !isSafeHttpUrl(server.url) || seen.has(server.url)) return [];
    seen.add(server.url);
    const primary = server.url === item.url || server.url === item.stream_url;
    const source = detectStreamType(server.url, server.source || server.type || server.kind || (primary ? item.kind : ''));
    return [{
      ...server, id: server.id || `phone-source-${index}`, source, type: source,
      name: server.name || server.label || `Server ${index + 1}`,
      headers: Object.keys(server.headers || {}).length ? server.headers : (primary ? item.headers || {} : {}),
      subtitles: server.subtitles || (primary ? item.subtitles || [] : []),
      drm: server.drm || (primary ? item.drm || null : null),
    }];
  });
}

export function liveServersFor(item) {
  const declared = [
    ...(Array.isArray(item.players) ? item.players : []),
    ...(Array.isArray(item.player) ? item.player : []),
  ];
  if (item.url) declared.push({ url: item.url, source: item.kind || 'hls', headers: item.headers, drm: item.drm });
  for (const url of item.alt_urls || []) declared.push(typeof url === 'string' ? { url, source: 'hls' } : url);
  return normalizePhoneServers(declared, item);
}

function direct(server) {
  return server && !server.drm && ['hls', 'video'].includes(detectStreamType(server.url, server.source || server.type));
}

/** Resolve only existing source integrations; known direct streams start without optional networking. */
export async function preparePhonePlayback(request, deps, signal) {
  const episodes = Array.isArray(request.episodes) ? request.episodes : [];
  const episodeIndex = request.episodeIndex || 0;
  const episode = episodes[episodeIndex];
  let item = episode ? buildEpisodeItem(request.item, episode, episodeIndex) : { ...request.item };
  const live = isLiveItem(item);
  if (signal?.aborted) throw abortError();
  if (request.offline) {
    return { item, server: request.server, allServers: [request.server], episodes: [], episodeIndex: 0,
      isLive: false, isEmbedStream: false, resumePosition: request.restart ? 0 : (deps.getWatchProgress(item)?.currentTime || 0), autoPlay: request.autoPlay !== false };
  }
  let allServers = live ? liveServersFor(item) : normalizePhoneServers(generateUniversalServers(item, episode || null), item);
  const preferred = request.transition ? null : request.server;
  if (preferred?.url) allServers = normalizePhoneServers([preferred, ...allServers], item);

  if (!live && !allServers.some(direct)) {
    item = await bounded(() => deps.enrichWithImdb(item), { signal, timeoutMs: 2500, fallback: item, optional: true }) || item;
    const generated = normalizePhoneServers(generateUniversalServers(item, episode || null), item);
    allServers = normalizePhoneServers([...allServers, ...generated], item);
    const jobs = [];
    const tmdbId = Number(item.tmdb_id || (String(item.id || '').match(/tmdb-(?:ep-)?(\d+)/) || [])[1]);
    if (tmdbId && deps.resolveDirect) jobs.push(bounded(s => deps.resolveDirect(item, episode || item, s), { signal, timeoutMs: 3500, fallback: [], optional: true }));
    if (item.moviboxId && deps.getMoviboxStreams) jobs.push(bounded(s => deps.getMoviboxStreams(item, episode || null, { signal: s }), { signal, timeoutMs: 3500, fallback: [], optional: true }).then(list => list.map((stream, i) => ({
      ...stream, id: `movibox-${i}`, name: stream.resolution ? `Movibox ${stream.resolution}p` : 'Movibox', source: stream.format || 'mp4', quality: stream.resolution ? `${stream.resolution}p` : '', provider: 'movibox',
    }))));
    if (deps.getAddonStreams) jobs.push(bounded(() => deps.getAddonStreams(item), { signal, timeoutMs: 3500, fallback: [], optional: true }));
    const resolved = await Promise.all(jobs);
    allServers = normalizePhoneServers([...resolved.flat(), ...allServers], item);
    if (!allServers.some(direct) && deps.getRankedServers) allServers = await bounded(() => deps.getRankedServers(allServers), { signal, timeoutMs: 800, fallback: allServers, optional: true });
  }
  if (signal?.aborted) throw abortError();
  if (!allServers.length) throw new Error('No stream is available for this title. Try another title or source.');
  const progress = live || request.restart ? null : deps.getWatchProgress?.(item);
  const resumed = progress?.serverUrl && allServers.find(server => server.url === progress.serverUrl);
  const selected = resumed || allServers.find(server => server.url === preferred?.url) || allServers.find(direct) || allServers[0];
  if (selected.drm) throw new Error('This stream requires DRM playback that is not available in the phone player.');
  return { item, server: selected, allServers, episodes, episodeIndex, isLive: live,
    isEmbedStream: isEmbedUrl(selected.url) || selected.source === 'embed',
    resumePosition: progress?.currentTime || 0, autoPlay: request.autoPlay !== false };
}

export function readSessionPosition(handle, session) {
  const time = handle?.currentTime;
  const duration = handle?.duration;
  return {
    currentTime: Number.isFinite(time) && time > 0 ? time : session?.lastTime || 0,
    duration: Number.isFinite(duration) && duration > 0 ? duration : session?.lastDuration || 0,
  };
}

/** The existing native downloader copies progressive files only; it does not package HLS. */
export async function downloadPhoneFile(item, selectedServer, { startOfflineDownload, bridge }) {
  if (isLiveItem(item)) throw new Error('Live TV cannot be downloaded.');
  if (typeof bridge?.startDownload !== 'function') throw new Error('Offline downloads require the Android phone app.');
  const candidates = selectedServer ? [selectedServer] : generateUniversalServers(item);
  const server = candidates.find(s => !s.drm && !item?.drm && !Object.keys(s.headers || item?.headers || {}).length
    && !isEmbedUrl(s.url) && detectStreamType(s.url, s.source || s.type) === 'video' && isSafeHttpUrl(s.url));
  if (!server) throw new Error('No downloadable video file is available on this server. HLS, embedded and protected streams cannot be saved offline.');
  const result = await startOfflineDownload(item, server);
  if (!result?.success || result.browserFallback) throw new Error(result?.error || 'The download could not be started on this device.');
  return result; // Initiated only. Completion belongs to native download progress callbacks.
}

export function delegatePlayerBack(document) {
  const event = new CustomEvent('ajo:player-back', { cancelable: true });
  document.dispatchEvent(event);
  return event.defaultPrevented;
}

export function loadPhoneCastApi() {
  return import('../api/castSync.js');
}

export async function pairPhoneWithRoom(room, api) {
  const code = String(room || '').trim().toUpperCase();
  if (!/^AJO-[A-Z0-9]{3,8}$/.test(code)) throw new Error('Enter a valid AJO TV room code.');
  const engine = api.castEngine;
  if (!engine) throw new Error('TV pairing is unavailable.');
  if (engine.role !== 'phone') {
    engine.role = 'phone'; engine.deviceName = 'AJO Phone';
    engine.deviceId = api.getDeviceId('PH', true);
    engine.session = null; api.setStoredSession(null);
  }
  engine.updateRoom(code);
  if (!engine.ws) engine.connect();
  await engine.requestPairing();
  return engine; // A request is not a confirmed pairing: UI must read engine state/session.
}
