/**
 * The Play, Preview and "+ Compare" buttons on a song row. DOM glue; Preview
 * starts a run of one song in the preview player (./preview-player.ts).
 */

import type { Track } from "../api.js";
import { playable } from "../../ui/player/playable.js";
import { MAX_COMPARE } from "../../ui/player/compare-tray.js";
import { playList } from "./engine.js";
import { dropPreview, startPreviewRun, type PreviewItem } from "./preview-player.js";
import { addToCompare, inTray, onTrayChange, removeFromCompare } from "./tray.js";

let trayWatched = false;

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
 * this song. `origin` is the playlist row it is (for the preview's Keep and
 * Remove).
 */
export function songButtons(track: Track, list: () => Track[], origin?: Omit<PreviewItem, "track">): HTMLElement | undefined {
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
    button("song-preview", "♪", `Preview ${track.title}`, (self) => void startPreviewRun([{ track, ...origin }], self)),
    compare,
  );
  return group;
}
