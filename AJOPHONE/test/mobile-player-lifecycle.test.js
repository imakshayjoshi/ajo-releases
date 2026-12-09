import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, text } from './helpers/mobilePlayerFixture.js';

// Error recovery, error-view server choices, and paused property updates.
// The same mocked component/engine runner as mobile-player-controls.test.js.

test('error card exposes working server choices and recovery recreates progress ownership', () => {
  const f = fixture();
  assert.equal(f.timers.size, 1);
  f.dispatch('timeupdate'); f.dispatch('loadedmetadata'); f.dispatch('error');
  assert.equal(f.find(n => n.props?.className === 'mobile-player-error').props.style.position, 'fixed');
  assert.equal(f.timers.size, 0, 'detached video must not keep saving progress');
  assert.equal(f.playerRef.current.currentTime, 1234, 'error keeps the last-known position');
  f.button('Try Another Server')?.props.onClick(); f.render();
  const dialog = f.find(n => n.props?.role === 'dialog');
  assert.equal(dialog?.props?.['aria-label'], 'Select Server', 'error view must actually render the selector');
  const second = f.find(n => n.type === 'button' && n.props['aria-label'] === 'Second');
  second.props.onClick(); f.render();
  assert.equal(f.find(n => n.props?.className === 'mobile-player-error'), null);
  assert.equal(f.serverCalls[0][0].url, 'https://example.test/b.mp4');
  assert.equal(f.timers.size, 1);
});

test('closing an error card preserves the last known progress after video ref removal', () => {
  const f = fixture();
  f.dispatch('timeupdate'); f.dispatch('loadedmetadata'); f.dispatch('error');
  f.find(n => n.type === 'button' && text(n) === 'Close').props.onClick();
  assert.deepEqual(f.closeCalls[0].slice(0, 2), [1234, 4567]);
});

test('volume, speed and parent callback changes do not replay paused playback', () => {
  const f = fixture();
  f.button('Volume controls').props.onClick(); f.render();
  f.find(n => n.type === 'input' && n.props['aria-label'] === 'Volume').props.onChange({ target: { value: '0.5' } });
  f.render();
  assert.equal(f.video.volume, 0.5);
  f.click('Close sheet');
  f.click('Settings');
  f.find(n => n.type === 'select' && n.props['aria-label'] === 'Playback speed').props.onChange({ target: { value: '1.5' } });
  f.render();
  assert.equal(f.video.playbackRate, 1.5);
  f.props.onEpisodeChange = () => {}; f.render();
  assert.equal(f.playCalls, 0);
  assert.equal(f.video.paused, true);
});
