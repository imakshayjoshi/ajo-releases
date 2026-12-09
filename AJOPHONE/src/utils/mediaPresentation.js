const nonempty = value => typeof value === 'string' && value.trim() && value !== '[object Object]' ? value.trim() : '';
export function mediaTitle(item = {}) { return nonempty(item.title_en) || nonempty(item.title) || nonempty(item.name) || 'Untitled'; }
export function mediaArtwork(item = {}, landscape = false) {
  const keys = landscape ? ['backdrop_url','backdrop','poster_url','poster','logo'] : ['poster_url','poster','backdrop_url','backdrop','logo'];
  return keys.map(k => nonempty(item[k])).find(Boolean) || '';
}
export function mediaYear(item = {}) {
  const value = item.year || nonempty(item.release_date).slice(0,4) || nonempty(item.first_air_date).slice(0,4);
  return /^\d{4}$/.test(String(value || '')) ? String(value) : '';
}
// `runtime` is minutes; generic provider `duration` has no unit contract.
// Unknown units stay undisplayed rather than turning seconds into thousands of minutes.
export function mediaRuntime(item = {}) {
  const runtime = Number(item.runtime);
  if (Number.isFinite(runtime) && runtime > 0) return `${Math.floor(runtime)} min`;
  const unit = String(item.duration_unit || item.durationUnit || '').toLowerCase();
  const duration = Number(item.duration);
  if (Number.isFinite(duration) && duration > 0) {
    if (['seconds', 'second', 's'].includes(unit)) return `${Math.floor(duration / 60)} min`;
    if (['minutes', 'minute', 'min'].includes(unit)) return `${Math.floor(duration)} min`;
  }
  const value = typeof item.duration === 'string' ? item.duration.trim() : '';
  const minutes = value.match(/^(\d+)\s*(?:min|minutes?)$/i);
  if (minutes && Number(minutes[1]) > 0) return `${Number(minutes[1])} min`;
  return '';
}
export function mediaRating(item = {}) {
  const value = item.rating ?? item.ratings?.imdb ?? item.ratings?.kinopoisk ?? item.vote_average;
  const n = Number(value);
  return value !== null && value !== undefined && String(value).trim() && Number.isFinite(n) && n > 0 && n <= 10 ? n.toFixed(1) : '';
}
export function genreNames(item = {}) {
  return (Array.isArray(item.genres) ? item.genres : []).map(g => nonempty(g) || nonempty(g?.name)).filter(Boolean);
}
const positiveInt = n => Number.isInteger(Number(n)) && Number(n) > 0 ? Number(n) : null;
export function knownSeasons(item = {}, progress = null) {
  const found = new Set();
  for (const s of Array.isArray(item.seasons) ? item.seasons : []) {
    const n = positiveInt(typeof s === 'object' ? s?.season_number ?? s?.season : s); if (n) found.add(n);
  }
  const count = positiveInt(item.number_of_seasons ?? item.seasons_count);
  if (count && count <= 100) for (let n=1;n<=count;n++) found.add(n);
  const saved = positiveInt(progress?.season_number ?? progress?.season ?? item.season_number ?? item.season);
  if (saved) found.add(saved);
  return found.size ? [...found].sort((a,b)=>a-b) : [1];
}
export function resumeEpisode(episodes = [], progress, season = 1) {
  const savedSeason = Number(progress?.season_number ?? progress?.season ?? 1);
  const savedNumber = Number(progress?.episode_number ?? progress?.episode ?? 0);
  if (progress && savedNumber > 0 && savedSeason === Number(season)) {
    const index = episodes.findIndex((ep,i) => Number(ep.season_number ?? ep.season ?? season) === savedSeason
      && Number(ep.episode_number ?? ep.episode ?? i+1) === savedNumber);
    return index >= 0 ? {episode:episodes[index],index} : {episode:progress,index:0};
  }
  return {episode:episodes[0] || null,index:0};
}
