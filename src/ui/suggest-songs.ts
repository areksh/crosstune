/**
 * Suggest songs on the page: the DOM-free parts. The page drives a run in
 * batches (choose seeds, ask Last.fm about them, find the suggestions on the
 * service); what it sends next and how it words it is decided here.
 */

/** Seeds asked about per request (the server takes at most this). */
export const ASK_BATCH = 25;
/** Suggestions looked for per request (the server takes at most this). */
export const FIND_BATCH = 10;

const SECONDS_PER_SUGGESTION = 0.5;

export function batches<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) {
    out.push(items.slice(at, at + size));
  }
  return out;
}

/** "about 4 minutes" for a first run: songs the source is not yet asked about (at `perSecond`), then finding `count`. */
export function firstRunEstimate(uncached: number, count: number, perSecond: number): string {
  const seconds = uncached / perSecond + count * SECONDS_PER_SUGGESTION;
  if (seconds < 45) return "a few seconds";
  if (seconds < 90) return "about a minute";
  return `about ${Math.round(seconds / 60)} minutes`;
}

/** `source` is the chosen source's name ("Last.fm", "ListenBrainz"). */
export function progressLine(phase: "ask" | "find", done: number, total: number, service: string, source: string): string {
  return phase === "ask"
    ? `Asking ${source} about your songs: ${done} / ${total}`
    : `Looking for the songs on ${service}: ${done} / ${total}`;
}

/** Exact suggestions start ticked, likely ones do not. */
export function initialTicks(suggestions: readonly { grade: "exact" | "likely" }[]): boolean[] {
  return suggestions.map((suggestion) => suggestion.grade === "exact");
}

/** "Asked about 25 songs; Last.fm knew 20; 3 not found on TIDAL." */
export function countsLine(asked: number, known: number, missing: number, service: string, source: string): string {
  return `Asked about ${asked} song${asked === 1 ? "" : "s"}; ${source} knew ${known}; ${missing} not found on ${service}.`;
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

/** Where a run is. Stop ends the phase it is pressed in, not the run. */
export type Phase = "asking" | "finding" | "done";

export interface Control {
  phase: Phase;
  /** Stop was pressed in this phase. */
  stopped: boolean;
}

export const startControl = (phase: Phase = "asking"): Control => ({ phase, stopped: false });

export const pressStop = (control: Control): Control => ({ ...control, stopped: true });

/**
 * The phase after this one ends (finished, stopped or failed): asking goes on
 * to finding, but only when Last.fm knew some of the songs asked about;
 * finding ends the run. The new phase starts not stopped.
 */
export function nextPhase(control: Control, known: number): Control {
  return control.phase === "asking" && known > 0 ? startControl("finding") : startControl("done");
}

/** What decides whether "Go on" is offered. */
export interface GoOnInput {
  /** Seeds whose ask batch succeeded. */
  answered: number;
  /** Seeds Last.fm knew. */
  known: number;
  find: FindState;
  /** The last find ended in an error or a Stop, not by itself. */
  interrupted: boolean;
  /** The chosen source was found switched off mid-run. */
  sourceOff: boolean;
}

/** "Go on" resumes finding: offered only when it can return something. */
export function canGoOn(input: GoOnInput): boolean {
  return !input.sourceOff && input.interrupted && input.answered > 0 && input.known > 0 && nextFind(input.find) !== undefined;
}

/** Whether an error from the server says the chosen source is off. */
export function isSourceOff(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "source-off";
}

/** Both errors of a run, when a failed ask batch is followed by a failed find batch. */
export function joinErrors(first: string | undefined, second: string): string {
  return first === undefined || first === second ? second : `${first} ${second}`;
}
