/** Preview: a short stretch of a song, faded in and out. */

export const PREVIEW_FADE_SECONDS = 0.3;

export interface PreviewWindow {
  from: number;
  to: number;
}

/** Where a preview plays: `length` seconds from `start`; a song too short for that previews from 0. */
export function previewWindow(duration: number | undefined, start: number, length: number): PreviewWindow {
  const from = duration !== undefined && Number.isFinite(duration) && duration < start + length ? 0 : start;
  return { from, to: from + length };
}

/** The volume factor at time `t` of the song: 0 at `from`, 1 after the fade, 0 at `to`. */
export function previewGain(t: number, w: PreviewWindow): number {
  if (t <= w.from || t >= w.to) return 0;
  const fade = Math.min(PREVIEW_FADE_SECONDS, (w.to - w.from) / 2);
  return Math.min(1, (t - w.from) / fade, (w.to - t) / fade);
}
