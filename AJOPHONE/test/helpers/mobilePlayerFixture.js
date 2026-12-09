import fs from 'node:fs';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import * as tracks from '../../src/utils/playerTracks.js';
import { applyPendingResume } from '../../src/utils/playbackResume.js';

const path = new URL('../../src/components/MobilePlayer.jsx', import.meta.url);
export function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (predicate(node)) return node;
  for (const child of flatChildren(node)) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}
const flatChildren = node => Array.isArray(node?.children) ? node.children.flat(Infinity) : node?.children ? [node.children].flat(Infinity) : [];
export const text = node => !node ? '' : typeof node === 'string' || typeof node === 'number' ? String(node)
  : (Array.isArray(node.children) ? node.children.flat(Infinity) : node.children ? [node.children].flat(Infinity) : []).map(text).join(' ');
function eventTarget(object = {}) {
  const listeners = new Map();
  return Object.assign(object, { listeners,
    addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn); },
    removeEventListener(name, fn) { listeners.get(name)?.delete(fn); },
    dispatchEvent(event) { event.target ||= this; for (const fn of [...(listeners.get(event.type) || [])]) fn(event); return !event.defaultPrevented; },
  });
}

/** Runs the real transpiled component/effects. Only React's scheduler, media APIs,
 * the dynamic HLS import and gestures (covered separately) are fixtures. */
export function fixture(options = {}) {
  const states = [], refs = [], effects = [], timers = new Map(), timeouts = new Map(), instances = [];
  let s = 0, r = 0, e = 0, timerId = 0, tree, dirty = false;
  let playCalls = 0, pauseCalls = 0, restores = 0, seeks = [], position = options.position ?? 1234;
  const video = eventTarget({ duration: options.duration ?? 4567, volume: 1, muted: false, paused: true,
    videoHeight: 480, videoWidth: 854, readyState: 4, textTracks: eventTarget([]), audioTracks: eventTarget([]),
    play() { playCalls++; this.paused = false; return Promise.resolve(); },
    pause() { pauseCalls++; this.paused = true; }, canPlayType() { return ''; },
    querySelectorAll() { return []; },
    requestPictureInPicture() { return Promise.resolve(); },
  });
  Object.defineProperty(video, 'currentTime', { get: () => position, set: v => { seeks.push(v); position = v; } });
  const document = eventTarget({ pictureInPictureEnabled: options.pipSupported ?? false,
    pictureInPictureElement: null, fullscreenElement: null, activeElement: null,
    exitPictureInPicture: async () => {}, exitFullscreen: async () => {}, visibilityState: 'visible' });
  const localData = new Map();
  if (options.preferences) localData.set('ajo_phone_player_preferences', JSON.stringify(options.preferences));
  const localStorage = { getItem: key => localData.get(key) ?? null, setItem: (key, value) => localData.set(key, value) };
  const window = eventTarget({ localStorage });
  const container = { contains: () => true, querySelectorAll: () => [], querySelector: () => null,
    requestFullscreen: async () => {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 430 }) };
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(initial) { const i = s++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
      return [states[i], value => { const next = typeof value === 'function' ? value(states[i]) : value;
        if (!Object.is(next, states[i])) { states[i] = next; dirty = true; } }]; },
    useRef(initial) { const i = r++; return refs[i] ||= { current: initial }; },
    useCallback(fn) { return fn; },
    useEffect(fn, deps) { const i = e++, old = effects[i];
      if (!old || !deps || deps.some((v, n) => !Object.is(v, old.deps?.[n]))) {
        effects[i] = { fn, deps, previous: old?.cleanup, pending: true };
      }
    },
  };
  const Events = Object.fromEntries(['MANIFEST_PARSED', 'LEVELS_UPDATED', 'LEVEL_SWITCHED', 'AUDIO_TRACKS_UPDATED',
    'AUDIO_TRACK_SWITCHED', 'SUBTITLE_TRACKS_UPDATED', 'SUBTITLE_TRACK_SWITCH', 'FRAG_LOADED', 'ERROR'].map(k => [k, k]));
  class Hls {
    static Events = Events;
    static ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' };
    static isSupported() { return true; }
    constructor(config) {
      this.config = config; this.events = new Map(); this.levels = [{ height: 480, bitrate: 800000 }, { height: 1080, bitrate: 3000000 }];
      this.audioTracks = [{ id: 12, name: 'English', lang: 'en' }, { id: 29, name: 'Hindi', lang: 'hi' }];
      this.subtitleTracks = [{ id: 8, name: 'English CC', lang: 'en' }];
      this.currentLevel = 0; this.manualLevel = -1; this.autoLevelEnabled = true;
      this.audioTrack = 0; this.subtitleTrack = -1; this.subtitleDisplay = false;
      this.destroyCalls = 0; this.startCalls = 0; this.recoverCalls = 0; instances.push(this);
    }
    set loadLevel(value) { this.manualLevel = value; this.autoLevelEnabled = value === -1; }
    on(name, fn) { if (!this.events.has(name)) this.events.set(name, new Set()); this.events.get(name).add(fn); }
    off(name, fn) { this.events.get(name)?.delete(fn); }
    emit(name, data = {}) { for (const fn of [...(this.events.get(name) || [])]) fn(name, data); }
    loadSource(url) { this.url = url; } attachMedia(v) { this.video = v; }
    destroy() { this.destroyCalls++; this.events.clear(); } startLoad() { this.startCalls++; } recoverMediaError() { this.recoverCalls++; }
  }
  let code = transformSync(options.source ?? fs.readFileSync(path, 'utf8'), { loader: 'jsx', format: 'cjs' }).code;
  code = code.replaceAll('import("hls.js")', 'Promise.resolve(require("hls.js"))');
  const module = { exports: {} }, closeCalls = [], serverCalls = [], saves = [], episodeCalls = [];
  const servers = options.servers ?? [{ url: `https://example.test/a.${options.hls ? 'm3u8' : 'mp4'}`, name: 'First' },
    { url: 'https://example.test/b.mp4', name: 'Second' }];
  vm.runInNewContext(code, { module, exports: module.exports,
    require(name) {
      if (name === 'react') return React;
      if (name === 'lucide-react') return new Proxy({}, { get: (_, key) => String(key) });
      if (name === 'hls.js') return { default: Hls };
      if (name.includes('streamingEngines')) return { isEmbedUrl: url => /\/embed\//.test(url || ''), detectStreamType: url => /m3u8/.test(url || '') ? 'hls' : 'mp4' };
      if (name.includes('nativePlayer')) return { isDirectMediaUrl: url => /\.(?:mp4|m3u8)/.test(url || '') };
      if (name.includes('playbackResume')) return { applyPendingResume };
      if (name.includes('playerTracks')) return tracks;
      if (name.endsWith('.css')) return {};
      if (name.includes('usePlaybackGestures')) return { usePlaybackGestures: value => {
        fixture.lastGestureOptions = value;
        return { hud: null, hudProps: {}, gestureHandlers: {}, gestureSurfaceStyle: { touchAction: value.enabled ? 'none' : 'auto' },
          brightnessOverlayProps: {}, restoreBrightness() { restores++; } };
      } };
      throw new Error(`Unexpected import ${name}`);
    }, window, document, console: { error() {}, warn() {} }, Number, URL, Blob, AbortController,
    fetch: options.fetcher ?? (() => Promise.reject(Error('Network is not part of this fixture'))),
    setInterval(fn) { const id = ++timerId; timers.set(id, fn); return id; },
    clearInterval(id) { timers.delete(id); },
    setTimeout(fn) { const id = ++timerId; timeouts.set(id, fn); return id; }, clearTimeout(id) { timeouts.delete(id); },
  });
  const playerRef = { current: null };
  const props = { item: { id: 'fixture', title: 'Fixture' }, server: servers[0], allServers: servers,
    autoPlay: false, onClose: (...args) => closeCalls.push(args), onEpisodeChange: (...args) => episodeCalls.push(args),
    onServerChange: (...args) => serverCalls.push(args), onProgressSave: (...args) => saves.push(args), playerRef,
    ...options.props };
  function attach(node) {
    if (!node || typeof node !== 'object') return;
    if (node.props.ref?.current !== undefined) {
      node.props.ref.current = node.type === 'video' ? video : node.type === 'track' ? { track: { mode: 'disabled' } } : container;
    }
    for (const child of (node.children || []).flat(Infinity)) attach(child);
  }
  function render() {
    let passes = 0;
    do {
      dirty = false; s = r = e = 0;
      tree = module.exports.default(props);
      if (!find(tree, n => n.type === 'video')) refs[0].current = null;
      attach(tree);
      for (const effect of effects) if (effect.pending) effect.previous?.();
      for (const effect of effects) if (effect.pending) { effect.pending = false; effect.cleanup = effect.fn(); }
      if (++passes > 20) throw Error('Component did not settle');
    } while (dirty);
    return tree;
  }
  const event = name => ({ type: name, cancelable: true, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} });
  render();
  const dispatch = name => { video.dispatchEvent(event(name)); render(); };
  const button = label => find(tree, n => n.type === 'button' &&
    (n.props['aria-label'] === label || text(n).trim().startsWith(label)));
  const click = label => { const node = button(label); if (!node) throw Error(`Missing button: ${label}`); node.props.onClick(event('click')); render(); };
  return { video, props, timers, timeouts, saves, closeCalls, serverCalls, episodeCalls, instances, render, dispatch, button, click,
    playerRef, document, window, localData, find: predicate => find(tree, predicate),
    back() { const ev = event('ajo:player-back'); document.dispatchEvent(ev); render(); return ev; },
    async flush() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render(); } },
    unmount() { for (const effect of effects) effect.cleanup?.(); },
    advance(value) { position = value; dispatch('timeupdate'); },
    get tree() { return tree; }, get playCalls() { return playCalls; }, get pauseCalls() { return pauseCalls; },
    get seeks() { return seeks; }, get restores() { return restores; },
  };
}
