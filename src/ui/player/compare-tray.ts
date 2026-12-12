/** Compare takes 2 to 6 songs. */
export const MAX_COMPARE = 6;

export type TrayTrack = { id: string };

export function addToTray<T extends TrayTrack>(
  tray: readonly T[],
  track: T,
): { tray: T[]; refused?: "full" | "already" } {
  if (tray.some((t) => t.id === track.id)) return { tray: [...tray], refused: "already" };
  if (tray.length >= MAX_COMPARE) return { tray: [...tray], refused: "full" };
  return { tray: [...tray, track] };
}

export function removeFromTray<T extends TrayTrack>(tray: readonly T[], id: string): T[] {
  return tray.filter((t) => t.id !== id);
}
