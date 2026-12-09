// A resume request belongs to one media load, never to a React render or fragment.
export function applyPendingResume(video, pending) {
  const position = Number(pending.current);
  if (!Number.isFinite(position) || position <= 0) return false;
  if (!Number.isFinite(video.duration) || video.duration <= 0 || video.readyState < 1) return false;
  const target = Math.min(position, Math.max(0, video.duration - 0.1));
  try {
    video.currentTime = target;
    pending.current = 0;
    return true;
  } catch {
    return false; // Keep pending if the media element cannot seek yet.
  }
}
