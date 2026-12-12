export type PlayerQuality = "mp3" | "16/44.1" | "24/96" | "24/192";

export const FORMAT_ID: Record<PlayerQuality, number> = {
  mp3: 5,
  "16/44.1": 6,
  "24/96": 7,
  "24/192": 27,
};

const BEST_FIRST = [27, 7, 6, 5];

/** Format ids to try, best first, from the highest quality allowed down. */
export function stepDown(highest: PlayerQuality): number[] {
  const top = FORMAT_ID[highest];
  return BEST_FIRST.filter((id) => id <= top);
}

function trimmed(n: number): string {
  return String(Number(n.toFixed(1)));
}

/** What Qobuz delivered, as a label: "FLAC 24/96", "MP3 320". */
export function deliveredLabel(f: {
  mimeType: string;
  bitDepth?: number;
  samplingRate?: number;
}): string {
  if (/mpeg|mp3/i.test(f.mimeType)) return "MP3 320";
  const depth = f.bitDepth ?? 16;
  const rate = trimmed(f.samplingRate ?? 44.1);
  return `FLAC ${depth}/${rate}`;
}
