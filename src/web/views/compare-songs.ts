/**
 * Compare songs: placeholder until the compare view is built (it takes the
 * 2 to 6 songs collected in the tray or selected in a playlist).
 */

import type { Track } from "../api.js";
import { openDialog } from "../dialog.js";
import { titleOf } from "../tracks.js";

export function openCompare(tracks: Track[]): void {
  const list = document.createElement("ul");
  for (const track of tracks) {
    const item = document.createElement("li");
    item.textContent = `${titleOf(track)}${track.artist !== undefined ? " — " + track.artist : ""}`;
    list.appendChild(item);
  }
  void openDialog({ title: "Compare songs", body: [list, "Compare is being built."], confirm: "Close", cancel: null });
}
