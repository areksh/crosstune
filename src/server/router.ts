/**
 * The local web server's JSON API.
 *
 * `handleApi` is a pure function from a parsed request to a response, so it can
 * be unit-tested without a live socket. The thin node:http glue in `http.ts`
 * reads the request off the wire, calls this, and writes the response back.
 *
 * Every route is guarded by {@link authorise} first, then dispatched. The API
 * exposes only what the playlist UI needs: who is signed in, the user's
 * playlists, resolving artists to tracks, and committing a selection to a new
 * or existing playlist. Inputs are validated defensively (the caller is a
 * browser); upstream Qobuz failures map to 502 so the UI can surface them.
 */

import { withFreshSongs } from "../services/read-context.js";
import {
  isServiceName,
  readAlbumId,
  readId,
  serviceOf,
  shortId,
  type AlbumId,
  type AnyId,
  type ArtistId,
  type EntryId,
  type PlaylistId,
  type ServiceName,
  type TrackId,
  type UserId,
} from "../services/ids.js";
import type { DoctorReport } from "../cli/doctor.js";
import type { MatchMemory } from "../features/match.js";
import { MANAGER_PREFIX, MANAGER_WRITES, playlistRoutes, RouteError, withWriteLock } from "./playlist-routes.js";
import { COMPARE_PREFIX, COMPARE_REMOVE, COMPARE_RESOLVE, compareRoutes } from "./compare-routes.js";
import type { LinksService } from "../sync/service.js";
import { LINKS_PREFIX, linkRoutes } from "./link-routes.js";
import { BACKUP_PREFIX, backupRoutes, type BackupDeps } from "./backup-routes.js";
import { SourceError } from "../sources/errors.js";
import { CACHE_PREFIX, cacheRoutes, type CacheDeps } from "./cache-routes.js";
import { PREFERENCES_PREFIX, preferencesRoutes, type PreferencesDeps } from "./preferences-routes.js";
import { PLAYER_PREFIX, playerRoutes } from "./player-routes.js";
import type { PlayerDeps } from "./audio-route.js";
import { LASTFM_PREFIX, lastfmRoutes } from "./lastfm-routes.js";
import { LISTENBRAINZ_PREFIX, listenbrainzRoutes } from "./listenbrainz-routes.js";
import { MUSICBRAINZ_PREFIX, musicbrainzRoutes } from "./musicbrainz-routes.js";
import { failed, type SourceDeps } from "./source-routes.js";
import { SUGGEST_PREFIX, suggestSongsRoutes } from "./suggest-songs-routes.js";
import { NOTIFY_PREFIX, notifyRoutes, type NotifyDeps } from "./notify-routes.js";
import { SETTINGS_PREFIX, settingsRoutes } from "./settings-routes.js";
import { TRANSFER_COMMIT, TRANSFER_PREFIX, transferRoutes } from "./transfer-routes.js";
import {
  RELEASE_TYPES,
  ServiceError,
  type Album,
  type Artist,
  type ArtistReleases,
  type Playlist,
  type ReleaseType,
  type Track,
} from "../services/model.js";
import {
  deduplicateTracks,
  otherVersions,
  enrichReleaseDates,
  removePlaylistEntries,
  resolveDuplicateGroups,
  scanAllPlaylists,
  strategyNeedsReleaseDates,
  isKeepStrategy,
  KEEP_STRATEGIES,
  type KeepStrategy,
  type PlaylistEntry,
} from "../features/deduplicate.js";
import {
  addTracksToExistingPlaylist,
  createPlaylistWithTracks,
  resolveArtistTracks,
  lookUpArtist,
  TRACKS_PER_ARTIST,
} from "../features/playlist-from-artists.js";
import {
  fetchAlbumTracks,
  parseAlbumLine,
  resolveAlbumVersions,
  type AlbumEntry,
  type AlbumLinkEntry,
} from "../features/playlist-from-albums.js";
import { type TrackFilter } from "../features/track-filter.js";
import { neverOf, NO_NEVER, parseFilterInput, type NeverSource, type Parsed } from "./filter-input.js";
import { isSimilarFrom, NO_DEFAULTS, SettingsFileError, SIMILAR_SOURCES, type Defaults, type SettingsStore, type SimilarFrom } from "../settings/model.js";
import { ceilingQuality, PREFERENCE_DEFAULTS, type Preferences } from "../settings/preferences.js";
import type { MusicService } from "../services/service.js";
import {
  buildBackup,
  collectCollection,
  commitImport,
  effectiveImportFormat,
  exportAllPlaylists,
  extensionFor,
  parseBackup,
  parseCollection,
  resolveImport,
  restoreBackup,
  serializeBackup,
  serializeCollection,
  FORMATS,
  IMPORT_FORMATS,
  type CollectionKind,
  type ExportSource,
  type Format,
  type ImportFormat,
  type ImportOption,
  type ImportPicks,
  type ImportPlan,
  type ImportTarget,
  type ImportToCheck,
  type MatchedItem,
} from "../features/import-export.js";
import { createZip } from "../features/zip.js";
import { parsePlaylistId } from "../features/music-links.js";
import {
  createSongPicker,
  parseSongPickerState,
  SongPicker,
  type SongPickerOptions,
  type SongPickerState,
} from "../features/song-picker.js";
import {
  describeEstimate,
  estimateSimilar,
  favouriteArtistIds,
  fetchArtistTracks,
  SIMILAR_SETTINGS,
  walkFromArtists,
  walkFromPlaylist,
  type SettingBounds,
  type WalkOptions,
} from "../features/similar-artists.js";
import {
  COMBINE_KEEPS,
  COMBINE_MODES,
  COMBINE_ORDERS,
  resolveCombine,
  seededRandom,
  sourcesProblem,
  type CombineKeep,
  type CombineMode,
  type CombineOrder,
  type CombineSource,
} from "../features/combine.js";
import { commitHealth, resolveHealth, type HealthFix } from "../features/health.js";
import { collectLibrary, computeStats, type StatsSource } from "../features/stats.js";
import {
  MAX_PARTS,
  SPLIT_WAYS,
  commitSplit,
  planSplit,
  readSplitSource,
  type SplitBy,
  type SplitChoice,
} from "../features/split.js";
import {
  commitWordPlay,
  resolveWordPlay,
  DEFAULT_MATCH_OPTIONS,
  SPLIT_OBJECTIVES,
  WORD_PLAY_COUNT,
  WORD_PLAY_MAX_SPAN,
  WORD_PLAY_MODES,
  type MatchOptions,
  type SplitObjective,
  type WordPlayMode,
  type WordPlayRequest,
  type WordPlaySource,
} from "../features/word-play.js";
import { resolveDiscography } from "../features/discography.js";
import {
  commitNewReleases,
  DEFAULT_NEW_RELEASE_INCLUDE,
  daysBefore,
  findNewReleases,
  isIsoDate,
  type ArtistSource,
  type NewReleasesTarget,
} from "../features/new-releases.js";
import {
  commitUpgrades,
  resolveUpgrades,
  type TrackLocation,
  type UpgradeChange,
  type UpgradeSource,
} from "../features/upgrade.js";
import { HISTORY_TOOLS, toSummary } from "../features/history.js";
import type { Journal } from "../features/journal.js";
import { applyUndo, describeStep, planUndo } from "../features/undo.js";
import { DIGEST_DAYS, MAX_DIGEST_DAYS, digestOf } from "../jobs/digest.js";
import type { ArtistRef } from "../jobs/model.js";
import type { RefreshPreview } from "../jobs/refresh.js";
import type { AcceptOutcome, RunSummary } from "../jobs/run-due.js";
import { UnknownJobError, type JobsService } from "../jobs/service.js";
import type { RunRecord } from "../jobs/stores.js";
import { accountRoutes, ACCOUNTS_PREFIX, type AccountDeps } from "./account-routes.js";
import { authorise, type RequestHeaders } from "./security.js";
import { SNAPSHOTS_COMMIT, SNAPSHOTS_PREFIX, snapshotRoutes, type SnapshotsDeps } from "./snapshot-routes.js";

/** The Qobuz client capabilities the API needs; QobuzClient satisfies it. */
export interface QobuzApiService {
  searchArtists(query: string, limit?: number): Promise<Artist[]>;
  getArtist(artistId: ArtistId): Promise<Artist>;
  getAlbum(albumId: AlbumId): Promise<Album>;
  getArtistTopTracks(artistId: ArtistId, limit?: number): Promise<Track[]>;
  getSimilarArtists(artistId: ArtistId, limit: number): Promise<Artist[]>;
  getArtistReleases(artistId: ArtistId, maxReleases?: number): Promise<ArtistReleases>;
  getUserPlaylists(): Promise<Playlist[]>;
  getPlaylist(playlistId: PlaylistId): Promise<Playlist>;
  getPlaylistTracks(playlistId: PlaylistId): Promise<Track[]>;
  getFavoriteTracks(): Promise<Track[]>;
  getAlbumReleaseDate(albumId: AlbumId): Promise<string | undefined>;
  searchAlbums(query: string, limit?: number): Promise<Album[]>;
  searchTracks(query: string, limit?: number, offset?: number): Promise<Track[]>;
  getAlbumTracks(albumId: AlbumId): Promise<Track[]>;
  getFavoriteAlbums(): Promise<Album[]>;
  getFavoriteArtists(): Promise<Artist[]>;
  addFavoriteTracks(trackIds: readonly TrackId[]): Promise<void>;
  addFavoriteAlbums(albumIds: readonly AlbumId[]): Promise<void>;
  addFavoriteArtists(artistIds: readonly ArtistId[]): Promise<void>;
  createPlaylist(
    name: string,
    options?: { description?: string; isPublic?: boolean },
  ): Promise<Playlist>;
  addTracksToPlaylist(
    playlistId: PlaylistId,
    trackIds: readonly TrackId[],
  ): Promise<void>;
  removeTracksFromPlaylist(
    playlistId: PlaylistId,
    playlistTrackIds: readonly EntryId[],
  ): Promise<void>;
  removeFavoriteTracks(trackIds: readonly TrackId[]): Promise<void>;
  /** Used by undo. */
  removeFavoriteAlbums(albumIds: readonly AlbumId[]): Promise<void>;
  removeFavoriteArtists(artistIds: readonly ArtistId[]): Promise<void>;
  deletePlaylist(playlistId: PlaylistId): Promise<void>;
  updatePlaylist(
    playlistId: PlaylistId,
    changes: { name?: string; description?: string; isPublic?: boolean },
  ): Promise<Playlist>;
  /**
   * Move playlist entries into place. Optional: without it replacements stay
   * at the end of a playlist, and the playlist manager cannot reorder.
   */
  movePlaylistTracks?(
    playlistId: PlaylistId,
    playlistTrackIds: readonly EntryId[],
    insertBefore: number,
  ): Promise<void>;
}

export interface SessionInfo {
  displayName: string;
  subscriptionLabel: string;
  service?: ServiceName;
}

export interface ApiDeps {
  /**
   * The Qobuz client. With `history`, it should record into that journal
   * (see recordingClient), so every change a route makes is in the history.
   */
  service: QobuzApiService;
  session: SessionInfo;
  /**
   * The connected services. With it, each request is carried out on the service
   * the page chose, and `service`, `session` and `ownerId` are set from that.
   */
  accounts?: AccountDeps;
  /** Linked playlists; without it the link routes answer 404. */
  links?: LinksService;
  /** Remembered matches; with `accounts`, songs can be copied between services. */
  matches?: MatchMemory;
  /** The settings (`settings.json`); without it the settings routes answer 404 and no never-list applies. */
  settings?: SettingsStore;
  /** Notification channels (in `settings.json`) and the test send; without it the notify routes answer 404. */
  notify?: NotifyDeps;
  /** The cache's times, size and Clear (ADR-0023); without it the cache routes answer 404. */
  cache?: CacheDeps;
  /** The fact sources (their sections in `settings.json` and their clients); without it their routes answer 404. */
  sources?: SourceDeps;
  /** The scheduled backup (its settings are in `settings.json`); without it the backup routes answer 404. */
  backup?: BackupDeps;
  /** The versions kept of every list, and restoring one; without it the snapshot routes answer 404. */
  snapshots?: SnapshotsDeps;
  /**
   * `service` with similar artists taken from `from` rather than the saved
   * default; without it a `similarFrom` in a request is ignored.
   */
  similarVia?: (service: MusicService, from: SimilarFrom) => MusicService;
  /** The saved preferences (read again by the caller as it likes); the defaults without it. */
  preferences?: () => Preferences;
  /** Showing, changing and resetting the preferences; without it the preferences routes answer 404. */
  preferencesApi?: PreferencesDeps;
  /** Playback: the Qobuz audio and its tickets; without it the player routes answer 404. */
  player?: PlayerDeps;
  /** The signed-in user's id on each service (with `accounts`). */
  ownerIds?: ReadonlySet<UserId>;
  nonce: string;
  port: number;
  /** The change history; without it the history routes answer 404. */
  history?: { journal: Journal };
  /** The signed-in user's id: playlists of others are read-only to the manager. */
  ownerId?: UserId;
  /**
   * Take the lock that keeps the playlist manager's writes and the managed
   * playlists' refreshes apart (waiting a little); undefined when it stays busy.
   */
  acquireWriteLock?(): Promise<{ release(): void } | undefined>;
  /**
   * `crosstune doctor`'s checks; without it `POST /api/doctor` answers 404.
   * It changes nothing and needs no connected service.
   */
  doctor?: () => Promise<DoctorReport>;
  /** Background jobs; without it the job routes answer 404. */
  jobs?: {
    service: JobsService;
    /** Every record of the run log, newest first (the weekly digest reads them). */
    readRuns(): RunRecord[];
    /** Run one job now (see runDue's onlyJobId). */
    runNow(id: string, dryRun: boolean): Promise<RunSummary>;
    /** What the first refresh of a not-yet-saved definition would do. */
    preview(input: unknown): Promise<RefreshPreview>;
    /** Accept a job's suggestions now (see acceptNow). */
    accept(id: string, keys: readonly string[] | "all"): Promise<AcceptOutcome>;
  };
}

export interface ApiRequest {
  method: string;
  path: string;
  headers: RequestHeaders & {
    /** The service the page chose. */
    service?: string | undefined;
  };
  /** Parsed JSON body, or undefined. */
  body?: unknown;
  /** The query string's parameters, when there are any. */
  query?: Readonly<Record<string, string>>;
}

/** A URL's query parameters, or undefined when it has none. */
export function queryOf(url: URL): Record<string, string> | undefined {
  const entries = [...url.searchParams];
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export interface ApiResponse {
  status: number;
  body: unknown;
  /** A file to download; when set it is sent as raw bytes instead of `body`. */
  file?: DownloadFile;
}

/** A binary response body the browser saves as a file. */
export interface DownloadFile {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

/** Bounds for how many top tracks may be requested per artist. */
const MIN_TRACKS_PER_ARTIST = TRACKS_PER_ARTIST.min;
const MAX_TRACKS_PER_ARTIST = TRACKS_PER_ARTIST.max;

/**
 * The refusal for a request whose headers do not authorise it, or undefined
 * when it may proceed. The socket glue asks this before it reads a body.
 */
export function refusal(
  headers: ApiRequest["headers"],
  deps: Pick<ApiDeps, "nonce" | "port">,
): ApiResponse | undefined {
  const auth = authorise(headers, { expectedNonce: deps.nonce, port: deps.port });
  return auth.ok ? undefined : { status: 403, body: { error: `forbidden: ${auth.reason}` } };
}

/** Authorise, then dispatch an API request, mapping upstream failures to 5xx. */
export async function handleApi(
  req: ApiRequest,
  deps: ApiDeps,
): Promise<ApiResponse> {
  const forbidden = refusal(req.headers, deps);
  if (forbidden !== undefined) {
    return forbidden;
  }
  try {
    if (deps.accounts !== undefined && req.path.startsWith(ACCOUNTS_PREFIX)) {
      return await accountRoutes(req, deps.accounts);
    }
    if (req.method === "POST" && req.path === DOCTOR_ROUTE && deps.doctor !== undefined) {
      // Before any service is chosen: it works with nobody signed in.
      return { status: 200, body: await deps.doctor() };
    }
    const refused = oneServiceOnly(req, deps);
    return refused ?? (await dispatch(req, onChosenService(req, deps)));
  } catch (error) {
    if (error instanceof SettingsFileError) {
      return { status: 409, body: { error: error.message, kind: "settings-file" } };
    }
    if (error instanceof SourceError) {
      // A fact source as a tool's chosen source (similar artists) failing as a whole.
      return failed(error);
    }
    if (error instanceof ServiceError) {
      if (error.kind === "authentication" && error.service !== undefined) {
        deps.accounts?.accounts.rejected(error.service, error.message);
      }
      const status = STATUS_BY_KIND[error.kind] ?? 502;
      return {
        status,
        body: {
          error: error.message,
          kind: error.kind,
          ...(error.service !== undefined && { service: error.service }),
        },
      };
    }
    return {
      status: 500,
      body: { error: error instanceof Error ? error.message : "internal error" },
    };
  }
}

/**
 * An id of the wrong service, or something the service cannot do: the request
 * itself is at fault (400). A service that is not connected, or a playlist
 * changed meanwhile: the state is (409). Anything else failed on the service's
 * side (502).
 */
const STATUS_BY_KIND: Record<string, number> = { "bad-id": 400, unsupported: 400, "not-connected": 409, conflict: 409 };

/** `crosstune doctor` on the server: not a write to an account, so not in {@link WRITE_ROUTES}. */
const DOCTOR_ROUTE = "/api/doctor";

/** Where the page asks for every service at once. */
const ALL_SERVICES = "all";

/** The routes that can work on every service at once; the rest take one. */
const FOR_ALL = [
  "/api/session",
  "/api/playlists",
  "/api/stats",
  "/api/combine/resolve",
  COMPARE_RESOLVE,
  "/api/export",
  "/api/history",
  "/api/jobs",
  "/api/links",
  SETTINGS_PREFIX,
  NOTIFY_PREFIX,
  CACHE_PREFIX,
  PREFERENCES_PREFIX,
  PLAYER_PREFIX,
  LASTFM_PREFIX,
  LISTENBRAINZ_PREFIX,
  MUSICBRAINZ_PREFIX,
  BACKUP_PREFIX,
  // A list names its own service.
  SNAPSHOTS_PREFIX,
  MANAGER_PREFIX,
  TRANSFER_PREFIX,
];

function oneServiceOnly(req: ApiRequest, deps: ApiDeps): ApiResponse | undefined {
  const all = req.headers.service === ALL_SERVICES && deps.accounts !== undefined;
  return all && !FOR_ALL.some((path) => req.path.startsWith(path))
    ? { status: 409, body: { error: "Choose one music service for this.", kind: "choose-service" } }
    : undefined;
}

/** `deps` on the service the page chose, or the first that is connected. */
function onChosenService(req: ApiRequest, deps: ApiDeps): ApiDeps {
  if (deps.accounts === undefined) {
    return deps;
  }
  const { hub } = deps.accounts;
  const { service } = req.headers;
  const name = isServiceName(service) ? service : (hub.connected()[0] ?? "qobuz");
  const chosen = service === ALL_SERVICES ? hub.all(name) : hub.scoped(name);
  const account = chosen.account();
  const ownerIds = new Set(hub.connected().flatMap((one) => hub.service(one).account()?.id ?? []));
  return {
    ...deps,
    service: chosen,
    ownerIds,
    ...(account !== undefined && {
      session: { displayName: account.displayName, subscriptionLabel: account.plan ?? "", service: name },
      ownerId: account.id,
    }),
  };
}

/**
 * The routes that write to the account, and the tool each is recorded as in
 * the history. `/api/commit` serves several tools, which name themselves in
 * the body's `tool`.
 */
export const WRITE_ROUTES: Record<string, string> = {
  "/api/commit": "playlist",
  "/api/new-releases/commit": "new-releases",
  "/api/deduplicate/apply": "deduplicate",
  "/api/upgrade/commit": "upgrade",
  "/api/import/commit": "import",
  "/api/restore": "restore",
  "/api/word-play/commit": "word-play",
  "/api/split/commit": "split",
  [SNAPSHOTS_COMMIT]: "snapshots",
  [TRANSFER_COMMIT]: "transfer",
  "/api/health/apply": "health",
  [COMPARE_REMOVE]: "compare",
  ...Object.fromEntries(MANAGER_WRITES.map((path) => [path, "playlist-manager"])),
};

/** Run a write route as one history entry; everything else as is. */
async function dispatch(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse> {
  const defaultTool = req.method === "POST" ? WRITE_ROUTES[req.path] : undefined;
  if (defaultTool === undefined) {
    return route(req, deps);
  }
  const named = isRecord(req.body) ? req.body["tool"] : undefined;
  if (named !== undefined && (typeof named !== "string" || !HISTORY_TOOLS.includes(named))) {
    return { status: 400, body: { error: `unknown tool: ${String(named)}` } };
  }
  const tool = typeof named === "string" ? named : defaultTool;
  return deps.history === undefined
    ? route(req, deps)
    : deps.history.journal.run({ tool }, () => route(req, deps));
}

async function route(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse> {
  if ((req.path === SETTINGS_PREFIX || req.path.startsWith(`${SETTINGS_PREFIX}/`)) && deps.settings !== undefined) {
    return settingsRoutes(req, deps.settings);
  }
  if ((req.path === NOTIFY_PREFIX || req.path.startsWith(`${NOTIFY_PREFIX}/`)) && deps.notify !== undefined) {
    return notifyRoutes(req, deps.notify);
  }
  if ((req.path === CACHE_PREFIX || req.path.startsWith(`${CACHE_PREFIX}/`)) && deps.cache !== undefined) {
    const answer = await cacheRoutes(req, deps.cache);
    if (answer !== undefined) {
      return answer;
    }
  }
  if ((req.path === PREFERENCES_PREFIX || req.path.startsWith(`${PREFERENCES_PREFIX}/`)) && deps.preferencesApi !== undefined) {
    const answer = await preferencesRoutes(req, deps.preferencesApi, deps.port);
    if (answer !== undefined) {
      return answer;
    }
  }
  if (req.path.startsWith(`${PLAYER_PREFIX}/`) && deps.player !== undefined) {
    const answer = await playerRoutes(req, deps.player, (deps.preferences ?? (() => PREFERENCE_DEFAULTS))());
    if (answer !== undefined) {
      return answer;
    }
  }
  if (deps.sources !== undefined) {
    for (const [prefix, routes] of [
      [LASTFM_PREFIX, lastfmRoutes],
      [LISTENBRAINZ_PREFIX, listenbrainzRoutes],
      [MUSICBRAINZ_PREFIX, musicbrainzRoutes],
    ] as const) {
      if (req.path === prefix || req.path.startsWith(`${prefix}/`)) {
        const answer = await routes(req, deps.sources);
        if (answer !== undefined) {
          return answer;
        }
      }
    }
  }
  if (req.path.startsWith(SUGGEST_PREFIX)) {
    const answer = await suggestSongsRoutes(req, deps);
    if (answer !== undefined) {
      return answer;
    }
  }
  if ((req.path === BACKUP_PREFIX || req.path.startsWith(`${BACKUP_PREFIX}/`)) && deps.backup !== undefined) {
    return backupRoutes(req, deps.backup);
  }
  if ((req.path === SNAPSHOTS_PREFIX || req.path.startsWith(`${SNAPSHOTS_PREFIX}/`)) && deps.snapshots !== undefined) {
    const { snapshots } = deps;
    const entry = { label: (text: string): void => deps.history?.journal.label(text), failed: (reason: string): void => deps.history?.journal.failed(reason) };
    if (req.method !== "POST" || req.path !== SNAPSHOTS_COMMIT) {
      return snapshotRoutes(req, snapshots, entry);
    }
    try {
      return await withWriteLock(deps, () => snapshotRoutes(req, snapshots, entry));
    } catch (error) {
      // The lock is busy.
      if (error instanceof RouteError) {
        return { status: error.status, body: { error: error.message } };
      }
      throw error;
    }
  }
  if (req.path === "/api/jobs" || req.path.startsWith("/api/jobs/")) {
    return jobsRoute(req, deps);
  }
  if (req.path.startsWith(LINKS_PREFIX) && deps.links !== undefined) {
    return linkRoutes(req, deps.links);
  }
  if (req.path.startsWith(TRANSFER_PREFIX) && deps.accounts !== undefined && deps.matches !== undefined) {
    const transfer = {
      hub: deps.accounts.hub,
      matches: deps.matches,
      lengthSlackSeconds: (deps.preferences ?? (() => PREFERENCE_DEFAULTS))().advanced.lengthSlackSeconds,
    };
    return req.path === TRANSFER_COMMIT
      ? withWriteLock(deps, () => transferRoutes(req, transfer))
      : transferRoutes(req, transfer);
  }
  if (req.path.startsWith(MANAGER_PREFIX)) {
    return playlistRoutes(req, deps);
  }
  if (req.method === "GET" && req.path === "/api/history") {
    return historyList(deps);
  }
  if (req.method === "POST" && req.path === "/api/history/plan") {
    return historyPlan(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/history/undo") {
    return historyUndo(req.body, deps);
  }
  if (req.method === "GET" && req.path === "/api/session") {
    if (deps.accounts !== undefined && deps.ownerId === undefined) {
      throw new ServiceError(undefined, "not-connected", "No music service is connected");
    }
    return { status: 200, body: deps.session };
  }
  if (req.method === "GET" && req.path === "/api/playlists") {
    const playlists = await deps.service.getUserPlaylists();
    return { status: 200, body: { playlists } };
  }
  if (req.method === "POST" && req.path === "/api/resolve") {
    return resolve(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/commit") {
    return commit(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/resolve-albums") {
    return resolveAlbums(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/album-tracks") {
    return albumTracks(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/resolve-discography") {
    return resolveDiscographyRoute(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/new-releases") {
    return newReleases(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/new-releases/commit") {
    return commitNewReleasesRoute(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/similar/estimate") {
    return estimateSimilarRun(req.body);
  }
  if (req.method === "POST" && req.path === "/api/similar/walk") {
    return walkSimilar(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/similar/tracks") {
    return similarTracks(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/deduplicate/scan") {
    return scan(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/deduplicate/apply") {
    return apply(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/upgrade/resolve") {
    // Whether songs still play is judged on fresh reads.
    return withFreshSongs(() => upgradeResolve(req.body, deps));
  }
  if (req.method === "POST" && req.path === "/api/upgrade/commit") {
    return withFreshSongs(() => upgradeCommit(req.body, deps));
  }
  if (req.method === "POST" && req.path === "/api/export") {
    return exportData(req.body, deps, req.headers.service === ALL_SERVICES);
  }
  if (req.method === "POST" && req.path === "/api/import/resolve") {
    return importResolve(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/import/commit") {
    return importCommit(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/restore") {
    return restore(req.body, deps);
  }
  if (req.path.startsWith(COMPARE_PREFIX)) {
    const answer = await compareRoutes(req, deps);
    if (answer !== undefined) {
      return answer;
    }
  }
  if (req.method === "POST" && req.path === "/api/combine/resolve") {
    return combineResolve(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/split/resolve") {
    return splitResolve(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/split/commit") {
    return withWriteLock(deps, () => splitCommit(req.body, deps));
  }
  if (req.method === "POST" && req.path === "/api/health") {
    return withFreshSongs(async () => ({
      status: 200,
      body: await resolveHealth(deps.service, deps.ownerId === undefined ? {} : { owner: deps.ownerId }),
    }));
  }
  if (req.method === "POST" && req.path === "/api/health/apply") {
    return withWriteLock(deps, () => withFreshSongs(() => healthApply(req.body, deps)));
  }
  if (req.method === "POST" && req.path === "/api/stats") {
    return libraryStats(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/word-play/resolve") {
    return wordPlayResolve(req.body, deps);
  }
  if (req.method === "POST" && req.path === "/api/word-play/commit") {
    return wordPlayCommit(req.body, deps);
  }
  return { status: 404, body: { error: "not found" } };
}

const NO_HISTORY: ApiResponse = { status: 404, body: { error: "history is not available" } };

/** Every recorded change, newest first, summarised. */
function historyList(deps: ApiDeps): ApiResponse {
  if (deps.history === undefined) {
    return NO_HISTORY;
  }
  return { status: 200, body: { entries: deps.history.journal.items().map(toSummary) } };
}

/** Find the entry named by `body.id`, or the response saying why not. */
function findEntry(body: unknown, journal: Journal) {
  const id = isRecord(body) ? body["id"] : undefined;
  if (typeof id !== "string" || !/^[A-Za-z0-9]{1,40}$/.test(id)) {
    return { response: { status: 400, body: { error: "an entry id is required" } } };
  }
  const items = journal.items();
  const item = items.find((entry) => entry.id === id);
  if (item === undefined) {
    return { response: { status: 404, body: { error: `no history entry ${id}` } } };
  }
  return { item, items };
}

/** What undoing an entry would reverse (reads the account, changes nothing). */
async function historyPlan(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  if (deps.history === undefined) {
    return NO_HISTORY;
  }
  const found = findEntry(body, deps.history.journal);
  if (found.response !== undefined) {
    return found.response;
  }
  const plan = await planUndo(deps.service, found.item, found.items);
  return {
    status: 200,
    body: {
      entry: toSummary(found.item),
      steps: plan.steps.map(describeStep),
      notes: plan.notes,
      warnings: plan.warnings,
      ...(plan.blocked !== undefined && { blocked: plan.blocked }),
    },
  };
}

/** Undo an entry, planned afresh against the account as it is now. */
async function historyUndo(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  if (deps.history === undefined) {
    return NO_HISTORY;
  }
  const { journal } = deps.history;
  const found = findEntry(body, journal);
  if (found.response !== undefined) {
    return found.response;
  }
  const plan = await planUndo(deps.service, found.item, found.items);
  if (plan.blocked !== undefined) {
    return { status: 409, body: { error: plan.blocked } };
  }
  // A linked playlist whose sync this was is paused first: no sync may read
  // the undo half-done as the user's edits, or redo it at its next run.
  await deps.links?.undone(found.item.id, found.item.link);
  const outcome = await applyUndo(journal, deps.service, found.item, plan);
  return {
    status: 200,
    body: {
      entryId: outcome.entryId,
      undone: outcome.undone,
      done: outcome.done,
      failed: outcome.failed,
      notes: outcome.notes,
    },
  };
}

async function resolve(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseResolveInput(body, neverOf(deps), () => savedDefaults(deps).tracksPerArtist);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const plan = parsePlanOptions(body);
  if (!plan.ok) {
    return { status: 400, body: { error: plan.error } };
  }
  const result = await resolveArtistTracks(deps.service, {
    artists: input.value.artists,
    tracksPerArtist: input.value.tracksPerArtist,
    filter: input.value.filter,
    picker: await pickerFor(deps.service, plan.value),
  });
  return { status: 200, body: result };
}

async function commit(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseCommitInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  return writeTracksToTarget(deps.service, input.value.target, input.value.trackIds);
}

async function resolveAlbums(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseResolveAlbumsInput(body, neverOf(deps));
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const result = await resolveAlbumVersions(deps.service, {
    entries: input.value.entries,
    filter: input.value.filter,
  });
  return {
    status: 200,
    body: {
      resolvedAlbums: result.resolvedAlbums,
      excludedAlbums: result.excludedAlbums,
      // Lines that were not in the expected format are surfaced alongside the
      // ones that matched nothing, so the user sees every entry accounted for.
      unresolvedAlbums: [...result.unresolvedAlbums, ...input.value.malformed],
    },
  };
}

/**
 * Fetch the tracks of the given albums without writing anything.
 *
 * The album view calls this first and only writes (via `/api/commit`) once every
 * album has been fetched, so a retried album keeps its place in the user's
 * order instead of being appended after an earlier partial write.
 */
async function albumTracks(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseAlbumTracksInput(body, neverOf(deps));
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const plan = parsePlanOptions(body);
  if (!plan.ok) {
    return { status: 400, body: { error: plan.error } };
  }
  const picker = await pickerFor(deps.service, plan.value);
  const result = await fetchAlbumTracks(
    deps.service,
    input.value.albumIds,
    input.value.filter,
    picker,
  );
  return { status: 200, body: withPicker(result, picker) };
}

/**
 * Walk the similar artists of typed artists or an existing playlist, without
 * fetching the found artists' tracks (seeds' own tracks are included). The
 * view then fetches tracks in batches via `/api/similar/tracks`, so no single
 * request runs long enough for the browser to abort it, and commits via
 * `/api/commit`.
 */
async function walkSimilar(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseSimilarInput(body, neverOf(deps));
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const plan = parsePlanOptions(body);
  if (!plan.ok) {
    return { status: 400, body: { error: plan.error } };
  }
  const { source, walk, skipFavouriteArtists, similarFrom } = input.value;
  const service: QobuzApiService =
    similarFrom !== undefined && deps.similarVia !== undefined ? deps.similarVia(deps.service as MusicService, similarFrom) : deps.service;
  const picker = await pickerFor(service, plan.value);
  const extras = {
    ...(picker !== undefined && { picker }),
    ...(skipFavouriteArtists && { skipArtistIds: await favouriteArtistIds(service) }),
  };
  const result =
    source.type === "artists"
      ? await walkFromArtists(service, {
          ...walk,
          ...extras,
          artists: source.artists,
          tracksPerSeed: source.tracksPerSeed,
        })
      : await walkFromPlaylist(service, {
          ...walk,
          ...extras,
          playlistId: source.playlistId,
          maxSeeds: source.maxSeeds,
        });
  return { status: 200, body: withPicker(result, picker) };
}

/** The most artists `/api/similar/tracks` takes per request. */
const MAX_TRACK_BATCH = 50;

/** Fetch the top tracks of a batch of (walked) artists. */
async function similarTracks(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  if (!isRecord(body)) {
    return { status: 400, body: { error: "expected a JSON object" } };
  }
  const raw = body["artists"];
  const artists: Artist[] = Array.isArray(raw)
    ? raw.flatMap((a: unknown) => {
        const id = isRecord(a) ? readId<ArtistId>(a["id"]) : undefined;
        return isRecord(a) && id !== undefined && typeof a["name"] === "string" ? [{ id, name: a["name"] }] : [];
      })
    : [];
  if (!Array.isArray(raw) || artists.length === 0 || artists.length !== raw.length) {
    return { status: 400, body: { error: "artists must be a non-empty array of { id, name }" } };
  }
  if (artists.length > MAX_TRACK_BATCH) {
    return {
      status: 400,
      body: { error: `at most ${MAX_TRACK_BATCH} artists per request` },
    };
  }
  const tracksPerSimilar = intField(
    body,
    "tracksPerSimilar",
    "tracksPerSimilar",
    SIMILAR_SETTINGS.tracksPerSimilar,
  );
  if (!tracksPerSimilar.ok) {
    return { status: 400, body: { error: tracksPerSimilar.error } };
  }
  const filter = parseFilterInput(body["filter"], neverOf(deps));
  if (!filter.ok) {
    return { status: 400, body: { error: filter.error } };
  }
  const plan = parsePlanOptions(body);
  if (!plan.ok) {
    return { status: 400, body: { error: plan.error } };
  }
  const picker = await pickerFor(deps.service, plan.value);
  const result = await fetchArtistTracks(
    deps.service,
    artists.map((a) => ({ id: a.id, name: a.name })),
    tracksPerSimilar.value,
    filter.value,
    picker,
  );
  return { status: 200, body: withPicker(result, picker) };
}

/**
 * The plan-wide options of a playlist request: `skipFavourites` and `oneCopy`
 * (booleans) start a run; `picker`, the state a previous response returned,
 * carries one on across requests (so favourites are fetched once per run).
 */
type PlanOptions = { type: "start"; options: SongPickerOptions } | { type: "resume"; state: SongPickerState };

function parsePlanOptions(body: unknown): Parsed<PlanOptions> {
  if (!isRecord(body)) {
    return { ok: true, value: { type: "start", options: {} } };
  }
  if (body["picker"] !== undefined) {
    try {
      return { ok: true, value: { type: "resume", state: parseSongPickerState(body["picker"]) } };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }
  const skipFavourites = body["skipFavourites"] ?? false;
  const oneCopy = body["oneCopy"] ?? false;
  if (typeof skipFavourites !== "boolean" || typeof oneCopy !== "boolean") {
    return { ok: false, error: "skipFavourites and oneCopy must be booleans" };
  }
  return { ok: true, value: { type: "start", options: { skipFavourites, oneCopy } } };
}

/** The picker for these options, or undefined when it would exclude nothing. */
async function pickerFor(
  service: QobuzApiService,
  plan: PlanOptions,
): Promise<SongPicker | undefined> {
  const picker =
    plan.type === "resume"
      ? SongPicker.fromState(plan.state)
      : await createSongPicker(service, plan.options);
  return picker.active ? picker : undefined;
}

/** Add the picker's state to a response body, for the next request of the run. */
function withPicker<T extends object>(body: T, picker: SongPicker | undefined): T {
  return picker === undefined ? body : { ...body, picker: picker.state() };
}

/**
 * Estimate the largest outcome of a similar-artists run from its settings,
 * without calling Qobuz, so the view can warn before a very large run. A
 * playlist source counts its seed cap as the seed count.
 */
function estimateSimilarRun(body: unknown): ApiResponse {
  const input = parseSimilarInput(body, NO_NEVER);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const { source, walk } = input.value;
  const estimate = estimateSimilar({
    seedCount: source.type === "artists" ? source.artists.length : source.maxSeeds,
    tracksPerSeed: source.type === "artists" ? source.tracksPerSeed : 0,
    ...walk,
  });
  return { status: 200, body: { ...estimate, summary: describeEstimate(estimate) } };
}

/** Create a new playlist from the tracks, or add them to an existing one. */
async function writeTracksToTarget(
  service: QobuzApiService,
  target: CommitTarget,
  trackIds: readonly TrackId[],
): Promise<ApiResponse> {
  if (target.type === "new") {
    const playlist = await createPlaylistWithTracks(service, {
      name: target.name,
      trackIds,
      isPublic: target.isPublic,
      ...(target.description !== undefined && { description: target.description }),
    });
    return { status: 200, body: { playlist, added: trackIds, skipped: [] } };
  }
  const { added, skipped } = await addTracksToExistingPlaylist(service, {
    playlistId: target.playlistId,
    trackIds,
  });
  return { status: 200, body: { playlistId: target.playlistId, added, skipped } };
}

async function scan(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseScanInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const { source, keep, includeVersions } = input.value;
  if (source.type === "all-playlists") {
    // { within: [{ playlist, groups }], across: [...], playlistCount }
    return { status: 200, body: await scanAllPlaylists(deps.service, keep, { includeVersions }) };
  }
  const tracks =
    source.type === "playlist"
      ? await deps.service.getPlaylistTracks(source.playlistId)
      : await deps.service.getFavoriteTracks();

  let groups = deduplicateTracks(tracks, { includeVersions });
  if (strategyNeedsReleaseDates(keep) && groups.length > 0) {
    groups = await enrichReleaseDates(groups, (albumId) =>
      deps.service.getAlbumReleaseDate(albumId),
    );
  }
  const resolved = resolveDuplicateGroups(groups, keep);
  return { status: 200, body: { groups: resolved, versions: otherVersions(tracks, { includeVersions }, resolved) } };
}

async function apply(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseApplyInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const { source, removals } = input.value;
  if (source.type === "all-playlists") {
    const entries: PlaylistEntry[] = removals.flatMap((removal) =>
      removal.playlistId !== undefined && removal.playlistTrackId !== undefined
        ? [{ playlistId: removal.playlistId, playlistTrackId: removal.playlistTrackId }]
        : [],
    );
    const removed = await removePlaylistEntries(deps.service, entries);
    return { status: 200, body: { removed } };
  }
  if (source.type === "playlist") {
    const ids = removals
      .map((removal) => removal.playlistTrackId)
      .filter((id) => id !== undefined);
    await deps.service.removeTracksFromPlaylist(source.playlistId, ids);
    return { status: 200, body: { removed: ids.length } };
  }
  const ids = removals.map((removal) => removal.id);
  await deps.service.removeFavoriteTracks(ids);
  return { status: 200, body: { removed: ids.length } };
}

/** Resolve an upgrade & repair plan for a source (phase one), without writing. */
async function upgradeResolve(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseUpgradeResolveInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const { source, allowSignatureMatch, removeUnplayable } = input.value;
  const plan = await resolveUpgrades(deps.service, source, {
    allowSignatureMatch,
    removeUnplayable,
    ceiling: ceilingQuality((deps.preferences ?? (() => PREFERENCE_DEFAULTS))().advanced.upgradeCeiling),
  });
  return { status: 200, body: plan };
}

/** Write the chosen upgrade & repair changes (phase two). */
async function upgradeCommit(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseUpgradeCommitInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const result = await commitUpgrades(deps.service, input.value);
  return { status: 200, body: result };
}

/**
 * Export a collection or a full-account backup, returning the serialised text
 * and a suggested filename for the browser to download. Every playlist at once
 * comes back as a zip download (a file per playlist) instead.
 */
async function exportData(body: unknown, deps: ApiDeps, allServices: boolean): Promise<ApiResponse> {
  const input = parseExportInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const { source, format } = input.value;
  if (source.type === "all-playlists") {
    const files = await exportAllPlaylists(deps.service, format);
    const encoder = new TextEncoder();
    const bytes = createZip(
      files.map((file) => ({ name: file.filename, data: encoder.encode(file.content) })),
    );
    return {
      status: 200,
      body: undefined,
      file: { filename: `qobuz-playlists-${today()}.zip`, contentType: "application/zip", bytes },
    };
  }
  if (source.type === "account") {
    // On every service at once, the playlists of each signed-in account are the user's.
    const owner = allServices && deps.ownerIds !== undefined && deps.ownerIds.size > 0 ? deps.ownerIds : deps.ownerId;
    const backup = await buildBackup(deps.service, owner === undefined ? {} : { owner });
    return {
      status: 200,
      body: {
        filename: `qobuz-backup-${today()}.json`,
        content: serializeBackup(backup),
      },
    };
  }
  const collection = await collectCollection(deps.service, source);
  if (format === "m3u" && collection.kind !== "tracks") {
    return { status: 400, body: { error: "M3U can only hold tracks" } };
  }
  return {
    status: 200,
    body: {
      filename: `${exportBasename(source)}.${extensionFor(format)}`,
      content: serializeCollection(collection, format),
    },
  };
}

/** Parse and resolve an import to a plan (phase one), without writing. */
async function importResolve(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseImportResolveInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const { content, kind, list } = input.value;
  // Report the format actually read (a CSV may turn out to be a Spotify export).
  const format = effectiveImportFormat(content, input.value.format);
  let parsed;
  try {
    parsed = parseCollection(content, format, kind, list === undefined ? {} : { list });
  } catch (error) {
    return {
      status: 400,
      body: { error: error instanceof Error ? error.message : "could not parse" },
    };
  }
  const plan = await resolveImport(deps.service, parsed);
  return { status: 200, body: { ...plan, format } };
}

/** Write a resolved import plan to its destination (phase two). */
async function importCommit(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseImportCommitInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  try {
    const result = await commitImport(
      deps.service,
      input.value.plan,
      input.value.target,
      input.value.picks,
    );
    return { status: 200, body: result };
  } catch (error) {
    if (error instanceof ServiceError) {
      throw error;
    }
    return {
      status: 400,
      body: { error: error instanceof Error ? error.message : "could not import" },
    };
  }
}

/** Restore a full-account backup document. */
async function restore(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  if (!isRecord(body) || typeof body["content"] !== "string") {
    return { status: 400, body: { error: "content must be a string" } };
  }
  let backup;
  try {
    backup = parseBackup(body["content"]);
  } catch (error) {
    return {
      status: 400,
      body: { error: error instanceof Error ? error.message : "invalid backup" },
    };
  }
  const result = await restoreBackup(deps.service, backup);
  return { status: 200, body: result };
}

/**
 * Read an optional integer field, defaulting when absent.
 * Fails unless it is an integer within the bounds (`max` absent: no upper bound).
 */
function intField(
  record: Record<string, unknown>,
  key: string,
  label: string,
  bounds: SettingBounds,
): Parsed<number> {
  const raw = record[key];
  if (raw === undefined) {
    return { ok: true, value: bounds.fallback };
  }
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < bounds.min ||
    (bounds.max !== undefined && raw > bounds.max)
  ) {
    return {
      ok: false,
      error:
        bounds.max === undefined
          ? `${label} must be an integer of at least ${bounds.min}`
          : `${label} must be an integer between ${bounds.min} and ${bounds.max}`,
    };
  }
  return { ok: true, value: raw };
}

type SimilarSource =
  | { type: "artists"; artists: string[]; tracksPerSeed: number }
  | { type: "playlist"; playlistId: PlaylistId; maxSeeds: number };

interface SimilarInput {
  source: SimilarSource;
  walk: Required<Omit<WalkOptions, "skipArtistIds" | "picker">>;
  /** Never suggest the user's favourite artists. */
  skipFavouriteArtists: boolean;
  /** Where similar artists come from for this run; absent: the saved default. */
  similarFrom?: SimilarFrom;
}

function parseSimilarInput(body: unknown, never: NeverSource): Parsed<SimilarInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  const rawSource = body["source"];
  if (!isRecord(rawSource)) {
    return { ok: false, error: "source is required" };
  }
  let source: SimilarSource;
  if (rawSource["type"] === "artists") {
    if (!Array.isArray(rawSource["artists"])) {
      return { ok: false, error: "source.artists must be an array" };
    }
    const artists = rawSource["artists"]
      .filter((a): a is string => typeof a === "string")
      .map((a) => a.trim())
      .filter((a) => a.length > 0);
    if (artists.length === 0) {
      return { ok: false, error: "at least one artist is required" };
    }
    const tracksPerSeed = intField(
      rawSource,
      "tracksPerSeed",
      "source.tracksPerSeed",
      SIMILAR_SETTINGS.tracksPerSeed,
    );
    if (!tracksPerSeed.ok) {
      return tracksPerSeed;
    }
    source = { type: "artists", artists, tracksPerSeed: tracksPerSeed.value };
  } else if (rawSource["type"] === "playlist") {
    // A playlist id, or a pasted playlist link (any playlist, not only yours).
    const raw = rawSource["playlistId"];
    const playlistId = typeof raw === "string" ? parsePlaylistId(raw) : readId<PlaylistId>(raw);
    if (playlistId === undefined) {
      return { ok: false, error: "source.playlistId must be a playlist id or a playlist link" };
    }
    const maxSeeds = intField(rawSource, "maxSeeds", "source.maxSeeds", SIMILAR_SETTINGS.maxSeeds);
    if (!maxSeeds.ok) {
      return maxSeeds;
    }
    source = { type: "playlist", playlistId, maxSeeds: maxSeeds.value };
  } else {
    return { ok: false, error: "source.type must be artists or playlist" };
  }

  const similarPerArtist = intField(
    body,
    "similarPerArtist",
    "similarPerArtist",
    SIMILAR_SETTINGS.similarPerArtist,
  );
  if (!similarPerArtist.ok) {
    return similarPerArtist;
  }
  const depth = intField(body, "depth", "depth", SIMILAR_SETTINGS.depth);
  if (!depth.ok) {
    return depth;
  }
  const maxArtists = intField(body, "maxArtists", "maxArtists", SIMILAR_SETTINGS.maxArtists);
  if (!maxArtists.ok) {
    return maxArtists;
  }
  const tracksPerSimilar = intField(
    body,
    "tracksPerSimilar",
    "tracksPerSimilar",
    SIMILAR_SETTINGS.tracksPerSimilar,
  );
  if (!tracksPerSimilar.ok) {
    return tracksPerSimilar;
  }
  const replaceRepeats = body["replaceRepeats"] ?? false;
  if (typeof replaceRepeats !== "boolean") {
    return { ok: false, error: "replaceRepeats must be a boolean" };
  }
  const skipFavouriteArtists = body["skipFavouriteArtists"] ?? false;
  if (typeof skipFavouriteArtists !== "boolean") {
    return { ok: false, error: "skipFavouriteArtists must be a boolean" };
  }
  const similarFrom = body["similarFrom"];
  if (similarFrom !== undefined && !isSimilarFrom(similarFrom)) {
    return { ok: false, error: `similarFrom must be one of: ${SIMILAR_SOURCES.join(", ")}` };
  }
  const filter = parseFilterInput(body["filter"], never);
  if (!filter.ok) {
    return filter;
  }
  return {
    ok: true,
    value: {
      skipFavouriteArtists,
      ...(similarFrom !== undefined && { similarFrom }),
      source,
      walk: {
        similarPerArtist: similarPerArtist.value,
        depth: depth.value,
        tracksPerSimilar: tracksPerSimilar.value,
        maxArtists: maxArtists.value,
        replaceRepeats,
        filter: filter.value,
      },
    },
  };
}

interface ResolveInput {
  artists: string[];
  tracksPerArtist: number;
  filter: TrackFilter;
}

/**
 * The saved defaults, read when a request leaves a value out (the page normally
 * sends it): none without a settings store.
 *
 * @throws {SettingsFileError} if the file cannot be used (answered by `handleApi`).
 */
function savedDefaults(deps: ApiDeps): Defaults {
  return deps.settings?.read().settings.defaults ?? NO_DEFAULTS;
}

function parseResolveInput(body: unknown, never: NeverSource, savedTracks: () => number | null): Parsed<ResolveInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  if (!Array.isArray(body["artists"])) {
    return { ok: false, error: "artists must be an array" };
  }
  const artists = body["artists"]
    .filter((a): a is string => typeof a === "string")
    .map((a) => a.trim())
    .filter((a) => a.length > 0);
  if (artists.length === 0) {
    return { ok: false, error: "at least one artist is required" };
  }

  let tracksPerArtist: number = TRACKS_PER_ARTIST.fallback;
  const raw = body["tracksPerArtist"];
  if (raw !== undefined) {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < MIN_TRACKS_PER_ARTIST ||
      raw > MAX_TRACKS_PER_ARTIST
    ) {
      return {
        ok: false,
        error: `tracksPerArtist must be an integer between ${MIN_TRACKS_PER_ARTIST} and ${MAX_TRACKS_PER_ARTIST}`,
      };
    }
    tracksPerArtist = raw;
  } else {
    tracksPerArtist = savedTracks() ?? tracksPerArtist;
  }
  const filter = parseFilterInput(body["filter"], never);
  if (!filter.ok) {
    return filter;
  }
  return { ok: true, value: { artists, tracksPerArtist, filter: filter.value } };
}

type CommitTarget =
  | { type: "new"; name: string; isPublic?: boolean; description?: string }
  | { type: "existing"; playlistId: PlaylistId };

interface CommitInput {
  target: CommitTarget;
  trackIds: TrackId[];
}

function parseCommitInput(body: unknown): Parsed<CommitInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  const trackIds = Array.isArray(body["trackIds"]) ? body["trackIds"].map((id: unknown) => readId<TrackId>(id)) : [];
  if (trackIds.length === 0) {
    return { ok: false, error: "at least one track id is required" };
  }
  if (!trackIds.every((id) => id !== undefined)) {
    return { ok: false, error: "trackIds must be a list of ids" };
  }

  const target = parseCommitTarget(body["target"]);
  if (!target.ok) {
    return target;
  }
  return { ok: true, value: { target: target.value, trackIds } };
}

/** Parse the new/existing destination shared by both commit routes. */
function parseCommitTarget(value: unknown): Parsed<CommitTarget> {
  if (!isRecord(value)) {
    return { ok: false, error: "target is required" };
  }
  if (value["type"] === "new") {
    const name = typeof value["name"] === "string" ? value["name"].trim() : "";
    if (name.length === 0) {
      return { ok: false, error: "a playlist name is required" };
    }
    const target: CommitTarget = { type: "new", name };
    if (typeof value["isPublic"] === "boolean") {
      target.isPublic = value["isPublic"];
    }
    if (typeof value["description"] === "string" && value["description"].length > 0) {
      target.description = value["description"];
    }
    return { ok: true, value: target };
  }
  if (value["type"] === "existing") {
    const playlistId = readId<PlaylistId>(value["playlistId"]);
    if (playlistId === undefined) {
      return { ok: false, error: "playlistId is required" };
    }
    return { ok: true, value: { type: "existing", playlistId } };
  }
  return { ok: false, error: "target.type must be 'new' or 'existing'" };
}

interface ResolveAlbumsInput {
  entries: (AlbumEntry | AlbumLinkEntry)[];
  /**
   * Input lines that were neither "Artist - Album" lines nor album links (a
   * link to something else carries the reason).
   */
  malformed: string[];
  filter: TrackFilter;
}

function parseResolveAlbumsInput(body: unknown, never: NeverSource): Parsed<ResolveAlbumsInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  if (!Array.isArray(body["entries"])) {
    return { ok: false, error: "entries must be an array" };
  }
  const lines = body["entries"]
    .filter((line): line is string => typeof line === "string")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const entries: (AlbumEntry | AlbumLinkEntry)[] = [];
  const malformed: string[] = [];
  for (const line of lines) {
    const parsed = parseAlbumLine(line);
    if ("problem" in parsed) {
      malformed.push(parsed.problem);
    } else {
      entries.push(parsed.entry);
    }
  }
  if (entries.length === 0) {
    return {
      ok: false,
      error: "at least one album in 'Artist - Album' format, or an album link, is required",
    };
  }
  const filter = parseFilterInput(body["filter"], never);
  if (!filter.ok) {
    return filter;
  }
  return { ok: true, value: { entries, malformed, filter: filter.value } };
}

interface AlbumTracksInput {
  albumIds: AlbumId[];
  filter: TrackFilter;
}

function parseAlbumTracksInput(body: unknown, never: NeverSource): Parsed<AlbumTracksInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  const albumIds = Array.isArray(body["albumIds"]) ? body["albumIds"].map((id: unknown) => readAlbumId(id)) : [];
  if (albumIds.length === 0) {
    return { ok: false, error: "at least one album id is required" };
  }
  if (!albumIds.every((id) => id !== undefined)) {
    return { ok: false, error: "albumIds must be a list of ids" };
  }
  const filter = parseFilterInput(body["filter"], never);
  if (!filter.ok) {
    return filter;
  }
  return { ok: true, value: { albumIds, filter: filter.value } };
}

type DedupeSource =
  | { type: "playlist"; playlistId: PlaylistId }
  | { type: "favourites" }
  | { type: "all-playlists" };

/** Parse the shared source discriminator used by scan and apply. */
function parseSource(value: unknown): Parsed<DedupeSource> {
  if (!isRecord(value)) {
    return { ok: false, error: "source is required" };
  }
  if (value["type"] === "favourites" || value["type"] === "all-playlists") {
    return { ok: true, value: { type: value["type"] } };
  }
  if (value["type"] === "playlist") {
    const playlistId = readId<PlaylistId>(value["playlistId"]);
    if (playlistId === undefined) {
      return { ok: false, error: "playlistId is required" };
    }
    return { ok: true, value: { type: "playlist", playlistId } };
  }
  return { ok: false, error: "source.type must be 'playlist', 'favourites' or 'all-playlists'" };
}

interface ScanInput {
  source: DedupeSource;
  /** Keep strategies in order; later ones break the earlier ones' ties. */
  keep: KeepStrategy[];
  /** Count other versions (live, acoustic...) as the same song. */
  includeVersions: boolean;
}

function parseScanInput(body: unknown): Parsed<ScanInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  const source = parseSource(body["source"]);
  if (!source.ok) {
    return source;
  }
  // One strategy, a comma-separated chain, or an array of strategies.
  const rawKeep = body["keep"] ?? "first-added";
  const parts =
    typeof rawKeep === "string"
      ? rawKeep.split(",").map((part) => part.trim())
      : Array.isArray(rawKeep)
        ? rawKeep
        : [];
  if (parts.length === 0 || !parts.every(isKeepStrategy)) {
    return {
      ok: false,
      error: `keep must be one of: ${KEEP_STRATEGIES.join(", ")}, or a list of them`,
    };
  }
  const includeVersions = body["includeVersions"] ?? false;
  if (typeof includeVersions !== "boolean") {
    return { ok: false, error: "includeVersions must be a boolean" };
  }
  return { ok: true, value: { source: source.value, keep: parts, includeVersions } };
}

interface Removal {
  id: TrackId;
  playlistTrackId?: EntryId;
  /** The playlist an entry is in (all-playlists removals). */
  playlistId?: PlaylistId;
}

interface ApplyInput {
  source: DedupeSource;
  removals: Removal[];
}

function parseApplyInput(body: unknown): Parsed<ApplyInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  const source = parseSource(body["source"]);
  if (!source.ok) {
    return source;
  }
  if (!Array.isArray(body["removals"])) {
    return { ok: false, error: "removals must be an array" };
  }
  const removals: Removal[] = [];
  for (const item of body["removals"]) {
    const id = isRecord(item) ? readId<TrackId>(item["id"]) : undefined;
    if (!isRecord(item) || id === undefined) {
      return { ok: false, error: "each removal needs the id of a track" };
    }
    const removal: Removal = { id };
    if (item["playlistTrackId"] !== undefined) {
      const playlistTrackId = readId<EntryId>(item["playlistTrackId"]);
      if (playlistTrackId === undefined) {
        return { ok: false, error: "playlistTrackId must be an id" };
      }
      removal.playlistTrackId = playlistTrackId;
    }
    if (item["playlistId"] !== undefined) {
      const playlistId = readId<PlaylistId>(item["playlistId"]);
      if (playlistId === undefined) {
        return { ok: false, error: "playlistId must be an id" };
      }
      removal.playlistId = playlistId;
    }
    if (
      source.value.type === "all-playlists" &&
      (removal.playlistId === undefined || removal.playlistTrackId === undefined)
    ) {
      return {
        ok: false,
        error: "removals across playlists need a playlistId and a playlistTrackId",
      };
    }
    removals.push(removal);
  }
  if (removals.length === 0) {
    return { ok: false, error: "at least one track to remove is required" };
  }
  return { ok: true, value: { source: source.value, removals } };
}

interface UpgradeResolveInput {
  source: UpgradeSource;
  allowSignatureMatch: boolean;
  removeUnplayable: boolean;
}

function parseUpgradeResolveInput(body: unknown): Parsed<UpgradeResolveInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  const raw = body["source"];
  let source: UpgradeSource;
  if (!isRecord(raw)) {
    return { ok: false, error: "source is required" };
  } else if (raw["type"] === "favourites" || raw["type"] === "all-playlists") {
    source = { type: raw["type"] };
  } else if (raw["type"] === "playlist") {
    const playlistId = readId<PlaylistId>(raw["playlistId"]);
    if (playlistId === undefined) {
      return { ok: false, error: "source.playlistId must be a playlist id" };
    }
    source = { type: "playlist", playlistId };
  } else {
    return {
      ok: false,
      error: "source.type must be 'favourites', 'playlist' or 'all-playlists'",
    };
  }
  const allowSignatureMatch = body["allowSignatureMatch"] ?? false;
  const removeUnplayable = body["removeUnplayable"] ?? false;
  if (typeof allowSignatureMatch !== "boolean" || typeof removeUnplayable !== "boolean") {
    return { ok: false, error: "allowSignatureMatch and removeUnplayable must be booleans" };
  }
  return { ok: true, value: { source, allowSignatureMatch, removeUnplayable } };
}

/**
 * Parse `{ changes: [...] }` for an upgrade commit. Every change must be valid
 * (a malformed one fails the request rather than being dropped, since a
 * half-applied plan would surprise the user).
 */
function parseUpgradeCommitInput(body: unknown): Parsed<UpgradeChange[]> {
  if (!isRecord(body) || !Array.isArray(body["changes"])) {
    return { ok: false, error: "changes must be an array" };
  }
  const changes: UpgradeChange[] = [];
  for (const [index, item] of body["changes"].entries()) {
    const change = parseUpgradeChange(item);
    if (change === undefined) {
      return { ok: false, error: `changes[${index}] is not a valid change` };
    }
    changes.push(change);
  }
  if (changes.length === 0) {
    return { ok: false, error: "at least one change is required" };
  }
  return { ok: true, value: changes };
}

function parseUpgradeChange(item: unknown): UpgradeChange | undefined {
  const trackId = isRecord(item) ? readId<TrackId>(item["trackId"]) : undefined;
  if (!isRecord(item) || trackId === undefined) {
    return undefined;
  }
  const location = parseTrackLocation(item["location"]);
  if (location === undefined) {
    return undefined;
  }
  if (item["action"] === "remove") {
    return { action: "remove", location, trackId };
  }
  const newTrackId = readId<TrackId>(item["newTrackId"]);
  if (item["action"] === "replace" && newTrackId !== undefined && newTrackId !== trackId) {
    return { action: "replace", location, trackId, newTrackId };
  }
  return undefined;
}

function parseTrackLocation(value: unknown): TrackLocation | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (value["type"] === "favourites") {
    return { type: "favourites" };
  }
  const playlistId = readId<PlaylistId>(value["playlistId"]);
  const playlistTrackId = readId<EntryId>(value["playlistTrackId"]);
  return value["type"] === "playlist" && playlistId !== undefined && playlistTrackId !== undefined
    ? { type: "playlist", playlistId, playlistTrackId }
    : undefined;
}

interface ExportInput {
  source: ExportSource | { type: "all-playlists" };
  format: Format;
}

function parseExportInput(body: unknown): Parsed<ExportInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  const source = parseExportSource(body["source"]);
  if (!source.ok) {
    return source;
  }
  const format = body["format"];
  if (source.value.type === "account") {
    // A backup is always JSON; ignore any format sent alongside it.
    return { ok: true, value: { source: source.value, format: "json" } };
  }
  if (!isFormat(format)) {
    return { ok: false, error: `format must be one of: ${FORMATS.join(", ")}` };
  }
  return { ok: true, value: { source: source.value, format } };
}

function parseExportSource(value: unknown): Parsed<ExportInput["source"]> {
  if (!isRecord(value)) {
    return { ok: false, error: "source is required" };
  }
  switch (value["type"]) {
    case "favourite-tracks":
    case "favourite-albums":
    case "favourite-artists":
    case "account":
    case "all-playlists":
      return { ok: true, value: { type: value["type"] } };
    case "playlist":
      const playlistId = readId<PlaylistId>(value["playlistId"]);
      if (playlistId === undefined) {
        return { ok: false, error: "playlistId is required" };
      }
      return { ok: true, value: { type: "playlist", playlistId } };
    default:
      return {
        ok: false,
        error:
          "source.type must be favourite-tracks, favourite-albums, favourite-artists, playlist, all-playlists or account",
      };
  }
}

interface ImportResolveInput {
  format: ImportFormat;
  content: string;
  kind: CollectionKind;
  /** The one list to read of a file that holds several. */
  list?: string;
}

/** The longest list name a resolve request may name. */
const MAX_LIST_NAME = 300;

function parseImportResolveInput(body: unknown): Parsed<ImportResolveInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  if (!isImportFormat(body["format"])) {
    return { ok: false, error: `format must be one of: ${IMPORT_FORMATS.join(", ")}` };
  }
  if (typeof body["content"] !== "string" || body["content"].trim().length === 0) {
    return { ok: false, error: "content must be a non-empty string" };
  }
  const kind = body["kind"];
  if (kind !== "tracks" && kind !== "albums" && kind !== "artists") {
    return { ok: false, error: "kind must be tracks, albums or artists" };
  }
  const list = body["list"];
  if (list !== undefined && (typeof list !== "string" || list.length > MAX_LIST_NAME)) {
    return { ok: false, error: `list must be a string of at most ${MAX_LIST_NAME} characters` };
  }
  return {
    ok: true,
    value: { format: body["format"], content: body["content"], kind, ...(list !== undefined && { list }) },
  };
}

interface ImportCommitInput {
  plan: ImportPlan;
  /** The song chosen for each of the plan's lines to check (see commitImport). */
  picks: ImportPicks;
  target: ImportTarget;
}

/**
 * `{ plan, picks?, target }`. Whether each pick is one of its line's songs is
 * commitImport's check (a 400 naming the line); this one reads the shapes.
 */
function parseImportCommitInput(body: unknown): Parsed<ImportCommitInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  const plan = parseImportPlan(body["plan"]);
  if (!plan.ok) {
    return plan;
  }
  const picks = parseImportPicks(body["picks"]);
  if (!picks.ok) {
    return picks;
  }
  if (plan.value.matched.length === 0 && !picks.value.some((pick) => pick !== null)) {
    return { ok: false, error: "nothing to import: no item matched and no song was picked" };
  }
  const target = parseImportTarget(body["target"]);
  if (!target.ok) {
    return target;
  }
  return { ok: true, value: { plan: plan.value, picks: picks.value, target: target.value } };
}

/** `picks`: absent (none), or a list of track ids and nulls. */
function parseImportPicks(value: unknown): Parsed<ImportPicks> {
  if (value === undefined) {
    return { ok: true, value: [] };
  }
  const picks = Array.isArray(value)
    ? value.map((pick) => (pick === null ? null : readId<TrackId>(pick)))
    : undefined;
  if (picks === undefined || picks.some((pick) => pick === undefined)) {
    return { ok: false, error: "picks must be a list of track ids, or null for a line to leave out" };
  }
  return { ok: true, value: picks as (TrackId | null)[] };
}

function parseImportPlan(value: unknown): Parsed<ImportPlan> {
  if (!isRecord(value)) {
    return { ok: false, error: "plan is required" };
  }
  const kind = value["kind"];
  if (kind !== "tracks" && kind !== "albums" && kind !== "artists") {
    return { ok: false, error: "plan.kind must be tracks, albums or artists" };
  }
  if (!Array.isArray(value["matched"])) {
    return { ok: false, error: "plan.matched must be an array" };
  }
  const matched: MatchedItem[] = [];
  for (const item of value["matched"]) {
    if (!isRecord(item)) {
      continue;
    }
    const id = kind === "albums" ? readAlbumId(item["id"]) : readId<AnyId>(item["id"]);
    if (id === undefined) {
      return { ok: false, error: "each matched item needs an id" };
    }
    const label = typeof item["label"] === "string" ? item["label"] : shortId(id);
    matched.push({ label, id });
  }
  const toCheck = parseImportToCheck(value["toCheck"], kind, matched.length);
  if (!toCheck.ok) {
    return toCheck;
  }
  return { ok: true, value: { kind, matched, unmatched: [], toCheck: toCheck.value } };
}

/**
 * A plan's `toCheck`: absent, or its lines to check as resolve gave them -- a
 * label, a position among the `matched` items, and the songs offered.
 */
function parseImportToCheck(value: unknown, kind: CollectionKind, matched: number): Parsed<ImportToCheck[]> {
  if (value === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(value) || (kind !== "tracks" && value.length > 0)) {
    return { ok: false, error: "plan.toCheck must be a list, and only in a plan of tracks" };
  }
  const lines: ImportToCheck[] = [];
  for (const line of value) {
    if (!isRecord(line) || typeof line["label"] !== "string") {
      return { ok: false, error: "each line in plan.toCheck needs a label" };
    }
    const position = line["position"];
    if (typeof position !== "number" || !Number.isSafeInteger(position) || position < 0 || position > matched) {
      return { ok: false, error: `each line in plan.toCheck needs a position from 0 to ${matched}` };
    }
    const options = Array.isArray(line["options"]) ? line["options"].map(parseImportOption) : [];
    if (options.length === 0 || options.some((option) => option === undefined)) {
      return { ok: false, error: "each line in plan.toCheck needs its options, each with a track id and a title" };
    }
    lines.push({ label: line["label"], position, options: options as ImportOption[] });
  }
  return { ok: true, value: lines };
}

/** One song offered for a line to check; undefined unless it has an id and a title. */
function parseImportOption(value: unknown): ImportOption | undefined {
  if (!isRecord(value) || typeof value["title"] !== "string") {
    return undefined;
  }
  const id = readId<TrackId>(value["id"]);
  if (id === undefined) {
    return undefined;
  }
  const option: ImportOption = { id, title: value["title"] };
  for (const key of ["version", "artist", "album", "releaseDate"] as const) {
    const text = value[key];
    if (typeof text === "string") option[key] = text;
  }
  if (typeof value["duration"] === "number" && Number.isFinite(value["duration"])) {
    option.duration = value["duration"];
  }
  return option;
}

function parseImportTarget(value: unknown): Parsed<ImportTarget> {
  if (!isRecord(value)) {
    return { ok: false, error: "target is required" };
  }
  switch (value["type"]) {
    case "favourites":
      return { ok: true, value: { type: "favourites" } };
    case "playlist-new": {
      const name = typeof value["name"] === "string" ? value["name"].trim() : "";
      if (name.length === 0) {
        return { ok: false, error: "a playlist name is required" };
      }
      const target: ImportTarget = { type: "playlist-new", name };
      if (typeof value["isPublic"] === "boolean") {
        target.isPublic = value["isPublic"];
      }
      if (typeof value["description"] === "string" && value["description"].length > 0) {
        target.description = value["description"];
      }
      return { ok: true, value: target };
    }
    case "playlist-existing":
      const playlistId = readId<PlaylistId>(value["playlistId"]);
      if (playlistId === undefined) {
        return { ok: false, error: "playlistId is required" };
      }
      return {
        ok: true,
        value: { type: "playlist-existing", playlistId },
      };
    default:
      return {
        ok: false,
        error: "target.type must be favourites, playlist-new or playlist-existing",
      };
  }
}

function isFormat(value: unknown): value is Format {
  return typeof value === "string" && (FORMATS as readonly string[]).includes(value);
}

function isImportFormat(value: unknown): value is ImportFormat {
  return typeof value === "string" && (IMPORT_FORMATS as readonly string[]).includes(value);
}

/** A stable, human-readable base filename for an exported collection. */
function exportBasename(source: Exclude<ExportSource, { type: "account" }>): string {
  switch (source.type) {
    case "favourite-tracks":
      return "qobuz-favourite-tracks";
    case "favourite-albums":
      return "qobuz-favourite-albums";
    case "favourite-artists":
      return "qobuz-favourite-artists";
    case "playlist":
      return `${serviceOf(source.playlistId)}-playlist-${shortId(source.playlistId).replace(/[^a-z0-9-]+/gi, "-")}`;
  }
}

/** Today's date as YYYY-MM-DD, for backup filenames. */
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Combine playlists (phase one): fetch the chosen sources and return the
 * reviewable plan. The view saves the ticked tracks through `/api/commit`.
 */
async function combineResolve(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseCombineInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const { sources, seed, ...options } = input.value;
  const plan = await resolveCombine(deps.service, sources, {
    ...options,
    random: seededRandom(seed),
  });
  return { status: 200, body: plan };
}

interface CombineInput {
  sources: CombineSource[];
  mode: CombineMode;
  order: CombineOrder;
  keep: CombineKeep;
  matchSongs: boolean;
  /** Seed for a shuffle; random when absent. */
  seed: number;
}

/**
 * Parse `{ sources: [{ type: "favourites" } | { type: "playlist", playlistId }],
 * mode?, order?, keep?, matchSongs?, seed? }`.
 */
function parseCombineInput(body: unknown): Parsed<CombineInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  if (!Array.isArray(body["sources"])) {
    return { ok: false, error: "sources must be an array" };
  }
  const sources: CombineSource[] = [];
  for (const raw of body["sources"]) {
    const playlistId = isRecord(raw) ? readId<PlaylistId>(raw["playlistId"]) : undefined;
    if (isRecord(raw) && raw["type"] === "favourites") {
      sources.push({ type: "favourites" });
    } else if (isRecord(raw) && raw["type"] === "playlist" && playlistId !== undefined) {
      sources.push({ type: "playlist", playlistId });
    } else {
      return {
        ok: false,
        error: "each source must be { type: 'favourites' } or { type: 'playlist', playlistId }",
      };
    }
  }
  const problem = sourcesProblem(sources);
  if (problem !== undefined) {
    return { ok: false, error: problem };
  }
  const choice = <T extends string>(
    key: string,
    allowed: readonly T[],
    fallback: T,
  ): Parsed<T> => {
    const value = body[key] ?? fallback;
    return (allowed as readonly unknown[]).includes(value)
      ? { ok: true, value: value as T }
      : { ok: false, error: `${key} must be one of: ${allowed.join(", ")}` };
  };
  const mode = choice("mode", COMBINE_MODES, "merge");
  if (!mode.ok) return mode;
  const order = choice("order", COMBINE_ORDERS, "sequential");
  if (!order.ok) return order;
  const keep = choice("keep", COMBINE_KEEPS, "highest-quality");
  if (!keep.ok) return keep;
  const matchSongs = body["matchSongs"] ?? true;
  if (typeof matchSongs !== "boolean") {
    return { ok: false, error: "matchSongs must be a boolean" };
  }
  const seed = body["seed"] ?? Math.floor(Math.random() * 2 ** 32);
  if (!Number.isSafeInteger(seed)) {
    return { ok: false, error: "seed must be an integer" };
  }
  return {
    ok: true,
    value: {
      sources,
      mode: mode.value,
      order: order.value,
      keep: keep.value,
      matchSongs,
      seed: seed as number,
    },
  };
}

/**
 * Split a playlist or the favourites (phase one): `{ source: { type:
 * "favourites" } | { type: "playlist", playlistId }, by, template? }`. A
 * playlist that is not the user's own is only read, so it may be split.
 */
async function splitResolve(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const source = isRecord(body) ? body["source"] : undefined;
  let parsed: Exclude<StatsSource, { type: "everything" }>;
  const playlistId = isRecord(source) ? readId<PlaylistId>(source["playlistId"]) : undefined;
  if (isRecord(source) && source["type"] === "favourites") {
    parsed = { type: "favourites" };
  } else if (isRecord(source) && source["type"] === "playlist" && playlistId !== undefined) {
    parsed = { type: "playlist", playlistId };
  } else {
    return { status: 400, body: { error: "source must be favourites, or a playlist with a playlistId" } };
  }
  const by = parseSplitBy(isRecord(body) ? body["by"] : undefined);
  if (!by.ok) {
    return { status: 400, body: { error: by.error } };
  }
  const template = isRecord(body) ? body["template"] : undefined;
  if (template !== undefined && typeof template !== "string") {
    return { status: 400, body: { error: "template must be a string" } };
  }
  const library = await readSplitSource(deps.service, parsed);
  try {
    return { status: 200, body: planSplit(library, by.value, template) };
  } catch (error) {
    // planSplit's refusals (a bad template, too many parts, a number out of range).
    return { status: 400, body: { error: error instanceof Error ? error.message : "cannot split" } };
  }
}

/** Parse `{ way, top?, rest?, minutes?, tracks? }`; ranges are planSplit's to check. */
function parseSplitBy(value: unknown): Parsed<SplitBy> {
  const way = isRecord(value) ? value["way"] : undefined;
  if (!isRecord(value) || typeof way !== "string" || !(SPLIT_WAYS as readonly string[]).includes(way)) {
    return { ok: false, error: `by.way must be one of: ${SPLIT_WAYS.join(", ")}` };
  }
  const number = (key: string, fallback?: number): Parsed<number> => {
    const raw = value[key] ?? fallback;
    return typeof raw === "number" && Number.isFinite(raw)
      ? { ok: true, value: raw }
      : { ok: false, error: `by.${key} must be a number` };
  };
  switch (way) {
    case "artist": {
      const top = number("top", 10);
      if (!top.ok) return top;
      const rest = value["rest"] ?? true;
      if (typeof rest !== "boolean") {
        return { ok: false, error: "by.rest must be a boolean" };
      }
      return { ok: true, value: { way, top: top.value, rest } };
    }
    case "length": {
      const minutes = number("minutes");
      return minutes.ok ? { ok: true, value: { way, minutes: minutes.value } } : minutes;
    }
    case "count": {
      const tracks = number("tracks");
      return tracks.ok ? { ok: true, value: { way, tracks: tracks.value } } : tracks;
    }
    default:
      return { ok: true, value: { way: way as "decade" | "genre" | "year-added" | "quality" } };
  }
}

/**
 * Split (phase two): `{ parts: [{ name, trackIds }], isPublic? }` makes one new
 * playlist per part. All of it is checked before the first is made; the answer
 * is the result even when some parts failed.
 */
async function splitCommit(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const bad = (error: string): ApiResponse => ({ status: 400, body: { error } });
  if (!isRecord(body)) {
    return bad("expected a JSON object");
  }
  const raw = body["parts"];
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_PARTS) {
    return bad(`parts must be a list of 1 to ${MAX_PARTS} playlists`);
  }
  const isPublic = body["isPublic"];
  if (isPublic !== undefined && typeof isPublic !== "boolean") {
    return bad("isPublic must be a boolean");
  }
  const parts: SplitChoice[] = [];
  const services = new Set<string>();
  for (const part of raw) {
    const name = isRecord(part) && typeof part["name"] === "string" ? part["name"].trim() : "";
    if (name.length === 0) {
      return bad("Every playlist needs a name.");
    }
    if (name.length > 200) {
      const shown = name.length > 40 ? `${name.slice(0, 40)}…` : name;
      return bad(`"${shown}" is too long: a playlist's name can have at most 200 characters.`);
    }
    const given = isRecord(part) ? part["trackIds"] : undefined;
    if (!Array.isArray(given) || given.length === 0) {
      return bad(`"${name}" has no songs`);
    }
    const trackIds = given.map((id: unknown) => readId<TrackId>(id));
    if (!trackIds.every((id): id is TrackId => id !== undefined)) {
      return bad(`"${name}": trackIds must be a list of ids`);
    }
    for (const id of trackIds) {
      services.add(serviceOf(id));
    }
    parts.push({ name, trackIds });
  }
  if (services.size > 1) {
    return bad("the songs must all be on one service");
  }
  try {
    // commitSplit also checks the songs against the service the request is on (a bad-id, 400).
    return { status: 200, body: await commitSplit(deps.service, parts, { isPublic: isPublic === true }) };
  } catch (error) {
    if (error instanceof ServiceError) {
      throw error;
    }
    return bad(error instanceof Error ? error.message : "cannot split");
  }
}

/**
 * Library stats for a source (`{ source: { type: "favourites" | "everything" }
 * | { type: "playlist", playlistId } }`). Each decade and top-artist bucket
 * carries its track ids, which the view saves through `/api/commit`; `songs`
 * holds what matching needs of each track, to copy a bucket to another service.
 */
async function libraryStats(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const source = isRecord(body) ? body["source"] : undefined;
  let parsed: StatsSource;
  const playlistId = isRecord(source) ? readId<PlaylistId>(source["playlistId"]) : undefined;
  if (isRecord(source) && (source["type"] === "favourites" || source["type"] === "everything")) {
    parsed = { type: source["type"] };
  } else if (isRecord(source) && source["type"] === "playlist" && playlistId !== undefined) {
    parsed = { type: "playlist", playlistId };
  } else {
    return {
      status: 400,
      body: { error: "source must be favourites, everything, or a playlist with a playlistId" },
    };
  }
  const library = await collectLibrary(deps.service, parsed);
  const songs = library.tracks.map(({ id, title, version, artist, isrc, album, duration }) => ({
    id,
    title,
    ...(version !== undefined && { version }),
    ...(artist !== undefined && { artist }),
    ...(isrc !== undefined && { isrc }),
    ...(album !== undefined && { album }),
    ...(duration !== undefined && { duration }),
  }));
  return { status: 200, body: { ...computeStats(library), songs } };
}

/** Add the albums / follow the artists of a health report: `{ type, albumIds }` or `{ type, artistIds }`. */
async function healthApply(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const bad = (error: string): ApiResponse => ({ status: 400, body: { error } });
  if (!isRecord(body)) {
    return bad("expected a JSON object");
  }
  const keys = Object.keys(body).sort().join();
  let fix: HealthFix;
  if (body["type"] === "favourite-albums" && keys === "albumIds,type") {
    const ids = Array.isArray(body["albumIds"]) ? body["albumIds"].map((id: unknown) => readAlbumId(id)) : [];
    if (!ids.every((id): id is AlbumId => id !== undefined)) return bad("albumIds must be a list of album ids");
    fix = { type: "favourite-albums", albumIds: ids };
  } else if (body["type"] === "follow-artists" && keys === "artistIds,type") {
    const ids = Array.isArray(body["artistIds"]) ? body["artistIds"].map((id: unknown) => readId<ArtistId>(id)) : [];
    if (!ids.every((id): id is ArtistId => id !== undefined)) return bad("artistIds must be a list of artist ids");
    fix = { type: "follow-artists", artistIds: ids };
  } else {
    return bad("expected { type: favourite-albums, albumIds } or { type: follow-artists, artistIds }");
  }
  return { status: 200, body: await commitHealth(deps.service, fix) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// ---------------------------------------------------------------------------
// Word play: playlists made out of song titles.

/** The longest word-play text accepted, in characters. */
const MAX_WORD_PLAY_TEXT = 1000;

/**
 * Build a word-play plan. Input the feature rejects (an empty or overlong
 * sentence, an acrostic without letters) is a 400; Qobuz failures stay 502.
 */
async function wordPlayResolve(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseWordPlayInput(body, neverOf(deps));
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  try {
    const plan = await resolveWordPlay(deps.service, input.value.request, {
      match: input.value.match,
      filter: input.value.filter,
    });
    return { status: 200, body: plan };
  } catch (error) {
    if (error instanceof ServiceError) {
      throw error;
    }
    return {
      status: 400,
      body: { error: error instanceof Error ? error.message : "invalid request" },
    };
  }
}

/** Write the chosen songs, in order, to a new or existing playlist. */
async function wordPlayCommit(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  const input = parseCommitInput(body);
  if (!input.ok) {
    return { status: 400, body: { error: input.error } };
  }
  const result = await commitWordPlay(deps.service, {
    target: input.value.target,
    trackIds: input.value.trackIds,
  });
  return { status: 200, body: result };
}

// --- Playlist from albums: an artist's discography -------------------------

/**
 * Resolve an artist's discography into the same album groups as
 * `/api/resolve-albums`, so the album view's review flow takes over unchanged.
 * Body: `{ artist: string, include?: ReleaseType[], oneVersion?: boolean,
 * filter? }`.
 */
async function resolveDiscographyRoute(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  if (!isRecord(body)) {
    return { status: 400, body: { error: "expected a JSON object" } };
  }
  const artist = typeof body["artist"] === "string" ? body["artist"].trim() : "";
  if (artist.length === 0) {
    return { status: 400, body: { error: "an artist name is required" } };
  }
  const include = parseReleaseTypes(body["include"], ["album"]);
  if (!include.ok) {
    return { status: 400, body: { error: include.error } };
  }
  const oneVersion = body["oneVersion"] ?? true;
  if (typeof oneVersion !== "boolean") {
    return { status: 400, body: { error: "oneVersion must be a boolean" } };
  }
  const filter = parseFilterInput(body["filter"], neverOf(deps));
  if (!filter.ok) {
    return { status: 400, body: { error: filter.error } };
  }
  const result = await resolveDiscography(deps.service, {
    artist,
    include: include.value,
    oneVersion,
    filter: filter.value,
  });
  return { status: 200, body: result };
}

interface WordPlayInput {
  request: WordPlayRequest;
  match: MatchOptions;
  filter: TrackFilter;
}

/**
 * Parse `{ mode, text?, count?, split?, maxSpan?, source?, match?, filter? }`:
 * `text` for every mode but `a-to-z`; `count` for contains/exact; `split` and
 * `maxSpan` for sentence; `source` (`{ type: "favourites" }` or
 * `{ type: "playlist", playlistId }`) for acrostic and a-to-z; `match` holds
 * optional booleans overriding {@link DEFAULT_MATCH_OPTIONS}.
 */
function parseWordPlayInput(body: unknown, never: NeverSource): Parsed<WordPlayInput> {
  if (!isRecord(body)) {
    return { ok: false, error: "expected a JSON object" };
  }
  const mode = body["mode"];
  if (typeof mode !== "string" || !(WORD_PLAY_MODES as readonly string[]).includes(mode)) {
    return { ok: false, error: `mode must be one of: ${WORD_PLAY_MODES.join(", ")}` };
  }
  const match = parseMatchOptions(body["match"]);
  if (!match.ok) {
    return match;
  }
  const filter = parseFilterInput(body["filter"], never);
  if (!filter.ok) {
    return filter;
  }
  const request = parseWordPlayRequest(mode as WordPlayMode, body);
  if (!request.ok) {
    return request;
  }
  return {
    ok: true,
    value: { request: request.value, match: match.value, filter: filter.value },
  };
}

function parseWordPlayRequest(
  mode: WordPlayMode,
  body: Record<string, unknown>,
): Parsed<WordPlayRequest> {
  if (mode === "a-to-z") {
    const source = parseWordPlaySource(body["source"]);
    return source.ok ? { ok: true, value: { mode, source: source.value } } : source;
  }
  const raw = body["text"];
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length === 0) {
    return {
      ok: false,
      error: mode === "sentence" ? "a sentence is required" : "a word is required",
    };
  }
  if (text.length > MAX_WORD_PLAY_TEXT) {
    return { ok: false, error: `text must be at most ${MAX_WORD_PLAY_TEXT} characters` };
  }
  if (mode === "contains" || mode === "exact") {
    const count = intField(body, "count", "count", WORD_PLAY_COUNT);
    return count.ok ? { ok: true, value: { mode, text, count: count.value } } : count;
  }
  if (mode === "sentence") {
    const split = body["split"] ?? "fewest";
    if (typeof split !== "string" || !(SPLIT_OBJECTIVES as readonly string[]).includes(split)) {
      return { ok: false, error: `split must be one of: ${SPLIT_OBJECTIVES.join(", ")}` };
    }
    const maxSpan = intField(body, "maxSpan", "maxSpan", WORD_PLAY_MAX_SPAN);
    if (!maxSpan.ok) {
      return maxSpan;
    }
    return {
      ok: true,
      value: { mode, text, split: split as SplitObjective, maxSpan: maxSpan.value },
    };
  }
  const source = parseWordPlaySource(body["source"]);
  return source.ok ? { ok: true, value: { mode, text, source: source.value } } : source;
}

function parseWordPlaySource(value: unknown): Parsed<WordPlaySource> {
  if (isRecord(value) && value["type"] === "favourites") {
    return { ok: true, value: { type: "favourites" } };
  }
  if (isRecord(value) && value["type"] === "playlist") {
    const playlistId = readId<PlaylistId>(value["playlistId"]);
    if (playlistId === undefined) {
      return { ok: false, error: "source.playlistId must be a playlist id" };
    }
    return { ok: true, value: { type: "playlist", playlistId } };
  }
  return { ok: false, error: "source.type must be favourites or playlist" };
}

function parseMatchOptions(value: unknown): Parsed<MatchOptions> {
  if (value === undefined) {
    return { ok: true, value: { ...DEFAULT_MATCH_OPTIONS } };
  }
  if (!isRecord(value)) {
    return { ok: false, error: "match must be an object" };
  }
  const options: MatchOptions = { ...DEFAULT_MATCH_OPTIONS };
  for (const key of Object.keys(DEFAULT_MATCH_OPTIONS) as (keyof MatchOptions)[]) {
    const raw = value[key];
    if (raw === undefined) {
      continue;
    }
    if (typeof raw !== "boolean") {
      return { ok: false, error: `match.${key} must be a boolean` };
    }
    options[key] = raw;
  }
  return { ok: true, value: options };
}

/** Parse an optional, non-empty list of release types, defaulting when absent. */
function parseReleaseTypes(
  raw: unknown,
  fallback: readonly ReleaseType[] | (() => readonly ReleaseType[]),
): Parsed<ReleaseType[]> {
  if (raw === undefined) {
    return { ok: true, value: [...(typeof fallback === "function" ? fallback() : fallback)] };
  }
  const known = RELEASE_TYPES as readonly unknown[];
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((type) => known.includes(type))) {
    return {
      ok: false,
      error: `include must be a non-empty array of: ${RELEASE_TYPES.join(", ")}`,
    };
  }
  return { ok: true, value: [...new Set(raw as ReleaseType[])] };
}

// --- New releases ------------------------------------------------------------

/** The most releases one commit takes. */
const MAX_COMMIT_RELEASES = 500;

/**
 * Find recent releases of the user's artists, without writing anything.
 * Body: `{ source: { type: "favourites" } | { type: "playlist", playlistId },
 * since?: "YYYY-MM-DD", include?: ReleaseType[], filter? }`.
 */
async function newReleases(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  if (!isRecord(body)) {
    return { status: 400, body: { error: "expected a JSON object" } };
  }
  const source = parseArtistSource(body["source"]);
  if (!source.ok) {
    return { status: 400, body: { error: source.error } };
  }
  const since = body["since"];
  if (since !== undefined && (typeof since !== "string" || !isIsoDate(since))) {
    return { status: 400, body: { error: "since must be a date as YYYY-MM-DD" } };
  }
  const include = parseReleaseTypes(body["include"], () => savedDefaults(deps).newReleasesInclude ?? DEFAULT_NEW_RELEASE_INCLUDE);
  if (!include.ok) {
    return { status: 400, body: { error: include.error } };
  }
  const filter = parseFilterInput(body["filter"], neverOf(deps));
  if (!filter.ok) {
    return { status: 400, body: { error: filter.error } };
  }
  const now = new Date();
  const savedDays = since === undefined ? savedDefaults(deps).newReleasesDays : null;
  const plan = await findNewReleases(deps.service, {
    source: source.value,
    include: include.value,
    filter: filter.value,
    now,
    ...(since !== undefined && { since }),
    ...(savedDays !== null && { since: daysBefore(now, savedDays) }),
  });
  return { status: 200, body: plan };
}

/**
 * Put chosen releases in a new playlist or the favourite albums.
 * Body: `{ albumIds: AlbumId[], target: { type: "playlist", name, isPublic? } |
 * { type: "favourite-albums" }, filter? }`.
 */
async function commitNewReleasesRoute(body: unknown, deps: ApiDeps): Promise<ApiResponse> {
  if (!isRecord(body)) {
    return { status: 400, body: { error: "expected a JSON object" } };
  }
  const raw = body["albumIds"];
  const albumIds = Array.isArray(raw) ? raw.map(readAlbumId) : [];
  if (albumIds.length === 0 || !albumIds.every((id) => id !== undefined)) {
    return { status: 400, body: { error: "albumIds must be a non-empty array of album ids" } };
  }
  if (albumIds.length > MAX_COMMIT_RELEASES) {
    return {
      status: 400,
      body: { error: `at most ${MAX_COMMIT_RELEASES} releases per request` },
    };
  }
  const target = parseNewReleasesTarget(body["target"]);
  if (!target.ok) {
    return { status: 400, body: { error: target.error } };
  }
  const filter = parseFilterInput(body["filter"], neverOf(deps));
  if (!filter.ok) {
    return { status: 400, body: { error: filter.error } };
  }
  const result = await commitNewReleases(deps.service, {
    albumIds,
    target: target.value,
    filter: filter.value,
  });
  return { status: 200, body: result };
}

function parseArtistSource(value: unknown): Parsed<ArtistSource> {
  if (!isRecord(value)) {
    return { ok: false, error: "source is required" };
  }
  if (value["type"] === "favourites") {
    return { ok: true, value: { type: "favourites" } };
  }
  if (value["type"] === "playlist") {
    const playlistId = readId<PlaylistId>(value["playlistId"]);
    if (playlistId === undefined) {
      return { ok: false, error: "source.playlistId must be a playlist id" };
    }
    return { ok: true, value: { type: "playlist", playlistId } };
  }
  return { ok: false, error: "source.type must be favourites or playlist" };
}

function parseNewReleasesTarget(value: unknown): Parsed<NewReleasesTarget> {
  if (!isRecord(value)) {
    return { ok: false, error: "target is required" };
  }
  if (value["type"] === "favourite-albums") {
    return { ok: true, value: { type: "favourite-albums" } };
  }
  if (value["type"] === "playlist") {
    const name = typeof value["name"] === "string" ? value["name"].trim() : "";
    if (name.length === 0) {
      return { ok: false, error: "a playlist name is required" };
    }
    const isPublic = value["isPublic"] ?? false;
    if (typeof isPublic !== "boolean") {
      return { ok: false, error: "target.isPublic must be a boolean" };
    }
    return { ok: true, value: { type: "playlist", name, isPublic } };
  }
  return { ok: false, error: "target.type must be playlist or favourite-albums" };
}

const JOB_PATH = /^\/api\/jobs\/([0-9a-f]{8})(\/[a-z]+)?$/;

/** The job routes (see ApiDeps.jobs); validation errors are 400, unknown ids 404. */
async function jobsRoute(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse> {
  const jobs = deps.jobs;
  if (jobs === undefined) {
    return { status: 404, body: { error: "not found" } };
  }
  const body = isRecord(req.body) ? req.body : {};
  try {
    if (req.path === "/api/jobs") {
      if (req.method === "GET") {
        return { status: 200, body: jobs.service.list() };
      }
      if (req.method === "POST") {
        return { status: 200, body: { job: jobs.service.create(body["job"], new Date()) } };
      }
    }
    if (req.method === "GET" && req.path === "/api/jobs/digest") {
      const raw = req.query?.["days"];
      const days = raw === undefined ? DIGEST_DAYS : /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
      if (days < 1 || days > MAX_DIGEST_DAYS) {
        return { status: 400, body: { error: `days must be a whole number from 1 to ${MAX_DIGEST_DAYS}` } };
      }
      const linked = new Set(deps.links?.list().links.map((view) => view.link.id));
      return { status: 200, body: digestOf(jobs.readRuns(), { now: new Date(), days, linked }) };
    }
    if (req.method === "POST" && req.path === "/api/jobs/preview") {
      if (!isRecord(body["job"])) {
        return { status: 400, body: { error: "a job is required" } };
      }
      return { status: 200, body: { preview: await jobs.preview(body["job"]) } };
    }
    if (req.method === "POST" && req.path === "/api/jobs/artists") {
      return await jobArtists(body, deps);
    }
    const match = JOB_PATH.exec(req.path);
    if (match === null) {
      return { status: 404, body: { error: "not found" } };
    }
    const id = match[1] ?? "";
    const action = match[2];
    if (action === undefined && req.method === "PUT") {
      return { status: 200, body: { job: jobs.service.update(id, body["job"]) } };
    }
    if (action === undefined && req.method === "DELETE") {
      return await deleteJob(id, body["deletePlaylist"] === true, deps, jobs.service);
    }
    if (action === "/enabled" && req.method === "POST") {
      if (typeof body["enabled"] !== "boolean") {
        return { status: 400, body: { error: "enabled must be true or false" } };
      }
      return { status: 200, body: { job: jobs.service.setEnabled(id, body["enabled"]) } };
    }
    if (action === "/resume" && req.method === "POST") {
      jobs.service.setEnabled(id, true);
      return { status: 200, body: { state: jobs.service.resume(id) } };
    }
    if (action === "/run" && req.method === "POST") {
      if (jobs.service.get(id) === undefined) {
        throw new UnknownJobError(id);
      }
      const summary = await jobs.runNow(id, body["dryRun"] === true);
      if (summary.status === "busy") {
        return { status: 409, body: { error: summary.message ?? "Jobs are already running.", summary } };
      }
      return { status: 200, body: { summary } };
    }
    if (action === "/suggestions" && req.method === "POST") {
      const keys = (field: string): readonly string[] | "all" | undefined => {
        const value = body[field];
        if (value === undefined) {
          return undefined;
        }
        if (value === "all" || (Array.isArray(value) && value.every((key) => typeof key === "string") && value.length <= 2_000)) {
          return value as readonly string[] | "all";
        }
        throw new Error(`${field} must be "all" or a list of suggestion keys`);
      };
      const accept = keys("accept");
      const ignore = keys("ignore");
      if ((accept === undefined) === (ignore === undefined)) {
        return { status: 400, body: { error: "give accept or ignore" } };
      }
      if (ignore !== undefined) {
        return { status: 200, body: { state: jobs.service.ignore(id, ignore) } };
      }
      if (jobs.service.get(id) === undefined) {
        throw new UnknownJobError(id);
      }
      const outcome = await jobs.accept(id, accept ?? []);
      if (outcome.status === "busy") {
        return { status: 409, body: { error: outcome.message, outcome } };
      }
      return { status: 200, body: { outcome } };
    }
    if (action === "/runs" && req.method === "GET") {
      const view = jobs.service.get(id);
      if (view === undefined) {
        throw new UnknownJobError(id);
      }
      return { status: 200, body: { runs: view.recentRuns } };
    }
    return { status: 404, body: { error: "not found" } };
  } catch (error) {
    if (error instanceof UnknownJobError) {
      return { status: 404, body: { error: error.message } };
    }
    if (error instanceof ServiceError || error instanceof SettingsFileError) {
      throw error;
    }
    if (error instanceof Error) {
      return { status: 400, body: { error: error.message } };
    }
    throw error;
  }
}

/** Look up typed artist names or links for a job's artist list. */
async function jobArtists(body: Record<string, unknown>, deps: ApiDeps): Promise<ApiResponse> {
  const queries = body["queries"];
  if (!Array.isArray(queries) || !queries.every((q) => typeof q === "string") || queries.length > 500) {
    return { status: 400, body: { error: "queries must be a list of up to 500 artist names or links" } };
  }
  const artists: ArtistRef[] = [];
  const problems: string[] = [];
  for (const query of (queries as string[]).map((q) => q.trim()).filter((q) => q.length > 0)) {
    const match = await lookUpArtist(deps.service, query);
    if ("problem" in match) {
      problems.push(match.problem);
    } else if (!artists.some((artist) => artist.id === match.artist.id)) {
      artists.push({ id: match.artist.id, name: match.artist.name });
    }
  }
  return { status: 200, body: { artists, problems } };
}

/** Forget a job, deleting its playlist (one history entry) when asked. */
async function deleteJob(
  id: string,
  deletePlaylist: boolean,
  deps: ApiDeps,
  service: JobsService,
): Promise<ApiResponse> {
  const { job, playlistId } = service.remove(id);
  if (!deletePlaylist || playlistId === undefined) {
    return { status: 200, body: { job, playlistDeleted: false } };
  }
  const remove = () => deps.service.deletePlaylist(playlistId);
  await (deps.history === undefined ? remove() : deps.history.journal.run({ tool: "managed" }, remove));
  return { status: 200, body: { job, playlistId, playlistDeleted: true } };
}
