import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_PLAYBACK_BRIGHTNESS, PLAYBACK_GESTURE_IGNORE_SELECTOR,
  clampPlaybackLevel, classifyPlaybackGesture, playbackLevelFromSwipe,
  createPlaybackGestureController, isPlaybackGestureControl,
} from '../src/utils/playbackGestures.js';

const bounds = { left: 200, top: 100, width: 400, height: 300 };
const bareTarget = { closest: () => null };
const controlTarget = { closest: () => ({}) };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9,
  `expected ${actual} to be close to ${expected}`);

function fixture({ bridge = null, volume = 0.4, muted = false } = {}) {
  const hud = [];
  const brightness = [];
  const capture = [];
  const volumeChanges = [];
  const surface = {
    setPointerCapture: id => capture.push(['set', id]),
    releasePointerCapture: id => capture.push(['release', id]),
  };
  const context = { enabled: true, locked: false, bridge,
    container: { getBoundingClientRect: () => bounds }, video: { volume, muted },
    onWebVolumeChange: value => volumeChanges.push(value) };
  const controller = createPlaybackGestureController({ getContext: () => context,
    onHud: value => hud.push(value), onWebBrightness: value => brightness.push(value) });
  const event = (x = 500, y = 250, overrides = {}) => ({
    pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y,
    target: bareTarget, currentTarget: surface, detail: 1,
    prevented: false, stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
    ...overrides,
  });
  const drag = (x, startY, endY) => {
    controller.handlers.onPointerDown(event(x, startY));
    controller.handlers.onPointerMove(event(x, endY));
    controller.handlers.onPointerUp(event(x, endY));
  };
  return { ...controller, context, hud, brightness, capture, volumeChanges, event, drag };
}

function nativeFixture() {
  const calls = [];
  const state = { volume: 0.2, brightness: 0.6 };
  const bridge = {
    getVolume() { calls.push(['getVolume']); return state.volume; },
    setVolume(value) { calls.push(['setVolume', value]); state.volume = value; },
    getBrightness() { calls.push(['getBrightness']); return state.brightness; },
    setBrightness(value) { calls.push(['setBrightness', value]); state.brightness = value; },
    restoreBrightness() { calls.push(['restoreBrightness']); },
  };
  return { ...fixture({ bridge, volume: 0.9 }), calls, state, bridge };
}

test('level clamp bounds invalid and non-finite inputs without escaping the range', () => {
  assert.equal(clampPlaybackLevel(-3), 0);
  assert.equal(clampPlaybackLevel(3), 1);
  assert.equal(clampPlaybackLevel(0.35), 0.35);
  assert.equal(clampPlaybackLevel(Infinity), 1);
  assert.equal(clampPlaybackLevel(-Infinity), 0);
  assert.equal(clampPlaybackLevel(NaN), 0);
  assert.equal(clampPlaybackLevel('0.5'), 0);
  assert.equal(clampPlaybackLevel(undefined, MIN_PLAYBACK_BRIGHTNESS), MIN_PLAYBACK_BRIGHTNESS);
});

test('pane classification uses the player rectangle even when it is offset from viewport', () => {
  assert.equal(classifyPlaybackGesture(300, 250, 300, 220, bounds), 'brightness');
  assert.equal(classifyPlaybackGesture(500, 250, 500, 280, bounds), 'volume');
  assert.equal(classifyPlaybackGesture(400, 250, 400, 220, bounds), 'volume');
});

test('threshold, diagonal ambiguity and horizontal axis are distinct from a vertical swipe', () => {
  assert.equal(classifyPlaybackGesture(500, 250, 500, 239, bounds), 'pending');
  assert.equal(classifyPlaybackGesture(500, 250, 500, 238, bounds), 'volume');
  assert.equal(classifyPlaybackGesture(500, 250, 520, 230, bounds), 'pending');
  assert.equal(classifyPlaybackGesture(500, 250, 530, 247, bounds), 'horizontal');
});

test('invalid or out-of-player origins never classify as playback controls', () => {
  for (const rect of [null, { ...bounds, width: 0 }, { ...bounds, height: 0 }]) {
    assert.equal(classifyPlaybackGesture(500, 250, 500, 200, rect), 'ignore');
  }
  assert.equal(classifyPlaybackGesture(199, 250, 199, 200, bounds), 'ignore');
  assert.equal(classifyPlaybackGesture(500, 99, 500, 200, bounds), 'ignore');
  assert.equal(classifyPlaybackGesture(500, 401, 500, 300, bounds), 'ignore');
  assert.equal(classifyPlaybackGesture(NaN, 250, 500, 200, bounds), 'ignore');
});

test('swipe levels are relative to current baseline, positive up and negative down', () => {
  near(playbackLevelFromSwipe(0.2, -60, 300), 0.4);
  near(playbackLevelFromSwipe(0.6, 60, 300), 0.4);
  assert.equal(playbackLevelFromSwipe(0.2, -1000, 300), 1);
  assert.equal(playbackLevelFromSwipe(0.2, 1000, 300), 0);
  assert.equal(playbackLevelFromSwipe(0.2, 1000, 300, MIN_PLAYBACK_BRIGHTNESS), MIN_PLAYBACK_BRIGHTNESS);
  assert.equal(playbackLevelFromSwipe(0.4, 100, 0), 0.4);
  assert.equal(playbackLevelFromSwipe(0.4, NaN, 300), 0.4);
});

test('control guard covers nested input/button/scrub/dialog and explicit opt-out ancestors', () => {
  for (const selector of ['input', 'button', '[role="slider"]', '.mobile-player-scrub',
    '[role="dialog"]', '[data-gesture-ignore]', '[data-player-controls]', 'iframe']) {
    assert.ok(PLAYBACK_GESTURE_IGNORE_SELECTOR.split(',').includes(selector));
  }
  assert.equal(isPlaybackGestureControl(bareTarget), false);
  assert.equal(isPlaybackGestureControl(controlTarget), true);
  assert.equal(isPlaybackGestureControl({ nodeType: 3, parentElement: controlTarget }), true);
  assert.equal(isPlaybackGestureControl(null), false);
});

test('ordinary taps do not read/write native state, capture, prevent default or stop clicks', () => {
  const f = nativeFixture();
  const down = f.event();
  const up = f.event();
  const click = f.event();
  f.handlers.onPointerDown(down);
  f.handlers.onPointerMove(f.event(503, 245));
  f.handlers.onPointerUp(up);
  f.handlers.onClickCapture(click);
  assert.deepEqual(f.calls, []);
  assert.equal(f.capture.some(([action]) => action === 'set'), false);
  assert.equal(down.prevented || up.prevented || click.prevented, false);
  assert.equal(click.stopped, false);
});

test('native media volume samples current device level per stroke, not video/default 100%', () => {
  const f = nativeFixture();
  assert.deepEqual(f.calls, []);
  f.drag(500, 250, 190);
  assert.equal(f.calls[0][0], 'getVolume');
  near(f.calls[1][1], 0.4);
  assert.equal(f.context.video.volume, 0.9);
  assert.deepEqual(f.volumeChanges, []);
  f.state.volume = 0.7; // A physical volume key changed the device between strokes.
  f.drag(500, 250, 280);
  near(f.calls.at(-1)[1], 0.6);
  assert.equal(f.hud.at(-1).label, 'Volume 60%');
  f.dispose();
  assert.equal(f.calls.filter(([name]) => name === 'setVolume').length, 2);
});

test('accepted vertical gesture locks both its pane and starting baseline', () => {
  const f = nativeFixture();
  f.handlers.onPointerDown(f.event(500, 250));
  f.handlers.onPointerMove(f.event(500, 220));
  f.handlers.onPointerMove(f.event(300, 190));
  near(f.state.volume, 0.4);
  assert.equal(f.calls.filter(([name]) => name === 'getVolume').length, 1);
  assert.equal(f.calls.some(([name]) => name === 'setBrightness'), false);
  assert.deepEqual(f.capture[0], ['set', 1]);
  f.handlers.onPointerUp(f.event(300, 190));
  assert.deepEqual(f.capture.at(-1), ['release', 1]);
});

test('a horizontal stroke cannot turn into a vertical adjustment later', () => {
  const f = nativeFixture();
  f.handlers.onPointerDown(f.event());
  f.handlers.onPointerMove(f.event(540, 250));
  f.handlers.onPointerMove(f.event(500, 100));
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.hud, []);
});

test('inputs/scrub/buttons, non-primary pointers, disabled and locked states never adjust', () => {
  for (const overrides of [{ target: controlTarget }, { isPrimary: false }, { button: 2 },
    { defaultPrevented: true }]) {
    const f = nativeFixture();
    f.handlers.onPointerDown(f.event(500, 250, overrides));
    f.handlers.onPointerMove(f.event(500, 100));
    assert.deepEqual(f.calls, []);
  }
  for (const flags of [{ locked: true }, { enabled: false }]) {
    const f = nativeFixture();
    Object.assign(f.context, flags);
    f.drag(500, 250, 100);
    assert.deepEqual(f.calls, []);
  }
});

test('locking mid-swipe and an additional pointer cancel without further adjustment', () => {
  const f = nativeFixture();
  f.handlers.onPointerDown(f.event());
  f.handlers.onPointerMove(f.event(500, 220));
  f.context.locked = true;
  f.handlers.onPointerMove(f.event(500, 100));
  assert.equal(f.calls.filter(([name]) => name === 'setVolume').length, 1);
  f.context.locked = false;
  f.handlers.onPointerDown(f.event());
  f.handlers.onPointerDown(f.event(450, 250, { pointerId: 2, isPrimary: false }));
  f.handlers.onPointerMove(f.event(500, 100));
  assert.equal(f.calls.filter(([name]) => name === 'setVolume').length, 1);
});

test('only the trailing swipe click is suppressed; keyboard activation and next button tap survive', () => {
  const f = fixture();
  f.drag(500, 250, 190);
  const keyboard = f.event(500, 190, { detail: 0 });
  f.handlers.onClickCapture(keyboard);
  assert.equal(keyboard.prevented, false);
  const trailing = f.event();
  f.handlers.onClickCapture(trailing);
  assert.equal(trailing.prevented && trailing.stopped, true);
  const later = f.event();
  f.handlers.onClickCapture(later);
  assert.equal(later.prevented, false);
  f.drag(500, 250, 190);
  f.handlers.onPointerDown(f.event(500, 250, { target: controlTarget }));
  const buttonClick = f.event(500, 250, { target: controlTarget });
  f.handlers.onClickCapture(buttonClick);
  assert.equal(buttonClick.prevented, false);
});

test('pointer cancel/lost capture stop updates and cleanup is safe when nothing changed', () => {
  for (const method of ['onPointerCancel', 'onLostPointerCapture']) {
    const f = nativeFixture();
    f.handlers.onPointerDown(f.event());
    f.handlers.onPointerMove(f.event(500, 220));
    f.handlers[method](f.event(500, 220, { target: f.event().currentTarget }));
    f.handlers.onPointerMove(f.event(500, 100));
    assert.equal(f.calls.filter(([name]) => name === 'setVolume').length, 1);
    f.dispose();
    assert.equal(f.calls.some(([name]) => name === 'restoreBrightness'), false);
  }
});

test('implicit video capture transfer must not cancel the accepted surface gesture', () => {
  const f = nativeFixture();
  f.handlers.onPointerDown(f.event());
  f.handlers.onPointerMove(f.event(500, 220));
  // Chromium implicitly captures touches on VIDEO, then transfers to the wrapper.
  // Its lostpointercapture bubbles, but the wrapper has not lost its own capture.
  f.handlers.onLostPointerCapture(f.event(500, 220));
  f.handlers.onPointerMove(f.event(500, 100));
  near(f.state.volume, 0.7);
  assert.equal(f.calls.filter(([name]) => name === 'setVolume').length, 2);
});

test('native brightness restores the bridge that actually changed it, even after context/ref replacement', () => {
  const f = nativeFixture();
  f.drag(300, 250, 310);
  near(f.state.brightness, 0.4);
  assert.deepEqual(f.brightness, []); // Native brightness never adds a second overlay dimmer.
  assert.equal(f.calls.some(([name]) => name === 'setVolume'), false);
  let wrongRestores = 0;
  f.context.bridge = { restoreBrightness: () => { wrongRestores += 1; } };
  f.context.container = null;
  f.dispose();
  f.dispose();
  assert.equal(f.calls.filter(([name]) => name === 'restoreBrightness').length, 1);
  assert.equal(wrongRestores, 0);
});

test('explicit close restoration is idempotent with unmount cleanup and allows a later session', () => {
  const f = nativeFixture();
  f.drag(300, 250, 220);
  f.restoreBrightness();
  f.dispose();
  assert.deepEqual(f.brightness, [1]);
  assert.equal(f.calls.filter(([name]) => name === 'restoreBrightness').length, 1);
  f.drag(300, 250, 280);
  f.dispose();
  assert.equal(f.calls.filter(([name]) => name === 'restoreBrightness').length, 2);
});

test('web volume fallback respects baseline/mute, clamps, and reports state without native calls', () => {
  const f = fixture({ volume: 0.4 });
  f.drag(500, 250, 190);
  near(f.context.video.volume, 0.6);
  near(f.volumeChanges.at(-1), 0.6);
  f.drag(500, 250, 1000);
  assert.equal(f.context.video.volume, 0);
  assert.equal(f.context.video.muted, true);
  f.context.video.volume = 0.8;
  f.drag(500, 250, 190);
  near(f.context.video.volume, 0.2); // A muted video starts at audible zero, not its stored volume.
  assert.equal(f.context.video.muted, false);
});

test('web brightness fallback is scoped UI state and resets without changing any video volume', () => {
  const f = fixture();
  f.drag(300, 250, 310);
  near(f.brightness.at(-1), 0.8);
  f.drag(300, 250, 1000);
  assert.equal(f.brightness.at(-1), MIN_PLAYBACK_BRIGHTNESS);
  assert.equal(f.hud.at(-1).label, 'Brightness 5%');
  f.restoreBrightness();
  assert.equal(f.brightness.at(-1), 1);
  assert.equal(f.context.video.volume, 0.4);
});

test('missing/refused native getters use web fallback; missing restore support never overrides native brightness', () => {
  for (const getVolume of [() => -1, () => NaN, () => { throw Error('unavailable'); }]) {
    const f = fixture({ bridge: { getVolume, setVolume: () => assert.fail('native unavailable') } });
    f.drag(500, 250, 190);
    near(f.context.video.volume, 0.6);
  }
  const f = fixture({ bridge: { getBrightness: () => 0.5,
    setBrightness: () => assert.fail('cannot reliably restore') } });
  f.drag(300, 250, 310);
  near(f.brightness.at(-1), 0.8);
});
