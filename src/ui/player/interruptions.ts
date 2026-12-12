/**
 * The interruptions holding the player: a preview, Compare. They nest: the
 * first to take the player notes whether it was playing (or opening to play),
 * later ones only add to the count, and the player is given back once, when
 * the last lets go. The user playing, skipping or pausing takes the player
 * back: the holds are dropped, and a hold taken before that lets go without
 * effect.
 */

export interface Holds {
  count: number;
  /** Whether the player was playing, or opening to play, when the first hold took it. */
  wasPlaying: boolean;
  /** Bumped when the user takes the player back. */
  generation: number;
}

export const NO_HOLDS: Holds = { count: 0, wasPlaying: false, generation: 0 };

/** One more hold; `playingNow` counts only for the first. */
export function takeHold(holds: Holds, playingNow: boolean): Holds {
  return holds.count === 0
    ? { count: 1, wasPlaying: playingNow, generation: holds.generation }
    : { ...holds, count: holds.count + 1 };
}

/**
 * A hold taken in `generation` lets go: `resume` when it was the last and the
 * player was playing when the first was taken. A hold from before the user
 * took the player back changes nothing.
 */
export function releaseHold(holds: Holds, generation: number): { holds: Holds; resume: boolean } {
  if (generation !== holds.generation || holds.count === 0) return { holds, resume: false };
  if (holds.count > 1) return { holds: { ...holds, count: holds.count - 1 }, resume: false };
  return { holds: { count: 0, wasPlaying: false, generation: holds.generation }, resume: holds.wasPlaying };
}

/** The user plays, skips or pauses: no hold gives the player back any more. */
export function takeBack(holds: Holds): Holds {
  return { count: 0, wasPlaying: false, generation: holds.generation + 1 };
}

/**
 * What a reload saves as playing. While held, what the player will be given
 * back as (only for the song the hold was taken on); else what it is doing.
 */
export function savedPlaying(holds: Holds, sameLoad: boolean, playingNow: boolean): boolean {
  return holds.count > 0 ? holds.wasPlaying && sameLoad : playingNow;
}
