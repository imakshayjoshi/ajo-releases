import test from 'node:test';
import assert from 'node:assert/strict';
import * as history from '../src/api/history.js';
import { getMoviboxStreams } from '../src/api/movibox.js';
import { bounded, buildEpisodeItem, createPreparationOwner, downloadPhoneFile, pairPhoneWithRoom, preparePhonePlayback } from '../src/utils/phonePlaybackSession.js';
import { loadPhoneCatalog, loadPhoneLive } from '../src/utils/phoneAppData.js';

function storage(values = {}) {
  const data = new Map(Object.entries(values));
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
}
const deps = { enrichWithImdb: async item => item, getWatchProgress: () => null, getAddonStreams: async () => [] };

test('watchlist migrates both real keys once without duplicates or resurrecting removals', () => {
  const old = globalThis.localStorage;
  globalThis.localStorage = storage({ ajo_favorites_v1: JSON.stringify([{ id: 'a', title: 'A' }]), ajo_watchlist: JSON.stringify([{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }]) });
  try {
    assert.deepEqual(history.getFavorites().map(item => item.id), ['a', 'b']);
    history.toggleFavorite({ id: 'b', title: 'B' });
    assert.deepEqual(history.getFavorites().map(item => item.id), ['a']);
    assert.ok(globalThis.localStorage.getItem('ajo_watchlist'), 'legacy bytes are retained, not deleted');
  } finally { globalThis.localStorage = old; }
});

test('watch progress is episode-scoped even when the source reuses a series ID/title', () => {
  const old = globalThis.localStorage;
  globalThis.localStorage = storage();
  try {
    const first = { id: 'show', title: 'Show', series_id: 'show', season_number: 1, episode_number: 1 };
    const second = { ...first, episode_number: 2 };
    history.saveProgress(first, 40, 200);
    assert.equal(history.getWatchProgress(second), null);
    history.saveProgress(second, 60, 200);
    assert.equal(history.getWatchProgress(first).currentTime, 40);
    assert.equal(history.getWatchProgress(second).currentTime, 60);
  } finally { globalThis.localStorage = old; }
});

test('Movibox uses a present native play-info bridge without a configured proxy and preserves real metadata', async () => {
  const old = globalThis.window;
  let calls = 0;
  globalThis.window = { MoviboxApi: { moviboxPlayInfo(id, season, episode) {
    calls++; assert.equal(id, '42'); assert.equal(season, 2); assert.equal(episode, 3);
    return JSON.stringify({ data: { streams: [
      { url: 'https://example.test/file.mp4', resolution: 720, subtitles: [{ url: 'https://example.test/en.vtt', lang: 'en' }], headers: { Authorization: 'fixture' } },
      { url: 'https://example.test/locked.mp4', resolution: 1080, vipLocked: true },
      { url: 'https://example.test/unknown.mp4' },
    ] } });
  } } };
  try {
    const result = await getMoviboxStreams({ moviboxId: '42' }, { season_number: 2, episode_number: 3 });
    assert.equal(calls, 1); assert.equal(result.length, 2);
    assert.equal(result[0].resolution, 720); assert.equal(result[0].subtitles.length, 1);
    assert.equal(result[0].headers.Authorization, 'fixture');
    assert.ok(!result[1].resolution, 'unknown resolution is not advertised as 1080p');
  } finally { globalThis.window = old; }
});

test('latest-wins owner cancels in-flight preparation and a cancelled result never commits', async () => {
  const commits = [], changes = [];
  let release;
  const owner = createPreparationOwner(value => changes.push(value));
  const first = owner.run({ id: 'old' }, () => new Promise(resolve => { release = resolve; }), value => commits.push(value));
  await Promise.resolve(); await Promise.resolve();
  await owner.run({ id: 'new' }, async () => ({ item: { id: 'new' } }), value => commits.push(value));
  release?.({ item: { id: 'old' } }); await first;
  assert.deepEqual(commits.map(value => value.item.id), ['new']);
  const pending = owner.run({ id: 'cancelled' }, () => new Promise(() => {}), value => commits.push(value));
  owner.cancel(); await pending;
  assert.equal(commits.length, 1); assert.equal(changes.at(-1), null);
});

test('deadline aborts the actual supplied signal, including hung response-body work', async () => {
  let signal;
  const result = await bounded(s => { signal = s; return new Promise(() => {}); }, { timeoutMs: 5, optional: true, fallback: [] });
  assert.deepEqual(result, []); assert.equal(signal.aborted, true);
});

test('primary catalog avoids fallback calls; aborted primary cannot write late results', async () => {
  let fallbacks = 0;
  const result = await loadPhoneCatalog({ loadCatalog: async () => ({ all: [{ id: 'one', type: 'movie' }] }), getTmdbTrending: () => { fallbacks++; } });
  assert.equal(result.movies.length, 1); assert.equal(fallbacks, 0);
  const controller = new AbortController();
  const pending = loadPhoneCatalog({ loadCatalog: () => new Promise(() => {}) }, { signal: controller.signal });
  controller.abort(); await assert.rejects(pending, { name: 'AbortError' });
});

test('Live feed parses each response once and merges alternate servers rather than dropping a duplicate channel', async () => {
  const reads = [];
  const channels = await loadPhoneLive({ fetchImpl: async url => {
    let count = 0;
    return { ok: true, async json() {
      reads.push(url); assert.equal(++count, 1);
      return url.includes('channels.json')
        ? { channels: [{ name: 'Sony SAB', url: 'https://example.test/main.m3u8', headers: { Authorization: 'main-only' }, alt_urls: ['https://mirror.test/a.m3u8'] }] }
        : { items: [{ title: 'Sony SAB', players: [{ url: 'https://other.test/b.m3u8', headers: { Authorization: 'other-only' }, source: 'hls' }] }] };
    } };
  } });
  assert.equal(reads.length, 2); assert.equal(channels.length, 1);
  assert.equal(channels[0].players.length, 3);
  assert.equal(channels[0].players[1].headers.Authorization, undefined);
  assert.equal(channels[0].players[2].headers.Authorization, 'other-only');
});

test('fresh episode strips inherited URLs, preserves series identity and uses fresh resolver parameters', async () => {
  const old = { id: 'ep1', series_id: 'show', series_title: 'Show', tmdb_id: 42, type: 'series', season_number: 1, episode_number: 1, players: [{ url: 'https://example.test/old.m3u8', source: 'hls' }] };
  const episodes = [{ id: 'ep2', season_number: 1, episode_number: 2 }];
  const fresh = buildEpisodeItem(old, episodes[0], 0);
  assert.equal(fresh.players, undefined); assert.equal(fresh.series_id, 'show');
  const session = await preparePhonePlayback({ item: old, episodes, episodeIndex: 0, transition: true }, { ...deps, resolveDirect: async (item, episode) => {
    assert.equal(item.episode_number, 2); assert.equal(episode.episode_number, 2);
    return [{ url: 'https://example.test/new.m3u8', source: 'hls', subtitles: [{ url: 'https://example.test/en.vtt' }], headers: { Authorization: 'new' } }];
  } });
  assert.equal(session.server.url, 'https://example.test/new.m3u8');
  assert.equal(session.server.subtitles.length, 1); assert.equal(session.item.episode_number, 2);
});

test('known direct source does not wait for optional resolvers and keeps one-shot resume input unchanged', async () => {
  let optionalCalls = 0;
  const item = { id: 'movie', type: 'movie', players: [{ url: 'https://example.test/movie.m3u8', source: 'hls' }] };
  const session = await preparePhonePlayback({ item }, { ...deps, enrichWithImdb: () => { optionalCalls++; return new Promise(() => {}); }, getWatchProgress: () => ({ currentTime: 123, serverUrl: item.players[0].url }) });
  assert.equal(optionalCalls, 0); assert.equal(session.resumePosition, 123);
});

test('downloading refuses HLS, DRM, required headers and embed URLs before any native side effect', async () => {
  let calls = 0;
  const options = { bridge: { startDownload() {} }, startOfflineDownload: async () => { calls++; return { success: true }; } };
  for (const server of [
    { url: 'https://example.test/a.m3u8', source: 'hls' },
    { url: 'https://example.test/a.mp4', source: 'mp4', drm: { keys: [] } },
    { url: 'https://example.test/a.mp4', source: 'mp4', headers: { Authorization: 'required' } },
    { url: 'https://example.test/embed/a', source: 'embed' },
  ]) await assert.rejects(() => downloadPhoneFile({ id: 'movie' }, server, options), /download|file|HLS/i);
  assert.equal(calls, 0);
});

test('scanner pairing requests the phone role but does not claim a confirmed TV connection', async () => {
  const actions = [];
  const engine = { role: 'tv', deviceId: 'TV-old', updateRoom: room => actions.push(room), connect() {}, requestPairing: async () => true };
  const result = await pairPhoneWithRoom('AJO-ABCD', { castEngine: engine, getDeviceId: () => 'PH-new', setStoredSession() {} });
  assert.equal(result.role, 'phone'); assert.equal(result.session, null); assert.equal(result.deviceId, 'PH-new');
  assert.deepEqual(actions, ['AJO-ABCD']);
});
