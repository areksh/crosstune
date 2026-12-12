/**
 * Qobuz API endpoint definitions.
 *
 * These target the private JSON API used by the Qobuz web player. Only the
 * endpoints needed so far are listed; more are added as features need them.
 */

export const BASE_URL = "https://www.qobuz.com/api.json/0.2";

/**
 * A request Qobuz has not answered by then has failed (the same limit as
 * TIDAL's). Without one, a connection that stalls would hang the run.
 */
export const REQUEST_TIMEOUT_MS = 60_000;

export const paths = {
  userLogin: "/user/login",
  oauthCallback: "/oauth/callback",
  trackGet: "/track/get",
  trackGetFileUrl: "/track/getFileUrl",
  // The CMAF streaming pair (session, then the segmented file), signed with
  // the app seed rather than the secret; see audio/cmaf-crypto.ts.
  sessionStart: "/session/start",
  fileUrl: "/file/url",
  favoriteGetUserFavorites: "/favorite/getUserFavorites",
  trackSearch: "/track/search",
  artistSearch: "/artist/search",
  artistPage: "/artist/page",
  artistGetSimilarArtists: "/artist/getSimilarArtists",
  // An artist's releases (albums, EPs, singles, live, compilations), as the
  // Qobuz web player lists them. Undocumented; the parameters (artist_id,
  // release_type, sort, order, limit, offset) and the `{ has_more, items }`
  // response were checked against the live API in November 2026. Its parser
  // also accepts the older artist/get?extra=albums shape (see releases.ts).
  artistGetReleasesList: "/artist/getReleasesList",
  albumSearch: "/album/search",
  albumGet: "/album/get",
  playlistGet: "/playlist/get",
  playlistGetUserPlaylists: "/playlist/getUserPlaylists",
  playlistCreate: "/playlist/create",
  playlistAddTracks: "/playlist/addTracks",
  playlistDeleteTracks: "/playlist/deleteTracks",
  playlistDelete: "/playlist/delete",
  playlistUpdate: "/playlist/update",
  favoriteCreate: "/favorite/create",
  favoriteDelete: "/favorite/delete",
  /**
   * Move playlist entries. Undocumented (used by the web player); its
   * `insert_before` semantics were checked against the live API, see
   * {@link QobuzClient.movePlaylistTracks}.
   */
  playlistUpdateTracksPosition: "/playlist/updateTracksPosition",
} as const;

/** Build the full URL for an endpoint path. */
export function buildUrl(path: string): string {
  return `${BASE_URL}${path}`;
}
