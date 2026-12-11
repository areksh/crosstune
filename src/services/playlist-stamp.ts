/**
 * What tells one state of a playlist from the next without reading its songs:
 * the service's change mark (Spotify's snapshot id, else when it last
 * changed) with its number of songs. A saved copy of the songs is the
 * playlist as it is only while this is unchanged, and only on a service whose
 * mark moves with every edit (probed live; see each `service.ts`).
 */

import type { Playlist } from "./model.js";
import type { ServiceName } from "./names.js";

/** Whether every add, removal and move changes the service's mark (probed live, 2026-12-11). */
export const STAMP_TRUSTED: Record<ServiceName, boolean> = {
  qobuz: true,
  tidal: true,
  // A read's snapshot id moves on a rename only.
  spotify: false,
};

export function stampOf(playlist: Playlist): string | undefined {
  const mark = playlist.version ?? playlist.updatedAt;
  return mark === undefined ? undefined : `${mark}#${playlist.trackCount ?? "?"}`;
}
