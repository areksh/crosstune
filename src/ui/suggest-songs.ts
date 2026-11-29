/**
 * Suggest songs on the page: the DOM-free parts. The page drives a run in
 * batches (choose seeds, ask Last.fm about them, find the suggestions on the
 * service); what it sends next and how it words it is decided here.
 */

/** Seeds asked about per request (the server takes at most this). */
export const ASK_BATCH = 25;
/** Suggestions looked for per request (the server takes at most this). */
export const FIND_BATCH = 10;

/** Last.fm is asked about this many songs a second, at most. */
const ASKS_PER_SECOND = 4;
const SECONDS_PER_SUGGESTION = 0.5;

export function batches<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) {
    out.push(items.slice(at, at + size));
  }
  return out;
}

/** "about 4 minutes" for a first run: songs Last.fm is not yet asked about, then finding `count`. */
export function firstRunEstimate(uncached: number, count: number): string {
  const seconds = uncached / ASKS_PER_SECOND + count * SECONDS_PER_SUGGESTION;
  if (seconds < 45) return "a few seconds";
  if (seconds < 90) return "about a minute";
  return `about ${Math.round(seconds / 60)} minutes`;
}

export function progressLine(phase: "ask" | "find", done: number, total: number, service: string): string {
  return phase === "ask"
    ? `Asking Last.fm about your songs: ${done} / ${total}`
    : `Looking for the songs on ${service}: ${done} / ${total}`;
}

/** Exact suggestions start ticked, likely ones do not. */
export function initialTicks(suggestions: readonly { grade: "exact" | "likely" }[]): boolean[] {
  return suggestions.map((suggestion) => suggestion.grade === "exact");
}

/** "Asked about 25 songs; Last.fm knew 20; 3 not found on TIDAL." */
export function countsLine(asked: number, known: number, missing: number, service: string): string {
  return `Asked about ${asked} song${asked === 1 ? "" : "s"}; Last.fm knew ${known}; ${missing} not found on ${service}.`;
}

/** What `find` has so far in a run. */
export interface FindState {
  /** The previous answer's `next`: where the ranking goes on. */
  skip: number;
  /** Ids of every suggestion shown or added in this run. */
  exclude: readonly string[];
  /** Suggestions found and not yet taken off the list. */
  found: number;
  want: number;
  /** Candidates looked at that the service has no song for. */
  missing: number;
  /** The ranking is used up. */
  exhausted: boolean;
}

export function startFind(want: number): FindState {
  return { skip: 0, exclude: [], found: 0, want, missing: 0, exhausted: false };
}

export interface FindRequest {
  skip: number;
  want: number;
  exclude: string[];
}

/** The next `find` call, or undefined when enough are found or the ranking is used up. */
export function nextFind(state: FindState): FindRequest | undefined {
  const still = state.want - state.found;
  if (state.exhausted || still <= 0) return undefined;
  return { skip: state.skip, want: Math.min(FIND_BATCH, still), exclude: [...state.exclude] };
}

export function afterFind(
  state: FindState,
  answer: { suggestions: readonly { track: { id: string } }[]; missing: number; next: number | null },
): FindState {
  return {
    ...state,
    skip: answer.next ?? state.skip,
    exclude: [...state.exclude, ...answer.suggestions.map((suggestion) => suggestion.track.id)],
    found: state.found + answer.suggestions.length,
    missing: state.missing + answer.missing,
    exhausted: answer.next === null,
  };
}

/** Songs added: they stay out of any further find, and no longer count as on the list. */
export function afterAdd(state: FindState, added: readonly string[], dropped: number): FindState {
  return { ...state, exclude: [...new Set([...state.exclude, ...added])], found: Math.max(0, state.found - dropped) };
}
