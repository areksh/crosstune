/**
 * Qobuz API client.
 *
 * Wires the pieces together: extract bundle tokens, validate an app secret,
 * sign in, and make authenticated requests. The HTTP boundary (`fetch`) and the
 * clock (`now`) are injectable so the client can be tested deterministically
 * without live network access.
 */

import { CMAF_FALLBACK_SEED, cmafRequestSig } from "./audio/cmaf-crypto.js";
import { parseLoginResponse, type UserSession } from "./auth.js";
import { fetchBundleTokens, type BundleTokens } from "./bundle.js";
import { buildUrl, paths, REQUEST_TIMEOUT_MS } from "./endpoints.js";
import { QobuzError } from "./errors.js";
import {
  parseAlbumDetails,
  parseAlbumReleaseDate,
  parseAlbums,
  parseAlbumsPage,
  parseArtistPage,
  parseArtistPageTracks,
  parseArtists,
  parseArtistsPage,
  parsePlaylist,
  parsePlaylistsPage,
  parseAlbumTracks,
  parseTrackDetails,
  parseTracks,
  parseTracksPage,
  type Album,
  type Artist,
  type Playlist,
  type Track,
  type TracksPage,
} from "./models.js";
import { parseReleasesPage, type ArtistReleases, type Release } from "./releases.js";
import { signGetFileUrl, signRequest, signSearch } from "./signing.js";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0";

/** A known public track used to probe whether an app secret is valid. */
const SECRET_PROBE_TRACK_ID = 5966783;

/**
 * Maximum number of track ids to send in a single playlist/favourites mutation.
 * Qobuz rejects a request that carries too many ids at once (the signed GET URL
 * grows too long), so bulk add/remove operations are split into batches of this
 * size. Chosen conservatively; the web player batches similarly.
 */
const MAX_TRACK_IDS_PER_REQUEST = 50;

/**
 * How many times a request rejected with HTTP 400 is retried before giving up.
 * Qobuz throttles bursts of signed requests with a 400, so a short exponential
 * backoff usually rides it out. Auth/validation 400s that are not throttling
 * simply exhaust the retries and surface as before.
 */
const MAX_RETRIES = 5;

/** Base backoff in milliseconds, doubled each retry (500, 1000, 2000, ...). */
const RETRY_BASE_MS = 500;

/** Releases requested per page of an artist's releases list. */
const RELEASES_PAGE_SIZE = 100;

/** The default cap on an artist's releases fetched (newest first). */
const DEFAULT_MAX_RELEASES = 500;

const CMAF_PROFILE = "qbz-1";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function requireString(value: unknown, what: string, field: string): string {
  if (typeof value !== "string" || value === "") {
    throw new QobuzError("api-response", `${what} answered without ${field}`);
  }
  return value;
}

/**
 * The file a file call answered: its address, or -- when Qobuz names a
 * restriction instead of giving one (a 200 with no address, as it answers a
 * song the account may not stream) -- a `not-found` error: the song is
 * unavailable, as with a 404. Without an address or a restriction the answer
 * could not be read (`api-response`).
 */
function fileAddress(body: Record<string, unknown>, what: string, field: string): string {
  const value = body[field];
  if (typeof value === "string" && value !== "") return value;
  const restrictions = Array.isArray(body["restrictions"]) ? body["restrictions"] : [];
  if (restrictions.length > 0) {
    throw new QobuzError("not-found", `Qobuz says this song is unavailable (${what} answered a restriction, no file)`);
  }
  return requireString(value, what, field);
}

/** The fields the two file calls share, read tolerantly. */
function audioFacts(
  body: Record<string, unknown>,
  askedFormat: number,
): Pick<LegacyFile, "formatId" | "mimeType" | "bitDepth" | "samplingRate" | "sample" | "restrictions"> {
  const facts: Pick<LegacyFile, "formatId" | "mimeType" | "bitDepth" | "samplingRate" | "sample" | "restrictions"> = {
    formatId: typeof body["format_id"] === "number" ? body["format_id"] : askedFormat,
    mimeType: typeof body["mime_type"] === "string" ? body["mime_type"] : "",
    sample: body["sample"] === true,
    restrictions: Array.isArray(body["restrictions"])
      ? body["restrictions"].flatMap((r: unknown) => {
          const code = asRecord(r)["code"];
          return typeof code === "string" ? [code] : [];
        })
      : [],
  };
  if (typeof body["bit_depth"] === "number") {
    facts.bitDepth = body["bit_depth"];
  }
  if (typeof body["sampling_rate"] === "number") {
    // Always kHz: the CMAF answer says Hz (44100), the legacy one kHz (44.1).
    const rate = body["sampling_rate"];
    facts.samplingRate = rate > 1000 ? rate / 1000 : rate;
  }
  return facts;
}

/** Split an array into consecutive slices of at most `size` items (size >= 1). */
function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * The validated credentials a client resolves during {@link QobuzClient.init}:
 * the app id, the single app secret that proved valid, and (when the bundle
 * carries one) the OAuth private key. Small and serialisable so it can be
 * cached locally and replayed via {@link QobuzClient.initFromCache}.
 */
export interface ResolvedCredentials {
  appId: string;
  secret: string;
  privateKey?: string;
  /** The bundle's CMAF seed, when it carried one. */
  cmafSeed?: string;
}

/** What `track/getFileUrl` answers: one whole file at a URL, or a 30-second sample. */
export interface LegacyFile {
  url: string;
  formatId: number;
  mimeType: string;
  bitDepth?: number;
  samplingRate?: number;
  sample: boolean;
  restrictions: string[];
}

/** A started CMAF session; `infos` is the salt and info for the session key. */
export interface CmafSession {
  sessionId: string;
  /** Unix seconds. */
  expiresAt: number;
  infos: string;
}

/** What `file/url` answers: a segment URL template, the wrapped key and the segment count. */
export interface CmafFile {
  urlTemplate: string;
  key: string;
  segmentCount: number;
  formatId: number;
  mimeType: string;
  bitDepth?: number;
  samplingRate?: number;
  sample: boolean;
  restrictions: string[];
}

/** The debug logging the client needs (satisfied structurally by the CLI logger). */
export interface RequestLogger {
  debug(message: string): void;
}

export interface QobuzClientOptions {
  /** HTTP implementation; defaults to the global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Unix-seconds clock; defaults to the real clock. Injectable for tests. */
  now?: () => number;
  /**
   * Sleep for the given number of milliseconds; used for retry backoff.
   * Defaults to a real `setTimeout` delay, injectable so tests need not wait.
   */
  sleep?: (ms: number) => Promise<void>;
  /** User-Agent header sent on every request. */
  userAgent?: string;
  /**
   * Optional logger receiving one `debug` line per HTTP request (method, API
   * path and response status). Only the path is logged, never the query, so
   * signed tokens and secrets stay out of the logs.
   */
  logger?: RequestLogger;
}

export class QobuzClient {
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #userAgent: string;
  readonly #logger: RequestLogger;

  #tokens?: BundleTokens;
  #validatedSecret?: string;
  /** Set while a cached secret is unproven: see {@link initFromCache}. */
  #onCachedSecretRejected: (() => void) | undefined;
  #session?: UserSession;

  constructor(options: QobuzClientOptions = {}) {
    this.#fetch = options.fetchImpl ?? fetch;
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.#sleep =
      options.sleep ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.#logger = options.logger ?? { debug: () => {} };
  }

  /** The extracted app id, once {@link init} has run. */
  get appId(): string {
    return this.#requireTokens().appId;
  }

  /** The signed-in session, if any. */
  get session(): UserSession | undefined {
    return this.#session;
  }

  /** Whether a user session is currently held. */
  get isLoggedIn(): boolean {
    return this.#session !== undefined;
  }

  /**
   * Extract bundle tokens and validate an app secret. Must be called before any
   * signed request.
   *
   * @throws {QobuzError} if extraction fails or no candidate secret validates.
   */
  async init(): Promise<void> {
    this.#tokens = await fetchBundleTokens(this.#fetch);
    this.#validatedSecret = await this.#validateSecret(this.#tokens.secrets);
    this.#onCachedSecretRejected = undefined;
  }

  /**
   * The credentials resolved by {@link init}, ready to be cached.
   *
   * @throws {QobuzError} if the client has not been initialised.
   */
  get credentials(): ResolvedCredentials {
    const tokens = this.#requireTokens();
    const credentials: ResolvedCredentials = {
      appId: tokens.appId,
      secret: this.#requireSecret(),
    };
    if (tokens.privateKey !== undefined) {
      credentials.privateKey = tokens.privateKey;
    }
    if (tokens.cmafSeed !== undefined) {
      credentials.cmafSeed = tokens.cmafSeed;
    }
    return credentials;
  }

  /** The app seed for CMAF streams: the bundle's, else the known one. */
  get cmafSeed(): string {
    return this.#tokens?.cmafSeed ?? CMAF_FALLBACK_SEED;
  }

  /**
   * Prime the client from previously cached {@link ResolvedCredentials},
   * skipping the bundle fetch and secret-probe that {@link init} performs.
   *
   * The cached secret is trusted as-is (it validated when first cached); if
   * Qobuz has since rotated its credentials the cached values become stale and
   * later requests will fail, so callers should discard the cache and fall back
   * to {@link init} on such failures.
   *
   * `onRejected` is how they learn of it: it is called (once) when the first
   * signed request still fails with HTTP 400 after every retry -- what a wrong
   * secret looks like. A signed request that gets any other answer first
   * proves the secret, and the hook is dropped, so a later 400 of another
   * cause does not discard a good cache.
   */
  initFromCache(credentials: ResolvedCredentials, onRejected?: () => void): void {
    const tokens: BundleTokens = { appId: credentials.appId, secrets: [credentials.secret] };
    if (credentials.privateKey !== undefined) {
      tokens.privateKey = credentials.privateKey;
    }
    if (credentials.cmafSeed !== undefined) {
      tokens.cmafSeed = credentials.cmafSeed;
    }
    this.#tokens = tokens;
    this.#validatedSecret = credentials.secret;
    this.#onCachedSecretRejected = onRejected;
  }

  /**
   * Complete sign-in with an OAuth authorization code.
   *
   * Qobuz no longer accepts email/password against `/user/login`; the user
   * authenticates in a browser on Qobuz's site, which yields an authorization
   * code (see the `oauth` module and the CLI's browser flow). This exchanges
   * that code in two steps: `/oauth/callback` returns a user auth token, then a
   * POST to `/user/login` with that token returns the full session.
   *
   * @throws {QobuzError} kind `bundle-extraction` if the bundle carried no OAuth
   *   private key; `authentication` if the code/token is rejected; or
   *   `ineligible-user` if the account has no active subscription.
   */
  async loginWithOAuthCode(code: string): Promise<UserSession> {
    const tokens = this.#requireTokens();
    if (tokens.privateKey === undefined) {
      throw new QobuzError(
        "bundle-extraction",
        "OAuth private key not available in bundle",
      );
    }

    // Step 1: exchange the authorization code for a user auth token.
    const callbackResponse = await this.#request("GET", paths.oauthCallback, {
      query: {
        code,
        private_key: tokens.privateKey,
        app_id: tokens.appId,
      },
      headers: this.#appIdHeaders(),
    });
    if (!callbackResponse.ok) {
      throw new QobuzError(
        "authentication",
        `OAuth callback failed with HTTP ${callbackResponse.status}`,
      );
    }
    const callbackJson = (await callbackResponse.json()) as { token?: unknown };
    if (typeof callbackJson.token !== "string") {
      throw new QobuzError("authentication", "OAuth callback returned no token");
    }

    // Step 2: exchange the token for a full session.
    return this.#establishSession(callbackJson.token);
  }

  /**
   * Restore a session from a previously saved user auth token.
   *
   * Used to resume a persisted login without the browser flow. Qobuz validates
   * the token; an expired or revoked token raises an `authentication` error so
   * the caller can fall back to a fresh sign-in.
   *
   * @throws {QobuzError} kind `authentication` if the token is rejected.
   */
  async loginWithToken(token: string): Promise<UserSession> {
    return this.#establishSession(token);
  }

  /** Exchange a user auth token for a full session via POST /user/login. */
  async #establishSession(token: string): Promise<UserSession> {
    const response = await this.#request("POST", paths.userLogin, {
      headers: {
        ...this.#appIdHeaders(),
        "X-User-Auth-Token": token,
        "Content-Type": "text/plain;charset=UTF-8",
      },
      body: "extra=partner",
    });
    if (response.status === 401) {
      throw new QobuzError("authentication", "Auth token rejected");
    }
    this.#ensureOk(response, "Login");

    const session = parseLoginResponse(await response.json());
    this.#session = session;
    return session;
  }

  /**
   * Fetch the signed-in user's favourites of a given type (e.g. `tracks`,
   * `albums`, `artists`). Returns the raw JSON payload.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async getUserFavorites(
    type: "tracks" | "albums" | "artists",
    limit = 50,
    offset = 0,
  ): Promise<unknown> {
    const session = this.#requireSession();
    const timestamp = this.#now();
    const signature = signRequest(
      "favoritegetUserFavorites",
      [],
      timestamp,
      this.#requireSecret(),
    );

    const response = await this.#request("GET", paths.favoriteGetUserFavorites, {
      query: {
        type,
        limit: String(limit),
        offset: String(offset),
        request_ts: String(timestamp),
        request_sig: signature,
      },
      headers: {
        ...this.#appIdHeaders(),
        "X-User-Auth-Token": session.userAuthToken,
      },
    });

    this.#ensureOk(response, "getUserFavorites");
    return response.json();
  }

  /**
   * Search for artists by name, most relevant first.
   *
   * @param query The artist name to search for.
   * @param limit Maximum results (default 10).
   * @param offset Result offset (default 0).
   */
  async searchArtists(query: string, limit = 10, offset = 0): Promise<Artist[]> {
    const timestamp = this.#now();
    const signature = signSearch(
      "artistsearch",
      query,
      limit,
      offset,
      undefined,
      timestamp,
      this.#requireSecret(),
    );
    const response = await this.#request("GET", paths.artistSearch, {
      query: {
        query,
        limit: String(limit),
        offset: String(offset),
        request_ts: String(timestamp),
        request_sig: signature,
      },
      headers: this.#headers(),
    });
    this.#ensureOk(response, "artist search");
    return parseArtists(await response.json());
  }

  /**
   * Search for albums by name, most relevant first.
   *
   * A query combining the artist and album name (e.g. "radiohead ok computer")
   * gives the best matches; the caller filters the results to the ones it wants.
   *
   * @param query The album (and artist) name to search for.
   * @param limit Maximum results (default 20).
   * @param offset Result offset (default 0).
   */
  async searchAlbums(query: string, limit = 20, offset = 0): Promise<Album[]> {
    const timestamp = this.#now();
    const signature = signSearch(
      "albumsearch",
      query,
      limit,
      offset,
      "album",
      timestamp,
      this.#requireSecret(),
    );
    const response = await this.#request("GET", paths.albumSearch, {
      query: {
        query,
        limit: String(limit),
        offset: String(offset),
        type: "album",
        request_ts: String(timestamp),
        request_sig: signature,
      },
      headers: this.#headers(),
    });
    this.#ensureOk(response, "album search");
    return parseAlbums(await response.json());
  }

  /**
   * Search for tracks by name, most relevant first.
   *
   * A query combining the artist and track title (e.g. "portishead roads")
   * gives the best matches; the caller filters the results to the ones it wants.
   *
   * @param query The track (and artist) name to search for.
   * @param limit Maximum results (default 20).
   * @param offset Result offset (default 0).
   */
  async searchTracks(query: string, limit = 20, offset = 0): Promise<Track[]> {
    const timestamp = this.#now();
    const signature = signSearch(
      "tracksearch",
      query,
      limit,
      offset,
      undefined,
      timestamp,
      this.#requireSecret(),
    );
    const response = await this.#request("GET", paths.trackSearch, {
      query: {
        query,
        limit: String(limit),
        offset: String(offset),
        request_ts: String(timestamp),
        request_sig: signature,
      },
      headers: this.#headers(),
    });
    this.#ensureOk(response, "track search");
    return parseTracks(await response.json());
  }

  /**
   * Fetch the artists Qobuz lists as similar to an artist, most similar first.
   *
   * Uses `/artist/getSimilarArtists`, which is paginated and runs far deeper
   * than the five similar artists embedded in `/artist/page` (dozens for a
   * well-known artist). Only the first page of `limit` is requested.
   *
   * @param artistId The Qobuz artist id.
   * @param limit Maximum artists to return.
   */
  async getSimilarArtists(artistId: number, limit: number): Promise<Artist[]> {
    const response = await this.#signedGet(
      "artistgetSimilarArtists",
      paths.artistGetSimilarArtists,
      [
        ["artist_id", String(artistId)],
        ["limit", String(limit)],
        ["offset", "0"],
      ],
    );
    this.#ensureOk(response, "artist/getSimilarArtists");
    return parseArtists(await response.json());
  }

  /**
   * Fetch an artist's most popular tracks.
   *
   * Uses `/artist/page`, whose `top_tracks` are ordered by popularity (the same
   * "Popular tracks" the Qobuz web player shows) rather than by release date.
   * The endpoint returns a fixed set, so the requested `limit` is applied
   * client-side.
   *
   * The `top_tracks` also include covers of the artist's songs recorded by
   * *other* performers (e.g. Johnny Cash's take on Bob Dylan surfaces on
   * Dylan's page). Those are dropped -- by comparing each track's main artist
   * id to `artistId` -- before the limit is applied, so covers do not crowd out
   * the artist's own recordings. Tracks whose artist id is missing are kept.
   *
   * @param artistId The Qobuz artist id.
   * @param limit Maximum tracks to return, taken from the top (default 10).
   */
  async getArtistTopTracks(artistId: number, limit = 10): Promise<Track[]> {
    const response = await this.#signedGet("artistpage", paths.artistPage, [
      ["artist_id", String(artistId)],
    ]);
    this.#ensureOk(response, "artist/page");
    const tracks = parseArtistPageTracks(await response.json());
    const ownTracks = tracks.filter(
      (track) => track.artistId === undefined || track.artistId === artistId,
    );
    return ownTracks.slice(0, limit);
  }

  /**
   * Fetch an artist's releases -- albums, EPs and singles, live albums,
   * compilations -- newest first, each classified by type.
   *
   * Uses `artist/getReleasesList`, the undocumented endpoint the Qobuz web
   * player uses (see endpoints.ts); the parser tolerates the older
   * `artist/get?extra=albums` shape too. Pages until Qobuz reports no
   * more, or until `maxReleases` have been collected (then `truncated`).
   *
   * @param artistId The Qobuz artist id.
   * @param maxReleases Stop after this many releases (default 500).
   */
  async getArtistReleases(
    artistId: number,
    maxReleases = DEFAULT_MAX_RELEASES,
  ): Promise<ArtistReleases> {
    const releases: Release[] = [];
    for (let offset = 0; ; ) {
      const limit = Math.min(RELEASES_PAGE_SIZE, maxReleases - releases.length);
      const response = await this.#signedGet(
        "artistgetReleasesList",
        paths.artistGetReleasesList,
        [
          ["artist_id", String(artistId)],
          ["release_type", "all"],
          ["sort", "release_date"],
          ["order", "desc"],
          ["limit", String(limit)],
          ["offset", String(offset)],
        ],
      );
      this.#ensureOk(response, "artist/getReleasesList");
      const page = parseReleasesPage(await response.json());
      releases.push(...page.releases.slice(0, maxReleases - releases.length));
      if (!page.hasMore || page.returned === 0) {
        return { releases, truncated: false };
      }
      if (releases.length >= maxReleases) {
        return { releases, truncated: true };
      }
      // By what Qobuz returned, not what parsed: see #collectAllTracks.
      offset += page.returned;
    }
  }

  /**
   * Create a new playlist owned by the signed-in user.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async createPlaylist(
    name: string,
    options: { description?: string; isPublic?: boolean } = {},
  ): Promise<Playlist> {
    const kvPairs: Array<[string, string]> = [
      ["name", name],
      ["is_public", String(options.isPublic ?? false)],
    ];
    if (options.description !== undefined) {
      kvPairs.push(["description", options.description]);
    }
    const response = await this.#signedGet(
      "playlistcreate",
      paths.playlistCreate,
      kvPairs,
      { requireAuth: true },
    );
    this.#ensureOk(response, "playlist/create");
    return parsePlaylist(await response.json());
  }

  /**
   * Add tracks to a playlist. A no-op for an empty list.
   *
   * Large lists are added in batches (see {@link MAX_TRACK_IDS_PER_REQUEST}),
   * as Qobuz rejects a single request carrying too many ids.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async addTracksToPlaylist(
    playlistId: number,
    trackIds: readonly number[],
  ): Promise<void> {
    for (const batch of chunk(trackIds, MAX_TRACK_IDS_PER_REQUEST)) {
      const response = await this.#signedGet(
        "playlistaddTracks",
        paths.playlistAddTracks,
        [
          ["playlist_id", String(playlistId)],
          ["track_ids", batch.join(",")],
        ],
        { requireAuth: true },
      );
      this.#ensureOk(response, "playlist/addTracks");
    }
  }

  /**
   * Fetch all of the signed-in user's favourite tracks (all pages).
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async getFavoriteTracks(): Promise<Track[]> {
    const session = this.#requireSession();
    return this.#collectAllTracks(async (limit, offset) => {
      const timestamp = this.#now();
      const signature = signRequest(
        "favoritegetUserFavorites",
        [],
        timestamp,
        this.#requireSecret(),
      );
      const response = await this.#request(
        "GET",
        paths.favoriteGetUserFavorites,
        {
          query: {
            type: "tracks",
            limit: String(limit),
            offset: String(offset),
            request_ts: String(timestamp),
            request_sig: signature,
          },
          headers: {
            ...this.#appIdHeaders(),
            "X-User-Auth-Token": session.userAuthToken,
          },
        },
      );
      this.#ensureOk(response, "getUserFavorites");
      return parseTracksPage(await response.json());
    });
  }

  /**
   * Fetch all of the signed-in user's favourite albums (all pages).
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async getFavoriteAlbums(): Promise<Album[]> {
    return this.#collectFavorites("albums", (json) => {
      const page = parseAlbumsPage(json);
      return { items: page.albums, total: page.total, returned: page.returned };
    });
  }

  /**
   * Fetch all of the signed-in user's favourite artists (all pages).
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async getFavoriteArtists(): Promise<Artist[]> {
    return this.#collectFavorites("artists", (json) => {
      const page = parseArtistsPage(json);
      return { items: page.artists, total: page.total, returned: page.returned };
    });
  }

  /**
   * Add tracks to the user's favourites by track id. No-op for an empty list.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async addFavoriteTracks(trackIds: readonly number[]): Promise<void> {
    await this.#createFavorites("track_ids", trackIds.map(String));
  }

  /**
   * Add albums to the user's favourites by album id. No-op for an empty list.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async addFavoriteAlbums(albumIds: readonly string[]): Promise<void> {
    await this.#createFavorites("album_ids", [...albumIds]);
  }

  /**
   * Add artists to the user's favourites by artist id. No-op for an empty list.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async addFavoriteArtists(artistIds: readonly number[]): Promise<void> {
    await this.#createFavorites("artist_ids", artistIds.map(String));
  }

  /**
   * Fetch all playlists owned by the signed-in user (all pages).
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async getUserPlaylists(): Promise<Playlist[]> {
    const pageSize = 500;
    const all: Playlist[] = [];
    let offset = 0;
    for (;;) {
      const response = await this.#signedGet(
        "playlistgetUserPlaylists",
        paths.playlistGetUserPlaylists,
        [
          ["limit", String(pageSize)],
          ["offset", String(offset)],
        ],
        { requireAuth: true },
      );
      this.#ensureOk(response, "playlist/getUserPlaylists");
      const page = parsePlaylistsPage(await response.json());
      all.push(...page.playlists);
      // By what Qobuz returned, not what parsed: see #collectAllTracks.
      offset += page.returned;
      if (page.returned === 0 || offset >= page.total) {
        return all;
      }
    }
  }

  /** Fetch all tracks of a playlist (all pages). */
  async getPlaylistTracks(playlistId: number): Promise<Track[]> {
    return this.#collectAllTracks(async (limit, offset) => {
      const response = await this.#signedGet("playlistget", paths.playlistGet, [
        ["playlist_id", String(playlistId)],
        ["limit", String(limit)],
        ["offset", String(offset)],
        ["extra", "tracks"],
      ]);
      this.#ensureOk(response, "playlist/get");
      return parseTracksPage(await response.json());
    });
  }

  /**
   * Look up an artist by id (e.g. from a pasted link), via `/artist/page`.
   *
   * @throws {QobuzError} kind `api-response` if Qobuz has no such artist.
   */
  async getArtist(artistId: number): Promise<Artist> {
    const response = await this.#signedGet("artistpage", paths.artistPage, [
      ["artist_id", String(artistId)],
    ]);
    this.#ensureOk(response, "artist/page");
    const artist = parseArtistPage(await response.json());
    if (artist === undefined) {
      throw new QobuzError("api-response", `artist/page returned no artist for ${artistId}`);
    }
    return artist;
  }

  /**
   * Look up one track by id, via `track/get`.
   *
   * @throws {QobuzError} kind `api-response` ("HTTP 404" when there is none).
   */
  async getTrack(trackId: number): Promise<Track> {
    const response = await this.#signedGet("trackget", paths.trackGet, [["track_id", String(trackId)]]);
    this.#ensureOk(response, "track/get");
    const track = parseTrackDetails(await response.json());
    if (track === undefined) {
      throw new QobuzError("api-response", `track/get returned no track for ${trackId}`);
    }
    return track;
  }

  /**
   * Look up one album (a single version) by id (e.g. from a pasted link), via
   * `album/get`.
   *
   * @throws {QobuzError} kind `api-response` if Qobuz has no such album.
   */
  async getAlbum(albumId: string): Promise<Album> {
    const response = await this.#signedGet("albumget", paths.albumGet, [["album_id", albumId]]);
    this.#ensureOk(response, "album/get");
    const album = parseAlbumDetails(await response.json());
    if (album === undefined) {
      throw new QobuzError("api-response", `album/get returned no album for ${albumId}`);
    }
    return album;
  }

  /** Look up an album's original release date (YYYY-MM-DD), if Qobuz has one. */
  async getAlbumReleaseDate(albumId: string): Promise<string | undefined> {
    const response = await this.#signedGet("albumget", paths.albumGet, [
      ["album_id", albumId],
    ]);
    this.#ensureOk(response, "album/get");
    return parseAlbumReleaseDate(await response.json());
  }

  /**
   * Fetch an album's full track list.
   *
   * `album/get` embeds the album's tracks under `tracks.items` by default, so no
   * `extra` parameter is needed (and passing one makes Qobuz reject the request).
   */
  async getAlbumTracks(albumId: string): Promise<Track[]> {
    const response = await this.#signedGet("albumget", paths.albumGet, [
      ["album_id", albumId],
    ]);
    this.#ensureOk(response, "album/get");
    return parseAlbumTracks(await response.json());
  }

  /**
   * Remove tracks from a playlist by their playlist-track ids. No-op for an
   * empty list.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async removeTracksFromPlaylist(
    playlistId: number,
    playlistTrackIds: readonly number[],
  ): Promise<void> {
    for (const batch of chunk(playlistTrackIds, MAX_TRACK_IDS_PER_REQUEST)) {
      const response = await this.#signedGet(
        "playlistdeleteTracks",
        paths.playlistDeleteTracks,
        [
          ["playlist_id", String(playlistId)],
          ["playlist_track_ids", batch.join(",")],
        ],
        { requireAuth: true },
      );
      this.#ensureOk(response, "playlist/deleteTracks");
    }
  }

  /**
   * Move playlist entries (by playlist-track id) in front of the entry at the
   * 1-based position `insertBefore` in the playlist as it is now, in the order
   * the ids are given; 0 or 1 means the top, and the length + 1 the end.
   *
   * `playlist/updateTracksPosition` is undocumented (it is what the Qobuz web
   * player uses). Its `insert_before` semantics were checked against the live
   * API in November 2026 on scratch playlists: the 1-based position of the
   * entry to go in front of, counted before the move (when that entry is itself
   * moved: after the unmoved entries ahead of it). Entries keep their ids and
   * added dates, 220 ids fit one request, and unknown ids are ignored. Callers still treat it
   * as best-effort: a failure leaves the entries where they were (e.g. at the
   * end after an add), it never loses tracks.
   *
   * @throws {QobuzError} kind `authentication` if not signed in, or
   *   `api-response` if Qobuz rejects the move.
   */
  async movePlaylistTracks(
    playlistId: number,
    playlistTrackIds: readonly number[],
    insertBefore: number,
  ): Promise<void> {
    if (playlistTrackIds.length === 0) {
      return;
    }
    const response = await this.#signedGet(
      "playlistupdateTracksPosition",
      paths.playlistUpdateTracksPosition,
      [
        ["playlist_id", String(playlistId)],
        ["playlist_track_ids", playlistTrackIds.join(",")],
        ["insert_before", String(insertBefore)],
      ],
      { requireAuth: true },
    );
    this.#ensureOk(response, "playlist/updateTracksPosition");
  }

  /**
   * Remove tracks from the user's favourites by track id. No-op for an empty
   * list.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async removeFavoriteTracks(trackIds: readonly number[]): Promise<void> {
    await this.#deleteFavorites("track_ids", trackIds.map(String));
  }

  /**
   * Remove albums from the user's favourites by album id. No-op for an empty
   * list.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async removeFavoriteAlbums(albumIds: readonly string[]): Promise<void> {
    await this.#deleteFavorites("album_ids", [...albumIds]);
  }

  /**
   * Remove artists from the user's favourites by artist id. No-op for an
   * empty list.
   *
   * @throws {QobuzError} kind `authentication` if not signed in.
   */
  async removeFavoriteArtists(artistIds: readonly number[]): Promise<void> {
    await this.#deleteFavorites("artist_ids", artistIds.map(String));
  }

  /**
   * Delete one of the signed-in user's playlists, via `playlist/delete`.
   *
   * @throws {QobuzError} kind `authentication` if not signed in, or
   *   `api-response` if Qobuz rejects the deletion.
   */
  async deletePlaylist(playlistId: number): Promise<void> {
    const response = await this.#signedGet(
      "playlistdelete",
      paths.playlistDelete,
      [["playlist_id", String(playlistId)]],
      { requireAuth: true },
    );
    this.#ensureOk(response, "playlist/delete");
  }

  /**
   * Change a playlist's name, description or visibility, via
   * `playlist/update`; fields not given stay as they are (checked live,
   * November 2026). Returns the playlist as Qobuz now has it.
   *
   * @throws {QobuzError} kind `authentication` if not signed in, or
   *   `api-response` if Qobuz rejects the change.
   */
  async updatePlaylist(
    playlistId: number,
    changes: { name?: string; description?: string; isPublic?: boolean },
  ): Promise<Playlist> {
    const kvPairs: Array<[string, string]> = [["playlist_id", String(playlistId)]];
    if (changes.name !== undefined) {
      kvPairs.push(["name", changes.name]);
    }
    if (changes.description !== undefined) {
      kvPairs.push(["description", changes.description]);
    }
    if (changes.isPublic !== undefined) {
      kvPairs.push(["is_public", String(changes.isPublic)]);
    }
    const response = await this.#signedGet("playlistupdate", paths.playlistUpdate, kvPairs, {
      requireAuth: true,
    });
    this.#ensureOk(response, "playlist/update");
    return parsePlaylist(await response.json());
  }

  /**
   * Look up a playlist's details, without its tracks (one
   * `playlist/get` request).
   *
   * @throws {QobuzError} kind `api-response` if Qobuz has no such playlist.
   */
  async getPlaylist(playlistId: number): Promise<Playlist> {
    const response = await this.#signedGet("playlistget", paths.playlistGet, [
      ["playlist_id", String(playlistId)],
    ]);
    this.#ensureOk(response, "playlist/get");
    return parsePlaylist(await response.json());
  }

  /**
   * Page through a favourites list (albums or artists) until every item has
   * been collected. Mirrors {@link getFavoriteTracks}' pagination for the item
   * types whose favourites parse into full domain models.
   */
  async #collectFavorites<T>(
    type: "albums" | "artists",
    parse: (json: unknown) => { items: T[]; total: number; returned: number },
  ): Promise<T[]> {
    const session = this.#requireSession();
    const pageSize = 500;
    const all: T[] = [];
    let offset = 0;
    for (;;) {
      const timestamp = this.#now();
      const signature = signRequest(
        "favoritegetUserFavorites",
        [],
        timestamp,
        this.#requireSecret(),
      );
      const response = await this.#request(
        "GET",
        paths.favoriteGetUserFavorites,
        {
          query: {
            type,
            limit: String(pageSize),
            offset: String(offset),
            request_ts: String(timestamp),
            request_sig: signature,
          },
          headers: {
            ...this.#appIdHeaders(),
            "X-User-Auth-Token": session.userAuthToken,
          },
        },
      );
      this.#ensureOk(response, "getUserFavorites");
      const page = parse(await response.json());
      all.push(...page.items);
      // By what Qobuz returned, not what parsed: see #collectAllTracks.
      offset += page.returned;
      if (page.returned === 0 || offset >= page.total) {
        return all;
      }
    }
  }

  /**
   * Add favourites of one type via `favorite/create`, batching the ids as
   * bulk mutations are split (see {@link MAX_TRACK_IDS_PER_REQUEST}). No-op for
   * an empty list.
   */
  async #createFavorites(
    key: "track_ids" | "album_ids" | "artist_ids",
    ids: readonly string[],
  ): Promise<void> {
    for (const batch of chunk(ids, MAX_TRACK_IDS_PER_REQUEST)) {
      const response = await this.#signedGet(
        "favoritecreate",
        paths.favoriteCreate,
        [[key, batch.join(",")]],
        { requireAuth: true },
      );
      this.#ensureOk(response, "favorite/create");
    }
  }

  /**
   * Remove favourites of one type via `favorite/delete`, batched like
   * {@link #createFavorites}. No-op for an empty list.
   */
  async #deleteFavorites(
    key: "track_ids" | "album_ids" | "artist_ids",
    ids: readonly string[],
  ): Promise<void> {
    for (const batch of chunk(ids, MAX_TRACK_IDS_PER_REQUEST)) {
      const response = await this.#signedGet(
        "favoritedelete",
        paths.favoriteDelete,
        [[key, batch.join(",")]],
        { requireAuth: true },
      );
      this.#ensureOk(response, "favorite/delete");
    }
  }

  /**
   * Page through a track source until every track has been collected.
   *
   * The offset moves on by the items Qobuz returned, and the paging stops on
   * them too, never by the tracks that parsed: an item that cannot be read
   * would otherwise start the next page one early, reading the page's last
   * entry twice -- with the same playlist-track id, so that removing "the
   * extra copy" would delete the only real entry.
   */
  async #collectAllTracks(
    fetchPage: (limit: number, offset: number) => Promise<TracksPage>,
  ): Promise<Track[]> {
    const pageSize = 500;
    const all: Track[] = [];
    let offset = 0;
    for (;;) {
      const page = await fetchPage(pageSize, offset);
      all.push(...page.tracks);
      offset += page.returned;
      if (page.returned === 0 || offset >= page.total) {
        return all;
      }
    }
  }

  /**
   * The stream URL of one song in one format (`track/getFileUrl`, the legacy
   * whole-file route). `sample` is true when Qobuz offers only its 30-second
   * sample, as it does to an account without the rights.
   */
  async getFileUrl(trackId: number, formatId: number): Promise<LegacyFile> {
    const timestamp = this.#now();
    const response = await this.#request("GET", paths.trackGetFileUrl, {
      query: {
        track_id: String(trackId),
        format_id: String(formatId),
        intent: "stream",
        request_ts: String(timestamp),
        request_sig: signGetFileUrl(trackId, formatId, timestamp, this.#requireSecret()),
      },
      headers: this.#userHeaders(),
      // A broken signature must fail now, not after 15 s of backoff while a song waits.
      retryOn400: false,
    });
    this.#ensureAudioOk(response, "track/getFileUrl");
    const body = asRecord(await response.json());
    return {
      url: fileAddress(body, "track/getFileUrl", "url"),
      ...audioFacts(body, formatId),
    };
  }

  /** Start a CMAF session (`session/start`), whose `infos` the session key is derived from. */
  async startCmafSession(): Promise<CmafSession> {
    const timestamp = this.#now();
    const args = { profile: CMAF_PROFILE };
    const form = new URLSearchParams({
      ...args,
      request_ts: String(timestamp),
      request_sig: cmafRequestSig("sessionstart", args, timestamp, this.cmafSeed),
    });
    const response = await this.#request("POST", paths.sessionStart, {
      headers: {
        ...this.#userHeaders(),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      // A 400 here is a refused seed or signature: retrying only delays the stream-URL fallback.
      retryOn400: false,
    });
    this.#ensureAudioOk(response, "session/start", false);
    const body = asRecord(await response.json());
    const expiresAt = body["expires_at"];
    if (typeof expiresAt !== "number") {
      throw new QobuzError("api-response", "session/start answered without expires_at");
    }
    return {
      sessionId: requireString(body["session_id"], "session/start", "session_id"),
      expiresAt,
      infos: requireString(body["infos"], "session/start", "infos"),
    };
  }

  /** The segmented, encrypted file of one song (`file/url`), within a started session. */
  async cmafFileUrl(trackId: number, formatId: number, sessionId: string): Promise<CmafFile> {
    const timestamp = this.#now();
    const args = {
      format_id: String(formatId),
      intent: "stream",
      track_id: String(trackId),
    };
    const response = await this.#request("GET", paths.fileUrl, {
      query: {
        ...args,
        request_ts: String(timestamp),
        request_sig: cmafRequestSig("fileurl", args, timestamp, this.cmafSeed),
      },
      headers: { ...this.#userHeaders(), "X-Session-Id": sessionId },
      judgesSecret: false,
      retryOn400: false,
    });
    this.#ensureAudioOk(response, "file/url");
    const body = asRecord(await response.json());
    const urlTemplate = fileAddress(body, "file/url", "url_template");
    const segments = body["n_segments"];
    if (typeof segments !== "number") {
      throw new QobuzError("api-response", "file/url answered without a segment count");
    }
    return {
      urlTemplate,
      key: requireString(body["key"], "file/url", "key"),
      segmentCount: segments,
      ...audioFacts(body, formatId),
    };
  }

  /**
   * A plain GET of a CDN address (a stream URL or a segment): the User-Agent
   * only, no app id and no token, and a `Range` when given. The address carries
   * tokens, so only its host is logged. The caller judges the status.
   */
  async fetchCdn(url: string, range?: { start: number; end: number }): Promise<Response> {
    const headers: Record<string, string> = { "User-Agent": this.#userAgent };
    if (range !== undefined) {
      headers["Range"] = `bytes=${range.start}-${range.end}`;
    }
    let host = "the CDN";
    try {
      host = new URL(url).host;
    } catch {
      // An unparseable address fails in fetch below, still without being logged.
    }
    try {
      const response = await this.#fetch(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      this.#logger.debug(`GET ${host} -> ${response.status}`);
      return response;
    } catch (cause) {
      this.#logger.debug(`GET ${host} -> no answer`);
      throw new QobuzError("network", "The Qobuz audio server could not be reached", { cause });
    }
  }

  /** The user's token with the app id; the audio calls need a signed-in user. */
  #userHeaders(): Record<string, string> {
    return {
      ...this.#appIdHeaders(),
      "X-User-Auth-Token": this.#requireSession().userAuthToken,
    };
  }

  /**
   * {@link #ensureOk}, with a 429 meaning slow down and, for a call about one
   * song (`songLevel`), a 404 meaning the song is unavailable (kind
   * `not-found`): the only answer that says so. Any other refusal is a failure.
   */
  #ensureAudioOk(response: Response, what: string, songLevel = true): void {
    if (songLevel && response.status === 404) {
      throw new QobuzError("not-found", `Qobuz says this song is unavailable (${what} failed with HTTP 404)`);
    }
    if (response.status === 429) {
      throw new QobuzError("rate-limited", "Qobuz is getting too many requests; try again later");
    }
    this.#ensureOk(response, what);
  }

  /**
   * Issue a signed GET: sign the (key-sorted) parameters, append request_ts and
   * request_sig, and send with the app id header (plus the user token when
   * signed in, or required when `requireAuth` is set).
   */
  async #signedGet(
    methodName: string,
    path: string,
    kvPairs: ReadonlyArray<readonly [string, string]>,
    options: { requireAuth?: boolean } = {},
  ): Promise<Response> {
    const timestamp = this.#now();
    const signature = signRequest(
      methodName,
      kvPairs,
      timestamp,
      this.#requireSecret(),
    );
    const query: Record<string, string> = {};
    for (const [key, value] of kvPairs) {
      query[key] = value;
    }
    query["request_ts"] = String(timestamp);
    query["request_sig"] = signature;

    const headers = options.requireAuth
      ? {
          ...this.#appIdHeaders(),
          "X-User-Auth-Token": this.#requireSession().userAuthToken,
        }
      : this.#headers();

    return this.#request("GET", path, { query, headers });
  }

  /**
   * Throw unless Qobuz accepted the request, `what` naming it in the message.
   *
   * A 401 means Qobuz no longer accepts the user's token (revoked, or signed
   * out elsewhere), so it is an `authentication` error -- what tells the
   * server to ask for a sign-in again, scheduled jobs to flag the service and
   * matching to stop -- wherever it comes; any other refusal is
   * `api-response` ("<what> failed with HTTP <status>").
   */
  #ensureOk(response: Response, what: string): void {
    if (response.ok) {
      return;
    }
    if (response.status === 401) {
      throw new QobuzError(
        "authentication",
        `Qobuz did not accept the sign-in; connect Qobuz again (${what} failed with HTTP 401)`,
      );
    }
    throw new QobuzError("api-response", `${what} failed with HTTP ${response.status}`);
  }

  /** App id header, plus the user token when signed in (optional auth). */
  #headers(): Record<string, string> {
    const headers = this.#appIdHeaders();
    if (this.#session !== undefined) {
      headers["X-User-Auth-Token"] = this.#session.userAuthToken;
    }
    return headers;
  }

  /**
   * Try each candidate secret against a signed probe; return the first valid one.
   *
   * Only a 400 says "wrong secret, try the next". A 5xx, a 429 or no answer at
   * all says nothing about the secret, so it is not taken as acceptance: the
   * probe throws (kind `network`, or `rate-limited` for a 429) and no secret is
   * chosen. Otherwise a Qobuz hiccup during the (weekly) re-extraction would
   * validate a wrong candidate, which the credentials cache would then keep
   * for days while every signed request failed with 400. Any other answer
   * (200, or the 401 of a correctly signed request with no user) accepts it.
   */
  async #validateSecret(secrets: readonly string[]): Promise<string> {
    for (const secret of secrets) {
      const timestamp = this.#now();
      const signature = signGetFileUrl(
        SECRET_PROBE_TRACK_ID,
        5,
        timestamp,
        secret,
      );
      const response = await this.#request("GET", paths.trackGetFileUrl, {
        query: {
          track_id: String(SECRET_PROBE_TRACK_ID),
          format_id: "5",
          intent: "stream",
          request_ts: String(timestamp),
          request_sig: signature,
        },
        headers: this.#appIdHeaders(),
        // A 400 here means "wrong secret, try the next candidate", not
        // throttling, so it must not trigger the backoff-and-retry loop.
        retryOn400: false,
      });
      if (response.status === 400) {
        continue;
      }
      if (response.status === 429) {
        throw new QobuzError(
          "rate-limited",
          "Qobuz is getting too many requests to check its app secret; try again later",
        );
      }
      if (response.status >= 500) {
        throw new QobuzError(
          "network",
          `Qobuz failed while its app secret was checked (HTTP ${response.status}); try again later`,
        );
      }
      return secret;
    }
    throw new QobuzError(
      "bundle-extraction",
      "No valid app secret found among bundle candidates",
    );
  }

  async #request(
    method: "GET" | "POST",
    path: string,
    options: {
      query?: Record<string, string>;
      headers: Record<string, string>;
      body?: string;
      /** Retry an HTTP 400 with exponential backoff (default true). */
      retryOn400?: boolean;
      /**
       * Whether the answer says anything about the app secret (default true).
       * False for a request signed with another key, such as the CMAF seed.
       */
      judgesSecret?: boolean;
    },
  ): Promise<Response> {
    const url = new URL(buildUrl(path));
    for (const [key, value] of Object.entries(options.query ?? {})) {
      url.searchParams.set(key, value);
    }
    const init: RequestInit = {
      method,
      headers: { "User-Agent": this.#userAgent, ...options.headers },
    };
    if (options.body !== undefined) {
      init.body = options.body;
    }

    const retryOn400 = options.retryOn400 ?? true;
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.#fetchOnce(method, path, url, init);
      this.#logger.debug(`${method} ${path} -> ${response.status}`);
      if (response.status === 400 && retryOn400 && attempt < MAX_RETRIES) {
        const delay = RETRY_BASE_MS * 2 ** attempt;
        this.#logger.debug(
          `${method} ${path} -> 400, backing off ${delay}ms ` +
            `(retry ${attempt + 1}/${MAX_RETRIES})`,
        );
        await this.#sleep(delay);
        continue;
      }
      if (options.query?.["request_sig"] !== undefined && options.judgesSecret !== false) {
        this.#judgeCachedSecret(response.status);
      }
      return response;
    }
  }

  /**
   * The first answer to a signed request settles an unproven cached secret:
   * a 400 that outlasted the retries rejects it, anything else proves it.
   */
  #judgeCachedSecret(status: number): void {
    const onRejected = this.#onCachedSecretRejected;
    if (onRejected === undefined) {
      return;
    }
    this.#onCachedSecretRejected = undefined;
    if (status === 400) {
      this.#logger.debug("The cached app secret was rejected (HTTP 400)");
      onRejected();
    }
  }

  /**
   * One try, with a time limit of its own (a retry starts a fresh one). Qobuz
   * not answering, or the connection breaking off, is a `network` error rather
   * than whatever `fetch` threw, so callers can tell it from a refusal.
   */
  async #fetchOnce(method: string, path: string, url: URL, init: RequestInit): Promise<Response> {
    try {
      return await this.#fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (cause) {
      this.#logger.debug(`${method} ${path} -> no answer`);
      throw new QobuzError("network", "Qobuz could not be reached", { cause });
    }
  }

  #appIdHeaders(): Record<string, string> {
    return { "X-App-Id": this.#requireTokens().appId };
  }

  #requireTokens(): BundleTokens {
    if (this.#tokens === undefined) {
      throw new QobuzError("bundle-extraction", "Client not initialised; call init() first");
    }
    return this.#tokens;
  }

  #requireSecret(): string {
    if (this.#validatedSecret === undefined) {
      throw new QobuzError("bundle-extraction", "Client not initialised; call init() first");
    }
    return this.#validatedSecret;
  }

  #requireSession(): UserSession {
    if (this.#session === undefined) {
      throw new QobuzError("authentication", "Not signed in; call login() first");
    }
    return this.#session;
  }
}
