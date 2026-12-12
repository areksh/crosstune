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

/**
 * Where a preview of `count` snippets plays: each `length` seconds, the first
 * at `start`, each next one `every` seconds after the one before starts
 * (snippets never overlap: below the length, they play back to back).
 * Snippets that would end past the song are left out; when none fits, one
 * snippet from 0, cut to the song. Never empty.
 */
export function previewWindows(duration: number | undefined, start: number, length: number, count: number, every: number): PreviewWindow[] {
  const known = duration !== undefined && Number.isFinite(duration);
  const step = Math.max(every, length);
  const windows: PreviewWindow[] = [];
  for (let i = 0; i < Math.max(1, count); i += 1) {
    const from = start + i * step;
    if (known && from + length > duration) break;
    windows.push({ from, to: from + length });
  }
  if (windows.length > 0) return windows;
  return [{ from: 0, to: known ? Math.min(length, duration) : length }];
}
