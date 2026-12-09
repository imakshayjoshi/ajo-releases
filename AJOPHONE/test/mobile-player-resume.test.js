import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyPendingResume } from '../src/utils/playbackResume.js';

test('resume applies once across metadata replays and subsequent playback', () => {
  const pending = { current: 6628 };
  let writes = 0, position = 0;
  const video = { duration: 8514, readyState: 1,
    get currentTime() { return position; },
    set currentTime(value) { writes++; position = value; },
  };
  assert.equal(applyPendingResume(video, pending), true);
  assert.equal(position, 6628);
  position = 6645;
  for (let i = 0; i < 100; i++) assert.equal(applyPendingResume(video, pending), false);
  assert.equal(position, 6645);
  assert.equal(writes, 1);
});
test('pending resume survives missing metadata and failed seeks', () => {
  const pending = { current: 20 };
  const video = { duration: NaN, readyState: 0, currentTime: 0 };
  assert.equal(applyPendingResume(video, pending), false);
  assert.equal(pending.current, 20);
  video.duration = 90; video.readyState = 1;
  Object.defineProperty(video, 'currentTime', { set() { throw Error('not seekable'); } });
  assert.equal(applyPendingResume(video, pending), false);
  assert.equal(pending.current, 20);
});
test('start from beginning does not inject an old resume seek', () => {
  const video = { duration: 8514, readyState: 1, currentTime: 0 };
  assert.equal(applyPendingResume(video, { current: 0 }), false);
  assert.equal(video.currentTime, 0);
});

const player = readFileSync(new URL('../src/components/MobilePlayer.jsx', import.meta.url), 'utf8');
test('movie resume is never re-armed by a normal React render', () => {
  assert.doesNotMatch(player, /resumePositionRef\.current\s*=\s*resumePosition\s*;/);
});
test('receiving another video fragment cannot seek back to saved progress', () => {
  const fragmentHandler = player.match(/hls\.on\(Hls\.Events\.FRAG_LOADED,[\s\S]*?\n      \}\);/)?.[0] || '';
  assert.doesNotMatch(fragmentHandler, /currentTime\s*=|applyResume|applyPlaybackResume/);
});
test('metadata applies pending resume once, not the immutable prop repeatedly', () => {
  const metadataHandler = player.match(/const handleLoadedMetadata = \(\) => \{[\s\S]*?\n    \};/)?.[0] || '';
  assert.doesNotMatch(metadataHandler, /currentTime\s*=\s*resumePosition\s*;/);
});
