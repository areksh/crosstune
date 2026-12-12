import { next, previous, type QueueState } from "./queue.js";

/** Seconds into a song after which Previous restarts it instead of going back. */
export const RESTART_AFTER_SECONDS = 3;

/** "2:14", or "1:02:14" from an hour; "0:00" for anything that is not a time. */
export function formatTime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/**
 * Skip (the next button, the media key): always moves on, even with repeat
 * "one" (which only holds for a song ending by itself) -- then the queue wraps
 * at its end. The user's repeat mode is kept. Undefined: nothing after it.
 */
export function skipNext(state: QueueState, random: () => number): QueueState | undefined {
  const moved = next(state.repeat === "one" ? { ...state, repeat: "queue" } : state, random);
  return moved === undefined ? undefined : { ...state, order: moved.order, at: moved.at };
}

/** A song ended by itself: the same state means "play it again" (repeat one). */
export function endedNext(state: QueueState, random: () => number): QueueState | undefined {
  return next(state, random);
}

export type PreviousResult = { restart: true } | { restart: false; state: QueueState };

/** Previous: more than 3 s in (or nothing before) restarts the song, else goes back one. */
export function skipPrevious(state: QueueState, position: number): PreviousResult {
  if (position > RESTART_AFTER_SECONDS || state.at <= 0) return { restart: true };
  return { restart: false, state: previous(state) };
}

/** Consecutive songs that failed to open: stop once every song has had its turn. */
export function giveUpAfterErrors(failures: number, songs: number): boolean {
  return failures >= Math.max(1, songs);
}

/**
 * What the bar shows as the position and length while a song is opening (its
 * ticket asked, or its metadata not yet in): the position it will start at and
 * the length the queue knows, never the audio element's, which still holds the
 * previous song's.
 */
export function shownTimes(
  pendingStart: number | undefined,
  actual: { position: number; duration: number },
  knownDuration: number | undefined,
): { position: number; duration: number } {
  if (pendingStart === undefined) return actual;
  return { position: pendingStart, duration: knownDuration ?? 0 };
}

/** Whether an interruption (a preview) must give the player back afterwards: it was playing, or its song was still opening to play. */
export function holdsForInterruption(audioPlaying: boolean, openingToPlay: boolean): boolean {
  return audioPlaying || openingToPlay;
}

export type ResumeAction = "none" | "play" | "let-load-play";

/**
 * What giving the player back after an interruption does: nothing if it was
 * not playing (or another song has been opened since); play now if the song's
 * ticket has arrived (its src is the right one); else leave it to the load
 * still waiting for its ticket, whose src is still the previous song's.
 */
export function resumeAction(wasPlaying: boolean, sameLoad: boolean, ticketArrived: boolean): ResumeAction {
  if (!wasPlaying || !sameLoad) return "none";
  return ticketArrived ? "play" : "let-load-play";
}

/**
 * Whether Space toggles the player: a bare Space, not typed into a field or
 * pressed on a control, with a song to play, and no modal dialog over the
 * page (Compare has its own listening, and the player is paused under it).
 */
export function spaceToggles(k: { code: string; modifier: boolean; typing: boolean; hasSong: boolean; dialogOpen: boolean }): boolean {
  return k.code === "Space" && !k.modifier && !k.typing && k.hasSong && !k.dialogOpen;
}
