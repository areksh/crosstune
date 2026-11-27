/**
 * The titles of Library health's findings and the line about followed
 * playlists, shared by the CLI's report (src/features/health.ts) and the page
 * (src/ui/health-view.ts). It imports nothing, so the page bundle may import
 * its values without pulling in the server's modules.
 */

/** The findings a report lists, by their key in the report. */
export type FindingKey =
  | "orphans"
  | "partAlbums"
  | "quietArtists"
  | "unfollowedArtists"
  | "doubleAlbums"
  | "emptyPlaylists"
  | "twinPlaylists";

export const HEALTH_TITLES: Record<FindingKey, string> = {
  orphans: "Favourite songs in no playlist",
  partAlbums: "Albums with 3 or more favourite songs, not favourited",
  quietArtists: "Artists you follow with nothing saved",
  unfollowedArtists: "Artists you save a lot but do not follow",
  doubleAlbums: "Albums favourited in two editions",
  emptyPlaylists: "Empty playlists",
  twinPlaylists: "Playlists that are nearly the same",
};

/** That the followed playlists were not read; "" when there are none. */
export function followedText(total: number): string {
  if (total === 0) return "";
  return total === 1
    ? "1 playlist you follow was not read; songs only in it are listed as in no playlist."
    : `${total} playlists you follow were not read; songs only in them are listed as in no playlist.`;
}
