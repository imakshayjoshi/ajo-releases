import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import * as streams from '../src/utils/streamingEngines.js';

// Exercise the mounted App's actual handlers/effects, not source-string assertions.
const source = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
const compiled = transformSync(source, { loader: 'jsx', format: 'cjs' }).code;
const sessionHelpers = await import('../src/utils/phonePlaybackSession.js');
const dataHelpers = await import('../src/utils/phoneAppData.js');
function findAll(node, predicate, result = []) {
  if (!node || typeof node !== 'object') return result;
  if (predicate(node)) result.push(node);
  const children = Array.isArray(node.children) ? node.children.flat(Infinity) : node.children ? [node.children].flat(Infinity) : [];
  for (const child of children) findAll(child, predicate, result);
  return result;
}
const movie = { id: 'fixture-movie', title: 'Fixture movie', type: 'movie', category: 'bollywood', players: [{ url: 'https://example.test/movie.mp4', source: 'mp4' }] };
const live = { id: 'fixture-live', name: 'Fixture Live', url: 'https://example.test/live.m3u8', headers: { Authorization: 'fixture-header' }, alt_urls: ['https://example.test/backup.m3u8'] };
function fixture(options = {}) {
  const states = [], refs = [], effects = [], callbacks = [];
  let s = 0, r = 0, e = 0, c = 0, tree;
  const window = new EventTarget(), document = new EventTarget();
  window.CustomEvent = CustomEvent;
  const store = new Map(), fetches = [], saves = [], downloads = [], pairs = [], timers = new Map();
  let timerId = 0;
  const favorites = [];
  const React = {
    Fragment: 'Fragment', createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) { const i = s++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }]; },
    useRef(initial) { return refs[r++] ||= { current: initial }; },
    useMemo(fn) { return fn(); },
    useCallback(fn, deps) { const i = c++, old = callbacks[i];
      if (!old || deps.some((value, n) => !Object.is(value, old.deps[n]))) callbacks[i] = { fn, deps };
      return callbacks[i].fn; },
    useEffect(fn, deps) { const i = e++, old = effects[i];
      if (!old || !deps || deps.some((value, n) => !Object.is(value, old.deps?.[n]))) effects[i] = { fn, deps, previous: old?.cleanup, pending: true }; },
  };
  const catalog = options.catalog || { all: [movie] };
  const api = {
    enrichWithImdb: options.enrich || (async item => item),
    getTmdbTrending: async () => [], getTmdbIndianMovies: async () => [], getTmdbCatalog: async () => [],
    getWatchProgress: options.progress || (() => null),
    saveProgress: (item, time, duration) => saves.push({ item, time, duration }),
    getWatchHistory: () => [], getFavorites: () => favorites.slice(),
    subscribeFavorites: cb => { api.notifyFavorites = () => cb(favorites.slice()); cb(favorites.slice()); return () => {}; },
    filterAliveItems: items => items,
    checkForAppUpdates: async () => null,
    getRankedServers: async list => list, getAddonStreams: async () => [], getMoviboxStreams: async () => [],
    loadCatalog: async () => catalog, normalizeMediaItem: item => item,
    playInNativePlayer: () => false, shouldPreferNativePlayer: () => false,
    isDirectMediaUrl: url => !/embed/.test(url), consumeDeepLink: () => null,
    startOfflineDownload: async (...args) => { downloads.push(args); return { success: true, id: 'fixture-download' }; },
    getLiveChannels: async () => [], normalizeLiveChannel: row => ({ ...row, title: row.name || row.title, is_live: true, type: 'live' }),
  };
  const castEngine = { role: 'phone', deviceId: 'PH-fixture', roomCode: '', connectionState: 'DISCONNECTED',
    updateRoom(code) { this.roomCode = code; pairs.push(['room', code]); return code; },
    connect() { pairs.push(['connect']); }, requestPairing: async () => { pairs.push(['request']); return true; },
    subscribeState(fn) { this.notify = fn; return () => {}; }, getState() { return { connectionState: this.connectionState, session: this.session, roomCode: this.roomCode }; },
  };
  const cast = { castEngine, getDeviceId: () => 'PH-fixture', setStoredSession() {}, getStoredRoomCode: () => '', setPairingRoom: code => code };
  api.loadCastApi = async () => cast;
  const module = { exports: {} };
  const fetch = async (url, init = {}) => {
    fetches.push(String(url));
    if (options.fetch) return options.fetch(String(url), init);
    return new Response(JSON.stringify(String(url).includes('channels.json') ? { channels: [live] } : { items: [] }));
  };
  window.AndroidDownloader = { startDownload() {} };
  const localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) };
  vm.runInNewContext(compiled, { module, exports: module.exports,
    require(name) {
      if (name === 'react') return React;
      if (name === '@capacitor/core') return { Capacitor: { convertFileSrc: url => `https://localhost/_capacitor_file_/${url.replace(/^file:\/\//, '')}` } };
      if (name.includes('/components/')) { const comp = name.split('/').pop().replace(/.(jsx|js)$/, ''); return new Proxy({ default: comp }, { get: (target, key) => target[key] ?? comp }); }
      if (name.includes('phonePlaybackSession')) return { ...sessionHelpers, loadPhoneCastApi: async () => cast };
      if (name.includes('phoneAppData')) return dataHelpers;
      if (name.includes('streamingEngines')) return streams;
      if (name.includes('castSync')) return cast;
      return api;
    },
    window, document, navigator: { app: { exitApp() {} } }, localStorage, fetch, Response,
    AbortController, CustomEvent, Event, Promise, console: { error() {}, warn() {} },
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id),
    setInterval() { return ++timerId; }, clearInterval() {},
  }, { importModuleDynamically: async specifier => {
    if (specifier.includes('castSync')) return cast;
    throw new Error(`Unexpected dynamic import: ${specifier}`);
  } });
  const render = () => {
    s = r = e = c = 0;
    tree = module.exports.default();
    for (const effect of effects) if (effect.pending) {
      effect.previous?.(); effect.pending = false; effect.cleanup = effect.fn();
    }
    return tree;
  };
  const settle = async () => { for (let i = 0; i < 20; i++) { await new Promise(resolve => setImmediate(resolve)); render(); } };
  const component = type => findAll(tree, node => node.type === type)[0];
  const button = label => findAll(tree, node => node.type === 'button' && (node.props['aria-label'] === label || node.children.flat(Infinity).includes(label)))[0];
  render();
  return { render, settle, component, button, api, castEngine, favorites, fetches, saves, downloads, pairs, timers, window, document,
    get tree() { return tree; }, unmount() { for (const effect of effects) effect.cleanup?.(); } };
}

test('primary catalog paints without fetching or waiting on optional proxy endpoints', async () => {
  const f = fixture({ fetch: () => new Promise(() => {}) });
  await f.settle();
  assert.ok(f.component('MobileHeroBanner'), 'working primary content must paint even if optional endpoints hang');
  assert.equal(f.fetches.filter(url => url.includes('/tmdb/')).length, 0);
  f.unmount();
});

test('Live tab consumes feeds once and passes live context, complete fallbacks and scoped headers to player', async () => {
  const f = fixture(); await f.settle();
  f.component('MobileBottomNav').props.onTabChange('epg'); await f.settle();
  const guide = f.component('EPGGuideView');
  assert.equal(guide.props.channels.length, 1);
  await guide.props.onSelectChannel(guide.props.channels[0]); await f.settle();
  const player = f.component('MobilePlayer');
  assert.equal(player.props.isLive, true);
  assert.equal(player.props.allServers.length, 2);
  assert.equal(player.props.server.headers.Authorization, 'fixture-header');
  assert.deepEqual(player.props.allServers[1].headers, {});
  assert.equal(player.props.resumePosition, 0);
  f.unmount();
});

test('Escape delegates to cancelable player Back before closing and saving', async () => {
  const f = fixture(); await f.settle();
  await f.component('MobileHeroBanner').props.onPlay(movie); await f.settle();
  f.component('MobilePlayer').props.playerRef.current = { currentTime: 120, duration: 500 };
  const sheet = event => event.preventDefault();
  f.document.addEventListener('ajo:player-back', sheet);
  const escape = () => { const event = new Event('keydown', { cancelable: true }); Object.defineProperty(event, 'key', { value: 'Escape' }); f.window.dispatchEvent(event); f.render(); };
  escape(); assert.ok(f.component('MobilePlayer')); assert.equal(f.saves.length, 0);
  f.document.removeEventListener('ajo:player-back', sheet);
  escape(); assert.equal(f.component('MobilePlayer'), undefined);
  assert.equal(f.saves.at(-1).time, 120);
  f.unmount();
});

test('settings header and tab destinations exit settings instead of leaving an overlay behind', async () => {
  const f = fixture(); await f.settle();
  f.component('MobileHeader').props.onTabChange('settings'); f.render();
  assert.equal(f.component('MobileHeader').props.activeTab, 'settings');
  assert.ok(f.component('SettingsView'));
  f.component('MobileBottomNav').props.onTabChange('movies'); f.render();
  assert.equal(f.component('SettingsView'), undefined);
  assert.equal(f.component('MobileHeader').props.activeTab, 'movies');
  f.unmount();
});

test('details download is wired to a real handler and downloads supplies playback and Back callbacks', async () => {
  const f = fixture(); await f.settle();
  f.component('MobileHeroBanner').props.onSelectInfo(movie); f.render();
  const details = f.component('MediaDetailsModal');
  assert.equal(typeof details.props.onDownload, 'function');
  await details.props.onDownload(movie, movie.players[0]);
  assert.equal(f.downloads.length, 1);
  await assert.rejects(() => details.props.onDownload(movie, { url: 'https://example.test/movie.m3u8', source: 'hls' }), /download|file|HLS/i);
  f.component('MobileBottomNav').props.onTabChange('downloads'); f.render();
  const downloads = f.component('DownloadsView');
  assert.equal(typeof downloads.props.onBack, 'function');
  assert.equal(typeof downloads.props.onPlayMedia, 'function');
  f.unmount();
});

test('watchlist subscription updates the home rail without relaunching App', async () => {
  const f = fixture(); await f.settle();
  f.favorites.push(movie); f.api.notifyFavorites?.(); f.render();
  const rail = findAll(f.tree, node => node.type === 'MobileMediaRail' && node.props.title === 'My Watchlist')[0];
  assert.equal(rail?.props.items[0].id, movie.id);
  f.unmount();
});

test('slower older playback preparation cannot replace a newer selected title', async () => {
  let release;
  const slow = { id: 'slow', title: 'Slow', type: 'movie', players: [] };
  const fast = { ...movie, id: 'fast' };
  const f = fixture({ enrich: item => item.id === 'slow' ? new Promise(resolve => { release = () => resolve(item); }) : Promise.resolve(item) });
  await f.settle();
  const launch = f.component('MobileHeroBanner').props.onPlay;
  const first = launch(slow);
  await new Promise(resolve => setImmediate(resolve)); f.render();
  assert.equal(typeof release, 'function', 'old launch really entered asynchronous enrichment');
  assert.ok(findAll(f.tree, node => node.props?.role === 'dialog').length, 'preparation is visible and cancellable');
  await launch(fast); await f.settle();
  release?.(); await first; await f.settle();
  assert.equal(f.component('MobilePlayer').props.item.id, 'fast');
  f.unmount();
});

test('episode change saves old progress, uses the next episode sources and updates session identity', async () => {
  const episodes = [
    { id: 'ep1', season_number: 2, episode_number: 1, players: [{ url: 'https://example.test/ep1.m3u8', source: 'hls' }] },
    { id: 'ep2', season_number: 2, episode_number: 2, players: [{ url: 'https://example.test/ep2.m3u8', source: 'hls' }] },
  ];
  const series = { id: 'series', title: 'Fixture show', type: 'series', series_id: 'series' };
  const f = fixture(); await f.settle();
  f.component('MobileHeroBanner').props.onSelectInfo(series); f.render();
  await f.component('MediaDetailsModal').props.onStartPlayback({ ...series, ...episodes[0] }, null, episodes, 0); await f.settle();
  const previous = f.component('MobilePlayer'); previous.props.playerRef.current = { currentTime: 95, duration: 500 };
  await previous.props.onEpisodeChange(1); await f.settle();
  const next = f.component('MobilePlayer');
  assert.equal(next.props.server.url, 'https://example.test/ep2.m3u8');
  assert.equal(next.props.item.episode_number, 2);
  assert.equal(next.props.item.series_id, 'series');
  assert.equal(next.props.resumePosition, 0);
  assert.equal(f.saves.at(-1).item.episode_number, 1);
  assert.equal(f.saves.at(-1).time, 95);
  f.unmount();
});

test('preparation Cancel dismisses the real App dialog and late work cannot open a player', async () => {
  let release;
  const f = fixture({ enrich: item => new Promise(resolve => { release = () => resolve(item); }) });
  await f.settle();
  const pending = f.component('MobileHeroBanner').props.onPlay({ id: 'waiting', title: 'Waiting', type: 'movie' });
  await f.settle();
  assert.equal(typeof release, 'function');
  assert.ok(f.button('Cancel'));
  f.button('Cancel').props.onClick(); f.render();
  release(); await pending; await f.settle();
  assert.equal(f.component('MobilePlayer'), undefined);
  assert.equal(findAll(f.tree, node => node.props?.role === 'dialog').length, 0);
  f.unmount();
});

test('scanner calls pairing and only a subsequent session event confirms the TV', async () => {
  const f = fixture(); await f.settle();
  f.component('MobileBottomNav').props.onTabChange('remote'); f.render();
  f.button('Scan QR Code to Pair').props.onClick(); f.render();
  await f.component('QRScannerSheet').props.onCode('AJO-ABCD'); await f.settle();
  assert.deepEqual(f.pairs.map(entry => entry[0]), ['room', 'connect', 'request']);
  assert.equal(f.castEngine.role, 'phone');
  assert.equal(f.component('QRScannerSheet'), undefined);
  assert.ok(JSON.stringify(f.tree).includes('Pairing requested.'));
  assert.ok(!JSON.stringify(f.tree).includes('TV connection confirmed.'));
  f.castEngine.notify({ session: { peerId: 'TV-fixture' }, connectionState: 'PAIRED' }); f.render();
  assert.ok(JSON.stringify(f.tree).includes('TV connection confirmed.'));
  f.unmount();
});

test('Restart flows through App options and overrides the saved resume position', async () => {
  const f = fixture({ progress: () => ({ currentTime: 230, serverUrl: movie.players[0].url }) });
  await f.settle();
  f.component('MobileHeroBanner').props.onSelectInfo(movie); f.render();
  await f.component('MediaDetailsModal').props.onStartPlayback(movie, null, [], 0, { restart: true }); await f.settle();
  assert.equal(f.component('MobilePlayer').props.resumePosition, 0);
  f.unmount();
});

