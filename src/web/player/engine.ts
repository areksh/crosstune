/**
 * The player: one <audio> element playing the queue (src/ui/player/queue.ts).
 * Each song asks the server for a ticket and plays `/audio/<ticket>`, so the
 * page never sees a Qobuz address. Kept in localStorage so a page reload
 * (a service tab, a tool on another source) resumes where it was. DOM glue;
 * the decisions (skip, previous, time, saved shape) are in src/ui/player/.
 */

import { playerConfig, playerTicket, type Track } from "../api.js";
import { artworkOn } from "../artwork.js";
import {
  endedNext,
  giveUpAfterErrors,
  holdsForInterruption,
  resumeAction,
  serviceWide,
  shownPlaying,
  shownTimes,
  skipNext,
  skipPrevious,
  spaceToggles,
} from "../../ui/player/controls.js";
import { NO_HOLDS, releaseHold, savedPlaying, takeBack, takeHold, type Holds } from "../../ui/player/interruptions.js";
import { playable } from "../../ui/player/playable.js";
import {
  clearUpcoming,
  current,
  moveUpcoming,
  queueItemOf,
  removeCurrent,
  removeUpcoming,
  setRepeat as queueSetRepeat,
  setShuffle as queueSetShuffle,
  startQueue,
  type QueueState,
  type RepeatMode,
  type ShuffleMode,
} from "../../ui/player/queue.js";
import { fromSaved, toSaved } from "../../ui/player/saved.js";

export interface PlayerView {
  state: QueueState;
  playing: boolean;
  position: number;
  duration: number;
  format?: string;
  error?: string;
  volume: number;
}

const SAVE_KEY = "crosstune.player";
const VOLUME_KEY = "crosstune.volume";
const SAVE_EVERY_MS = 5000;
const SKIP_AFTER_ERROR_MS = 2000;

const EMPTY_STATE: QueueState = { items: [], order: [], at: -1, shuffle: "off", repeat: "off" };

let audio: HTMLAudioElement | undefined;
let available = false;
let state: QueueState = EMPTY_STATE;
let format: string | undefined;
let error: string | undefined;
/** Counts song loads, so a slow ticket or a pending skip for an earlier song is dropped. */
let loadToken = 0;
/** Restored paused: the song is opened (and sought to this) on the first play. */
let lazyPosition: number | undefined;
let failures = 0;
/** Where the song being opened will start: until its metadata is in, the audio element's time is the previous song's. */
let pendingStart: number | undefined;
/** Set once the saved queue has been looked at: before that, nothing is saved (an empty state must not erase it). */
let restoreDone = false;
/** Whether the song being opened is to play once open: a reload meanwhile still resumes playing. */
let playIntended = false;
/** An interruption (a preview) is holding the song being opened: it opens, but does not start until given back. */
let holdOpening = false;
/** Whether the song being opened has its ticket (its src set): before that the element still holds the previous song. */
let ticketArrived = false;
/** The interruptions (a preview, Compare) holding the player, and the load the first was taken on. */
let holds: Holds = NO_HOLDS;
let heldLoad = 0;
const listeners: Array<(view: PlayerView) => void> = [];
/** Told when the user takes the player back from an interruption (the preview stops). */
const takeBackListeners: Array<() => void> = [];

function el(): HTMLAudioElement {
  if (audio === undefined) throw new Error("the player is not started");
  return audio;
}

export function playerAvailable(): boolean {
  return available;
}

export function onChange(listener: (view: PlayerView) => void): void {
  listeners.push(listener);
}

export function view(): PlayerView {
  const a = el();
  const item = current(state);
  const loaded = a.getAttribute("src") !== null;
  const duration = loaded && Number.isFinite(a.duration) && a.duration > 0 ? a.duration : (item?.duration ?? 0);
  const times = shownTimes(
    pendingStart,
    { position: loaded ? a.currentTime : (lazyPosition ?? 0), duration },
    item?.duration,
  );
  const out: PlayerView = {
    state,
    playing: shownPlaying({
      opening: pendingStart !== undefined,
      intendsToPlay: playIntended,
      held: holdOpening,
      audioPlaying: !a.paused && loaded,
    }),
    position: times.position,
    duration: times.duration,
    volume: a.volume,
  };
  if (format !== undefined) out.format = format;
  if (error !== undefined) out.error = error;
  return out;
}

function emit(): void {
  const v = view();
  for (const listener of listeners) listener(v);
}

function save(): void {
  if (!restoreDone) return;
  try {
    if (state.at < 0) {
      localStorage.removeItem(SAVE_KEY);
      return;
    }
    const v = view();
    const playing = savedPlaying(holds, heldLoad === loadToken, v.playing);
    localStorage.setItem(SAVE_KEY, JSON.stringify(toSaved(state, v.position, playing, Date.now())));
  } catch {
    // Storage full or refused: the player works, it just does not resume.
  }
}

function changed(): void {
  emit();
  save();
}

function setSession(): void {
  if (!("mediaSession" in navigator)) return;
  const item = current(state);
  if (item === undefined) {
    navigator.mediaSession.metadata = null;
    return;
  }
  const art = artworkOn() && item.image?.startsWith("https://") ? [{ src: item.image }] : [];
  navigator.mediaSession.metadata = new MediaMetadata({
    title: item.title,
    artist: item.artist ?? "",
    album: item.album ?? "",
    artwork: art,
  });
}

function stop(): void {
  loadToken += 1;
  pendingStart = undefined;
  const a = el();
  a.pause();
  a.removeAttribute("src");
  a.load();
  lazyPosition = undefined;
  format = undefined;
}

/** Open the current song, from `startAt` seconds, and play it when `play` is true. */
async function loadCurrent(startAt: number, play: boolean): Promise<void> {
  const item = current(state);
  if (item === undefined) {
    stop();
    error = undefined;
    setSession();
    changed();
    return;
  }
  const token = ++loadToken;
  const a = el();
  a.pause();
  lazyPosition = undefined;
  pendingStart = startAt;
  playIntended = play;
  holdOpening = false;
  ticketArrived = false;
  format = undefined;
  error = undefined;
  setSession();
  emit();
  try {
    const ticket = await playerTicket(item.id);
    if (token !== loadToken) return;
    format = ticket.format.label;
    a.src = ticket.url;
    ticketArrived = true;
    a.addEventListener(
      "loadedmetadata",
      () => {
        if (token !== loadToken) return;
        const at = pendingStart ?? 0;
        pendingStart = undefined;
        if (at > 0) a.currentTime = at;
        changed();
      },
      { once: true },
    );
    // Pressing Play or Pause while it opened changed what it is meant to do.
    if (playIntended && !holdOpening) {
      await a.play().catch(() => {
        // The browser wants a click first (autoplay rules): paused at the position.
      });
    }
    changed();
  } catch (cause) {
    if (token !== loadToken) return;
    const status = (cause as { status?: unknown }).status;
    failed(token, cause instanceof Error ? cause.message : "The song could not be played", serviceWide(typeof status === "number" ? status : undefined));
  }
}

/**
 * Show why, and move on after 2 s, unless too many have failed in a row (the
 * count is reset only once a song plays): every song, or a few when Qobuz
 * itself failed.
 */
function failed(token: number, message: string, serviceFailure = false): void {
  error = message;
  failures += 1;
  changed();
  if (giveUpAfterErrors(failures, state.items.length, serviceFailure)) {
    failures = 0;
    return;
  }
  setTimeout(() => {
    if (token === loadToken) skip(1);
  }, SKIP_AFTER_ERROR_MS);
}

/** Play `tracks` from `startIndex`, keeping the shuffle and repeat the player has. Songs that cannot play are left out. */
export function playList(tracks: Track[], startIndex: number): void {
  if (!available) return;
  const list = tracks.filter(playable);
  const before = tracks.slice(0, Math.max(0, startIndex)).filter(playable).length;
  if (list.length === 0) return;
  takePlayerBack();
  failures = 0;
  state = startQueue(list.map(queueItemOf), before, state.shuffle, state.repeat, Math.random);
  void loadCurrent(0, true);
}

/** Play or pause, as the bar shows it; ends any preview (the user takes the player back). */
export function toggle(): void {
  if (!available || current(state) === undefined) return;
  const shown = view().playing;
  takePlayerBack();
  const a = el();
  if (pendingStart !== undefined) {
    // Opening: change what it does once open. Until its ticket is in, the element holds the previous song.
    playIntended = !shown;
    if (!playIntended) a.pause();
    else if (ticketArrived) void a.play().catch(() => undefined);
    changed();
    return;
  }
  if (lazyPosition !== undefined || a.getAttribute("src") === null) {
    void loadCurrent(lazyPosition ?? 0, true);
    return;
  }
  if (a.paused) void a.play().catch(() => undefined);
  else a.pause();
}

export function skip(direction: 1 | -1): void {
  if (!available || current(state) === undefined) return;
  takePlayerBack();
  const a = el();
  if (direction === 1) {
    const moved = skipNext(state, Math.random);
    if (moved === undefined) {
      a.pause();
      a.currentTime = 0;
      changed();
      return;
    }
    state = moved;
    void loadCurrent(0, true);
    return;
  }
  const result = skipPrevious(state, view().position);
  if (result.restart) {
    seek(0);
    return;
  }
  state = result.state;
  void loadCurrent(0, true);
}

export function seek(seconds: number): void {
  if (current(state) === undefined) return;
  const a = el();
  if (pendingStart !== undefined) {
    pendingStart = Math.max(0, seconds);
  } else if (lazyPosition !== undefined || a.getAttribute("src") === null) {
    lazyPosition = Math.max(0, seconds);
  } else {
    a.currentTime = Math.max(0, seconds);
  }
  changed();
}

export function setVolume(volume: number): void {
  const v = Math.min(1, Math.max(0, volume));
  el().volume = v;
  try {
    localStorage.setItem(VOLUME_KEY, String(v));
  } catch {
    // Not remembered.
  }
  emit();
}

export function setShuffle(mode: ShuffleMode): void {
  state = queueSetShuffle(state, mode, Math.random);
  changed();
}

export function setRepeat(mode: RepeatMode): void {
  state = queueSetRepeat(state, mode);
  changed();
}

export function moveInQueue(from: number, to: number): void {
  state = moveUpcoming(state, from, to);
  changed();
}

export function removeFromQueue(index: number): void {
  state = removeUpcoming(state, index);
  changed();
}

export function clearQueue(): void {
  state = clearUpcoming(state);
  changed();
}

/** Drop the song playing: the next one plays, or nothing when it was the last. */
export function removePlaying(): void {
  const wasPlaying = view().playing;
  state = removeCurrent(state, Math.random);
  void loadCurrent(0, wasPlaying);
}

/** Call `listener` when the user takes the player back from an interruption. */
export function onTakeBack(listener: () => void): void {
  takeBackListeners.push(listener);
}

/** The user plays, pauses or skips: every interruption ends, and none gives the player back later. */
function takePlayerBack(): void {
  if (holds.count === 0) return;
  holds = takeBack(holds);
  holdOpening = false;
  for (const listener of takeBackListeners) listener();
}

/**
 * A preview or a compare takes the sound: pauses the player and returns what
 * gives it back. Holds nest: the player is given back once, when the last
 * lets go, where it was before the first (only if it was playing then).
 */
export function pauseForInterruption(): () => void {
  if (audio === undefined) return () => undefined;
  const a = audio;
  let playingNow = false;
  if (holds.count === 0) {
    const opening = pendingStart !== undefined && playIntended;
    playingNow = holdsForInterruption(!a.paused, opening);
    heldLoad = loadToken;
    if (opening) holdOpening = true;
  }
  holds = takeHold(holds, playingNow);
  const generation = holds.generation;
  a.pause();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const release = releaseHold(holds, generation);
    holds = release.holds;
    if (holds.count > 0) return;
    const action = resumeAction(release.resume, heldLoad === loadToken, ticketArrived);
    if (action === "none") return;
    holdOpening = false;
    // "let-load-play": the load is still waiting for its ticket and plays by itself now.
    if (action === "play") void a.play().catch(() => undefined);
    changed();
  };
}

function onEnded(): void {
  const a = el();
  const moved = endedNext(state, Math.random);
  if (moved === undefined) {
    a.currentTime = 0;
    changed();
    return;
  }
  const before = current(state);
  state = moved;
  if (current(state)?.id === before?.id) {
    // Repeat one (or a queue of one): the same song again.
    a.currentTime = 0;
    void a.play().catch(() => undefined);
    changed();
    return;
  }
  void loadCurrent(0, true);
}

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("input, textarea, select, button, a, summary") !== null;
}

function wireMediaSession(): void {
  if (!("mediaSession" in navigator)) return;
  const set = (action: MediaSessionAction, handler: MediaSessionActionHandler): void => {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      // This browser lacks the action.
    }
  };
  set("play", () => {
    if (!view().playing) toggle();
  });
  set("pause", () => {
    if (view().playing) toggle();
  });
  set("previoustrack", () => skip(-1));
  set("nexttrack", () => skip(1));
  set("seekto", (details) => {
    if (details.seekTime !== undefined) seek(details.seekTime);
  });
}

function updatePositionState(): void {
  if (!("mediaSession" in navigator)) return;
  const v = view();
  if (v.duration > 0 && v.position <= v.duration) {
    try {
      navigator.mediaSession.setPositionState({ duration: v.duration, position: v.position, playbackRate: 1 });
    } catch {
      // Not settable now.
    }
  }
}

/** Start the engine: the audio element, its events, the media keys and the resume. Idempotent. */
export async function startEngine(): Promise<void> {
  if (audio !== undefined) return;
  const a = new Audio();
  a.preload = "auto";
  audio = a;
  try {
    const stored = Number(localStorage.getItem(VOLUME_KEY));
    a.volume = localStorage.getItem(VOLUME_KEY) !== null && Number.isFinite(stored) ? Math.min(1, Math.max(0, stored)) : 1;
  } catch {
    a.volume = 1;
  }
  a.addEventListener("timeupdate", emit);
  a.addEventListener("durationchange", () => {
    emit();
    updatePositionState();
  });
  a.addEventListener("playing", () => {
    // A song plays: the failures in a row are over.
    failures = 0;
  });
  a.addEventListener("play", () => {
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
    changed();
    updatePositionState();
  });
  a.addEventListener("pause", () => {
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    changed();
  });
  a.addEventListener("seeked", () => {
    emit();
    updatePositionState();
  });
  a.addEventListener("ended", onEnded);
  a.addEventListener("error", () => {
    if (a.getAttribute("src") === null) return;
    failed(loadToken, "The song stopped: it could not be read");
  });
  a.addEventListener("volumechange", emit);
  wireMediaSession();
  document.addEventListener("keydown", (event) => {
    const toggles = spaceToggles({
      code: event.code,
      modifier: event.ctrlKey || event.metaKey || event.altKey,
      typing: typing(event.target),
      hasSong: current(state) !== undefined,
      dialogOpen: document.querySelector("dialog[open]") !== null,
    });
    if (toggles) {
      event.preventDefault();
      toggle();
    }
  });
  window.addEventListener("pagehide", save);
  setInterval(() => {
    if (!a.paused) save();
  }, SAVE_EVERY_MS);

  try {
    available = (await playerConfig()).available;
  } catch {
    available = false;
  }
  // The song buttons show only while Qobuz can play (styles.css).
  document.body.classList.toggle("player-on", available);
  if (!available) return;
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SAVE_KEY) ?? "null");
    const saved = fromSaved(raw, Date.now());
    if (saved !== undefined && saved.state.at >= 0) {
      state = saved.state;
      restoreDone = true;
      if (saved.playing) {
        void loadCurrent(saved.position, true);
      } else {
        lazyPosition = saved.position;
        setSession();
        emit();
      }
      return;
    }
  } catch {
    // Unreadable: start empty.
  }
  restoreDone = true;
  emit();
}
