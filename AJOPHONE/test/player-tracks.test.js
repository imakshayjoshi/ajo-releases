import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readHlsTracks, observeHlsTracks, selectHlsQuality, selectHlsAudio, selectHlsSubtitle,
  readNativeTracks, selectNativeAudio, selectNativeSubtitle, normalizeExternalSubtitles,
  subtitleTextToVtt, loadExternalSubtitle, readPlayerPreferences, writePlayerPreferences,
} from '../src/utils/playerTracks.js';

function engine() {
  const listeners = new Map();
  return { levels: [{ height: 480, bitrate: 800000 }, { height: 1080, bitrate: 3000000 }],
    audioTracks: [{ id: 4, name: 'Original', lang: 'en' }, { id: 19, name: 'Hindi', lang: 'hi' }],
    subtitleTracks: [{ id: 8, name: 'English CC', lang: 'en' }],
    currentLevel: 0, manualLevel: -1, autoLevelEnabled: true, audioTrack: 0, subtitleTrack: -1, subtitleDisplay: false,
    on(event, fn) { listeners.set(event, fn); }, off(event, fn) { if (listeners.get(event) === fn) listeners.delete(event); },
    emit(event) { listeners.get(event)?.(); }, listeners,
    set loadLevel(value) { this.manualLevel = value; this.autoLevelEnabled = value === -1; },
  };
}

test('HLS choices use detected resolution and track-list indices, never playlist IDs or server labels', () => {
  const hls = engine();
  const tracks = readHlsTracks(hls);
  assert.deepEqual(tracks.qualities.map(q => [q.index, q.label]), [[1, '1080p'], [0, '480p']]);
  assert.equal(selectHlsQuality(hls, 1), true);
  assert.equal(hls.manualLevel, 1);
  assert.equal(selectHlsQuality(hls, -1), true);
  assert.equal(hls.manualLevel, -1);
  assert.equal(selectHlsQuality(hls, 12), false);
  assert.equal(selectHlsAudio(hls, 1), true);
  assert.equal(hls.audioTrack, 1, 'audioTrack setter needs list index, not playlist id 19');
  assert.equal(selectHlsSubtitle(hls, 0), true);
  assert.equal(hls.subtitleTrack, 0);
  assert.equal(hls.subtitleDisplay, true);
  assert.equal(selectHlsSubtitle(hls, -1), true);
  assert.equal(hls.subtitleDisplay, false);
  assert.equal(hls.subtitleTrack, -1);
  assert.equal(selectHlsAudio(hls, 9), false);
});

test('HLS updates reflect changed groups/current level and dispose every subscription', () => {
  const hls = engine(), updates = [];
  const events = Object.fromEntries(['MANIFEST_PARSED', 'LEVELS_UPDATED', 'LEVEL_SWITCHED', 'AUDIO_TRACKS_UPDATED',
    'AUDIO_TRACK_SWITCHED', 'SUBTITLE_TRACKS_UPDATED', 'SUBTITLE_TRACK_SWITCH'].map(k => [k, k]));
  const stop = observeHlsTracks(hls, events, value => updates.push(value));
  hls.currentLevel = 1;
  hls.audioTracks = [{ name: 'Tamil', lang: 'ta' }];
  hls.emit(events.AUDIO_TRACKS_UPDATED);
  assert.equal(updates.at(-1).audio[0].label, 'Tamil');
  assert.equal(updates.at(-1).currentQuality, 1);
  assert.equal(hls.listeners.size, Object.keys(events).length);
  stop();
  assert.equal(hls.listeners.size, 0);
});

test('native audio/captions selection acts on actual tracks and Off hides all captions', () => {
  const video = { audioTracks: [{ label: 'English', enabled: true }, { language: 'hi', enabled: false }],
    textTracks: [{ kind: 'metadata' }, { kind: 'captions', label: 'English CC', mode: 'showing' },
      { kind: 'subtitles', language: 'hi', mode: 'disabled' }] };
  const native = readNativeTracks(video);
  assert.equal(native.subtitles.length, 2);
  assert.equal(native.subtitles[0].index, 1, 'retain actual TextTrackList index');
  assert.equal(selectNativeAudio(video, 1), true);
  assert.deepEqual(video.audioTracks.map(t => t.enabled), [false, true]);
  assert.equal(selectNativeSubtitle(video, 2), true);
  assert.equal(video.textTracks[2].mode, 'showing');
  selectNativeSubtitle(video, -1);
  assert.equal(video.textTracks[1].mode, 'disabled');
  assert.equal(video.textTracks[2].mode, 'disabled');
  assert.equal(selectNativeSubtitle(video, 0), false, 'metadata is not a subtitle choice');
});

test('external subtitle metadata excludes unsafe/unsupported sources, dedupes and never invents language', () => {
  const { tracks, unavailable } = normalizeExternalSubtitles([
    { file: '/captions/en.vtt', label: 'English' }, { url: '/captions/en.vtt', label: 'Duplicate' },
    { url: 'javascript:alert(1)' }, { url: 'https://sub.test/file.ass' },
    { url: 'https://sub.test/download?id=1', lang: 'hi' },
  ], 'https://media.test/movie/master.m3u8');
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].url, 'https://media.test/captions/en.vtt');
  assert.equal(tracks[1].language, 'hi');
  assert.equal(unavailable, 2);
});

test('VTT/SRT are validated; comma conversion changes only SRT timestamps, not dialogue', () => {
  assert.match(subtitleTextToVtt('\uFEFFWEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello'), /^WEBVTT/);
  const vtt = subtitleTextToVtt('1\n00:00:01,000 --> 00:00:03,000\nHello, world\n');
  assert.match(vtt, /00:00:01\.000 --> 00:00:03\.000/);
  assert.match(vtt, /Hello, world/);
  for (const bad of ['<html>Not captions</html>', '{"error":"forbidden"}', 'WEBVTT\n\n', '1\nnot a cue']) {
    assert.throws(() => subtitleTextToVtt(bad), /subtitle|caption/i);
  }
});

test('external subtitle loading rejects CORS/HTTP/oversize/HTML errors and remains abortable', async () => {
  const controller = new AbortController();
  const request = async (url, options) => {
    assert.equal(options.signal, controller.signal);
    assert.equal(options.headers, undefined, 'no cross-origin preflight headers');
    return { ok: true, headers: { get: () => null }, text: async () => '1\n00:00:01,000 --> 00:00:02,000\nHello' };
  };
  assert.match(await loadExternalSubtitle('https://sub.test/en.srt', { fetcher: request, signal: controller.signal }), /^WEBVTT/);
  await assert.rejects(loadExternalSubtitle('https://sub.test/en.vtt', { fetcher: async () => ({ ok: false, status: 403 }) }), /403/);
  await assert.rejects(loadExternalSubtitle('https://sub.test/en.vtt', { fetcher: async () => ({ ok: true,
    headers: { get: () => '3000000' }, text: async () => { throw Error('must reject before reading'); } }) }), /large/i);
  await assert.rejects(loadExternalSubtitle('https://sub.test/en.vtt', { fetcher: async () => ({ ok: true,
    headers: { get: () => null }, text: async () => '<html>blocked</html>' }) }), /subtitle|caption/i);
});

test('player preferences persist booleans only, with truthful defaults if storage is denied/corrupt', () => {
  const data = new Map(), storage = { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
  assert.deepEqual(readPlayerPreferences(storage), { autoPlayNext: true, saveProgress: true });
  writePlayerPreferences(storage, { autoPlayNext: false, saveProgress: false });
  assert.deepEqual(readPlayerPreferences(storage), { autoPlayNext: false, saveProgress: false });
  assert.deepEqual(readPlayerPreferences({ getItem() { throw Error('denied'); } }), { autoPlayNext: true, saveProgress: true });
});
