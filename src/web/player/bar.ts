/**
 * The player bar along the bottom of every page, and its queue panel.
 * DOM glue over the engine (./engine.ts); what it shows is the engine's view.
 */

import { current, upcoming, type RepeatMode, type ShuffleMode } from "../../ui/player/queue.js";
import { formatTime } from "../../ui/player/controls.js";
import { coverSlot } from "../artwork.js";
import { openCompare } from "../views/compare-songs.js";
import { onTrayChange, trayTracks } from "./tray.js";
import { onPreviewChange, previewRunning } from "./preview-player.js";
import { el } from "../dom.js";
import { enableDrag } from "../drag-list.js";
import {
  clearQueue,
  moveInQueue,
  onChange,
  removeFromQueue,
  removePlaying,
  seek,
  setRepeat,
  setShuffle,
  setVolume,
  skip,
  startEngine,
  toggle,
  playerAvailable,
  type PlayerView,
} from "./engine.js";

const SHUFFLE_NEXT: Record<ShuffleMode, ShuffleMode> = { off: "songs", songs: "artists", artists: "off" };
const REPEAT_NEXT: Record<RepeatMode, RepeatMode> = { off: "queue", queue: "one", one: "off" };
const SHUFFLE_TEXT: Record<ShuffleMode, string> = { off: "Shuffle", songs: "Shuffle: songs", artists: "Shuffle: artists" };
const REPEAT_TEXT: Record<RepeatMode, string> = { off: "Repeat", queue: "Repeat: queue", one: "Repeat: one" };

/** Whether the bar has ever had a song this page: once shown it stays, saying nothing plays. */
let shown = false;
let scrubbing = false;
/** What was last drawn, so a timeupdate does not redraw the cover or the queue. */
let lastItemId: string | undefined;
let lastState: unknown;
let lastView: PlayerView | undefined;

/** The bar shows once it has had a song, or while songs are previewed (then only the preview bar, if nothing else). */
function showBar(): void {
  const previewing = previewRunning();
  const on = shown || previewing;
  el("player-bar").hidden = !on;
  el("pb-row").hidden = !shown;
  document.body.classList.toggle("has-player", on);
}

function render(view: PlayerView): void {
  const bar = el("player-bar");
  lastView = view;
  const item = current(view.state);
  const collected = trayTracks().length;
  const chip = el("pb-compare");
  chip.hidden = collected === 0;
  chip.textContent = `Compare (${collected})`;
  chip.setAttribute("aria-label", `Compare, ${collected} song${collected === 1 ? "" : "s"} collected`);
  // The tray alone can show the bar: songs collected before anything plays.
  if (item !== undefined || collected > 0) shown = true;
  showBar();
  if (!shown) return;
  bar.classList.toggle("is-empty", item === undefined);

  el("pb-play").textContent = view.playing ? "⏸︎" : "▶︎";
  el("pb-play").setAttribute("aria-label", view.playing ? "Pause" : "Play");
  el("pb-title").textContent = item?.title ?? "Nothing playing";
  el("pb-meta").textContent = [item?.artist, item?.album].filter((part) => part !== undefined && part !== "").join(" · ");
  const cover = el("pb-cover");
  if (lastItemId !== item?.id) {
    cover.replaceChildren(coverSlot(item?.image, item?.album ?? item?.title));
  }
  const format = el("pb-format");
  format.textContent = view.format ?? "";
  format.hidden = view.format === undefined || item === undefined;
  const error = el("pb-error");
  error.textContent = view.error ?? "";
  error.hidden = view.error === undefined;

  const seekBar = el<HTMLInputElement>("pb-seek");
  seekBar.max = String(Math.max(1, Math.floor(view.duration)));
  seekBar.disabled = item === undefined;
  if (!scrubbing) {
    seekBar.value = String(Math.floor(view.position));
    el("pb-time").textContent = `${formatTime(view.position)} / ${formatTime(view.duration)}`;
  }
  const volume = el<HTMLInputElement>("pb-volume");
  if (document.activeElement !== volume) volume.value = String(view.volume);

  const shuffle = el("pb-shuffle");
  shuffle.textContent = SHUFFLE_TEXT[view.state.shuffle];
  shuffle.setAttribute("aria-pressed", String(view.state.shuffle !== "off"));
  const repeat = el("pb-repeat");
  repeat.textContent = REPEAT_TEXT[view.state.repeat];
  repeat.setAttribute("aria-pressed", String(view.state.repeat !== "off"));
  for (const id of ["pb-prev", "pb-play", "pb-next"]) el<HTMLButtonElement>(id).disabled = item === undefined;

  lastItemId = item?.id;
  if (lastState !== view.state) renderQueue(view);
  lastState = view.state;
}

function renderQueue(view: PlayerView): void {
  const now = current(view.state);
  const playing = el("pq-now");
  playing.replaceChildren();
  if (now !== undefined) {
    const text = document.createElement("span");
    text.className = "q-text";
    text.textContent = `${now.title}${now.artist ? " — " + now.artist : ""}`;
    const remove = document.createElement("button");
    remove.className = "secondary small";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${now.title} from the queue`);
    remove.addEventListener("click", removePlaying);
    playing.append(text, remove);
  }
  const rest = upcoming(view.state);
  el("pq-count").textContent = rest.length === 1 ? "1 song to come" : `${rest.length} songs to come`;
  el<HTMLButtonElement>("pq-clear").disabled = rest.length === 0;
  const list = el("pq-list");
  list.replaceChildren(
    ...rest.map((song, i) => {
      const row = document.createElement("li");
      row.className = "q-row";
      row.dataset["i"] = String(i);
      const handle = document.createElement("span");
      handle.className = "q-handle";
      handle.textContent = "☰";
      handle.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.className = "q-text";
      text.textContent = `${song.title}${song.artist ? " — " + song.artist : ""}`;
      const remove = document.createElement("button");
      remove.className = "secondary small";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${song.title} from the queue`);
      remove.addEventListener("click", () => removeFromQueue(i));
      row.append(handle, text, remove);
      return row;
    }),
  );
}

function toggleQueue(open?: boolean): void {
  const panel = el("player-queue");
  panel.hidden = open === undefined ? !panel.hidden : !open;
  el("pb-queue").setAttribute("aria-expanded", String(!panel.hidden));
}

/** Wire the bar and start the engine (which resumes a saved queue). */
export async function initPlayer(): Promise<void> {
  const seekBar = el<HTMLInputElement>("pb-seek");
  el("pb-play").addEventListener("click", toggle);
  el("pb-prev").addEventListener("click", () => skip(-1));
  el("pb-next").addEventListener("click", () => skip(1));
  seekBar.addEventListener("input", () => {
    scrubbing = true;
    el("pb-time").textContent = `${formatTime(Number(seekBar.value))} / ${formatTime(Number(seekBar.max))}`;
  });
  seekBar.addEventListener("change", () => {
    scrubbing = false;
    seek(Number(seekBar.value));
  });
  el<HTMLInputElement>("pb-volume").addEventListener("input", (event) => {
    setVolume(Number((event.target as HTMLInputElement).value));
  });
  let shuffle: ShuffleMode = "off";
  let repeat: RepeatMode = "off";
  onChange((view) => {
    shuffle = view.state.shuffle;
    repeat = view.state.repeat;
    render(view);
  });
  el("pb-shuffle").addEventListener("click", () => setShuffle(SHUFFLE_NEXT[shuffle]));
  el("pb-repeat").addEventListener("click", () => setRepeat(REPEAT_NEXT[repeat]));
  el("pb-compare").addEventListener("click", () => openCompare(trayTracks()));
  onTrayChange(() => {
    if (lastView !== undefined) render(lastView);
  });
  onPreviewChange(showBar);
  el("pb-queue").addEventListener("click", () => toggleQueue());
  el("pq-close").addEventListener("click", () => toggleQueue(false));
  el("pq-clear").addEventListener("click", clearQueue);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !el("player-queue").hidden) toggleQueue(false);
  });
  enableDrag({
    list: el("pq-list"),
    row: ".q-row",
    handle: ".q-handle",
    enabled: () => true,
    rowsToDrag: (row) => [row],
    onDrop: (rows, index) => {
      const from = Number(rows[0]?.dataset["i"]);
      if (Number.isInteger(from)) moveInQueue(from, index > from ? index - 1 : index);
    },
  });
  const sync = (): void => {
    document.body.style.setProperty("--player-h", `${el("player-bar").offsetHeight}px`);
  };
  new ResizeObserver(sync).observe(el("player-bar"));
  await startEngine();
  if (!playerAvailable()) el("player-bar").hidden = true;
}
