/**
 * What `suggest-songs` prints: the numbered list lines and the progress lines,
 * kept apart from the command so they can be tested.
 */

import type { SongSuggestion } from "../features/suggest-songs.js";

/** How many of the seeds that named a song a line shows. */
const BECAUSE_SHOWN = 3;

/**
 * `3. Roads (Live) -- Portishead  [likely]  because of: Teardrop – Massive
 * Attack, Angel – Massive Attack, Unfinished Sympathy – Massive Attack and 2
 * more`: the found track with its version, then up to three of the seeds that
 * named it (nothing, when none is known).
 */
export function suggestionLine(index: number, suggestion: SongSuggestion): string {
  const { track, grade, candidate } = suggestion;
  const title = track.version === undefined ? track.title : `${track.title} (${track.version})`;
  const artist = track.artist ?? candidate.artist;
  const seeds = candidate.because.slice(0, BECAUSE_SHOWN).map((seed) => `${seed.title} – ${seed.artist}`);
  const more = candidate.because.length - seeds.length;
  const because =
    seeds.length === 0 ? "" : `  because of: ${seeds.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  return `${index}. ${title} -- ${artist}  [${grade}]${because}`;
}

/**
 * A progress reporter that gives a line at most once per 5% of the work (and
 * always for the last step), so a long run stays short in a log.
 */
export function throttledProgress(label: string, write: (line: string) => void): (done: number, total: number) => void {
  let lastBucket = 0;
  return (done, total) => {
    if (total <= 0) return;
    const bucket = Math.floor((done / total) * 20);
    if (done >= total || bucket > lastBucket) {
      lastBucket = bucket;
      write(`${label} ${done}/${total}`);
    }
  };
}
