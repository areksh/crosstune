/**
 * The Play, Preview and "+ Compare" buttons on a song row, and the preview
 * player (a second <audio> element: a short stretch of the song, faded in and
 * out, the main player paused meanwhile). DOM glue; the window and the fade
 * are in src/ui/player/preview.ts.
 */

import { playerConfig, playerTicket, type Track } from "../api.js";
import { previewGain, previewWindow, type PreviewWindow } from "../../ui/player/preview.js";
import { playable } from "../../ui/player/playable.js";
import { MAX_COMPARE } from "../../ui/player/compare-tray.js";
import { onTakeBack, pauseForInterruption, playList, view } from "./engine.js";
import { addToCompare, inTray, onTrayChange, removeFromCompare } from "./tray.js";

const STEP_MS = 50;

let previewAudio: HTMLAudioElement | undefined;
let stepTimer: ReturnType<typeof setInterval> | undefined;
/** Gives the main player back; kept across a replacing preview, so it fires once, at the very end. */
let resumePlayer: (() => void) | undefined;
let previewToken = 0;
/** The Preview button waiting for its audio to start. */
let busyButton: HTMLElement | undefined;
let trayWatched = false;

function setBusy(button: HTMLElement | undefined): void {
  busyButton?.removeAttribute("aria-busy");
  busyButton = button;
  button?.setAttribute("aria-busy", "true");
}

/** Show the tray on a "+ Compare" button: its song is on `data-track-id`, its title on `data-title`. */
function showTrayState(compare: HTMLElement): void {
  const id = compare.dataset["trackId"] ?? "";
  const title = compare.dataset["title"] ?? "";
  const on = inTray(id);
  const label = on ? `Remove ${title} from Compare` : `Add ${title} to Compare`;
  compare.setAttribute("aria-pressed", String(on));
  compare.textContent = on ? "In Compare" : "+ Compare";
  compare.setAttribute("aria-label", label);
  compare.title = label;
}

/** One subscription for every row: a tray change refreshes whichever "+ Compare" buttons are on the page. */
function watchTray(): void {
  if (trayWatched) return;
  trayWatched = true;
  onTrayChange(() => {
    document.querySelectorAll<HTMLElement>(".song-compare").forEach(showTrayState);
  });
}

function silence(): void {
  previewToken += 1;
  setBusy(undefined);
  if (stepTimer !== undefined) clearInterval(stepTimer);
  stepTimer = undefined;
  if (previewAudio !== undefined) {
    previewAudio.pause();
    previewAudio.removeAttribute("src");
    previewAudio.load();
  }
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
function dropPreview(): void {
  silence();
  resumePlayer = undefined;
}

// The bar's Play, Next and Previous, Space and the media keys take the player back: the preview stops.
onTakeBack(dropPreview);

function mainVolume(): number {
  try {
    return view().volume;
  } catch {
    return 1;
  }
}

async function preview(track: Track, button: HTMLElement): Promise<void> {
  silence();
  resumePlayer ??= pauseForInterruption();
  const token = previewToken;
  setBusy(button);
  const a = (previewAudio ??= new Audio());
  a.volume = 0;
  try {
    const [config, ticket] = await Promise.all([playerConfig(), playerTicket(track.id)]);
    if (token !== previewToken) return;
    a.src = ticket.url;
    await new Promise<void>((resolve, reject) => {
      a.addEventListener("loadedmetadata", () => resolve(), { once: true });
      a.addEventListener("error", () => reject(new Error("The preview could not be read")), { once: true });
    });
    if (token !== previewToken) return;
    const duration = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : track.duration;
    const window: PreviewWindow = previewWindow(duration, config.previewStartSeconds, config.previewLengthSeconds);
    a.currentTime = window.from;
    await a.play();
    if (token !== previewToken) return;
    setBusy(undefined);
    const tick = (): void => {
      if (token !== previewToken) return;
      if (a.currentTime >= window.to || a.ended) {
        endPreview();
        return;
      }
      a.volume = Math.min(1, mainVolume() * previewGain(a.currentTime, window));
    };
    stepTimer = setInterval(tick, STEP_MS);
  } catch (cause) {
    if (token !== previewToken) return;
    endPreview();
    flash(button, cause instanceof Error ? cause.message : "The preview could not be played");
  }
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

function button(className: string, text: string, label: string, onClick: (self: HTMLButtonElement) => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `secondary small song-btn ${className}`;
  b.textContent = text;
  b.setAttribute("aria-label", label);
  b.title = label;
  b.addEventListener("click", (event) => {
    // Rows are labels: a click must not tick the row's checkbox.
    event.preventDefault();
    event.stopPropagation();
    onClick(b);
  });
  return b;
}

/**
 * Play, Preview and "+ Compare" for a song row; undefined for a song that
 * cannot play here. `list` is the list the song is in: Play queues it from
 * this song.
 */
export function songButtons(track: Track, list: () => Track[]): HTMLElement | undefined {
  if (!playable(track)) return undefined;
  const group = document.createElement("span");
  group.className = "song-btns";
  const compare = button("song-compare", "+ Compare", `Add ${track.title} to Compare`, (self) => {
    if (inTray(track.id)) {
      removeFromCompare(track.id);
      return;
    }
    const refused = addToCompare(track);
    if (refused === "full") flash(self, `Compare holds ${MAX_COMPARE} songs`);
  });
  compare.dataset["trackId"] = track.id;
  compare.dataset["title"] = track.title;
  showTrayState(compare);
  watchTray();
  group.append(
    button("song-play", "▶︎", `Play ${track.title}`, () => {
      dropPreview();
      const tracks = list();
      const index = tracks.findIndex((t) => t.id === track.id);
      playList(index >= 0 ? tracks : [track], Math.max(0, index));
    }),
    button("song-preview", "♪", `Preview ${track.title}`, (self) => void preview(track, self)),
    compare,
  );
  return group;
}
