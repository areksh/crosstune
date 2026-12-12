import { serviceOf } from "../../services/ids.js";

/** Whether a song can be played here: a Qobuz song that Qobuz does not mark as not streamable. */
export function playable(track: { id: string; streamable?: boolean }): boolean {
  if (track.streamable === false) return false;
  try {
    return serviceOf(track.id as Parameters<typeof serviceOf>[0]) === "qobuz";
  } catch {
    return false;
  }
}
