/**
 * A preview run: songs previewed one after another, each as one or more
 * snippets (src/ui/player/preview.ts). Pure state; the page plays it
 * (src/web/player/preview-player.ts). `skip` says a song is to be passed
 * over: it failed to open, or it is no longer in the playlist's draft.
 */

export interface RunState<T> {
  readonly items: readonly T[];
  /** Index into `items`. */
  readonly song: number;
  /** Index into the current song's snippets. */
  readonly snippet: number;
  /** The current song's snippets (those that fit); 1 until known. */
  readonly snippets: number;
  readonly paused: boolean;
}

export type Skip<T> = (item: T) => boolean;

const never = (): boolean => false;

/** The first index from `from` going `step` whose item is not skipped. */
function find<T>(items: readonly T[], from: number, step: 1 | -1, skip: Skip<T>): number | undefined {
  for (let i = from; i >= 0 && i < items.length; i += step) {
    if (!skip(items[i]!)) return i;
  }
  return undefined;
}

function onSong<T>(s: RunState<T>, song: number): RunState<T> {
  return { ...s, song, snippet: 0, snippets: 1, paused: false };
}

export function startRun<T>(items: readonly T[], skip: Skip<T> = never): RunState<T> | undefined {
  const song = find(items, 0, 1, skip);
  return song === undefined ? undefined : { items, song, snippet: 0, snippets: 1, paused: false };
}

export function withSnippets<T>(s: RunState<T>, count: number): RunState<T> {
  return { ...s, snippets: Math.max(1, count), snippet: Math.min(s.snippet, Math.max(1, count) - 1) };
}

/** The next song; undefined when the run is over. */
export function nextSong<T>(s: RunState<T>, skip: Skip<T> = never): RunState<T> | undefined {
  const song = find(s.items, s.song + 1, 1, skip);
  return song === undefined ? undefined : onSong(s, song);
}

/** The next snippet, past the last one the next song; undefined when the run is over. */
export function nextSnippet<T>(s: RunState<T>, skip: Skip<T> = never): RunState<T> | undefined {
  return s.snippet + 1 < s.snippets ? { ...s, snippet: s.snippet + 1 } : nextSong(s, skip);
}

/** The previous song from its first snippet; on the first song, that song again. */
export function previousSong<T>(s: RunState<T>, skip: Skip<T> = never): RunState<T> {
  return onSong(s, find(s.items, s.song - 1, -1, skip) ?? s.song);
}

export function setPaused<T>(s: RunState<T>, paused: boolean): RunState<T> {
  return { ...s, paused };
}

/** What plays after the current snippet, to load ahead; undefined at the end. */
export function lookAhead<T>(s: RunState<T>, skip: Skip<T> = never): { song: number; snippet: number } | undefined {
  const next = nextSnippet(s, skip);
  return next === undefined ? undefined : { song: next.song, snippet: next.snippet };
}

export function runLabel<T>(s: RunState<T>): string {
  const song = `Song ${s.song + 1} of ${s.items.length}`;
  return s.snippets > 1 ? `${song} · snippet ${s.snippet + 1} of ${s.snippets}` : song;
}
