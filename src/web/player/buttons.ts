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
import { pauseForInterruption, playList, view } from "./engine.js";
import { addToCompare, inTray, onTrayChange, removeFromCompare } from "./tray.js";

const STEP_MS = 50;

let previewAudio: HTMLAudioElement | undefined;
let stepTimer: ReturnType<typeof setInterval> | undefined;
/** Gives the main player back; kept across a replacing preview, so it fires once, at the very end. */
let resumePlayer: (() => void) | undefined;
let previewToken = 0;

function silence(): void {
  previewToken += 1;
  if (stepTimer !== undefined) clearInterval(stepTimer);
  stepTimer = undefined;
  if (previewAudio !== undefined) {
    previewAudio.pause();
    previewAudio.removeAttribute("src");
    previewAudio.load();
  }
}

/** Stop a running preview and give the player back (when the user has not replaced it). */
function endPreview(): void {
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
  const sync = (): void => {
    const on = inTray(track.id);
    compare.setAttribute("aria-pressed", String(on));
    compare.textContent = on ? "In Compare" : "+ Compare";
    compare.setAttribute("aria-label", on ? `Remove ${track.title} from Compare` : `Add ${track.title} to Compare`);
    compare.title = compare.getAttribute("aria-label") ?? "";
  };
  sync();
  onTrayChange(() => {
    if (!compare.isConnected) return false;
    sync();
    return true;
  });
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
