// Track choices are read from the attached engine/media element, not mirror metadata.
// Setters below deliberately never load a source, seek, call play, or re-arm resume.
const list = value => value ? Array.from(value) : [];
const validIndex = (index, length, off = false) => Number.isInteger(index) && ((off && index === -1) || (index >= 0 && index < length));
const isCaption = track => track && (track.kind === 'subtitles' || track.kind === 'captions');
const labelOf = (track, fallback) => String(track.name || track.label || track.lang || track.language || fallback);

export const EMPTY_HLS_TRACKS = { qualities: [], audio: [], subtitles: [], selectedQuality: -1, currentQuality: -1, selectedAudio: -1, selectedSubtitle: -1 };
export const EMPTY_NATIVE_TRACKS = { audio: [], subtitles: [], selectedAudio: -1, selectedSubtitle: -1 };

export function readHlsTracks(hls) {
  if (!hls) return EMPTY_HLS_TRACKS;
  const qualities = list(hls.levels).map((level, index) => ({ index,
    label: level.height > 0 ? `${level.height}p` : level.width > 0 ? `${level.width}px wide` : `Stream ${index + 1}`,
    detail: [level.bitrate > 0 ? `${Math.round(level.bitrate / 1000)} kbps` : '', level.videoCodec || ''].filter(Boolean).join(' · '),
    height: level.height || 0, bitrate: level.bitrate || 0,
  })).sort((a, b) => b.height - a.height || b.bitrate - a.bitrate);
  const audio = list(hls.audioTracks).map((track, index) => ({ index, label: labelOf(track, `Audio ${index + 1}`),
    language: track.lang || '', detail: [track.lang, track.channels ? `${track.channels} channels` : ''].filter(Boolean).join(' · ') }));
  const subtitles = list(hls.subtitleTracks).map((track, index) => ({ index,
    label: labelOf(track, `Subtitles ${index + 1}`), language: track.lang || '', detail: track.lang || 'Stream subtitles' }));
  return { qualities, audio, subtitles,
    selectedQuality: hls.autoLevelEnabled !== false ? -1 : hls.manualLevel,
    currentQuality: Number.isInteger(hls.currentLevel) ? hls.currentLevel : -1,
    selectedAudio: Number.isInteger(hls.audioTrack) ? hls.audioTrack : -1,
    selectedSubtitle: hls.subtitleDisplay && Number.isInteger(hls.subtitleTrack) ? hls.subtitleTrack : -1,
  };
}

export function observeHlsTracks(hls, events, onUpdate) {
  const update = () => onUpdate(readHlsTracks(hls));
  const names = [...new Set(['MANIFEST_PARSED', 'LEVELS_UPDATED', 'LEVEL_SWITCHED', 'AUDIO_TRACKS_UPDATED',
    'AUDIO_TRACK_SWITCHED', 'SUBTITLE_TRACKS_UPDATED', 'SUBTITLE_TRACK_SWITCH'].map(key => events[key]).filter(Boolean))];
  names.forEach(event => hls.on(event, update));
  update();
  return () => names.forEach(event => hls.off(event, update));
}

export function selectHlsQuality(hls, index) {
  if (!hls || !validIndex(index, hls.levels?.length || 0, true)) return false;
  // Conservative switch: buffered video keeps playing; no flush or currentTime write.
  hls.loadLevel = index;
  return true;
}
export function selectHlsAudio(hls, index) {
  if (!hls || !validIndex(index, hls.audioTracks?.length || 0)) return false;
  hls.audioTrack = index; // Playlist IDs are not necessarily list indices.
  return true;
}
export function selectHlsSubtitle(hls, index) {
  if (!hls || !validIndex(index, hls.subtitleTracks?.length || 0, true)) return false;
  hls.subtitleDisplay = index !== -1;
  hls.subtitleTrack = index;
  return true;
}

export function readNativeTracks(video, { hls = null, externalTrack = null } = {}) {
  if (!video) return EMPTY_NATIVE_TRACKS;
  // hls.js also creates TextTracks: don't advertise the same playlist twice.
  const hlsSubtitles = list(hls?.subtitleTracks);
  const subtitles = list(video.textTracks).map((track, index) => ({ track, index }))
    .filter(({ track }) => isCaption(track) && track !== externalTrack && !hlsSubtitles.some(hlsTrack =>
      labelOf(hlsTrack, '') === labelOf(track, '') && (hlsTrack.lang || '') === (track.language || '')))
    .map(({ track, index }) => ({ index, label: labelOf(track, `Subtitles ${index + 1}`),
      language: track.language || '', detail: track.kind === 'captions' ? 'Closed captions' : 'Source subtitles' }));
  const audio = hls?.audioTracks?.length ? [] : list(video.audioTracks).map((track, index) => ({ index,
    label: labelOf(track, `Audio ${index + 1}`), language: track.language || '', detail: track.language || 'Source audio' }));
  return { audio, subtitles,
    selectedAudio: audio.find(choice => video.audioTracks[choice.index]?.enabled)?.index ?? -1,
    selectedSubtitle: subtitles.find(choice => video.textTracks[choice.index]?.mode === 'showing')?.index ?? -1,
  };
}
export function selectNativeAudio(video, index) {
  const tracks = list(video?.audioTracks);
  if (!validIndex(index, tracks.length)) return false;
  tracks.forEach((track, i) => { track.enabled = i === index; });
  return true;
}
export function selectNativeSubtitle(video, index) {
  const tracks = list(video?.textTracks);
  if (!validIndex(index, tracks.length, true) || (index !== -1 && !isCaption(tracks[index]))) return false;
  tracks.forEach((track, i) => { if (isCaption(track)) track.mode = i === index ? 'showing' : 'disabled'; });
  return true;
}



export function normalizeExternalSubtitles(server, baseUrl) {
  if (Array.isArray(server)) return normalizeExternalSubtitleList(server, baseUrl);
  const { tracks = [], unavailable = 0 } = normalizeExternalSubtitleList(server?.subtitles, baseUrl || server?.url);
  return { tracks, unavailable };
}
function normalizeExternalSubtitleList(listValue, baseUrl) {
  const seen = new Set(), tracks = [];
  let unavailable = 0;
  listValue = Array.isArray(listValue) ? listValue : [];
  for (const [index, value] of listValue.entries()) {
    const track = typeof value === 'string' ? { url: value } : value;
    try {
      if (!track || (track.kind && !['subtitles', 'captions'].includes(track.kind))) { unavailable++; continue; }
      const raw = track.url || track.file || track.src;
      if (typeof raw !== 'string' || !raw.trim()) { unavailable++; continue; }
      const url = new URL(raw, baseUrl);
      if (!['https:', 'http:'].includes(url.protocol)) { unavailable++; continue; }
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      const format = String(track.format || track.type || '').toLowerCase();
      if (/\.(ass|ssa|ttml|xml|zip|gz|m3u8)$/i.test(url.pathname) || /(?:ass|ttml|zip|mpegurl)/.test(format)) { unavailable++; continue; }
      tracks.push({ id: `external:${index}`, url: url.href,
        label: String(track.label || track.name || track.lang || track.language || `Subtitles ${index + 1}`),
        language: String(track.srclang || track.lang || track.language || ''), detail: 'External · loads when selected' });
    } catch { unavailable++; }
  }
  return { tracks, unavailable };
}

const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;
const cue = /^(?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3}\s+-->\s+(?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3}(?:\s.*)?$/m;
export function subtitleTextToVtt(source) {
  const text = String(source).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (text.length > MAX_SUBTITLE_BYTES) throw Error('Subtitle file is too large.');
  if (/^\s*[<{]/.test(text) || !cue.test(text)) throw Error('This source did not return usable VTT or SRT subtitles.');
  if (/^WEBVTT(?:\s|$)/.test(text)) return `${text}\n`;
  // SRT dialogue can contain commas; only timestamp lines are converted.
  const converted = text.split('\n').map(line => cue.test(line) ? line.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2') : line).join('\n');
  if (!/^\d+\n\d{2,}:\d{2}:\d{2}\.\d{3}\s+-->/m.test(converted)) throw Error('Unsupported subtitle format. Use VTT or SRT.');
  return `WEBVTT\n\n${converted}\n`;
}
export async function loadExternalSubtitle(url, { signal, fetcher = fetch } = {}) {
  const response = await fetcher(url, { signal });
  if (!response.ok) throw Error(`Subtitle source returned ${response.status}.`);
  const length = Number(response.headers?.get?.('content-length') || 0);
  if (length > MAX_SUBTITLE_BYTES) throw Error('Subtitle file is too large.');
  return subtitleTextToVtt(await response.text());
}

export function readPlayerPreferences(storage) {
  const defaults = { autoPlayNext: true, saveProgress: true };
  try {
    const value = JSON.parse(storage?.getItem('ajo_phone_player_preferences') || 'null');
    return { autoPlayNext: typeof value?.autoPlayNext === 'boolean' ? value.autoPlayNext : defaults.autoPlayNext,
      saveProgress: typeof value?.saveProgress === 'boolean' ? value.saveProgress : defaults.saveProgress };
  } catch { return defaults; }
}
export function writePlayerPreferences(storage, value) {
  try { storage?.setItem('ajo_phone_player_preferences', JSON.stringify({ autoPlayNext: Boolean(value.autoPlayNext), saveProgress: Boolean(value.saveProgress) })); return true; }
  catch { return false; }
}
