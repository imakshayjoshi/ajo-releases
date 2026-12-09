import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fixture, text } from './helpers/mobilePlayerFixture.js';

async function hlsFixture(options = {}) {
  const f = fixture({ hls: true, position: 0, props: { resumePosition: 120, autoPlay: false }, ...options });
  await f.flush();
  f.instances[0].emit('MANIFEST_PARSED'); f.render();
  f.dispatch('loadedmetadata');
  return f;
}

test('real component honors HLS autoPlay=false and consumes resume once across track/quality/fit/speed changes', async () => {
  const f = await hlsFixture(), hls = f.instances[0];
  assert.equal(f.playCalls, 0, 'manifest must not bypass autoPlay=false');
  assert.deepEqual(f.seeks, [120]);
  f.advance(163);
  f.click('Quality');
  assert.match(text(f.tree), /1080p/);
  f.click('1080p');
  assert.equal(hls.manualLevel, 1);
  f.click('Quality'); f.click('Auto');
  assert.equal(hls.manualLevel, -1);
  f.click('Audio'); f.click('Hindi');
  assert.equal(hls.audioTrack, 1);
  f.click('Subtitles'); f.click('English CC');
  assert.equal(hls.subtitleTrack, 0);
  assert.equal(hls.subtitleDisplay, true);
  f.click('Subtitles'); f.click('Off');
  assert.equal(hls.subtitleDisplay, false);
  f.click('Fit'); f.click('Zoom');
  assert.equal(f.find(n => n.type === 'video').props.style.objectFit, 'cover');
  f.click('Speed'); f.click('1.5x');
  assert.equal(f.video.playbackRate, 1.5);
  f.props.onEpisodeChange = () => {}; f.props.onProgressSave = () => {}; f.render();
  for (let i = 0; i < 4; i++) { hls.emit('FRAG_LOADED'); f.dispatch('loadedmetadata'); }
  assert.equal(f.instances.length, 1, 'UI changes must not recreate HLS');
  assert.equal(hls.destroyCalls, 0);
  assert.deepEqual(f.seeks, [120], 'no second resume seek, including metadata replay');
  assert.equal(f.video.currentTime, 163);
  assert.equal(f.playCalls, 0);
  assert.equal(f.video.paused, true);
});

test('HLS manifest autoplay is a single attempt and buffering reflects media state, not downloaded fragments', async () => {
  const f = await hlsFixture({ props: { autoPlay: true, resumePosition: 0 } });
  await f.flush();
  assert.equal(f.playCalls, 1);
  const hls = f.instances[0]; hls.emit('MANIFEST_PARSED'); await f.flush();
  assert.equal(f.playCalls, 1, 'manifest replay may not restart paused playback');
  f.dispatch('playing'); f.advance(12); f.dispatch('waiting');
  assert.ok(f.find(n => n.props?.['data-player-buffering']));
  hls.emit('FRAG_LOADED'); f.render();
  assert.ok(f.find(n => n.props?.['data-player-buffering']), 'a downloaded segment is not proof playback resumed');
  f.dispatch('playing');
  assert.equal(f.find(n => n.props?.['data-player-buffering']), null);
});

test('one sheet owns touches; native back closes it before close/save, including error after video removal', () => {
  const f = fixture(); f.dispatch('loadedmetadata'); f.dispatch('timeupdate');
  f.click('Quality');
  assert.equal(fixture.lastGestureOptions.enabled, false);
  assert.equal(f.back().defaultPrevented, true);
  assert.equal(f.closeCalls.length, 0);
  assert.equal(f.find(n => n.props?.role === 'dialog'), null);
  f.dispatch('error');
  assert.equal(f.playerRef.current.currentTime, 1234);
  assert.equal(f.playerRef.current.duration, 4567);
  assert.equal(f.back().defaultPrevented, true);
  assert.deepEqual(f.closeCalls[0].slice(0, 2), [1234, 4567]);
  assert.equal(f.restores, 1);
});

test('save-progress preference gates timers and every close path; autoplay-next preference gates ended', () => {
  const f = fixture({ props: { episodes: [{ title: 'One' }, { title: 'Two' }] } });
  f.click('Settings');
  const save = f.find(n => n.type === 'input' && n.props['aria-label'] === 'Save progress');
  save.props.onChange({ target: { checked: false } }); f.render();
  assert.equal(f.timers.size, 0);
  const next = f.find(n => n.type === 'input' && n.props['aria-label'] === 'Auto-play next episode');
  next.props.onChange({ target: { checked: false } }); f.render();
  f.back(); f.dispatch('ended');
  assert.equal(f.episodeCalls.length, 0);
  assert.equal(f.playerRef.current.currentTime, null, 'disabled save-progress must not expose progress to native close');
  f.back();
  assert.equal(f.closeCalls[0][0], null);
  assert.equal(f.saves.length, 0);
  assert.deepEqual(JSON.parse(f.localData.get('ajo_phone_player_preferences')), { autoPlayNext: false, saveProgress: false });
});

test('enabled autoplay-next saves completion then calls next once; changing callback identities never calls play', () => {
  const f = fixture({ props: { episodes: [{ title: 'One' }, { title: 'Two' }] } });
  f.dispatch('loadedmetadata'); f.dispatch('ended');
  assert.deepEqual(f.episodeCalls[0], [1]);
  assert.equal(f.saves.length, 1);
  f.props.onEpisodeChange = () => {}; f.render();
  assert.equal(f.playCalls, 0);
});

test('embed view has capability notice, real server/close actions, no sandbox or AJO transport claims', () => {
  const f = fixture({ servers: [{ url: 'https://remote.test/embed/movie/1', name: 'Remote' },
    { url: 'https://example.test/b.mp4', name: 'Direct' }] });
  const iframe = f.find(n => n.type === 'iframe');
  assert.ok(iframe);
  assert.equal(iframe.props.sandbox, undefined);
  assert.match(text(f.tree), /external player|remote player/i);
  for (const label of ['Play', 'Pause', 'Quality', 'Speed', 'Fit', 'Mute']) assert.equal(f.button(label), null, label);
  f.click('Servers'); f.click('Direct');
  assert.ok(f.find(n => n.type === 'video'));
});

test('PiP uses actual document/event state, never a fulfilled request as optimistic success', async () => {
  const f = fixture({ pipSupported: true });
  f.dispatch('loadedmetadata');
  f.click('Picture in Picture'); await f.flush();
  assert.equal(f.button('Picture in Picture').props['aria-pressed'], false);
  f.document.pictureInPictureElement = f.video;
  f.dispatch('enterpictureinpicture');
  assert.equal(f.button('Picture in Picture').props['aria-pressed'], true);
  f.document.pictureInPictureElement = null;
  f.dispatch('leavepictureinpicture');
  assert.equal(f.button('Picture in Picture').props['aria-pressed'], false);
});

test('HLS fatal recovery is bounded; final error retains progress and releases engine/timer ownership', async () => {
  const f = await hlsFixture({ servers: [{ url: 'https://example.test/a.m3u8', name: 'Only' }] });
  const hls = f.instances[0]; f.advance(242);
  for (let i = 0; i < 4; i++) { hls.emit('ERROR', { fatal: true, type: 'networkError' }); f.render(); }
  assert.equal(hls.startCalls, 3);
  assert.ok(hls.destroyCalls >= 1);
  assert.equal(f.timers.size, 0);
  assert.equal(f.playerRef.current.currentTime, 242);
  assert.match(text(f.tree), /Stream keeps failing/);
});

test('engine track-group updates replace stale choices without rebuilding, native empty states are truthful', async () => {
  const f = await hlsFixture(), hls = f.instances[0];
  hls.audioTracks = [{ name: 'Tamil', lang: 'ta' }]; hls.emit('AUDIO_TRACKS_UPDATED'); f.render();
  f.click('Audio');
  assert.match(text(f.tree), /Tamil/); assert.doesNotMatch(text(f.tree), /Hindi/);
  f.back();
  assert.equal(f.instances.length, 1);
  const native = fixture(); native.click('Audio');
  assert.match(text(native.tree), /does not expose|not available/i);
  native.back(); native.click('Quality');
  assert.match(text(native.tree), /does not expose|not available/i);
  assert.doesNotMatch(text(native.tree), /1080p/);
});

test('negative control: restoring unconditional HLS manifest autoplay makes the real component regression fail', async () => {
  const source = fs.readFileSync(new URL('../src/components/MobilePlayer.jsx', import.meta.url), 'utf8');
  const marker = 'if (!autoPlayRef.current || autoplayAttempted) return;';
  assert.ok(source.includes(marker), 'mutation must bind to the actual manifest guard');
  const f = fixture({ hls: true, position: 0, source: source.replace(marker, 'if (autoplayAttempted) return;') });
  await f.flush(); f.instances[0].emit('MANIFEST_PARSED'); await f.flush();
  assert.ok(f.playCalls > 0, 'the same fixture detects the intentionally broken guard');
});
