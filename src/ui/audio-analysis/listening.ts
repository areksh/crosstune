/**
 * Listening in Compare, DOM-free: where to pick up another song so the music
 * carries on from the same point, the level-matching gains, and an ABX run.
 */

import { abxPValue, abxTrials } from "./abx.js";
import { matchGains } from "./align.js";

/**
 * The position in a song matching `position` in another. Offsets are in
 * seconds by which each song lags the reference (the first analysed song).
 * Kept within 0..`toDuration`.
 */
export function alignedPosition(position: number, fromOffset: number, toOffset: number, toDuration: number): number {
  const at = position - fromOffset + toOffset;
  if (!Number.isFinite(at)) return 0;
  return Math.min(Math.max(0, toDuration), Math.max(0, at));
}

/** Gains bringing each song to the quietest one's loudness; a song without one (or silent) keeps 1. */
export function levelGains(lufs: Array<number | undefined>): number[] {
  const known = lufs.map((l, i) => ({ l, i })).filter((x): x is { l: number; i: number } => x.l !== undefined && Number.isFinite(x.l));
  const gains = lufs.map(() => 1);
  matchGains(known.map((x) => x.l)).forEach((g, j) => {
    gains[known[j]!.i] = g;
  });
  return gains;
}

export interface AbxState {
  /** What X is in each trial. */
  answers: ReadonlyArray<"A" | "B">;
  /** What the listener said, trial by trial. */
  given: ReadonlyArray<"A" | "B">;
}

export function startAbx(trials: number, random: () => number): AbxState {
  return { answers: abxTrials(trials, random), given: [] };
}

export function abxDone(s: AbxState): boolean {
  return s.given.length >= s.answers.length;
}

/** What X is in the trial being run; undefined once all are answered. */
export function abxCurrent(s: AbxState): "A" | "B" | undefined {
  return s.answers[s.given.length];
}

/** Record "X is A" or "X is B"; nothing after the last trial. */
export function abxAnswer(s: AbxState, choice: "A" | "B"): AbxState {
  if (abxDone(s)) return s;
  return { answers: s.answers, given: [...s.given, choice] };
}

/** The trial being run (1-based), how many are right so far, and the p-value once done. */
export function abxScore(s: AbxState): { trial: number; trials: number; correct: number; done: boolean; p?: number } {
  const trials = s.answers.length;
  const correct = s.given.filter((g, i) => g === s.answers[i]).length;
  const done = abxDone(s);
  const out = { trial: Math.min(trials, s.given.length + 1), trials, correct, done };
  return done ? { ...out, p: abxPValue(correct, trials) } : out;
}

/**
 * A key in Compare: 1-6 switch to that song, Space plays or stops. Nothing
 * with a modifier or in a field; Space on a focused button stays the button's.
 */
export function compareKey(k: {
  key: string;
  code: string;
  modifier: boolean;
  inField: boolean;
  onButton: boolean;
}): { kind: "switch"; index: number } | { kind: "toggle" } | undefined {
  if (k.modifier || k.inField) return undefined;
  if (/^[1-6]$/.test(k.key)) return { kind: "switch", index: Number(k.key) - 1 };
  if (k.code === "Space" && !k.onButton) return { kind: "toggle" };
  return undefined;
}
