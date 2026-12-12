/**
 * The preview player: songs previewed one after another, each as one or more
 * snippets faded in and out, the main player held paused for the whole run
 * and given back at its end (./engine.ts pauseForInterruption). Two <audio>
 * elements take turns: while one plays a snippet, the other is opened and
 * set at the next, so the change is quick. The preview bar (#preview-bar)
 * shows the run. DOM glue; where the snippets fall is
 * src/ui/player/preview.ts and the run's state src/ui/player/preview-run.ts.
 */

import { playerConfig, playerTicket, type PlayerConfig, type Track } from "../api.js";
import type { EntryId } from "../../services/ids.js";
import { previewGain, previewWindows, type PreviewWindow } from "../../ui/player/preview.js";
import {
  lookAhead,
  nextSnippet,
  nextSong,
  previousSong,
  runLabel,
  setPaused,
  startRun,
  withSnippets,
  type RunState,
} from "../../ui/player/preview-run.js";
import { el } from "../dom.js";
import { onTakeBack, pauseForInterruption, view } from "./engine.js";

const STEP_MS = 50;
const NOTE_MS = 4000;

/** A song in a run, with the playlist row it came from (for Keep and Remove). */
export interface PreviewItem {
  track: Track;
  playlistId?: string;
  entryId?: EntryId;
}

/** The playlist open in the editor: it removes a song from its draft and shows which one is previewed. */
export interface PreviewHost {
  playlistId: string;
  /** The playlist is the user's own. */
  canRemove: boolean;
  /** The entry is in the draft now, and is still this song. */
  has(entryId: EntryId, trackId: string): boolean;
  /** Whether it was taken out (not while the editor is busy). */
  remove(entryId: EntryId): boolean;
  highlight(entryId: EntryId | undefined): void;
}

/** One audio element and what it holds. */
interface Deck {
  audio: HTMLAudioElement;
  /** The song (index into the run) and snippet it is set at, once ready. */
  song?: number;
  snippet?: number;
  url?: string;
  ready?: Promise<void>;
  /** Bumped by every prepare and clear: an older prepare that finds it changed leaves the element alone. */
  generation: number;
  /** Takes the listeners of the prepare under way off the element. */
  abort?: AbortController;
}

/** What an outdated prepare rejects with: not a failure of the song. */
const STALE = new Error("stale");

/** Set once the current snippet has started to play (a pause before then reopens it on resume). */
let started = false;

let run: RunState<PreviewItem> | undefined;
let config: PlayerConfig | undefined;
let host: PreviewHost | undefined;
/** Gives the main player back; kept across a replacing run, so it fires once, at the very end. */
let resumePlayer: (() => void) | undefined;
/** Bumped on every change of what plays: an await that finds it changed stops. */
let token = 0;
let stepTimer: ReturnType<typeof setInterval> | undefined;
let noteTimer: ReturnType<typeof setTimeout> | undefined;
let decks: [Deck, Deck] | undefined;
let playing: 0 | 1 = 0;
/** The window playing now. */
let snippetWindow: PreviewWindow | undefined;
const failed = new Set<PreviewItem>();
const tickets = new Map<string, Promise<string>>();
const windows = new Map<PreviewItem, PreviewWindow[]>();
/** The button a run of one was started from: it says why when the song cannot preview. */
let origin: HTMLElement | undefined;
const listeners: (() => void)[] = [];
let wired = false;

function hostOf(item: PreviewItem): PreviewHost | undefined {
  return host !== undefined && item.playlistId !== undefined && host.playlistId === item.playlistId ? host : undefined;
}

/** Passed over: it failed to open, or it is no longer in its playlist's draft. */
function skip(item: PreviewItem): boolean {
  if (failed.has(item)) return true;
  const h = hostOf(item);
  return h !== undefined && item.entryId !== undefined && !h.has(item.entryId, item.track.id);
}

/** Keep and Remove: only for a row of the user's own playlist, open now, still in its draft. */
function canDecide(item: PreviewItem): boolean {
  const h = hostOf(item);
  return h !== undefined && h.canRemove && item.entryId !== undefined && h.has(item.entryId, item.track.id);
}

function currentItem(): PreviewItem | undefined {
  return run === undefined ? undefined : run.items[run.song];
}

function mainVolume(): number {
  try {
    return view().volume;
  } catch {
    return 1;
  }
}

function deckPair(): [Deck, Deck] {
  return (decks ??= [
    { audio: new Audio(), generation: 0 },
    { audio: new Audio(), generation: 0 },
  ]);
}

function clear(deck: Deck): void {
  deck.generation += 1;
  deck.abort?.abort();
  deck.abort = undefined;
  deck.audio.pause();
  deck.audio.removeAttribute("src");
  deck.audio.load();
  deck.song = undefined;
  deck.snippet = undefined;
  deck.url = undefined;
  deck.ready = undefined;
}

function stopTimer(): void {
  if (stepTimer !== undefined) clearInterval(stepTimer);
  stepTimer = undefined;
}

function ticketFor(track: Track): Promise<string> {
  let ticket = tickets.get(track.id);
  if (ticket === undefined) {
    ticket = playerTicket(track.id).then((t) => t.url);
    tickets.set(track.id, ticket);
  }
  return ticket;
}

function windowsFor(item: PreviewItem, duration: number | undefined): PreviewWindow[] {
  const c = config!;
  const known = windows.get(item);
  if (known !== undefined && duration === undefined) return known;
  const ws = previewWindows(duration ?? item.track.duration, c.previewStartSeconds, c.previewLengthSeconds, c.previewCount, c.previewEverySeconds);
  windows.set(item, ws);
  return ws;
}

/** Open `deck` at the song and snippet given, silent and paused. */
function prepare(deck: Deck, song: number, snippet: number): Promise<void> {
  const item = run!.items[song]!;
  deck.song = song;
  deck.snippet = snippet;
  const generation = ++deck.generation;
  deck.abort?.abort();
  const abort = new AbortController();
  deck.abort = abort;
  deck.ready = (async () => {
    const url = await ticketFor(item.track);
    if (generation !== deck.generation) throw STALE;
    const a = deck.audio;
    a.volume = 0;
    if (deck.url !== url) {
      deck.url = url;
      a.src = url;
      await new Promise<void>((resolve, reject) => {
        const { signal } = abort;
        signal.addEventListener("abort", () => reject(STALE), { once: true });
        a.addEventListener("loadedmetadata", () => resolve(), { once: true, signal });
        a.addEventListener("error", () => reject(new Error("The preview could not be read")), { once: true, signal });
      });
      abort.abort();
      if (generation !== deck.generation) throw STALE;
    }
    const duration = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : undefined;
    const ws = windowsFor(item, duration);
    a.currentTime = (ws[snippet] ?? ws[0]!).from;
  })();
  return deck.ready;
}

/** Play what the run points at now. */
async function playCurrent(): Promise<void> {
  if (run === undefined) return;
  stopTimer();
  const mine = ++token;
  started = false;
  snippetWindow = undefined;
  const item = currentItem()!;
  const setAt = (d: Deck): boolean => d.song === run!.song && d.snippet === run!.snippet && d.ready !== undefined;
  // The deck set ahead at this very snippet takes over; otherwise the one playing opens it.
  if (setAt(deckPair()[playing === 0 ? 1 : 0])) playing = playing === 0 ? 1 : 0;
  const deck = deckPair()[playing];
  deckPair()[playing === 0 ? 1 : 0].audio.pause();
  render();
  try {
    if (!setAt(deck)) {
      deck.audio.pause();
      void prepare(deck, run.song, run.snippet);
    }
    await deck.ready;
    if (mine !== token || run === undefined) return;
    const a2 = deck.audio;
    const duration = Number.isFinite(a2.duration) && a2.duration > 0 ? a2.duration : undefined;
    const ws = windowsFor(item, duration);
    run = withSnippets(run, ws.length);
    const w = ws[run.snippet]!;
    if (Math.abs(a2.currentTime - w.from) > 0.25) a2.currentTime = w.from;
    snippetWindow = w;
    render();
    if (run.paused) return;
    await a2.play();
    if (mine !== token) return;
    started = true;
    origin?.removeAttribute("aria-busy");
    startTimer(mine, deck);
    void loadAhead(mine);
  } catch (cause) {
    if (mine !== token || run === undefined || cause === STALE) return;
    // Paused while it was starting: the song is fine, it starts again on resume.
    if (run.paused || (cause instanceof DOMException && cause.name === "AbortError")) {
      render();
      return;
    }
    failed.add(item);
    const message = cause instanceof Error ? cause.message : "The preview could not be played";
    note(`${item.track.title}: ${message}`);
    if (origin !== undefined) flash(origin, message);
    clear(deck);
    advance(nextSong(run, skip));
  }
}

function startTimer(mine: number, deck: Deck): void {
  stopTimer();
  const a = deck.audio;
  stepTimer = setInterval(() => {
    if (mine !== token || snippetWindow === undefined || run === undefined) return;
    if (a.currentTime >= snippetWindow.to || a.ended) {
      advance(nextSnippet(run, skip));
      return;
    }
    a.volume = Math.min(1, mainVolume() * previewGain(a.currentTime, snippetWindow));
  }, STEP_MS);
}

/** Set the idle deck at what plays next. */
async function loadAhead(mine: number): Promise<void> {
  if (run === undefined) return;
  const next = lookAhead(run, skip);
  if (next === undefined) return;
  const idle = deckPair()[playing === 0 ? 1 : 0];
  if (idle.song === next.song && idle.snippet === next.snippet) return;
  try {
    await prepare(idle, next.song, next.snippet);
  } catch (cause) {
    // Tried again when it is reached; it is skipped then if it still fails. A stale prepare leaves the deck to the newer one.
    if (cause !== STALE && mine === token) clear(idle);
  }
}

/** Go to `next`, or end the run when there is none. */
function advance(next: RunState<PreviewItem> | undefined): void {
  if (next === undefined) {
    endPreview();
    return;
  }
  const songChanged = run === undefined || next.song !== run.song;
  run = next;
  if (songChanged) showHighlight();
  void playCurrent();
}

function showHighlight(): void {
  const item = currentItem();
  host?.highlight(item !== undefined && hostOf(item) !== undefined ? item.entryId : undefined);
}

function note(text: string): void {
  const node = el("pv-note");
  node.textContent = text;
  node.hidden = false;
  if (noteTimer !== undefined) clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    node.hidden = true;
  }, NOTE_MS);
}

function flash(button: HTMLElement, message: string): void {
  const before = button.title;
  button.title = message;
  button.classList.add("song-btn-note");
  setTimeout(() => {
    button.title = before;
    button.classList.remove("song-btn-note");
  }, 2500);
}

function render(): void {
  const bar = el("preview-bar");
  const item = currentItem();
  bar.hidden = run === undefined || item === undefined;
  if (run === undefined || item === undefined) return;
  el("pv-title").textContent = item.track.title;
  el("pv-meta").textContent = [item.track.artist, runLabel(run)].filter((part) => part !== undefined && part !== "").join(" · ");
  const play = el("pv-play");
  play.textContent = run.paused ? "▶︎" : "⏸︎";
  play.setAttribute("aria-label", run.paused ? "Resume preview" : "Pause preview");
  play.title = play.getAttribute("aria-label")!;
  const decide = canDecide(item);
  el("pv-keep").hidden = !decide;
  el("pv-remove").hidden = !decide;
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** Stop everything that sounds or loads; the hold on the player is left as it is. */
function silence(): void {
  token += 1;
  stopTimer();
  if (decks !== undefined) decks.forEach(clear);
  host?.highlight(undefined);
  run = undefined;
  snippetWindow = undefined;
  origin?.removeAttribute("aria-busy");
  origin = undefined;
  failed.clear();
  tickets.clear();
  windows.clear();
  if (wired) render();
  notify();
}

/**
 * Stop a running preview and let go of its hold on the player: the player is
 * given back unless something else (Compare) holds it too, which then gives
 * it back when it closes.
 */
export function endPreview(): void {
  silence();
  const resume = resumePlayer;
  resumePlayer = undefined;
  resume?.();
}

/** Stop a running preview without giving the player back: something else is about to play. */
export function dropPreview(): void {
  silence();
  resumePlayer = undefined;
}

export function previewRunning(): boolean {
  return run !== undefined;
}

export function onPreviewChange(listener: () => void): void {
  listeners.push(listener);
}

/** The playlist open in the editor, or undefined when none is. */
export function setPreviewHost(next: PreviewHost | undefined): void {
  if (host !== undefined && host !== next) host.highlight(undefined);
  host = next;
  if (run === undefined) return;
  showHighlight();
  render();
}

/**
 * Preview `items` one after another (a run of one for a row's ♪ button,
 * which then shows why its song cannot preview). Replaces a run that plays.
 */
export async function startPreviewRun(items: PreviewItem[], button?: HTMLElement): Promise<void> {
  wire();
  silence();
  resumePlayer ??= pauseForInterruption();
  const mine = token;
  origin = button;
  button?.setAttribute("aria-busy", "true");
  try {
    config = await playerConfig();
  } catch (cause) {
    if (mine !== token) return;
    if (button !== undefined) flash(button, cause instanceof Error ? cause.message : "The preview could not be played");
    endPreview();
    return;
  }
  if (mine !== token) return;
  const first = startRun(items, skip);
  if (first === undefined) {
    endPreview();
    return;
  }
  run = first;
  notify();
  showHighlight();
  void playCurrent();
}

function togglePause(): void {
  if (run === undefined) return;
  const deck = deckPair()[playing];
  if (run.paused) {
    run = setPaused(run, false);
    if (!started || snippetWindow === undefined || deck.audio.getAttribute("src") === null) {
      void playCurrent();
    } else {
      const mine = token;
      void deck.audio.play().then(() => startTimer(mine, deck), () => void playCurrent());
    }
  } else {
    run = setPaused(run, true);
    stopTimer();
    deck.audio.pause();
  }
  render();
}

function decide(remove: boolean): void {
  const item = currentItem();
  if (run === undefined || item === undefined || !canDecide(item)) return;
  const next = nextSong(run, (other) => other === item || skip(other));
  // The editor may be busy (saving, copying): then nothing was removed, and the song stays.
  if (remove && !hostOf(item)!.remove(item.entryId!)) {
    note("The playlist is busy: try Remove again in a moment");
    return;
  }
  advance(next);
}

/** Wire the bar's buttons, once. */
function wire(): void {
  if (wired) return;
  wired = true;
  el("pv-prev").addEventListener("click", () => run !== undefined && advance(previousSong(run, skip)));
  el("pv-next").addEventListener("click", () => run !== undefined && advance(nextSong(run, skip)));
  el("pv-play").addEventListener("click", togglePause);
  el("pv-stop").addEventListener("click", endPreview);
  el("pv-keep").addEventListener("click", () => decide(false));
  el("pv-remove").addEventListener("click", () => decide(true));
}

// The bar's Play, Next and Previous, Space and the media keys take the player back: the run stops.
onTakeBack(dropPreview);
