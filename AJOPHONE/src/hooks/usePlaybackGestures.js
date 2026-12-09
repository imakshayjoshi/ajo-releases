import { useCallback, useEffect, useRef, useState } from 'react';
import { createPlaybackGestureController } from '../utils/playbackGestures.js';

const gestureSurfaceStyle = { touchAction: 'none' };
const hudProps = { role: 'status', 'aria-live': 'polite', 'aria-atomic': true,
  style: { pointerEvents: 'none' } };

/**
 * Spread gestureHandlers + gestureSurfaceStyle ONLY on the bare media surface,
 * with controls/scrolling modals as siblings. Mark any extra interactive surface
 * descendants data-gesture-ignore; do not put scrolling UI under this touch-action.
 * Render hud.label inside {...hudProps}, and the brightnessOverlayProps inside
 * the media wrapper above video, below controls. Never dim the page/body.
 * Cleanup restores native window brightness; restoreBrightness() also permits
 * restoring immediately before onClose without depending on React unmount.
 */
export function usePlaybackGestures({ containerRef, videoRef, enabled = true,
  locked = false, seekEnabled = true, mediaKey, onSeek, onWebVolumeChange } = {}) {
  const [hud, setHud] = useState(null);
  const [webBrightness, setWebBrightness] = useState(1);
  const optionsRef = useRef(null);
  const hudTimerRef = useRef(null);
  const controllerRef = useRef(null);
  optionsRef.current = { containerRef, videoRef, enabled, locked, seekEnabled, mediaKey, onSeek, onWebVolumeChange };

  if (!controllerRef.current) {
    controllerRef.current = createPlaybackGestureController({
      getContext: () => {
        const options = optionsRef.current;
        return { ...options, container: options.containerRef?.current,
          video: options.videoRef?.current,
          bridge: typeof window === 'undefined' ? null : window.AndroidPlaybackControls };
      },
      onHud: (next) => {
        setHud(next);
        clearTimeout(hudTimerRef.current);
        if (next && !next.active) hudTimerRef.current = setTimeout(() => setHud(null), 1000);
      },
      onWebBrightness: setWebBrightness,
    });
  }

  const restoreBrightness = useCallback(() => {
    controllerRef.current.restoreBrightness();
    clearTimeout(hudTimerRef.current);
    setHud(null);
  }, []);

  useEffect(() => {
    // Capture the controller, not a changing state value or ref's current node.
    const controller = controllerRef.current;
    return () => {
      clearTimeout(hudTimerRef.current);
      controller.dispose();
    };
  }, []);

  useEffect(() => {
    if (!enabled || locked) {
      controllerRef.current.cancel();
      clearTimeout(hudTimerRef.current);
      setHud(null);
    }
  }, [enabled, locked]);

  return {
    gestureHandlers: controllerRef.current.handlers,
    gestureSurfaceStyle: enabled ? gestureSurfaceStyle : { touchAction: 'auto' },
    hud,
    hudProps,
    brightnessOverlayProps: {
      'aria-hidden': true,
      style: { position: 'absolute', inset: 0, background: '#000',
        opacity: 1 - webBrightness, pointerEvents: 'none', zIndex: 1 },
    },
    restoreBrightness,
  };
}

export default usePlaybackGestures;
