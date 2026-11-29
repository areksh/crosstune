/**
 * What `suggest-songs` prints: the numbered list lines and the progress lines,
 * kept apart from the command so they can be tested.
 */

import type { SongSuggestion } from "../features/suggest-songs.js";

/** `3. Title -- Artist  [exact]  because of: Song, Song` (the song only, when nothing is known). */
export function suggestionLine(index: number, suggestion: SongSuggestion): string {
  const { track, grade, candidate } = suggestion;
  const artist = track.artist ?? candidate.artist;
  const because = candidate.because.length > 0 ? `  because of: ${candidate.because.join(", ")}` : "";
  return `${index}. ${track.title} -- ${artist}  [${grade}]${because}`;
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
