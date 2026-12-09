export const PLAYBACK_GESTURE_THRESHOLD = 12;
export const MIN_PLAYBACK_BRIGHTNESS = 0.05;
export const PLAYBACK_SEEK_SPAN_SECONDS = 120;

function seekTimeFromSwipe(baseline, deltaX, width, duration) {
  const delta = Math.round(deltaX / width * PLAYBACK_SEEK_SPAN_SECONDS);
  return Math.max(0, Math.min(duration - 0.1, baseline + delta));
}

function formatSeekTime(seconds) {
  const n = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(n / 3600);
  const minutes = Math.floor(n / 60) % 60;
  const rest = String(n % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

function canSeek(context) {
  const video = context.video;
  return context.seekEnabled !== false && video && video.readyState >= 1
    && Number.isFinite(video.duration) && video.duration > 0
    && Number.isFinite(video.currentTime);
}

export const PLAYBACK_GESTURE_IGNORE_SELECTOR = [
  'button', 'a', 'input', 'select', 'textarea', 'label', 'summary', 'iframe',
  'video[controls]', 'audio[controls]', '[role="button"]', '[role="slider"]',
  '[role="switch"]', '[role="dialog"]', '[role="menu"]', '[aria-modal="true"]',
  '[contenteditable]:not([contenteditable="false"])', '[data-gesture-ignore]',
  '[data-player-controls]', '.mobile-player-scrub',
].join(',');

export function clampPlaybackLevel(value, min = 0, max = 1) {
  if (typeof value !== 'number' || Number.isNaN(value)) return min;
  return Math.max(min, Math.min(max, value));
}

// Classification uses the PLAYER's rect, not the screen or viewport midpoint.
export function classifyPlaybackGesture(startX, startY, clientX, clientY, bounds) {
  if (!bounds || ![startX, startY, clientX, clientY, bounds.left, bounds.top,
    bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0
    || startX < bounds.left || startX > bounds.left + bounds.width
    || startY < bounds.top || startY > bounds.top + bounds.height) return 'ignore';

  const dx = Math.abs(clientX - startX);
  const dy = Math.abs(clientY - startY);
  if (dy >= PLAYBACK_GESTURE_THRESHOLD && dy >= dx * 1.25) {
    return startX < bounds.left + bounds.width / 2 ? 'brightness' : 'volume';
  }
  if (dx >= PLAYBACK_GESTURE_THRESHOLD && dx >= dy * 1.25) return 'horizontal';
  return 'pending';
}

export function playbackLevelFromSwipe(baseline, deltaY, height, min = 0) {
  if (!Number.isFinite(deltaY) || !Number.isFinite(height) || height <= 0) {
    return clampPlaybackLevel(baseline, min);
  }
  return clampPlaybackLevel(baseline - deltaY / height, min);
}

export function isPlaybackGestureControl(target) {
  const element = target?.nodeType === 3 ? target.parentElement : target;
  return Boolean(element?.closest?.(PLAYBACK_GESTURE_IGNORE_SELECTOR));
}

// No React/DOM globals: the same controller is exercised by Node unit tests.
export function createPlaybackGestureController({ getContext, onHud, onWebBrightness }) {
  let gesture = null;
  let brightnessBridge = null;
  let webBrightness = 1;
  let suppressClickUntil = 0;

  function cancel(clearPreview = true) {
    const previous = gesture;
    gesture = null;
    if (!previous) return;
    if (clearPreview && previous.kind === 'seek' && previous.preview) onHud(null);
    if (previous.active) {
      suppressClickUntil = Date.now() + 500;
      try { previous.target.releasePointerCapture?.(previous.pointerId); } catch {}
    }
  }

  function restoreNativeBrightness() {
    // Retain the exact bridge that changed brightness, even after window/ref changes.
    const owner = brightnessBridge;
    brightnessBridge = null;
    try { owner?.restoreBrightness(); } catch {}
    webBrightness = 1;
  }

  function beginAdjustment(kind, context) {
    const bridge = context.bridge;
    const getter = kind === 'volume' ? 'getVolume' : 'getBrightness';
    const setter = kind === 'volume' ? 'setVolume' : 'setBrightness';
    try {
      if (typeof bridge?.[getter] === 'function' && typeof bridge?.[setter] === 'function'
        && (kind !== 'brightness' || typeof bridge.restoreBrightness === 'function')) {
        const value = bridge[getter](); // Synchronous native CURRENT value, never a default 100%.
        if (Number.isFinite(value) && value >= 0 && value <= 1) {
          return { baseline: value, bridge, setter };
        }
      }
    } catch {}
    if (kind === 'brightness') return { baseline: webBrightness };
    const video = context.video;
    if (!video || !Number.isFinite(video.volume)) return null;
    return { baseline: video.muted ? 0 : clampPlaybackLevel(video.volume), video };
  }

  function move(event) {
    const current = gesture;
    if (!current || event.pointerId !== current.pointerId) return;
    const context = getContext();
    if (!context.enabled || context.locked) { cancel(); return; }
    if (current.kind === 'pending') {
      current.kind = classifyPlaybackGesture(current.x, current.y,
        event.clientX, event.clientY, current.bounds);
      if (current.kind === 'pending') return;
      if (current.kind === 'horizontal') current.kind = 'seek';
      if (!['brightness', 'volume', 'seek'].includes(current.kind)) { cancel(); return; }
      const adjustment = current.kind === 'seek'
        ? (canSeek(context) ? { baseline: context.video.currentTime, video: context.video, mediaKey: context.mediaKey } : null)
        : beginAdjustment(current.kind, context);
      if (!adjustment) { cancel(); return; }
      Object.assign(current, adjustment, { active: true });
      try { current.target.setPointerCapture?.(current.pointerId); } catch {}
    }
    if (current.kind === 'seek') {
      if (!canSeek(context) || context.video !== current.video || context.mediaKey !== current.mediaKey) { cancel(); return; }
      event.preventDefault();
      event.stopPropagation();
      current.targetTime = seekTimeFromSwipe(current.baseline, event.clientX - current.x,
        current.bounds.width, current.video.duration);
      const delta = Math.round(current.targetTime - current.baseline);
      current.preview = { kind: 'seek', active: true, targetTime: current.targetTime, delta,
        percent: current.targetTime / current.video.duration * 100,
        label: `${delta >= 0 ? 'Forward +' : 'Rewind -'}${formatSeekTime(Math.abs(delta))}\n${formatSeekTime(current.targetTime)} / ${formatSeekTime(current.video.duration)}` };
      onHud(current.preview);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const value = playbackLevelFromSwipe(current.baseline, event.clientY - current.y,
      current.bounds.height, current.kind === 'brightness' ? MIN_PLAYBACK_BRIGHTNESS : 0);
    try {
      if (current.bridge) {
        if (current.kind === 'brightness') brightnessBridge = current.bridge;
        current.bridge[current.setter](value);
      } else if (current.kind === 'volume') {
        current.video.volume = value;
        current.video.muted = value === 0;
        context.onWebVolumeChange?.(value);
      } else {
        webBrightness = value;
        onWebBrightness(value);
      }
    } catch { cancel(); return; }
    const percent = Math.round(value * 100);
    const label = `${current.kind === 'volume' ? 'Volume' : 'Brightness'} ${percent}%`;
    onHud({ kind: current.kind, value, percent, label });
  }

  const handlers = {
    onPointerDown(event) {
      cancel();
      if (event.isPrimary !== false) suppressClickUntil = 0;
      const context = getContext();
      if (!context.enabled || context.locked || event.defaultPrevented
        || event.isPrimary === false || event.button > 0 || isPlaybackGestureControl(event.target)) return;
      const bounds = context.container?.getBoundingClientRect();
      if (classifyPlaybackGesture(event.clientX, event.clientY,
        event.clientX, event.clientY, bounds) === 'ignore') return;
      gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        bounds, target: event.currentTarget, kind: 'pending', active: false };
      // No preventDefault/capture until axis lock: ordinary taps still work.
    },
    onPointerMove: move,
    onPointerUp(event) {
      const current = gesture;
      if (event.pointerId !== current?.pointerId) return;
      if (current.active && current.kind === 'seek') {
        // Preview continuously, but seek exactly once using the final finger position.
        move(event);
        if (gesture !== current) return;
        try {
          current.video.currentTime = current.targetTime;
          getContext().onSeek?.(current.targetTime);
          onHud({ ...current.preview, active: false });
        } catch { cancel(); return; }
      }
      if (current.active) { event.preventDefault(); event.stopPropagation(); }
      cancel(false);
    },
    onPointerCancel(event) { if (event.pointerId === gesture?.pointerId) cancel(); },
    onLostPointerCapture(event) {
      // A VIDEO's implicit capture loss bubbles when capture moves to our wrapper.
      // Cancel only when the gesture surface itself loses capture.
      if (event.pointerId === gesture?.pointerId && event.target === gesture.target) cancel();
    },
    onClickCapture(event) {
      if (event.detail !== 0 && Date.now() < suppressClickUntil) {
        suppressClickUntil = 0;
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };

  return {
    handlers,
    cancel,
    restoreBrightness() {
      cancel();
      restoreNativeBrightness();
      onWebBrightness(1);
    },
    dispose() {
      cancel();
      suppressClickUntil = 0;
      restoreNativeBrightness();
    },
  };
}
