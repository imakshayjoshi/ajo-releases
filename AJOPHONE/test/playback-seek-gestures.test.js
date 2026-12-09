import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaybackGestureController } from '../src/utils/playbackGestures.js';

function fixture({ time = 300, duration = 1000, readyState = 4, seekEnabled = true } = {}) {
  let currentTime = time;
  const writes = [], hud = [], committed = [], brightness = [];
  const video = { duration, readyState, paused: true, volume: .5, muted: false,
    get currentTime() { return currentTime; },
    set currentTime(v) { writes.push(v); currentTime = v; },
  };
  const surface = { setPointerCapture() {}, releasePointerCapture() {} };
  const context = { enabled: true, locked: false, seekEnabled, mediaKey: 'movie-a', video,
    container: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }) },
    onSeek: v => committed.push(v) };
  const controller = createPlaybackGestureController({ getContext: () => context,
    onHud: v => hud.push(v), onWebBrightness: v => brightness.push(v) });
  const event = (x, y = 120, extra = {}) => ({ pointerId: 1, isPrimary: true, button: 0,
    clientX: x, clientY: y, target: { closest: () => null }, currentTarget: surface,
    preventDefault() {}, stopPropagation() {}, ...extra });
  const down = (x = 100, y = 120, extra) => controller.handlers.onPointerDown(event(x, y, extra));
  const move = (x = 250, y = 120) => controller.handlers.onPointerMove(event(x, y));
  const up = (x = 250, y = 120) => controller.handlers.onPointerUp(event(x, y));
  return { ...controller, context, video, writes, hud, committed, brightness, event, down, move, up };
}

test('right swipe previews without seeking, then commits final finger position exactly once', () => {
  const f = fixture(); f.down(); f.move();
  assert.deepEqual(f.writes, []);
  assert.equal(f.hud.at(-1)?.kind, 'seek');
  assert.equal(f.hud.at(-1)?.targetTime, 345);
  f.up(300);
  assert.deepEqual(f.writes, [360]);
  assert.deepEqual(f.committed, [360]);
  assert.equal(f.video.paused, true);
  f.up(300); assert.equal(f.writes.length, 1);
});

test('left swipe rewinds and clamps at zero; right swipe clamps below duration', () => {
  const f = fixture({ time: 15, duration: 100 });
  f.down(300); f.move(100); f.up(100);
  assert.deepEqual(f.writes, [0]);
  f.video.currentTime = 95; f.writes.length = 0;
  f.down(100); f.move(300); f.up(300);
  assert.ok(f.writes[0] < 100 && f.writes[0] >= 99);
  assert.equal(f.writes.length, 1);
});

test('seek axis stays horizontal despite vertical drift and never changes other levels', () => {
  const f = fixture(); f.down(); f.move(250); f.move(300, 240); f.up(300, 240);
  assert.deepEqual(f.writes, [360]);
  assert.equal(f.video.volume, .5); assert.deepEqual(f.brightness, []);
});

test('vertical axis remains volume or brightness and does not seek', () => {
  const f = fixture(); f.down(300, 200); f.move(300, 150); f.move(100, 130); f.up(100, 130);
  assert.deepEqual(f.writes, []); assert.ok(f.video.volume > .5);
});

test('cancelled, locked, disabled or replaced-media swipes never commit', () => {
  for (const cancel of [f => f.handlers.onPointerCancel(f.event(250)),
    f => { f.context.locked = true; }, f => { f.context.enabled = false; },
    f => { f.context.video = { ...f.video }; }, f => { f.context.mediaKey = 'movie-b'; },
    f => f.cancel()]) {
    const f = fixture(); f.down(); f.move(); cancel(f); f.up();
    assert.deepEqual(f.writes, []); assert.deepEqual(f.committed, []);
  }
});

test('live streams, missing metadata and invalid durations ignore horizontal seeking', () => {
  for (const options of [{ seekEnabled: false }, { duration: Infinity }, { duration: NaN },
    { duration: 0 }, { readyState: 0 }]) {
    const f = fixture(options); f.down(); f.move(); f.up();
    assert.deepEqual(f.writes, []); assert.deepEqual(f.committed, []);
  }
});

test('controls and below-threshold taps never seek or preview', () => {
  const f = fixture(); f.down(100, 120, { target: { closest: () => ({}) } }); f.move(); f.up();
  assert.deepEqual(f.writes, []); assert.deepEqual(f.hud, []);
  f.down(); f.move(105); f.up(105);
  assert.deepEqual(f.writes, []); assert.deepEqual(f.hud, []);
});

test('short movies and duration changes remain within the latest media duration', () => {
  const f = fixture({ duration: 20, time: 5 }); f.down(); f.move(300);
  assert.ok(f.hud.at(-1)?.targetTime < 20);
  f.video.duration = 10; f.up(300);
  assert.ok(f.writes[0] < 10 && f.writes[0] >= 9);
});

test('preview survives holding still and ends its active state on release', () => {
  const f = fixture(); f.down(); f.move();
  assert.equal(f.hud.at(-1)?.active, true);
  f.up(); assert.equal(f.hud.at(-1)?.active, false);
});

test('seek failure does not publish a successful commit or affect playback', () => {
  const f = fixture(); Object.defineProperty(f.video, 'currentTime', {
    get: () => 300, set: () => { throw new Error('media unavailable'); } });
  f.down(); f.move(); assert.doesNotThrow(() => f.up());
  assert.deepEqual(f.committed, []); assert.equal(f.video.paused, true);
});
