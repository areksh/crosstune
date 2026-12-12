/**
 * Argument parsing for CLI commands.
 */

import { CACHE_KINDS, type CacheKind } from "../settings/cache.js";
import { PREFERENCE_DEFAULTS, PREFERENCE_GROUPS, type PreferenceGroup } from "../settings/preferences.js";
import type { BackupChange } from "../backup/change.js";
import { isServiceName, SERVICES, type ServiceName } from "../services/names.js";
import { isSimilarFrom, isSuggestFrom, MAX_FIT_MINUTES, NO_DEFAULTS, NUMBER_DEFAULTS, SIMILAR_SOURCES, SUGGEST_SOURCES, type Defaults, type NumberDefault, type SimilarFrom, type SuggestFrom } from "../settings/model.js";
import { serviceOf, type PlaylistId } from "../services/ids.js";
import {
  COMBINE_KEEPS,
  COMBINE_MODES,
  COMBINE_ORDERS,
  sourcesProblem,
  type CombineKeep,
  type CombineMode,
  type CombineOrder,
  type CombineSource,
} from "../features/combine.js";
import type { NeverKind } from "../features/never-list.js";
import { FOREIGN_FORMATS } from "../features/import-formats.js";
import { isKeepStrategy, KEEP_STRATEGIES, type KeepStrategy } from "../features/deduplicate.js";
import { DEFAULT_DISCOGRAPHY_INCLUDE, parseIncludeList } from "../features/discography.js";
import {
  FORMATS,
  IMPORT_FORMATS,
  type Format,
  type ImportFormat,
} from "../features/import-export.js";
import {
  DEFAULT_NEW_RELEASE_INCLUDE,
  isIsoDate,
  type ArtistSource,
  type NewReleasesTarget,
  type ReleaseWindow,
} from "../features/new-releases.js";
import {
  ALBUM_PREFERENCES,
  DEFAULT_ALBUM_PREFERENCE,
  type AlbumPreference,
} from "../features/playlist-from-albums.js";
import {
  ALBUM_ORDERS,
  parseFitMinutes,
  PLAYLIST_ORDERS,
  type AlbumOrder,
  type PlaylistOrder,
} from "../features/playlist-shape.js";
import { parsePlaylistId } from "../features/music-links.js";
import { sidesProblem, type CompareSide, type Which } from "../features/compare.js";
import type { ListRef } from "../snapshots/list.js";
import { SIMILAR_SETTINGS, type SettingBounds } from "../features/similar-artists.js";
import type { StatsSource } from "../features/stats.js";
import { DEFAULT_SEED_CAP, SEED_CAPS, SUGGEST_COUNT, type SeedCap } from "../features/suggest-songs.js";
import { SPLIT_WAYS, type SplitBy, type SplitWay } from "../features/split.js";
import type { UpgradeSource } from "../features/upgrade.js";
import {
  compileArtistTerm,
  compileTerm,
  parseDiscList,
  type TrackFilterSpec,
} from "../features/track-filter.js";
import {
  DEFAULT_MATCH_OPTIONS,
  SPLIT_OBJECTIVES,
  WORD_PLAY_COUNT,
  WORD_PLAY_MAX_SPAN,
  type MatchOptions,
  type SplitObjective,
  type WordPlayRequest,
  type WordPlaySource,
} from "../features/word-play.js";
import type { ReleaseType } from "../services/model.js";
import type { EventName } from "../notify/model.js";
import { DISCOVERY_LIMITS } from "../features/tool-limits.js";
import { JOB_NOTIFY, NEVER_CHOICES, SMART_ORDERS, type JobNotify, type NeverChoice, type Schedule, type Shape } from "../jobs/model.js";
import type { ScheduleTarget } from "../jobs/schedule-print.js";
import { DEFAULT_LOG_LEVEL, parseLogLevel, type LogLevel } from "./logger.js";

export interface ExtractedLogLevel {
  level: LogLevel;
  /** The arguments with the `--loglevel` option removed. */
  rest: string[];
}

/**
 * Pull the global `--loglevel <level>` (or `--loglevel=<level>`) option out of
 * an argument list, returning the chosen level and the remaining arguments.
 *
 * The option is global -- it may appear anywhere, before or after the command
 * and its own options -- so it is stripped here before per-command parsing.
 * It is not looked for after a bare `--`. Defaults to `info` when absent.
 *
 * @throws {Error} if the value is missing or not a valid level name.
 */
export function extractLogLevel(argv: readonly string[]): ExtractedLogLevel {
  let level: LogLevel = DEFAULT_LOG_LEVEL;
  const rest: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      // The options end here: what follows is values, left untouched.
      rest.push(...argv.slice(i));
      break;
    }
    if (arg === "--loglevel") {
      const raw = argv[i + 1];
      i += 1;
      if (raw === undefined) {
        throw new Error("--loglevel requires a value");
      }
      level = parseLogLevel(raw);
    } else if (arg !== undefined && arg.startsWith("--loglevel=")) {
      level = parseLogLevel(arg.slice("--loglevel=".length));
    } else if (arg !== undefined) {
      rest.push(arg);
    }
  }

  return { level, rest };
}

export interface PlaylistArgs {
  playlistName: string;
  artists: string[];
  tracksPerArtist?: number;
  isPublic: boolean;
  /** Present only when an exclude flag was given. */
  filter?: TrackFilterSpec;
  /** `--no-never-list`: leave the never-list out of this run. */
  ignoreNever: boolean;
  /** Present only when a plan flag (`--order`, `--fit`, ...) was given. */
  plan?: PlanArgs;
}

export interface AlbumPlaylistArgs {
  playlistName: string;
  /** Raw "Artist - Album" lines, parsed later into entries. */
  entries: string[];
  /** Start from this artist's discography instead of album lines. */
  discography?: {
    artist: string;
    /** Kinds of release to include (default studio albums). */
    include: ReleaseType[];
    /** Every release on its own, rather than one version of each album. */
    allVersions: boolean;
  };
  preference: AlbumPreference;
  isPublic: boolean;
  /** Present only when an exclude or `--discs` flag was given. */
  filter?: TrackFilterSpec;
  /** `--no-never-list`: leave the never-list out of this run. */
  ignoreNever: boolean;
  /** Present only when a plan flag (`--order`, `--fit`, ...) was given. */
  plan?: PlanArgs<AlbumOrder>;
}

/** Accumulates the filter flags shared by the playlist commands. */
class FilterFlags {
  readonly #excludeTracks: string[] = [];
  readonly #excludeAlbums: string[] = [];
  readonly #excludeArtists: string[] = [];
  #discs: number[] | undefined;
  #given = false;
  #ignoreNever = false;
  readonly #allowDiscs: boolean;
  readonly #takesNever: boolean;

  /**
   * @param allowDiscs whether `--discs` is a filter flag here.
   * @param takesNever whether `--no-never-list` is accepted here.
   */
  constructor(allowDiscs: boolean, takesNever = true) {
    this.#allowDiscs = allowDiscs;
    this.#takesNever = takesNever;
  }

  /** Whether `--no-never-list` was given. It does not make {@link spec} defined. */
  ignoreNever(): boolean {
    return this.#ignoreNever;
  }

  /**
   * Consume the filter flag at `argv[i]`, if it is one, returning how many
   * arguments it used (0 when `argv[i]` is not a filter flag). Terms and disc
   * lists are validated here so a typo fails before sign-in.
   *
   * @throws {Error} if the flag has no value, or the value is invalid.
   */
  take(argv: readonly string[], i: number): number {
    const flag = argv[i];
    if (flag === "--no-never-list" && this.#takesNever) {
      this.#ignoreNever = true;
      return 1;
    }
    if (
      flag !== "--exclude-track" &&
      flag !== "--exclude-album" &&
      flag !== "--exclude-artist" &&
      !(flag === "--discs" && this.#allowDiscs)
    ) {
      return 0;
    }
    const value = argv[i + 1];
    if (value === undefined) {
      throw new Error(`${flag} requires a value`);
    }
    this.#given = true;
    if (flag === "--discs") {
      this.#discs = parseDiscList(value);
    } else if (flag === "--exclude-artist") {
      compileArtistTerm(value);
      this.#excludeArtists.push(value);
    } else {
      compileTerm(value);
      (flag === "--exclude-track" ? this.#excludeTracks : this.#excludeAlbums).push(value);
    }
    return 2;
  }

  /** The spec, or undefined if no filter flag was given. */
  spec(): TrackFilterSpec | undefined {
    if (!this.#given) {
      return undefined;
    }
    return {
      excludeTracks: this.#excludeTracks,
      excludeAlbums: this.#excludeAlbums,
      excludeArtists: this.#excludeArtists,
      ...(this.#discs !== undefined && { discs: this.#discs }),
    };
  }
}

/**
 * The plan-shaping flags shared by the playlist builders: `--order`,
 * `--skip-favourites`, `--one-copy` and `--fit <minutes>`. `O` is the order
 * type the command takes.
 */
export interface PlanArgs<O extends string = PlaylistOrder> {
  order?: O;
  skipFavourites: boolean;
  oneCopy: boolean;
  fitMinutes?: number;
}

/** Accumulates the plan flags of a playlist builder. */
class PlanFlags<O extends string> {
  readonly #orders: readonly O[];
  #order: O | undefined;
  #skipFavourites = false;
  #oneCopy = false;
  #fitMinutes: number | undefined;
  #given = false;

  constructor(orders: readonly O[]) {
    this.#orders = orders;
  }

  /**
   * Consume the plan flag at `argv[i]`, if it is one, returning how many
   * arguments it used (0 when it is not a plan flag).
   *
   * @throws {Error} if a flag's value is missing or invalid.
   */
  take(argv: readonly string[], i: number): number {
    const flag = argv[i];
    const value = argv[i + 1];
    switch (flag) {
      case "--skip-favourites":
        this.#given = true;
        this.#skipFavourites = true;
        return 1;
      case "--one-copy":
        this.#given = true;
        this.#oneCopy = true;
        return 1;
      case "--order":
        if (value === undefined || !(this.#orders as readonly string[]).includes(value)) {
          throw new Error(
            `--order must be one of: ${this.#orders.join(", ")}${value === undefined ? "" : ` (got "${value}")`}`,
          );
        }
        this.#given = true;
        this.#order = value as O;
        return 2;
      case "--fit":
        if (value === undefined) {
          throw new Error("--fit requires a number of minutes");
        }
        this.#given = true;
        this.#fitMinutes = parseFitMinutes(value);
        return 2;
      default:
        return 0;
    }
  }

  /** The plan, or undefined if no plan flag was given. */
  args(): PlanArgs<O> | undefined {
    if (!this.#given) {
      return undefined;
    }
    return {
      ...(this.#order !== undefined && { order: this.#order }),
      skipFavourites: this.#skipFavourites,
      oneCopy: this.#oneCopy,
      ...(this.#fitMinutes !== undefined && { fitMinutes: this.#fitMinutes }),
    };
  }
}

/** Arguments for the `similar-artists` command. */
export interface SimilarArgs {
  source:
    | {
        type: "artists";
        playlistName: string;
        /** Seed names; empty means read them from stdin. */
        artists: string[];
        tracksPerSeed: number;
        isPublic: boolean;
      }
    | { type: "playlist"; playlistId: PlaylistId; maxSeeds: number; apply: boolean };
  similarPerArtist: number;
  depth: number;
  tracksPerSimilar: number;
  maxArtists: number;
  /** Go ahead even when the run is estimated to be very large. */
  yes: boolean;
  /** Replace artists that already came up with the next most similar. */
  replaceRepeats: boolean;
  /** Never suggest the user's favourite artists. */
  skipFavouriteArtists?: boolean;
  /** `--similar-from`: where similar artists come from this time; absent: the service itself. */
  similarFrom?: SimilarFrom;
  /** Present only when an exclude flag was given. */
  filter?: TrackFilterSpec;
  /** `--no-never-list`: leave the never-list out of this run. */
  ignoreNever: boolean;
  /** Present only when a plan flag (`--order`, `--fit`, ...) was given. */
  plan?: PlanArgs;
}

/** Where the deduplicator should look for tracks. */
export type DedupeSource =
  | { type: "playlist"; playlistId: PlaylistId }
  | { type: "favourites" }
  | { type: "all-playlists" };

export interface DedupeOptions {
  source: DedupeSource;
  /** Keep strategies in order; later ones break the earlier ones' ties. */
  keep: KeepStrategy[];
  /** Whether to actually remove duplicates (otherwise report only). */
  apply: boolean;
  /** Count other versions (live, acoustic, remixes) as the same song. */
  includeVersions: boolean;
}

const DEFAULT_KEEP: KeepStrategy = "first-added";

/**
 * Parse a `--keep` value: one strategy, or a comma-separated chain where each
 * later strategy breaks the ties of the earlier ones
 * (`highest-quality,oldest`).
 *
 * @throws {Error} if any part is not a known strategy.
 */
export function parseKeepChain(raw: string | undefined): KeepStrategy[] {
  const parts = (raw ?? "").split(",").map((part) => part.trim());
  const chain: KeepStrategy[] = [];
  for (const part of parts) {
    if (!isKeepStrategy(part)) {
      throw new Error(
        `--keep must be one of: ${KEEP_STRATEGIES.join(", ")}, or several joined by commas (got "${raw}")`,
      );
    }
    chain.push(part);
  }
  return chain;
}

/**
 * Parse the arguments for the `deduplicate` command.
 *
 * Exactly one source must be given: `--playlist <id>`, `--favourites`
 * (`--favorites` is accepted too) or `--all-playlists`. `--keep <strategy>`
 * chooses which copy to keep (default `first-added`); a comma-separated chain
 * breaks ties in order. `--include-versions` counts other versions of a song as
 * duplicates. `--apply` performs the removal; without it the command only
 * reports.
 *
 * @throws {Error} if the source or the keep strategy is missing/invalid.
 */
export function parseDedupeArgs(argv: readonly string[]): DedupeOptions {
  let playlistId: PlaylistId | undefined;
  let favourites = false;
  let allPlaylists = false;
  let keep: KeepStrategy[] = [DEFAULT_KEEP];
  let apply = false;
  let includeVersions = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--playlist") {
      const raw = argv[i + 1];
      i += 1;
      const value = parsePlaylistId(raw);
      if (value === undefined) {
        throw new Error(`--playlist must be a numeric id or a playlist link, got "${raw}"`);
      }
      playlistId = value;
    } else if (arg === "--favourites" || arg === "--favorites") {
      favourites = true;
    } else if (arg === "--all-playlists") {
      allPlaylists = true;
    } else if (arg === "--keep") {
      keep = parseKeepChain(argv[i + 1]);
      i += 1;
    } else if (arg === "--include-versions") {
      includeVersions = true;
    } else if (arg === "--apply") {
      apply = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const sources: DedupeSource[] = [
    ...(playlistId !== undefined ? [{ type: "playlist" as const, playlistId }] : []),
    ...(favourites ? [{ type: "favourites" as const }] : []),
    ...(allPlaylists ? [{ type: "all-playlists" as const }] : []),
  ];
  if (sources.length > 1) {
    throw new Error("Give only one of --playlist, --favourites or --all-playlists");
  }
  const source = sources[0];
  if (source === undefined) {
    throw new Error("A source is required: --playlist <id>, --favourites or --all-playlists");
  }
  return { source, keep, apply, includeVersions };
}

/**
 * The value of the option at `argv[i]`: the next argument. A missing value, or
 * one that is itself an option (`--name --public`), is an error rather than
 * silently swallowing the next flag.
 */
function optionValue(argv: readonly string[], i: number): string {
  const flag = argv[i];
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

/**
 * A positional argument in a command that takes free-form ones (artist names,
 * album lines, a file). Anything starting `--` that the command did not
 * recognise is a mistyped option and an error, not a name; a bare `--` ends the
 * options so a value that begins `--` can still be given after it.
 */
function positionalArg(arg: string): string {
  if (arg.startsWith("--")) {
    throw new Error(`Unknown option "${arg}" (put -- before a value that starts with --)`);
  }
  return arg;
}

/**
 * Parse the arguments for the `playlist-from-artists` command.
 *
 * Recognised options: `--name <name>` (required), `--tracks <n>` (positive
 * integer), `--public`, and the repeatable `--exclude-track <term>`,
 * `--exclude-album <term>` and `--exclude-artist <name>`. Without `--tracks`
 * the saved default count is used. All remaining
 * positional arguments are artist names. The plan flags (`--order`,
 * `--skip-favourites`, `--one-copy`, `--fit <minutes>`) are {@link PlanFlags}.
 *
 * @throws {Error} if `--name` is missing, `--tracks` is not a positive integer,
 *   or an exclude term is missing or an invalid `/regex/`.
 */
export function parsePlaylistArgs(argv: readonly string[], defaults: Defaults = NO_DEFAULTS): PlaylistArgs {
  let playlistName: string | undefined;
  let tracksPerArtist: number | undefined = defaults.tracksPerArtist ?? undefined;
  let isPublic = false;
  const artists: string[] = [];
  const filter = new FilterFlags(false);
  const plan = new PlanFlags(PLAYLIST_ORDERS);

  let rest = false; // after a bare `--`
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (rest) {
      artists.push(arg!);
      continue;
    }
    if (arg === "--") {
      rest = true;
      continue;
    }
    const used = filter.take(argv, i) || plan.take(argv, i);
    if (used > 0) {
      i += used - 1;
      continue;
    }
    switch (arg) {
      case "--name":
        playlistName = optionValue(argv, i);
        i += 1;
        break;
      case "--tracks": {
        const raw = optionValue(argv, i);
        i += 1;
        const value = Number(raw);
        if (!Number.isInteger(value) || value <= 0) {
          throw new Error(`--tracks must be a positive integer, got "${raw}"`);
        }
        tracksPerArtist = value;
        break;
      }
      case "--public":
        isPublic = true;
        break;
      default:
        if (arg !== undefined) {
          artists.push(positionalArg(arg));
        }
    }
  }

  if (playlistName === undefined || playlistName.length === 0) {
    throw new Error("--name <playlist name> is required");
  }

  const spec = filter.spec();
  const planArgs = plan.args();
  return {
    playlistName,
    artists,
    isPublic,
    ...(tracksPerArtist !== undefined && { tracksPerArtist }),
    ignoreNever: filter.ignoreNever(),
    ...(spec !== undefined && { filter: spec }),
    ...(planArgs !== undefined && { plan: planArgs }),
  };
}

/**
 * Parse the arguments for the `playlist-from-albums` command.
 *
 * Recognised options: `--name <name>` (required), `--prefer <preference>` (which
 * version to pick when an album has several; default `highest-quality`),
 * `--public`, `--discs <list>` (e.g. "1" or "1,3-4"), and the repeatable
 * `--exclude-track <term>`, `--exclude-album <term>` and
 * `--exclude-artist <name>`. All remaining positional arguments are
 * "Artist - Album" lines -- unless `--discography <artist>` is given, which
 * takes that artist's releases instead (no lines then), narrowed by
 * `--include <kinds>` (comma-separated albums, eps, live, compilations;
 * default albums) and, with `--all-versions`, listing every edition of an
 * album rather than one. The plan flags are {@link PlanFlags}, with
 * `--order as-listed|shuffle`.
 *
 * @throws {Error} if `--name` is missing, `--prefer` is not a valid preference,
 *   a filter flag is missing its value or invalid, `--include` is invalid, or
 *   the discography flags are mixed with album lines (or given without it).
 */
export function parseAlbumArgs(argv: readonly string[]): AlbumPlaylistArgs {
  let playlistName: string | undefined;
  let preference: AlbumPreference = DEFAULT_ALBUM_PREFERENCE;
  let isPublic = false;
  let discographyArtist: string | undefined;
  let include: ReleaseType[] | undefined;
  let allVersions = false;
  const entries: string[] = [];
  const filter = new FilterFlags(true);
  const plan = new PlanFlags(ALBUM_ORDERS);

  let rest = false; // after a bare `--`
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (rest) {
      entries.push(arg!);
      continue;
    }
    if (arg === "--") {
      rest = true;
      continue;
    }
    const used = filter.take(argv, i) || plan.take(argv, i);
    if (used > 0) {
      i += used - 1;
      continue;
    }
    switch (arg) {
      case "--name":
        playlistName = optionValue(argv, i);
        i += 1;
        break;
      case "--prefer": {
        const raw = optionValue(argv, i);
        i += 1;
        if (!isAlbumPreference(raw)) {
          throw new Error(
            `--prefer must be one of: ${ALBUM_PREFERENCES.join(", ")} (got "${raw}")`,
          );
        }
        preference = raw;
        break;
      }
      case "--public":
        isPublic = true;
        break;
      case "--discography": {
        const raw = argv[i + 1]?.trim();
        i += 1;
        if (raw === undefined || raw.length === 0 || raw.startsWith("--")) {
          throw new Error("--discography requires an artist name");
        }
        discographyArtist = raw;
        break;
      }
      case "--include":
        include = parseIncludeList(optionValue(argv, i));
        i += 1;
        break;
      case "--all-versions":
        allVersions = true;
        break;
      default:
        if (arg !== undefined) {
          entries.push(positionalArg(arg));
        }
    }
  }

  if (playlistName === undefined || playlistName.length === 0) {
    throw new Error("--name <playlist name> is required");
  }
  if (discographyArtist === undefined && (include !== undefined || allVersions)) {
    throw new Error("--include and --all-versions only apply with --discography <artist>");
  }
  if (discographyArtist !== undefined && entries.length > 0) {
    throw new Error('Give either --discography <artist> or "Artist - Album" lines, not both');
  }

  const spec = filter.spec();
  const planArgs = plan.args();
  return {
    playlistName,
    entries,
    preference,
    isPublic,
    ...(planArgs !== undefined && { plan: planArgs }),
    ...(discographyArtist !== undefined && {
      discography: {
        artist: discographyArtist,
        include: include ?? [...DEFAULT_DISCOGRAPHY_INCLUDE],
        allVersions,
      },
    }),
    ignoreNever: filter.ignoreNever(),
    ...(spec !== undefined && { filter: spec }),
  };
}

function isAlbumPreference(value: string | undefined): value is AlbumPreference {
  return value !== undefined && (ALBUM_PREFERENCES as readonly string[]).includes(value);
}

/** What the `export` command should read from Qobuz. */
export type ExportSourceArg =
  | { type: "favourite-tracks" }
  | { type: "favourite-albums" }
  | { type: "favourite-artists" }
  | { type: "playlist"; playlistId: PlaylistId }
  | { type: "account" }
  | { type: "all-playlists" };

export interface ExportArgs {
  source: ExportSourceArg;
  /** Chosen output format; undefined lets the caller infer or default it. */
  format?: Format;
  /** Output file; undefined writes to stdout. */
  out?: string;
  /** Output directory for `--all-playlists` (one file per playlist). */
  outDir?: string;
}

/**
 * Parse the arguments for the `export` command.
 *
 * Exactly one source is required: `--favourites`, `--favourite-albums`,
 * `--favourite-artists`, `--playlist <id>`, `--account` (a full backup), or
 * `--all-playlists` (each playlist to its own file).
 * `--format <json|csv|text|m3u>` chooses the format (a backup is always JSON);
 * `--out <file>` writes to a file instead of stdout; `--all-playlists` needs
 * `--out-dir <dir>` instead.
 *
 * @throws {Error} if no source, more than one source, or an invalid format is
 *   given, or `--out-dir` is missing with `--all-playlists` or given without it.
 */
export function parseExportArgs(argv: readonly string[]): ExportArgs {
  const sources: ExportSourceArg[] = [];
  let format: Format | undefined;
  let out: string | undefined;
  let outDir: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--favourites":
      case "--favorites":
        sources.push({ type: "favourite-tracks" });
        break;
      case "--favourite-albums":
      case "--favorite-albums":
        sources.push({ type: "favourite-albums" });
        break;
      case "--favourite-artists":
      case "--favorite-artists":
        sources.push({ type: "favourite-artists" });
        break;
      case "--account":
        sources.push({ type: "account" });
        break;
      case "--all-playlists":
        sources.push({ type: "all-playlists" });
        break;
      case "--out-dir": {
        const raw = argv[i + 1];
        i += 1;
        if (raw === undefined || raw.length === 0) {
          throw new Error("--out-dir requires a directory");
        }
        outDir = raw;
        break;
      }
      case "--playlist": {
        const raw = argv[i + 1];
        i += 1;
        const value = parsePlaylistId(raw);
        if (value === undefined) {
          throw new Error(`--playlist must be a numeric id or a playlist link, got "${raw}"`);
        }
        sources.push({ type: "playlist", playlistId: value });
        break;
      }
      case "--format": {
        const raw = argv[i + 1];
        i += 1;
        if (!isFormat(raw)) {
          throw new Error(
            `--format must be one of: ${FORMATS.join(", ")} (got "${raw}")`,
          );
        }
        format = raw;
        break;
      }
      case "--out":
        out = argv[i + 1];
        i += 1;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (sources.length === 0) {
    throw new Error(
      "A source is required: --favourites, --favourite-albums, --favourite-artists, --playlist <id>, --all-playlists, or --account",
    );
  }
  if (sources.length > 1) {
    throw new Error("Give only one export source");
  }
  const source = sources[0]!;
  if (source.type === "all-playlists" && (outDir === undefined || out !== undefined)) {
    throw new Error("--all-playlists writes one file per playlist: give --out-dir <dir> (not --out)");
  }
  if (source.type !== "all-playlists" && outDir !== undefined) {
    throw new Error("--out-dir is only for --all-playlists; use --out <file>");
  }
  return {
    source,
    ...(format !== undefined && { format }),
    ...(out !== undefined && { out }),
    ...(outDir !== undefined && { outDir }),
  };
}

/** Where the `import` command should write the resolved items. */
export type ImportTargetArg =
  | { type: "favourites" }
  | { type: "favourite-albums" }
  | { type: "favourite-artists" }
  | { type: "playlist-existing"; playlistId: PlaylistId }
  | { type: "playlist-new"; name: string }
  | { type: "account" };

export interface ImportArgs {
  target: ImportTargetArg;
  /** Path to the file to import. */
  file: string;
  /** Chosen input format; undefined lets the caller infer it from the filename. */
  format?: ImportFormat;
  /** The one list to read from a file that holds several (`--list <name>`). */
  list?: string;
  /** Whether a new playlist should be public. */
  isPublic: boolean;
  /** Whether to actually write (otherwise resolve and report only). */
  apply: boolean;
  /**
   * Whether a title-only line (one to check) takes the first song offered for
   * it; without it those lines are left out. The same flag as `copy`'s.
   */
  acceptLikely: boolean;
}

/** Why `--list` is refused with a file of one list; the command repeats it once it knows the format. */
export const LIST_REFUSED =
  "--list is for a file that holds several lists (an Apple Music library, a TuneMyMusic file).";

/** The command line's error when an import file's format cannot be told, naming every format. */
export function importFormatUnknown(): string {
  return `Could not tell the format from the file's content or name; pass --format <${IMPORT_FORMATS.join("|")}>`;
}

/**
 * Parse the arguments for the `import` command.
 *
 * Exactly one target is required: `--favourites`, `--favourite-albums`,
 * `--favourite-artists`, `--playlist <id>` (an existing playlist), or
 * `--new-playlist <name>`. One positional file argument is required.
 * `--format` (one of the export formats, or `spotify` for an Exportify CSV)
 * overrides the format inferred from the filename; `--public` marks
 * a new playlist public; `--apply` performs the write (otherwise it is a dry run);
 * `--accept-likely` takes the first song offered for each title-only line;
 * `--list <name>` reads one list of a file that holds several.
 *
 * @throws {Error} if the target, the file, or a given format is missing/invalid.
 */
export function parseImportArgs(argv: readonly string[]): ImportArgs {
  const targets: ImportTargetArg[] = [];
  const files: string[] = [];
  let format: ImportFormat | undefined;
  let list: string | undefined;
  let isPublic = false;
  let apply = false;
  let acceptLikely = false;

  let rest = false; // after a bare `--`
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (rest) {
      files.push(arg!);
      continue;
    }
    if (arg === "--") {
      rest = true;
      continue;
    }
    switch (arg) {
      case "--favourites":
      case "--favorites":
        targets.push({ type: "favourites" });
        break;
      case "--favourite-albums":
      case "--favorite-albums":
        targets.push({ type: "favourite-albums" });
        break;
      case "--favourite-artists":
      case "--favorite-artists":
        targets.push({ type: "favourite-artists" });
        break;
      case "--playlist": {
        const raw = optionValue(argv, i);
        i += 1;
        const value = parsePlaylistId(raw);
        if (value === undefined) {
          throw new Error(`--playlist must be a numeric id or a playlist link, got "${raw}"`);
        }
        targets.push({ type: "playlist-existing", playlistId: value });
        break;
      }
      case "--new-playlist": {
        const name = optionValue(argv, i);
        i += 1;
        if (name === undefined || name.length === 0) {
          throw new Error("--new-playlist requires a name");
        }
        targets.push({ type: "playlist-new", name });
        break;
      }
      case "--account":
        targets.push({ type: "account" });
        break;
      case "--format": {
        const raw = optionValue(argv, i);
        i += 1;
        if (!isImportFormat(raw)) {
          throw new Error(
            `--format must be one of: ${IMPORT_FORMATS.join(", ")} (got "${raw}")`,
          );
        }
        format = raw;
        break;
      }
      case "--list": {
        const raw = optionValue(argv, i);
        i += 1;
        if (raw === undefined || raw.length === 0) {
          throw new Error("--list requires the name of a list");
        }
        list = raw;
        break;
      }
      case "--public":
        isPublic = true;
        break;
      case "--apply":
        apply = true;
        break;
      case "--accept-likely":
        acceptLikely = true;
        break;
      default:
        if (arg !== undefined) {
          files.push(positionalArg(arg));
        }
    }
  }

  if (targets.length === 0) {
    throw new Error(
      "A target is required: --favourites, --favourite-albums, --favourite-artists, --playlist <id>, --new-playlist <name>, or --account",
    );
  }
  if (targets.length > 1) {
    throw new Error("Give only one import target");
  }
  if (files.length === 0) {
    throw new Error("A file to import is required");
  }
  if (files.length > 1) {
    throw new Error("Give only one file to import");
  }
  if (list !== undefined && targets[0]!.type === "account") {
    throw new Error("--list does not apply to restoring a backup");
  }
  if (list !== undefined && format !== undefined && !(FOREIGN_FORMATS as readonly string[]).includes(format)) {
    throw new Error(LIST_REFUSED);
  }
  return {
    target: targets[0]!,
    file: files[0]!,
    isPublic,
    apply,
    acceptLikely,
    ...(format !== undefined && { format }),
    ...(list !== undefined && { list }),
  };
}

function isFormat(value: string | undefined): value is Format {
  return value !== undefined && (FORMATS as readonly string[]).includes(value);
}

function isImportFormat(value: string | undefined): value is ImportFormat {
  return value !== undefined && (IMPORT_FORMATS as readonly string[]).includes(value);
}

/**
 * Parse `raw` as an integer within `bounds` (`max` absent: no upper bound),
 * naming `flag` in the error.
 */
function boundedInt(flag: string, raw: string | undefined, bounds: SettingBounds): number {
  const value = Number(raw);
  if (
    raw === undefined ||
    !Number.isSafeInteger(value) ||
    value < bounds.min ||
    (bounds.max !== undefined && value > bounds.max)
  ) {
    const range =
      bounds.max === undefined
        ? `an integer of at least ${bounds.min}`
        : `an integer between ${bounds.min} and ${bounds.max}`;
    throw new Error(`${flag} must be ${range}, got "${raw}"`);
  }
  return value;
}

/** Flags of `similar-artists` that only make sense for one source. */
const ARTISTS_ONLY_FLAGS = ["--seed-tracks", "--public"] as const;
const PLAYLIST_ONLY_FLAGS = ["--seeds", "--apply"] as const;

/**
 * Parse the arguments for the `similar-artists` command.
 *
 * Exactly one source: `--name <name>` (seed from the positional artist names,
 * creating a new playlist) or `--playlist <id>` (seed from that playlist's
 * artists and add to it, report-only unless `--apply`). Shared options:
 * `--similar N`, `--depth D`, `--tracks M`, `--max-artists A`, `--yes` (run
 * even when estimated to be very large), `--replace-repeats` (replace artists
 * that already came up with the next most similar), and the repeatable
 * `--exclude-track`/`--exclude-album`/`--exclude-artist` (an excluded artist is
 * also never walked to), `--skip-favourite-artists` (never suggest your
 * favourite artists) and the plan flags ({@link PlanFlags}). Artists source
 * only: `--seed-tracks K`
 * (0 for none) and `--public`. Playlist source only: `--seeds S` and `--apply`.
 * Ranges and defaults are {@link SIMILAR_SETTINGS}.
 *
 * @throws {Error} on a missing or doubled source, an out-of-range number, an
 *   option for the other source, or an unknown option.
 */
export function parseSimilarArgs(argv: readonly string[]): SimilarArgs {
  let playlistName: string | undefined;
  let playlistId: PlaylistId | undefined;
  const settings = {
    similarPerArtist: SIMILAR_SETTINGS.similarPerArtist.fallback as number,
    depth: SIMILAR_SETTINGS.depth.fallback as number,
    tracksPerSimilar: SIMILAR_SETTINGS.tracksPerSimilar.fallback as number,
    maxArtists: SIMILAR_SETTINGS.maxArtists.fallback as number,
    tracksPerSeed: SIMILAR_SETTINGS.tracksPerSeed.fallback as number,
    maxSeeds: SIMILAR_SETTINGS.maxSeeds.fallback as number,
  };
  let isPublic = false;
  let apply = false;
  let yes = false;
  let replaceRepeats = false;
  let skipFavouriteArtists = false;
  let similarFrom: SimilarFrom | undefined;
  const used = new Set<string>();
  const positional: string[] = [];
  const filter = new FilterFlags(false);
  const plan = new PlanFlags(PLAYLIST_ORDERS);

  for (let i = 0; i < argv.length; i += 1) {
    const consumed = filter.take(argv, i) || plan.take(argv, i);
    if (consumed > 0) {
      i += consumed - 1;
      continue;
    }
    const arg = argv[i]!;
    const value = argv[i + 1];
    used.add(arg);
    switch (arg) {
      case "--name":
        playlistName = value;
        i += 1;
        break;
      case "--playlist": {
        const id = parsePlaylistId(value);
        if (id === undefined) {
          throw new Error(`--playlist must be a numeric id or a playlist link, got "${value}"`);
        }
        playlistId = id;
        i += 1;
        break;
      }
      case "--similar":
        settings.similarPerArtist = boundedInt(arg, value, SIMILAR_SETTINGS.similarPerArtist);
        i += 1;
        break;
      case "--depth":
        settings.depth = boundedInt(arg, value, SIMILAR_SETTINGS.depth);
        i += 1;
        break;
      case "--tracks":
        settings.tracksPerSimilar = boundedInt(arg, value, SIMILAR_SETTINGS.tracksPerSimilar);
        i += 1;
        break;
      case "--max-artists":
        settings.maxArtists = boundedInt(arg, value, SIMILAR_SETTINGS.maxArtists);
        i += 1;
        break;
      case "--yes":
        yes = true;
        break;
      case "--replace-repeats":
        replaceRepeats = true;
        break;
      case "--skip-favourite-artists":
        skipFavouriteArtists = true;
        break;
      case "--similar-from":
        if (!isSimilarFrom(value)) {
          throw new Error(`--similar-from must be one of: ${SIMILAR_SOURCES.join(", ")}, got "${value}"`);
        }
        similarFrom = value;
        i += 1;
        break;
      case "--seed-tracks":
        settings.tracksPerSeed = boundedInt(arg, value, SIMILAR_SETTINGS.tracksPerSeed);
        i += 1;
        break;
      case "--seeds":
        settings.maxSeeds = boundedInt(arg, value, SIMILAR_SETTINGS.maxSeeds);
        i += 1;
        break;
      case "--public":
        isPublic = true;
        break;
      case "--apply":
        apply = true;
        break;
      default:
        if (arg.startsWith("--")) {
          throw new Error(`Unknown argument: ${arg}`);
        }
        positional.push(arg);
    }
  }

  if (playlistName !== undefined && playlistId !== undefined) {
    throw new Error("Give only one of --name or --playlist");
  }
  const spec = filter.spec();
  const planArgs = plan.args();
  const shared = {
    similarPerArtist: settings.similarPerArtist,
    depth: settings.depth,
    tracksPerSimilar: settings.tracksPerSimilar,
    maxArtists: settings.maxArtists,
    yes,
    replaceRepeats,
    ...(skipFavouriteArtists && { skipFavouriteArtists }),
    ...(similarFrom !== undefined && { similarFrom }),
    ignoreNever: filter.ignoreNever(),
    ...(spec !== undefined && { filter: spec }),
    ...(planArgs !== undefined && { plan: planArgs }),
  };

  if (playlistId !== undefined) {
    const wrong = ARTISTS_ONLY_FLAGS.find((flag) => used.has(flag));
    if (wrong !== undefined) {
      throw new Error(`${wrong} only applies with --name (seeding from artists)`);
    }
    if (positional.length > 0) {
      throw new Error(
        `Artist names cannot be combined with --playlist (got "${positional.join(", ")}")`,
      );
    }
    return {
      source: { type: "playlist", playlistId, maxSeeds: settings.maxSeeds, apply },
      ...shared,
    };
  }
  if (playlistName === undefined || playlistName.length === 0) {
    throw new Error("A source is required: --name <playlist name> or --playlist <id>");
  }
  const wrong = PLAYLIST_ONLY_FLAGS.find((flag) => used.has(flag));
  if (wrong !== undefined) {
    throw new Error(`${wrong} only applies with --playlist`);
  }
  return {
    source: {
      type: "artists",
      playlistName,
      artists: positional,
      tracksPerSeed: settings.tracksPerSeed,
      isPublic,
    },
    ...shared,
  };
}

/** Arguments for the `compare` command. */
export interface CompareArgs {
  a: CompareSide;
  b: CompareSide;
  includeCredits: boolean;
  /** Remove from this side the artists the other lacks. */
  removeExtraArtists?: Which;
  /** Copy to this side the songs it lacks. */
  copyMissingTo?: Which;
  /** Whether to write (otherwise report only). */
  apply: boolean;
}

/**
 * Parse `compare <a> <b> [--include-credits] [--remove-extra-artists a|b]
 * [--copy-missing-to a|b] [--apply]`, where each side is a playlist id or link,
 * or `favourites`.
 *
 * @throws {Error} on other than two sides, the same playlist twice, a side
 *   that is neither a nor b, or an unknown argument.
 */
export function parseCompareArgs(argv: readonly string[]): CompareArgs {
  const sides: CompareSide[] = [];
  let includeCredits = false;
  let removeExtraArtists: Which | undefined;
  let copyMissingTo: Which | undefined;
  let apply = false;
  const which = (flag: string, value: string | undefined): Which => {
    if (value !== "a" && value !== "b") {
      throw new Error(`${flag} must be a or b (the first or the second playlist given)`);
    }
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    switch (arg) {
      case "--include-credits":
        includeCredits = true;
        break;
      case "--remove-extra-artists":
        removeExtraArtists = which(arg, argv[i + 1]);
        i += 1;
        break;
      case "--copy-missing-to":
        copyMissingTo = which(arg, argv[i + 1]);
        i += 1;
        break;
      case "--apply":
        apply = true;
        break;
      default: {
        if (arg.startsWith("--")) {
          throw new Error(`Unknown argument: ${arg}`);
        }
        if (arg === "favourites" || arg === "favorites") {
          sides.push({ type: "favourites" });
          break;
        }
        const playlistId = parsePlaylistId(arg);
        if (playlistId === undefined) {
          throw new Error(`compare: "${arg}" is not a playlist id or link, nor "favourites"`);
        }
        sides.push({ type: "playlist", playlistId });
      }
    }
  }
  const [a, b] = sides;
  if (sides.length !== 2 || a === undefined || b === undefined) {
    throw new Error("compare: give two playlists (ids or links), or a playlist and favourites");
  }
  const problem = sidesProblem(a, b);
  if (problem !== undefined) {
    throw new Error(`compare: ${problem}`);
  }
  return {
    a,
    b,
    includeCredits,
    ...(removeExtraArtists !== undefined && { removeExtraArtists }),
    ...(copyMissingTo !== undefined && { copyMissingTo }),
    apply,
  };
}

/** Arguments for the `combine` command. */
export interface CombineArgs {
  /** The inputs, in the order given. */
  sources: CombineSource[];
  mode: CombineMode;
  order: CombineOrder;
  keep: CombineKeep;
  /** Match songs by the deduplicator's rules too (off with `--exact-ids-only`). */
  matchSongs: boolean;
  /** Name for the new playlist; undefined uses the suggested "A + B". */
  playlistName?: string;
  isPublic: boolean;
  /** Whether to create the playlist (otherwise report only). */
  apply: boolean;
}

/**
 * Parse the arguments for the `combine` command.
 *
 * Inputs are the repeatable `--playlist <id>` and `--favourites`, in the order
 * given (at least two, each once). Options: `--mode merge|only-first|common`
 * (default merge), `--order sequential|interleave|shuffle` (default
 * sequential), `--keep highest-quality|first` (default highest-quality),
 * `--exact-ids-only`, `--name <name>`, `--public`, and `--apply` to create the
 * playlist (otherwise it only reports).
 *
 * @throws {Error} on fewer than two inputs, a repeated input, an invalid value,
 *   or an unknown argument.
 */
export function parseCombineArgs(argv: readonly string[]): CombineArgs {
  const sources: CombineSource[] = [];
  let mode: CombineMode = "merge";
  let order: CombineOrder = "sequential";
  let keep: CombineKeep = "highest-quality";
  let matchSongs = true;
  let playlistName: string | undefined;
  let isPublic = false;
  let apply = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    switch (arg) {
      case "--playlist": {
        const id = parsePlaylistId(value);
        if (id === undefined) {
          throw new Error(`--playlist must be a numeric id or a playlist link, got "${value}"`);
        }
        sources.push({ type: "playlist", playlistId: id });
        i += 1;
        break;
      }
      case "--favourites":
      case "--favorites":
        sources.push({ type: "favourites" });
        break;
      case "--mode":
        mode = oneOf(arg, value, COMBINE_MODES);
        i += 1;
        break;
      case "--order":
        order = oneOf(arg, value, COMBINE_ORDERS);
        i += 1;
        break;
      case "--keep":
        keep = oneOf(arg, value, COMBINE_KEEPS);
        i += 1;
        break;
      case "--exact-ids-only":
        matchSongs = false;
        break;
      case "--name":
        if (value === undefined || value.trim().length === 0) {
          throw new Error("--name requires a playlist name");
        }
        playlistName = value;
        i += 1;
        break;
      case "--public":
        isPublic = true;
        break;
      case "--apply":
        apply = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const problem = sourcesProblem(sources);
  if (problem !== undefined) {
    throw new Error(`combine: ${problem} (--playlist <id>, repeatable, and/or --favourites)`);
  }
  return {
    sources,
    mode,
    order,
    keep,
    matchSongs,
    isPublic,
    apply,
    ...(playlistName !== undefined && { playlistName }),
  };
}

/** Arguments for the `stats` command. */
export interface StatsArgs {
  source: StatsSource;
  /** Print the stats as JSON instead of a report. */
  json: boolean;
  /** Make a playlist of this decade ("1990s" or "unknown"), when given. */
  decadePlaylist?: {
    decade: string;
    /** Undefined uses the suggested name, e.g. "Favourites: 1990s". */
    name?: string;
    isPublic: boolean;
    /** Whether to create it (otherwise report only). */
    apply: boolean;
  };
}

/** Flags of `stats` that only make sense with `--decade-playlist`. */
const DECADE_PLAYLIST_FLAGS = ["--name", "--public", "--apply"] as const;

/**
 * Parse the arguments for the `stats` command.
 *
 * Exactly one source: `--favourites`, `--playlist <id>` or `--everything`.
 * `--json` prints JSON. `--decade-playlist <decade>` (e.g. `1990s`, or
 * `unknown`) makes a playlist of that decade's tracks, named by `--name` or
 * after the source and decade, public with `--public`, and only created with
 * `--apply`.
 *
 * @throws {Error} on a missing or doubled source, a malformed decade, a
 *   playlist flag without `--decade-playlist`, or an unknown argument.
 */
export function parseStatsArgs(argv: readonly string[]): StatsArgs {
  const sources: StatsSource[] = [];
  let json = false;
  let decade: string | undefined;
  let name: string | undefined;
  let isPublic = false;
  let apply = false;
  const used = new Set<string>();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const value = argv[i + 1];
    used.add(arg);
    switch (arg) {
      case "--favourites":
      case "--favorites":
        sources.push({ type: "favourites" });
        break;
      case "--everything":
        sources.push({ type: "everything" });
        break;
      case "--playlist": {
        const id = parsePlaylistId(value);
        if (id === undefined) {
          throw new Error(`--playlist must be a numeric id or a playlist link, got "${value}"`);
        }
        sources.push({ type: "playlist", playlistId: id });
        i += 1;
        break;
      }
      case "--json":
        json = true;
        break;
      case "--decade-playlist":
        if (value === undefined || !/^(\d{3}0s|unknown)$/i.test(value)) {
          throw new Error(`--decade-playlist must be a decade such as 1990s, or unknown (got "${value}")`);
        }
        decade = value.toLowerCase();
        i += 1;
        break;
      case "--name":
        if (value === undefined || value.trim().length === 0) {
          throw new Error("--name requires a playlist name");
        }
        name = value;
        i += 1;
        break;
      case "--public":
        isPublic = true;
        break;
      case "--apply":
        apply = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (sources.length === 0) {
    throw new Error("A source is required: --favourites, --playlist <id> or --everything");
  }
  if (sources.length > 1) {
    throw new Error("Give only one of --favourites, --playlist or --everything");
  }
  if (decade === undefined) {
    const wrong = DECADE_PLAYLIST_FLAGS.find((flag) => used.has(flag));
    if (wrong !== undefined) {
      throw new Error(`${wrong} only applies with --decade-playlist`);
    }
  }
  return {
    source: sources[0]!,
    json,
    ...(decade !== undefined && {
      decadePlaylist: { decade, isPublic, apply, ...(name !== undefined && { name }) },
    }),
  };
}

/** Arguments for the `health` command. */
export interface HealthArgs {
  /** The fix to offer (applied only with `apply`); without one the command reports. */
  fix?: "orphans-playlist" | "favourite-albums" | "follow-artists";
  /** The playlist's name for `orphans-playlist`; undefined uses the default. */
  name?: string;
  isPublic: boolean;
  apply: boolean;
}

const HEALTH_FIXES = "--orphans-playlist, --favourite-albums or --follow-artists";

/**
 * Parse the arguments for the `health` command: at most one fix flag;
 * `--name` and `--public` only with `--orphans-playlist`; `--apply` only with
 * a fix. (`--json` is taken by the global option before this sees it.)
 *
 * @throws {Error} on two fixes, a flag without its fix, or an unknown argument.
 */
export function parseHealthArgs(argv: readonly string[]): HealthArgs {
  const fixes: NonNullable<HealthArgs["fix"]>[] = [];
  let name: string | undefined;
  let isPublic = false;
  let apply = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    switch (arg) {
      case "--orphans-playlist":
        fixes.push("orphans-playlist");
        break;
      case "--favourite-albums":
      case "--favorite-albums":
        fixes.push("favourite-albums");
        break;
      case "--follow-artists":
        fixes.push("follow-artists");
        break;
      case "--name": {
        const value = argv[i + 1];
        if (value === undefined || value.trim().length === 0) {
          throw new Error("--name requires a playlist name");
        }
        name = value;
        i += 1;
        break;
      }
      case "--public":
        isPublic = true;
        break;
      case "--apply":
        apply = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (fixes.length > 1) {
    throw new Error(`Give one of ${HEALTH_FIXES}.`);
  }
  const fix = fixes[0];
  if (fix !== "orphans-playlist") {
    if (name !== undefined) throw new Error("--name only applies with --orphans-playlist");
    if (isPublic) throw new Error("--public only applies with --orphans-playlist");
  }
  if (fix === undefined && apply) {
    throw new Error(`--apply needs one of ${HEALTH_FIXES}`);
  }
  return { isPublic, apply, ...(fix !== undefined && { fix }), ...(name !== undefined && { name }) };
}

/** `value` if it is one of `allowed`, else an error naming `flag`. */
function oneOf<T extends string>(
  flag: string,
  value: string | undefined,
  allowed: readonly T[],
): T {
  if (value === undefined || !(allowed as readonly string[]).includes(value)) {
    throw new Error(`${flag} must be one of: ${allowed.join(", ")} (got "${value}")`);
  }
  return value as T;
}

/** Arguments for the `split` command. */
export interface SplitArgs {
  source: { type: "favourites" } | { type: "playlist"; playlistId: PlaylistId };
  by: SplitBy;
  /** Name template with `{name}`, `{part}`, `{n}`; absent uses the default. */
  template?: string;
  isPublic: boolean;
  /** Whether to create the playlists (otherwise report only). */
  apply: boolean;
  /** Go ahead with more playlists than the confirmation threshold. */
  yes: boolean;
}

function wholeNumber(flag: string, value: string | undefined, min: number, max: number): number {
  const number = value === undefined || value.trim() === "" ? NaN : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${flag} must be a whole number from ${min} to ${max} (got "${value}")`);
  }
  return number;
}

/**
 * Parse the arguments for the `split` command: one of `--favourites` or
 * `--playlist <id or link>`, `--by <way>`, the numbers the way takes (`--top`
 * and `--no-rest` for artist, `--minutes` for length, `--tracks` for count),
 * `--name-template`, `--public`, `--yes` and `--apply`.
 *
 * @throws {Error} on a missing or conflicting source, a missing or invalid
 *   `--by`, a number out of range or given for another way, or an unknown argument.
 */
export function parseSplitArgs(argv: readonly string[]): SplitArgs {
  let source: SplitArgs["source"] | undefined;
  let both = false;
  let way: SplitWay | undefined;
  let top: number | undefined;
  let noRest = false;
  let minutes: number | undefined;
  let tracks: number | undefined;
  let template: string | undefined;
  let isPublic = false;
  let apply = false;
  let yes = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    switch (arg) {
      case "--favourites":
      case "--favorites":
        both = both || source !== undefined;
        source = { type: "favourites" };
        break;
      case "--playlist": {
        const id = parsePlaylistId(value);
        if (id === undefined) {
          throw new Error(`--playlist must be a numeric id or a playlist link, got "${value}"`);
        }
        both = both || source !== undefined;
        source = { type: "playlist", playlistId: id };
        i += 1;
        break;
      }
      case "--by":
        way = oneOf(arg, value, SPLIT_WAYS);
        i += 1;
        break;
      case "--top":
        top = wholeNumber(arg, value, 1, 50);
        i += 1;
        break;
      case "--no-rest":
        noRest = true;
        break;
      case "--minutes":
        minutes = wholeNumber(arg, value, 1, 1440);
        i += 1;
        break;
      case "--tracks":
        tracks = wholeNumber(arg, value, 1, 10000);
        i += 1;
        break;
      case "--name-template":
        if (value === undefined || value.trim().length === 0) {
          throw new Error("--name-template requires a template");
        }
        template = value;
        i += 1;
        break;
      case "--public":
        isPublic = true;
        break;
      case "--yes":
        yes = true;
        break;
      case "--apply":
        apply = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (source === undefined) {
    throw new Error("split needs --favourites or --playlist <id or link>");
  }
  if (both) {
    throw new Error("split takes --favourites or --playlist, not both");
  }
  if (way === undefined) {
    throw new Error(`--by is required (${SPLIT_WAYS.join(", ")})`);
  }
  if (way !== "artist" && top !== undefined) {
    throw new Error("--top goes with --by artist");
  }
  if (way !== "artist" && noRest) {
    throw new Error("--no-rest goes with --by artist");
  }
  if (way === "length" && minutes === undefined) {
    throw new Error("--minutes is required with --by length");
  }
  if (way !== "length" && minutes !== undefined) {
    throw new Error("--minutes goes with --by length");
  }
  if (way === "count" && tracks === undefined) {
    throw new Error("--tracks is required with --by count");
  }
  if (way !== "count" && tracks !== undefined) {
    throw new Error("--tracks goes with --by count");
  }
  const by: SplitBy =
    way === "artist"
      ? { way, top: top ?? 10, rest: !noRest }
      : way === "length"
        ? { way, minutes: minutes as number }
        : way === "count"
          ? { way, tracks: tracks as number }
          : { way };
  return { source, by, isPublic, apply, yes, ...(template !== undefined && { template }) };
}

/** Arguments for the `word-play` command. */
export interface WordPlayArgs {
  request: WordPlayRequest;
  match: MatchOptions;
  /** Name for a new playlist; absent uses the plan's suggested name. */
  name?: string;
  /** Add to this existing playlist instead of creating one. */
  addTo?: PlaylistId;
  isPublic: boolean;
  /** Whether to actually write (otherwise resolve and report only). */
  apply: boolean;
  /** Present only when an exclude flag was given. */
  filter?: TrackFilterSpec;
  /** `--no-never-list`: leave the never-list out of this run. */
  ignoreNever: boolean;
}

/** Flags of `word-play` that only make sense in some modes. */
const WORD_PLAY_MODE_FLAGS: Record<string, readonly string[]> = {
  "--split": ["sentence"],
  "--max-span": ["sentence"],
  "--count": ["contains", "exact"],
  "--favourites": ["acrostic", "a-to-z"],
  "--playlist": ["acrostic", "a-to-z"],
};

/**
 * Parse the arguments for the `word-play` command.
 *
 * Exactly one mode: `--sentence <text>`, `--contains <word>`, `--exact <word>`,
 * `--acrostic <word>` or `--a-to-z`. Sentence only: `--split
 * fewest|words|any` and `--max-span K` (1-8, default 6). Contains/exact only:
 * `--count N` (1-100, default 25). Acrostic and A-to-Z need a source:
 * `--favourites` (or `--favorites`) or `--playlist <id>`. Matching:
 * `--close-forms`, `--keep-punctuation`, `--keep-versions`,
 * `--allow-repeat-artists`, `--prefer-hires`. Writing: `--name <name>` (default:
 * the text, title-cased) and `--public` for a new playlist, or `--add-to <id>`
 * for an existing one; nothing is written without `--apply`. The repeatable
 * `--exclude-track`/`--exclude-album`/`--exclude-artist` filter candidates.
 *
 * @throws {Error} on a missing or doubled mode or source, a flag for another
 *   mode, an out-of-range number, or an unknown argument.
 */
export function parseWordPlayArgs(argv: readonly string[]): WordPlayArgs {
  const modes: { mode: WordPlayRequest["mode"]; text: string }[] = [];
  const sources: WordPlaySource[] = [];
  const used = new Set<string>();
  const match: MatchOptions = { ...DEFAULT_MATCH_OPTIONS };
  let split: SplitObjective | undefined;
  let maxSpan: number | undefined;
  let count: number | undefined;
  let name: string | undefined;
  let addTo: PlaylistId | undefined;
  let isPublic = false;
  let apply = false;
  const filter = new FilterFlags(false);

  const textOf = (flag: string, value: string | undefined): string => {
    if (value === undefined || value.trim().length === 0) {
      throw new Error(`${flag} requires a value`);
    }
    return value;
  };
  const idOf = (flag: string, value: string | undefined): PlaylistId => {
    const id = parsePlaylistId(value);
    if (id === undefined) {
      throw new Error(`${flag} must be a numeric id or a playlist link, got "${value}"`);
    }
    return id;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const consumed = filter.take(argv, i);
    if (consumed > 0) {
      i += consumed - 1;
      continue;
    }
    const arg = argv[i]!;
    const value = argv[i + 1];
    used.add(arg === "--favorites" ? "--favourites" : arg);
    switch (arg) {
      case "--sentence":
      case "--contains":
      case "--exact":
      case "--acrostic":
        modes.push({ mode: arg.slice(2) as WordPlayRequest["mode"], text: textOf(arg, value) });
        i += 1;
        break;
      case "--a-to-z":
        modes.push({ mode: "a-to-z", text: "" });
        break;
      case "--split":
        if (value === undefined || !(SPLIT_OBJECTIVES as readonly string[]).includes(value)) {
          throw new Error(`--split must be one of: ${SPLIT_OBJECTIVES.join(", ")} (got "${value}")`);
        }
        split = value as SplitObjective;
        i += 1;
        break;
      case "--max-span":
        maxSpan = boundedInt(arg, value, WORD_PLAY_MAX_SPAN);
        i += 1;
        break;
      case "--count":
        count = boundedInt(arg, value, WORD_PLAY_COUNT);
        i += 1;
        break;
      case "--favourites":
      case "--favorites":
        sources.push({ type: "favourites" });
        break;
      case "--playlist":
        sources.push({ type: "playlist", playlistId: idOf(arg, value) });
        i += 1;
        break;
      case "--close-forms":
        match.closeForms = true;
        break;
      case "--keep-punctuation":
        match.ignorePunctuation = false;
        break;
      case "--keep-versions":
        match.ignoreVersions = false;
        break;
      case "--allow-repeat-artists":
        match.onePerArtist = false;
        break;
      case "--prefer-hires":
        match.preferHires = true;
        break;
      case "--name":
        name = textOf(arg, value);
        i += 1;
        break;
      case "--add-to":
        addTo = idOf(arg, value);
        i += 1;
        break;
      case "--public":
        isPublic = true;
        break;
      case "--apply":
        apply = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (modes.length !== 1) {
    throw new Error(
      modes.length === 0
        ? "A mode is required: --sentence <text>, --contains <word>, --exact <word>, --acrostic <word> or --a-to-z"
        : "Give only one of --sentence, --contains, --exact, --acrostic or --a-to-z",
    );
  }
  const { mode, text } = modes[0]!;
  for (const [flag, allowed] of Object.entries(WORD_PLAY_MODE_FLAGS)) {
    if (used.has(flag) && !allowed.includes(mode)) {
      throw new Error(`${flag} does not apply to --${mode}`);
    }
  }
  if (addTo !== undefined && (name !== undefined || isPublic)) {
    throw new Error("--add-to cannot be combined with --name or --public");
  }

  let request: WordPlayRequest;
  if (mode === "acrostic" || mode === "a-to-z") {
    if (sources.length !== 1) {
      throw new Error(
        sources.length === 0
          ? `--${mode} needs a source: --favourites or --playlist <id>`
          : "Give only one of --favourites or --playlist",
      );
    }
    const source = sources[0]!;
    request = mode === "acrostic" ? { mode, text, source } : { mode, source };
  } else if (mode === "sentence") {
    request = {
      mode,
      text,
      ...(split !== undefined && { split }),
      ...(maxSpan !== undefined && { maxSpan }),
    };
  } else {
    request = { mode, text, ...(count !== undefined && { count }) };
  }

  const spec = filter.spec();
  return {
    request,
    match,
    isPublic,
    apply,
    ...(name !== undefined && { name }),
    ...(addTo !== undefined && { addTo }),
    ignoreNever: filter.ignoreNever(),
    ...(spec !== undefined && { filter: spec }),
  };
}

// --- new-releases -----------------------------------------------------------

/** Arguments for the `new-releases` command. */
export interface NewReleasesArgs {
  /** Whose releases: favourite artists, or a playlist's artists. */
  source: ArtistSource;
  /** First day of the window (YYYY-MM-DD), when given with --since. */
  since?: string;
  /** Days back from today, when given with --days (else the default window). */
  days?: number;
  include: ReleaseType[];
  /** Where to put the releases; absent means report only. */
  target?: NewReleasesTarget;
  /** Write to the target (otherwise a dry run). */
  apply: boolean;
  /** Present only when an exclude flag was given. */
  filter?: TrackFilterSpec;
  /** `--no-never-list`: leave the never-list out of this run. */
  ignoreNever: boolean;
}

/**
 * Parse the arguments for the `new-releases` command.
 *
 * Recognised options: `--since <YYYY-MM-DD>` or `--days <n>` (the window;
 * default the last 30 days), `--playlist <id>` (that playlist's artists rather
 * than your favourite artists), `--include <kinds>` (default `albums,eps`),
 * the repeatable `--exclude-artist`, `--exclude-album` and `--exclude-track`,
 * and a destination -- `--name <name>` (a new playlist, `--public` optional)
 * or `--favourite-albums` -- which is only written with `--apply`.
 *
 * @throws {Error} on an invalid or conflicting option, or `--apply` without a
 *   destination.
 */
export function parseNewReleasesArgs(argv: readonly string[], defaults: Defaults = NO_DEFAULTS): NewReleasesArgs {
  let since: string | undefined;
  let days: number | undefined;
  let playlistId: PlaylistId | undefined;
  let include: ReleaseType[] | undefined;
  let playlistName: string | undefined;
  let favouriteAlbums = false;
  let isPublic = false;
  let apply = false;
  const filter = new FilterFlags(false);

  for (let i = 0; i < argv.length; i += 1) {
    const used = filter.take(argv, i);
    if (used > 0) {
      i += used - 1;
      continue;
    }
    const arg = argv[i];
    const value = argv[i + 1];
    switch (arg) {
      case "--since":
        i += 1;
        if (value === undefined || !isIsoDate(value)) {
          throw new Error(`--since must be a date as YYYY-MM-DD, got "${value}"`);
        }
        since = value;
        break;
      case "--days": {
        i += 1;
        const n = Number(value);
        if (!Number.isInteger(n) || n <= 0) {
          throw new Error(`--days must be a positive integer, got "${value}"`);
        }
        days = n;
        break;
      }
      case "--playlist": {
        i += 1;
        const id = parsePlaylistId(value);
        if (id === undefined) {
          throw new Error(`--playlist must be a numeric id or a playlist link, got "${value}"`);
        }
        playlistId = id;
        break;
      }
      case "--include":
        i += 1;
        include = parseIncludeList(value ?? "");
        break;
      case "--name":
        i += 1;
        if (value === undefined || value.trim().length === 0) {
          throw new Error("--name requires a playlist name");
        }
        playlistName = value;
        break;
      case "--favourite-albums":
      case "--favorite-albums":
        favouriteAlbums = true;
        break;
      case "--public":
        isPublic = true;
        break;
      case "--apply":
        apply = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (since !== undefined && days !== undefined) {
    throw new Error("Give only one of --since or --days");
  }
  if (playlistName !== undefined && favouriteAlbums) {
    throw new Error("Give only one destination: --name <name> or --favourite-albums");
  }
  if (isPublic && playlistName === undefined) {
    throw new Error("--public only applies with --name");
  }
  if (apply && playlistName === undefined && !favouriteAlbums) {
    throw new Error("--apply needs a destination: --name <name> or --favourite-albums");
  }

  const target: NewReleasesTarget | undefined =
    playlistName !== undefined
      ? { type: "playlist", name: playlistName, isPublic }
      : favouriteAlbums
        ? { type: "favourite-albums" }
        : undefined;
  const spec = filter.spec();
  // The saved window stands in only when neither --days nor --since was given.
  const windowDays = days ?? (since === undefined ? defaults.newReleasesDays ?? undefined : undefined);
  return {
    source: playlistId === undefined ? { type: "favourites" } : { type: "playlist", playlistId },
    include: include ?? [...(defaults.newReleasesInclude ?? DEFAULT_NEW_RELEASE_INCLUDE)],
    apply,
    ...(since !== undefined && { since }),
    ...(windowDays !== undefined && { days: windowDays }),
    ...(target !== undefined && { target }),
    ignoreNever: filter.ignoreNever(),
    ...(spec !== undefined && { filter: spec }),
  };
}

/** Arguments for the `upgrade` command. */
export interface UpgradeArgs {
  source: UpgradeSource;
  /** Also propose upgrades matched by artist+title only (maybe a different recording). */
  allowSignatureMatch: boolean;
  /** Remove unplayable tracks that have no replacement (otherwise leave them). */
  removeUnplayable: boolean;
  /** Whether to write the changes (otherwise report only). */
  apply: boolean;
}

/**
 * Parse the arguments for the `upgrade` command.
 *
 * Exactly one source: `--favourites` (or `--favorites`), `--playlist <id>`, or
 * `--all-playlists`. `--allow-signature-match` also proposes upgrades matched
 * by normalised artist+title; `--remove-unplayable` removes unplayable tracks
 * with no replacement; `--apply` writes the plan (otherwise it only reports).
 *
 * @throws {Error} on a missing or doubled source, a bad playlist id, or an
 *   unknown argument.
 */
export function parseUpgradeArgs(argv: readonly string[]): UpgradeArgs {
  const sources: UpgradeSource[] = [];
  let allowSignatureMatch = false;
  let removeUnplayable = false;
  let apply = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--favourites":
      case "--favorites":
        sources.push({ type: "favourites" });
        break;
      case "--all-playlists":
        sources.push({ type: "all-playlists" });
        break;
      case "--playlist": {
        const raw = argv[i + 1];
        i += 1;
        const value = parsePlaylistId(raw);
        if (value === undefined) {
          throw new Error(`--playlist must be a numeric id or a playlist link, got "${raw}"`);
        }
        sources.push({ type: "playlist", playlistId: value });
        break;
      }
      case "--allow-signature-match":
        allowSignatureMatch = true;
        break;
      case "--remove-unplayable":
        removeUnplayable = true;
        break;
      case "--apply":
        apply = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (sources.length === 0) {
    throw new Error("A source is required: --favourites, --playlist <id>, or --all-playlists");
  }
  if (sources.length > 1) {
    throw new Error("Give only one of --favourites, --playlist or --all-playlists");
  }
  return { source: sources[0]!, allowSignatureMatch, removeUnplayable, apply };
}

export interface RemoveArtistsArgs {
  playlists: { type: "all" } | { type: "some"; ids: PlaylistId[] };
  /** Names, links or /regexes/ given as arguments (more may come on stdin). */
  artists: string[];
  /** Also take songs where they are only a guest. */
  includeGuests: boolean;
  /** Whether to remove (otherwise report only). */
  apply: boolean;
  /** Also put the artists whose songs were removed on the never-list. */
  never: boolean;
}

/**
 * Parse the arguments for the `remove-artists` command: `--playlist <id or
 * link>` (repeatable) or `--all-playlists`, `--include-guests`, `--apply`,
 * `--never` (also add the removed artists to the never-list), and
 * the artists.
 *
 * @throws {Error} on a missing or doubled source, a bad playlist id, or an
 *   unknown option.
 */
export function parseRemoveArtistsArgs(argv: readonly string[]): RemoveArtistsArgs {
  const ids: PlaylistId[] = [];
  const artists: string[] = [];
  let all = false;
  let includeGuests = false;
  let apply = false;
  let never = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    switch (arg) {
      case "--playlist": {
        const raw = argv[i + 1];
        i += 1;
        const id = parsePlaylistId(raw);
        if (id === undefined) {
          throw new Error(`--playlist must be a numeric id or a playlist link, got "${raw}"`);
        }
        if (!ids.includes(id)) {
          ids.push(id);
        }
        break;
      }
      case "--all-playlists":
        all = true;
        break;
      case "--include-guests":
        includeGuests = true;
        break;
      case "--never":
        never = true;
        break;
      case "--apply":
        apply = true;
        break;
      default:
        if (arg.startsWith("--")) {
          throw new Error(`Unknown argument: ${arg}`);
        }
        artists.push(arg);
    }
  }
  if (all === ids.length > 0) {
    throw new Error(
      all
        ? "Give either --playlist or --all-playlists, not both"
        : "Playlists are required: --playlist <id> (repeatable) or --all-playlists",
    );
  }
  return {
    playlists: all ? { type: "all" } : { type: "some", ids },
    artists,
    includeGuests,
    apply,
    never,
  };
}

/** The names `settings default` gives the saved defaults that are whole numbers. */
const NUMBER_FLAGS: Record<string, NumberDefault | undefined> = {
  "tracks-per-artist": "tracksPerArtist",
  "suggest-count": "suggestCount",
  "new-releases-days": "newReleasesDays",
  "discovery-artists": "discoveryArtists",
  "discovery-tracks": "discoveryTracksPerArtist",
};

/** `default <name> <value>`: the one default to change, checked before anything is read. */
function parseDefaultChange(argv: readonly string[]): Partial<Defaults> {
  const [name, value, ...extra] = argv;
  const none = value === "none";
  switch (name) {
    case "keep": {
      const parts = (value ?? "").split(",");
      if (none && extra.length === 0) {
        return { keep: [] };
      }
      if (value === undefined || extra.length > 0 || parts.length > 2 || !parts.every(isKeepStrategy) || new Set(parts).size !== parts.length) {
        throw new Error(`settings default keep needs one or two of: ${KEEP_STRATEGIES.join(", ")} (joined by a comma), or none`);
      }
      return { keep: parts as KeepStrategy[] };
    }
    case "public":
      if ((value !== "on" && value !== "off") || extra.length > 0) {
        throw new Error("settings default public takes on or off");
      }
      return { publicPlaylists: value === "on" };
    case "fit": {
      if (none && extra.length === 0) {
        return { fitMinutes: null };
      }
      const minutes = value !== undefined && /^\d+$/.test(value) ? Number(value) : NaN;
      if (extra.length > 0 || !(minutes >= 1 && minutes <= MAX_FIT_MINUTES)) {
        throw new Error(`settings default fit needs a number of minutes from 1 to ${MAX_FIT_MINUTES}, or none`);
      }
      return { fitMinutes: minutes };
    }
    case "service":
      if (none && extra.length === 0) {
        return { service: null };
      }
      if (!isServiceName(value) || extra.length > 0) {
        throw new Error(`settings default service needs one of: ${SERVICES.join(", ")}, or none`);
      }
      return { service: value };
    case "similar-from":
      if (!isSimilarFrom(value) || extra.length > 0) {
        throw new Error(`settings default similar-from needs one of: ${SIMILAR_SOURCES.join(", ")}`);
      }
      return { similarFrom: value };
    case "suggest-from":
      if (!isSuggestFrom(value) || extra.length > 0) {
        throw new Error(`settings default suggest-from needs one of: ${SUGGEST_SOURCES.join(", ")}`);
      }
      return { suggestFrom: value };
    case "suggest-seeds": {
      if (none && extra.length === 0) {
        return { suggestSeeds: null };
      }
      const cap = SEED_CAPS.find((allowed) => String(allowed) === value);
      if (cap === undefined || extra.length > 0) {
        throw new Error(`settings default suggest-seeds needs one of: ${SEED_CAPS.join(", ")}, or none`);
      }
      return { suggestSeeds: cap };
    }
    case "new-releases-include": {
      if (none && extra.length === 0) {
        return { newReleasesInclude: null };
      }
      if (value === undefined || extra.length > 0) {
        throw new Error("settings default new-releases-include needs a list of kinds (albums,eps,live,compilations), or none");
      }
      return { newReleasesInclude: parseIncludeList(value) };
    }
    default: {
      const key = NUMBER_FLAGS[name ?? ""];
      if (key === undefined) {
        throw new Error(`settings default needs one of: keep, public, fit, service, similar-from, suggest-from, ${[...Object.keys(NUMBER_FLAGS), "suggest-seeds", "new-releases-include"].join(", ")}`);
      }
      if (none && extra.length === 0) {
        return { [key]: null };
      }
      const { min, max } = NUMBER_DEFAULTS[key];
      const number = value !== undefined && /^\d+$/.test(value) ? Number(value) : NaN;
      if (extra.length > 0 || !(number >= min && number <= max)) {
        throw new Error(`settings default ${name} needs a whole number from ${min} to ${max}, or none`);
      }
      return { [key]: number };
    }
  }
}

function cacheKindOf(name: string, also: readonly string[] = []): CacheKind {
  if (!(CACHE_KINDS as readonly string[]).includes(name)) {
    throw new Error(`Unknown cache kind: ${name} (one of ${[...CACHE_KINDS, ...also].join(", ")})`);
  }
  return name as CacheKind;
}

/** `settings cache ...`; the values' ranges are checked where they are applied. */
function parseCacheSettingsArgs(rest: readonly string[]): SettingsArgs {
  const [first, value, ...extra] = rest;
  if (first === undefined) {
    return { action: "cache-show" };
  }
  if (extra.length > 0) {
    throw new Error(`Unknown argument: ${extra[0]}`);
  }
  if (first === "reset" && value === undefined) {
    return { action: "cache-reset" };
  }
  if (first === "clear") {
    return value === undefined ? { action: "cache-clear" } : { action: "cache-clear", kind: value === "playlists" ? "playlists" : cacheKindOf(value, ["playlists"]) };
  }
  if (first === "playlists") {
    if (value !== "on" && value !== "off") {
      throw new Error("settings cache playlists needs on or off");
    }
    return { action: "cache-set", change: { playlists: value === "on" } };
  }
  const whole = value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
  if (first === "size") {
    if (whole === undefined) {
      throw new Error("settings cache size needs a whole number of megabytes");
    }
    return { action: "cache-set", change: { maxMegabytes: whole } };
  }
  const kind = cacheKindOf(first, ["playlists", "size", "reset", "clear"]);
  if (whole === undefined) {
    throw new Error(`settings cache ${kind} needs a whole number of days`);
  }
  return { action: "cache-set", change: { days: { [kind]: whole } } };
}

/** What the `settings` command was asked to do. */
export type SettingsArgs =
  | { action: "show" }
  | { action: "never-add" | "never-remove"; kind: NeverKind; terms: string[] }
  | { action: "never-clear" }
  | { action: "offer-never" | "never-in-managed"; on: boolean }
  | { action: "default"; change: Partial<Defaults> }
  | { action: "lastfm-show" }
  | { action: "lastfm-set"; username: string; apiKey: string }
  | { action: "lastfm-check" | "lastfm-off" | "lastfm-clear-cache" }
  | { action: "listenbrainz-show" }
  | { action: "listenbrainz-on"; token?: string }
  | { action: "listenbrainz-check" | "listenbrainz-off" | "listenbrainz-clear-cache" }
  | { action: "musicbrainz-show" | "musicbrainz-on" | "musicbrainz-off" | "musicbrainz-clear-cache" }
  | { action: "cache-show" | "cache-reset" }
  | { action: "cache-set"; change: { days?: Partial<Record<CacheKind, number>>; playlists?: boolean; maxMegabytes?: number } }
  | { action: "cache-clear"; kind?: CacheKind | "playlists" }
  | { action: "preferences-show" }
  | { action: "preferences-reset"; group?: PreferenceGroup; yes: boolean }
  | { action: "preferences-set"; change: Record<string, Record<string, unknown>>; yes: boolean };

const kebab = (field: string): string => field.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/**
 * `settings preferences [reset]`, `settings <group> reset [--yes]` and
 * `settings <group> <field> <value> [--yes]` (the fields in kebab-case). Ranges
 * are checked where the change is applied; `--yes` goes ahead with a change that
 * shortens how long things are kept.
 */
function parsePreferencesArgs(group: string, words: readonly string[]): SettingsArgs {
  const yes = words.includes("--yes");
  const [first, value, ...extra] = words.filter((w) => w !== "--yes");
  if (group === "preferences") {
    if (first === undefined) {
      return { action: "preferences-show" };
    }
    if (first !== "reset" || value !== undefined) {
      throw new Error(`Unknown argument: ${value === undefined ? first : value}`);
    }
    return { action: "preferences-reset", yes };
  }
  const name = group as PreferenceGroup;
  const fields = Object.keys(PREFERENCE_DEFAULTS[name]);
  if (first === undefined) {
    throw new Error(`Use settings ${group} <${fields.map(kebab).join(" | ")}> <value>, or settings ${group} reset`);
  }
  if (first === "reset") {
    if (value !== undefined) {
      throw new Error(`Unknown argument: ${value}`);
    }
    return { action: "preferences-reset", group: name, yes };
  }
  const field = fields.find((f) => kebab(f) === first);
  if (field === undefined) {
    throw new Error(`Unknown setting: ${group} ${first} (one of ${fields.map(kebab).join(", ")})`);
  }
  if (value === undefined) {
    throw new Error(`settings ${group} ${first} needs a value`);
  }
  if (extra.length > 0) {
    throw new Error(`Unknown argument: ${extra[0]}`);
  }
  if (value.startsWith("--")) {
    throw new Error(`Unknown argument: ${value}`);
  }
  const sample: unknown = (PREFERENCE_DEFAULTS[name] as Record<string, unknown>)[field];
  let parsed: unknown = value;
  if (typeof sample === "boolean") {
    if (value !== "on" && value !== "off") {
      throw new Error(`settings ${group} ${first} needs on or off`);
    }
    parsed = value === "on";
  } else if (typeof sample === "number") {
    if (!/^\d+$/.test(value)) {
      throw new Error(`settings ${group} ${first} needs a whole number`);
    }
    parsed = Number(value);
  }
  return { action: "preferences-set", change: { [group]: { [field]: parsed } }, yes };
}

/**
 * Parse the arguments for the `settings` command: nothing (show), `never add
 * | remove [--artist | --track | --album] <term>...` (artists by default),
 * `never clear`, `offer-never on|off`, `never-in-managed on|off`,
 * `default <keep|public|fit|service|similar-from|suggest-from|tracks-per-artist|
 * suggest-count|suggest-seeds|new-releases-days|new-releases-include|
 * discovery-artists|discovery-tracks> <value>`,
 * `lastfm` (show), `lastfm <username> <api-key>`, `lastfm check|off|clear-cache`,
 * `listenbrainz` (show), `listenbrainz on|<token>`, `listenbrainz check|off|clear-cache`,
 * `musicbrainz` (show), `musicbrainz on|off|clear-cache`, `cache` (show),
 * `cache <kind> <days>`, `cache playlists on|off`, `cache size <megabytes>`,
 * `cache reset`, `cache clear [<kind>|playlists]`, `preferences [reset]`,
 * `<ui|schedule|kept|advanced|player> <field> <value> [--yes]` and `<group> reset`. Terms are
 * checked here so a typo fails before anything is read.
 *
 * @throws {Error} on an unknown action, a missing or invalid term or value.
 */
export function parseSettingsArgs(argv: readonly string[]): SettingsArgs {
  const [action, ...rest] = argv;
  if (action === undefined || (action === "show" && rest.length === 0)) {
    return { action: "show" };
  }
  if (action === "preferences" || (PREFERENCE_GROUPS as readonly string[]).includes(action)) {
    return parsePreferencesArgs(action, rest);
  }
  switch (action) {
    case "cache":
      return parseCacheSettingsArgs(rest);
    case "never": {
      const [verb, ...args] = rest;
      if (verb === "clear" && args.length === 0) {
        return { action: "never-clear" };
      }
      if (verb !== "add" && verb !== "remove") {
        throw new Error("Use settings never add, remove or clear");
      }
      const kinds: NeverKind[] = [];
      const terms: string[] = [];
      for (const arg of args) {
        if (arg === "--artist" || arg === "--track" || arg === "--album") {
          kinds.push(arg === "--artist" ? "artists" : arg === "--track" ? "tracks" : "albums");
        } else if (arg.startsWith("--")) {
          throw new Error(`Unknown argument: ${arg}`);
        } else {
          terms.push(arg);
        }
      }
      if (kinds.length > 1) {
        throw new Error("Give only one of --artist, --track and --album");
      }
      if (terms.length === 0) {
        throw new Error(`settings never ${verb} needs at least one term`);
      }
      const kind = kinds[0] ?? "artists";
      for (const term of terms) {
        if (kind === "artists") {
          compileArtistTerm(term);
        } else {
          compileTerm(term);
        }
      }
      return { action: verb === "add" ? "never-add" : "never-remove", kind, terms };
    }
    case "offer-never":
    case "never-in-managed": {
      const [value, ...extra] = rest;
      if ((value !== "on" && value !== "off") || extra.length > 0) {
        throw new Error(`settings ${action} takes on or off`);
      }
      return { action, on: value === "on" };
    }
    case "default":
      return { action: "default", change: parseDefaultChange(rest) };
    case "lastfm": {
      const [first, second, ...extra] = rest;
      if (first === undefined) {
        return { action: "lastfm-show" };
      }
      if ((first === "check" || first === "off" || first === "clear-cache") && second === undefined) {
        return { action: `lastfm-${first}` };
      }
      if (second === undefined || extra.length > 0) {
        throw new Error("Use settings lastfm [<username> <api-key> | check | off | clear-cache]");
      }
      return { action: "lastfm-set", username: first, apiKey: second };
    }
    case "listenbrainz": {
      const [first, ...extra] = rest;
      const usage = "Use settings listenbrainz [on | <token> | check | off | clear-cache]";
      if (first === undefined) {
        return { action: "listenbrainz-show" };
      }
      if (extra.length > 0) {
        throw new Error(usage);
      }
      if (first === "on") {
        return { action: "listenbrainz-on" };
      }
      if (first === "check" || first === "off" || first === "clear-cache") {
        return { action: `listenbrainz-${first}` };
      }
      if (first.length === 36) {
        return { action: "listenbrainz-on", token: first };
      }
      throw new Error(usage);
    }
    case "musicbrainz": {
      const [first, ...extra] = rest;
      if (first === undefined && extra.length === 0) {
        return { action: "musicbrainz-show" };
      }
      if ((first === "on" || first === "off" || first === "clear-cache") && extra.length === 0) {
        return { action: `musicbrainz-${first}` };
      }
      throw new Error("Use settings musicbrainz [on | off | clear-cache]");
    }
    default:
      throw new Error(`Unknown settings action: ${action}`);
  }
}

/** What the `notify` command was asked to do. */
export type NotifyArgs =
  | { action: "show" }
  | { action: "add"; channel: Record<string, unknown> }
  | { action: "remove"; id: string }
  | { action: "events"; change: Partial<Record<EventName, boolean>> }
  | { action: "test"; id?: string };

const EVENT_BY_WORD: Record<string, EventName> = {
  changes: "changes",
  failures: "failures",
  "sign-in": "signIn",
  conflicts: "conflicts",
  digest: "digest",
  outside: "outside",
};

/**
 * Parse the arguments for the `notify` command: nothing (show), `add ntfy |
 * gotify | discord | webhook <address> | desktop` (with `--token`, and
 * `--header "Name: value"` for a webhook), `remove <id>`, `events <changes |
 * failures | sign-in | conflicts | digest | outside> on|off` and `test [<id>]`. Whether an
 * address or token is acceptable is for `addChannel` to say, not this.
 *
 * @throws {Error} on an unknown action or a missing or malformed value.
 */
export function parseNotifyArgs(argv: readonly string[]): NotifyArgs {
  const [action, ...rest] = argv;
  switch (action) {
    case undefined:
      return { action: "show" };
    case "add": {
      const [type, ...args] = rest;
      if (type !== "ntfy" && type !== "gotify" && type !== "discord" && type !== "webhook" && type !== "desktop") {
        throw new Error("Use notify add ntfy, gotify, discord, webhook or desktop");
      }
      const channel: Record<string, unknown> = { type };
      const headers: Record<string, string> = {};
      let url: string | undefined;
      for (let i = 0; i < args.length; i += 1) {
        const whole = args[i] ?? "";
        const equals = whole.startsWith("--") ? whole.indexOf("=") : -1;
        const arg = equals === -1 ? whole : whole.slice(0, equals);
        if (arg === "--token" || arg === "--header") {
          let given: string | undefined;
          if (equals === -1) {
            given = args[i + 1];
            i += 1;
          } else {
            given = whole.slice(equals + 1);
          }
          if (given === undefined) {
            throw new Error(`${arg} requires a value`);
          }
          if (arg === "--token") {
            if (type !== "ntfy" && type !== "gotify") {
              throw new Error("--token applies to ntfy and gotify");
            }
            channel["token"] = given;
          } else {
            const colon = given.indexOf(":");
            if (type !== "webhook") {
              throw new Error("--header applies to webhook");
            }
            if (colon <= 0) {
              throw new Error('--header takes "Name: value"');
            }
            headers[given.slice(0, colon).trim()] = given.slice(colon + 1).trim();
          }
        } else if (arg.startsWith("--")) {
          throw new Error(`Unknown argument: ${arg}`);
        } else if (url === undefined && type !== "desktop") {
          url = arg;
        } else {
          throw new Error("notify add takes one address");
        }
      }
      if (type !== "desktop") {
        if (url === undefined) {
          throw new Error(`notify add ${type} needs an address`);
        }
        channel["url"] = url;
      }
      if (Object.keys(headers).length > 0) {
        channel["headers"] = headers;
      }
      return { action: "add", channel };
    }
    case "remove": {
      const [id, ...extra] = rest;
      if (id === undefined || extra.length > 0) {
        throw new Error("notify remove takes one channel id");
      }
      return { action: "remove", id };
    }
    case "events": {
      const [name, value, ...extra] = rest;
      const event = name !== undefined && Object.hasOwn(EVENT_BY_WORD, name) ? EVENT_BY_WORD[name] : undefined;
      if (event === undefined) {
        throw new Error("notify events takes changes, failures, sign-in, conflicts, digest or outside, then on or off");
      }
      if ((value !== "on" && value !== "off") || extra.length > 0) {
        throw new Error(`notify events ${name} takes on or off`);
      }
      return { action: "events", change: { [event]: value === "on" } };
    }
    case "test": {
      const [id, ...extra] = rest;
      if (extra.length > 0) {
        throw new Error("notify test takes at most one channel id");
      }
      return id === undefined ? { action: "test" } : { action: "test", id };
    }
    default:
      throw new Error(`Unknown notify action: ${action}`);
  }
}

/** What the `backup` command was asked to do. */
export type BackupArgs =
  | { action: "show" }
  | { action: "set"; change: BackupChange }
  | { action: "off" }
  | { action: "now" };

/**
 * Parse the arguments for `backup`: nothing (show), `set [--dir <folder>]
 * [--keep N] [--every day|week] [--at HH:MM] [--weekday 0-6]`, `off` and `now`.
 * Whether the result suits the stored settings is for `backupConfig` to say.
 *
 * @throws {Error} on an unknown action or argument, a bad value, or `set` with nothing to change.
 */
export function parseBackupArgs(argv: readonly string[]): BackupArgs {
  const [action, ...rest] = argv;
  switch (action) {
    case undefined:
      return { action: "show" };
    case "off":
    case "now":
      if (rest.length > 0) {
        throw new Error(`backup ${action} takes no arguments`);
      }
      return { action };
    case "set": {
      const change: BackupChange = {};
      for (let i = 0; i < rest.length; i += 1) {
        const flag = rest[i];
        const value = (): string => optionValue(rest, i);
        switch (flag) {
          case "--dir":
            change.directory = value();
            break;
          case "--keep":
            change.keep = wholeNumber("--keep", value(), 1, 365);
            break;
          case "--every": {
            const every = value();
            if (every !== "day" && every !== "week") {
              throw new Error("--every must be day or week");
            }
            change.every = every;
            break;
          }
          case "--at": {
            const at = value();
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
              throw new Error("--at must be a time such as 04:00");
            }
            change.at = at;
            break;
          }
          case "--weekday": {
            const day = value();
            if (!/^[0-6]$/.test(day)) {
              throw new Error("--weekday must be 0 (Sunday) to 6");
            }
            change.weekday = Number(day);
            break;
          }
          default:
            throw new Error(`Unknown argument: ${flag}`);
        }
        i += 1;
      }
      if (Object.keys(change).length === 0) {
        throw new Error("backup set has nothing to change; give --dir, --keep, --every, --at or --weekday");
      }
      return { action: "set", change };
    }
    default:
      throw new Error(`Unknown backup action: ${action}`);
  }
}

export interface HistoryArgs {
  /** How many entries to list, newest first. */
  limit: number;
}

/** Entries `history` lists unless --limit says otherwise. */
const DEFAULT_HISTORY_LIMIT = 20;

/**
 * Parse `history` arguments: `--limit N` (1-200, default 20).
 *
 * @throws {Error} on a bad limit or an unknown argument.
 */
export function parseHistoryArgs(argv: readonly string[]): HistoryArgs {
  let limit = DEFAULT_HISTORY_LIMIT;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg !== "--limit") {
      throw new Error(`Unknown argument: ${arg}`);
    }
    const raw = argv[i + 1];
    i += 1;
    const value = raw === undefined ? NaN : Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 200) {
      throw new Error(`--limit must be a whole number from 1 to 200, got "${raw}"`);
    }
    limit = value;
  }
  return { limit };
}

export interface UndoArgs {
  /** The entry to undo; the latest change when absent. */
  id?: string;
  apply: boolean;
}

/**
 * Parse `undo` arguments: an optional entry id (as `history` lists it) and
 * `--apply` (otherwise it only reports what would be reversed).
 *
 * @throws {Error} on two ids, a malformed id, or an unknown flag.
 */
export function parseUndoArgs(argv: readonly string[]): UndoArgs {
  let id: string | undefined;
  let apply = false;
  for (const arg of argv) {
    if (arg === "--apply") {
      apply = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown argument: ${arg}`);
    } else if (id !== undefined) {
      throw new Error("Give only one entry id to undo");
    } else if (!/^[A-Za-z0-9]{1,40}$/.test(arg)) {
      throw new Error(`"${arg}" is not an entry id (see crosstune history)`);
    } else {
      id = arg;
    }
  }
  return id === undefined ? { apply } : { id, apply };
}

/** A job id as `jobs list` shows it. */
const JOB_ID = /^[0-9a-f]{8}$/;

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

/** The kinds `jobs create` makes: a source, or `tidy` (tidy-ups only, on an existing playlist). */
export const JOB_KINDS = ["new-releases", "combined", "follow", "smart", "discovery", "tidy"] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/**
 * A new job, as `jobs create` builds it: the definition (without id and
 * creation time; validated by the jobs service), the artist names or links
 * still to be looked up into its artist list, and whether a name is still to
 * be found (an adopted playlist's own name).
 */
export interface JobCreateArgs {
  action: "create";
  apply: boolean;
  kind: JobKind;
  definition: Record<string, unknown> & { name?: string; source?: Record<string, unknown> };
  /** Artist names or links for `source.artists` (new releases) or `source.seeds` (discovery). */
  artistQueries: string[];
  /** A smart job's `--rules <file>`: its rules, to read as JSON and validate before sign-in. */
  rulesFile?: string;
}

export type JobsArgs =
  | { action: "list" }
  | { action: "digest"; days?: number }
  | { action: "show" | "pause" | "resume" | "suggestions"; id: string }
  | { action: "accept" | "ignore"; id: string; keys: string[] | "all" }
  | { action: "run"; id: string; dryRun: boolean }
  | { action: "remove"; id: string; deletePlaylist: boolean }
  | JobCreateArgs;

/**
 * Parse a `--window`: `last-days:<n>`, `since:<YYYY-MM-DD>` or `latest:<n>`
 * (each artist's newest n releases).
 */
export function parseWindow(raw: string): ReleaseWindow {
  const [kind, value = ""] = raw.split(":", 2);
  const n = Number(value);
  if (kind === "last-days" && Number.isInteger(n) && n >= 1 && n <= 3650) {
    return { type: "last-days", days: n };
  }
  if (kind === "since" && isIsoDate(value)) {
    return { type: "since", date: value };
  }
  if (kind === "latest" && Number.isInteger(n) && n >= 1 && n <= 50) {
    return { type: "latest-per-artist", count: n };
  }
  throw new Error(
    `--window must be last-days:<1-3650>, since:<YYYY-MM-DD> or latest:<1-50>, got "${raw}"`,
  );
}

function positiveInteger(flag: string, raw: string | undefined, max = 100_000): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${flag} must be a whole number from 1 to ${max}, got "${raw}"`);
  }
  return value;
}

function jobId(raw: string | undefined): string {
  if (raw === undefined || !JOB_ID.test(raw)) {
    throw new Error(`Give a job id (8 characters, as jobs list shows it), got "${raw ?? ""}"`);
  }
  return raw;
}

/**
 * Parse the arguments for `jobs`: `list` (default), `digest [--days N]`, `show <id>`,
 * `pause <id>`, `resume <id>`, `run <id> [--dry-run]`,
 * `remove <id> [--delete-playlist]`, `suggestions <id>`,
 * `accept <id> <key...>|--all`, `ignore <id> <key...>|--all`, and
 * `create <kind> ...` (see {@link parseJobCreate}).
 *
 * @throws {Error} on an unknown action or flag, or invalid input.
 */
export function parseJobsArgs(argv: readonly string[], defaults: Defaults = NO_DEFAULTS, schedule?: { at: string; weekday: number }): JobsArgs {
  const [action = "list", ...rest] = argv;
  switch (action) {
    case "list":
      if (rest.length > 0) {
        throw new Error(`Unknown argument: ${rest[0]}`);
      }
      return { action: "list" };
    case "digest": {
      let days: number | undefined;
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] !== "--days") {
          throw new Error(`Unknown argument: ${rest[i]}`);
        }
        i += 1;
        days = positiveInteger("--days", rest[i], 90);
      }
      return days === undefined ? { action } : { action, days };
    }
    case "show":
    case "pause":
    case "resume":
    case "suggestions": {
      const id = jobId(rest[0]);
      if (rest.length > 1) {
        throw new Error(`Unknown argument: ${rest[1]}`);
      }
      return { action, id };
    }
    case "accept":
    case "ignore": {
      const id = jobId(rest[0]);
      const keys = rest.slice(1);
      if (keys.includes("--all")) {
        if (keys.length > 1) {
          throw new Error("Give --all or the suggestions' keys, not both");
        }
        return { action, id, keys: "all" };
      }
      if (keys.length === 0) {
        throw new Error(`Give the keys of the suggestions to ${action} (see jobs suggestions ${id}), or --all`);
      }
      const unknown = keys.find((key) => key.startsWith("--"));
      if (unknown !== undefined) {
        throw new Error(`Unknown argument: ${unknown}`);
      }
      return { action, id, keys };
    }
    case "run": {
      const id = jobId(rest[0]);
      let dryRun = false;
      for (const arg of rest.slice(1)) {
        if (arg !== "--dry-run") {
          throw new Error(`Unknown argument: ${arg}`);
        }
        dryRun = true;
      }
      return { action, id, dryRun };
    }
    case "remove": {
      const id = jobId(rest[0]);
      let deletePlaylist = false;
      for (const arg of rest.slice(1)) {
        if (arg !== "--delete-playlist") {
          throw new Error(`Unknown argument: ${arg}`);
        }
        deletePlaylist = true;
      }
      return { action, id, deletePlaylist };
    }
    case "create":
      return parseJobCreate(rest, defaults, schedule);
    default:
      throw new Error(
        `Unknown jobs action: ${action} (list, digest, show, create, pause, resume, run, remove, suggestions, accept, ignore)`,
      );
  }
}

/** A playlist id or link, or "favourites", as an input. */
function playlistInput(raw: string, flag: string): { type: "favourites" } | { type: "playlist"; playlistId: PlaylistId } {
  if (raw === "favourites" || raw === "favorites") {
    return { type: "favourites" };
  }
  const id = parsePlaylistId(raw);
  if (id === undefined) {
    throw new Error(`${flag} must be a numeric playlist id, a playlist link or "favourites", got "${raw}"`);
  }
  return { type: "playlist", playlistId: id };
}

function oneOfFlag<T extends string>(flag: string, raw: string, options: readonly T[]): T {
  if (!(options as readonly string[]).includes(raw)) {
    throw new Error(`${flag} must be one of ${options.join(", ")}, got "${raw}"`);
  }
  return raw as T;
}

/** "3:30" or "210" (seconds) to seconds. */
function lengthSeconds(flag: string, raw: string): number {
  const match = /^(\d+):([0-5]\d)$/.exec(raw);
  const seconds = match === null ? Number(raw) : Number(match[1]) * 60 + Number(match[2]);
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 86_400) {
    throw new Error(`${flag} must be a length written M:SS (or seconds), got "${raw}"`);
  }
  return seconds;
}

function commaList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** Which flags each kind takes besides the shared ones. */
const KIND_FLAGS: Record<JobKind, readonly string[]> = {
  "new-releases": ["--favourites", "--favorites", "--playlist", "--similar", "--window", "--include", "--hide-favourites", "--hide-favorites", "--max-releases"],
  discovery: ["--favourites", "--favorites", "--playlist", "--similar", "--artists-per-rotation", "--tracks-per-artist", "--rotation", "--avoid-repeats", "--keep-favourite-tracks"],
  combined: ["--favourites", "--favorites", "--playlist", "--mode", "--order", "--keep", "--exact-ids-only"],
  smart: ["--favourites", "--favorites", "--playlist", "--hires", "--cd", "--decades", "--genres", "--favourited-within", "--min-length", "--max-length", "--explicit", "--released-within", "--added-within", "--in", "--not-in", "--title", "--album", "--rules", "--order"],
  follow: ["--archive"],
  tidy: [],
};

/**
 * `jobs create <kind> [inputs...] [options] [--apply]`:
 *
 * - `new-releases <artists...>|--favourites|--playlist P` with `--similar N`,
 *   `--window` (see {@link parseWindow}), `--include`, `--hide-favourites`,
 *   `--max-releases N`;
 * - `combined <playlist|favourites>...` (or `--playlist P`, `--favourites`)
 *   with `--mode`, `--order`, `--keep`, `--exact-ids-only`;
 * - `follow <playlist> [--archive]`;
 * - `smart <playlist|favourites>...` with `--hires|--cd`, `--decades`,
 *   `--genres`, `--favourited-within DAYS`, `--min-length`/`--max-length M:SS`,
 *   `--order`;
 * - `discovery <artists...>|--favourites|--playlist P` with `--similar N`,
 *   `--artists-per-rotation M`, `--tracks-per-artist K`, `--rotation day|week`,
 *   `--avoid-repeats N`, `--keep-favourite-tracks`;
 * - `tidy <playlist|favourites>`: tidy-ups only.
 *
 * Shared: `--name`, `--every hour|day|week`, `--at HH:MM`, `--weekday`,
 * `--into <playlist>` (manage an existing playlist; respect edits only),
 * `--public`, `--edits respect|mirror`, `--dedupe[=CADENCE]`,
 * `--upgrade[=CADENCE]`, `--repair[=CADENCE]`, `--repair-remove`,
 * `--dedupe-keep <chain>`, `--suggest`, `--max-tracks`, `--fit`,
 * `--notify changes|failures|off`, the exclude flags (sources that filter),
 * `--never-list apply|ignore` (new-releases, smart and discovery), and
 * `--apply`.
 */
export function parseJobCreate(
  argv: readonly string[],
  defaults: Defaults = NO_DEFAULTS,
  scheduleDefaults: { at: string; weekday: number } = { at: "06:00", weekday: 1 },
): JobCreateArgs {
  const [rawKind, ...rest] = argv;
  if (rawKind === undefined || !(JOB_KINDS as readonly string[]).includes(rawKind)) {
    throw new Error(`jobs create takes a kind of job: ${JOB_KINDS.join(", ")}`);
  }
  const kind = rawKind as JobKind;
  const own = new Set(KIND_FLAGS[kind]);
  const positionals: string[] = [];
  const inputs: ({ type: "favourites" } | { type: "playlist"; playlistId: PlaylistId })[] = [];
  let favourites = false;
  let seedPlaylist: PlaylistId | undefined;
  let name: string | undefined;
  let into: PlaylistId | undefined;
  let similar: number | undefined;
  let window: ReleaseWindow = { type: "last-days", days: 30 };
  let include: ReleaseType[] = [...DEFAULT_NEW_RELEASE_INCLUDE];
  let edits: "respect" | "mirror" = "respect";
  let every: Schedule["every"] = "day";
  let at = scheduleDefaults.at;
  let weekday = scheduleDefaults.weekday;
  const shape: Shape = {};
  let isPublic = false;
  let hideFavourites = false;
  let apply = false;
  const tidy: Record<string, Record<string, unknown>> = {};
  let suggest = false;
  let repairRemove = false;
  let dedupeKeep: KeepStrategy[] | undefined;
  const combined: Record<string, unknown> = {};
  const discovery: Record<string, unknown> = {};
  const rules: Record<string, unknown>[] = [];
  let smartOrder: string | undefined;
  let rulesFile: string | undefined;
  let ruleFlag: string | undefined;
  const termRules = new Map<string, { type: string; terms: string[] }>();
  const inputRules = new Map<string, { type: string; inputs: unknown[] }>();
  /** One rule for a repeatable flag, added at its first use. */
  const gather = <T extends { type: string }>(kept: Map<string, T>, make: () => T, type: string): T => {
    let rule = kept.get(type);
    if (rule === undefined) {
      rule = make();
      kept.set(type, rule);
      rules.push(rule);
    }
    return rule;
  };
  let archive = false;
  let neverChoice: NeverChoice | undefined;
  let notify: JobNotify | undefined;
  let minLength: number | undefined;
  let maxLength: number | undefined;
  const filter = new FilterFlags(false, false);
  const filters = kind === "new-releases" || kind === "combined" || kind === "discovery";

  for (let i = 0; i < rest.length; i += 1) {
    if (filters) {
      const used = filter.take(rest, i);
      if (used > 0) {
        i += used - 1;
        continue;
      }
    }
    const arg = rest[i] ?? "";
    const [flag = "", inline] = arg.startsWith("--") ? arg.split("=", 2) : [arg, undefined];
    const value = rest[i + 1];
    const takesValue = (): string => {
      i += 1;
      if (value === undefined) {
        throw new Error(`${arg} requires a value`);
      }
      return value;
    };
    if (flag.startsWith("--") && Object.values(KIND_FLAGS).some((flags) => flags.includes(flag)) && !own.has(flag) && !SHARED_FLAGS.has(flag)) {
      throw new Error(`${flag} does not apply to a ${kind} job`);
    }
    if (kind === "smart" && RULE_FLAGS.has(flag)) {
      if (flag === "--rules" ? ruleFlag !== undefined : rulesFile !== undefined) {
        throw new Error("--rules replaces the rule flags; give one or the other");
      }
      if (flag !== "--rules") {
        ruleFlag = flag;
      }
    }
    switch (flag) {
      case "--name": {
        const given = takesValue().trim();
        if (given.length === 0) {
          throw new Error("--name requires a playlist name");
        }
        name = given;
        break;
      }
      case "--favourites":
      case "--favorites":
        favourites = true;
        if (kind === "combined" || kind === "smart") {
          inputs.push({ type: "favourites" });
        }
        break;
      case "--playlist": {
        const input = playlistInput(takesValue(), "--playlist");
        if (kind === "combined" || kind === "smart") {
          inputs.push(input);
        } else if (input.type === "playlist") {
          seedPlaylist = input.playlistId;
        } else {
          favourites = true;
        }
        break;
      }
      case "--into": {
        const input = playlistInput(takesValue(), "--into");
        if (input.type !== "playlist") {
          throw new Error("--into takes a playlist; manage the favourites with: jobs create tidy favourites");
        }
        into = input.playlistId;
        break;
      }
      case "--similar":
        similar = positiveInteger("--similar", takesValue(), 20);
        break;
      case "--window":
        window = parseWindow(takesValue());
        break;
      case "--include":
        include = parseIncludeList(takesValue());
        break;
      case "--edits":
        edits = oneOfFlag("--edits", takesValue(), ["respect", "mirror"] as const);
        break;
      case "--every":
        every = oneOfFlag("--every", takesValue(), ["hour", "day", "week"] as const);
        break;
      case "--at": {
        const given = takesValue();
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(given)) {
          throw new Error(`--at must be a time written HH:MM, got "${given}"`);
        }
        at = given;
        break;
      }
      case "--weekday": {
        const given = takesValue().toLowerCase().slice(0, 3);
        const index = WEEKDAYS.indexOf(given as (typeof WEEKDAYS)[number]);
        if (index < 0) {
          throw new Error(`--weekday must be a day of the week (mon..sun), got "${value}"`);
        }
        weekday = index;
        break;
      }
      case "--max-releases":
        shape.maxReleases = positiveInteger(arg, takesValue());
        break;
      case "--max-tracks":
        shape.maxTracks = positiveInteger(arg, takesValue());
        break;
      case "--fit":
        shape.maxMinutes = parseFitMinutes(takesValue());
        break;
      case "--public":
        isPublic = true;
        break;
      case "--hide-favourites":
      case "--hide-favorites":
        hideFavourites = true;
        break;
      case "--dedupe":
      case "--upgrade":
      case "--repair":
        tidy[flag.slice(2)] = inline === undefined ? {} : { cadence: oneOfFlag(flag, inline, ["every-pass", "weekly", "monthly"] as const) };
        break;
      case "--repair-remove":
        repairRemove = true;
        break;
      case "--dedupe-keep":
        dedupeKeep = parseKeepChain(takesValue());
        break;
      case "--suggest":
        suggest = true;
        break;
      case "--mode":
        combined["mode"] = oneOfFlag("--mode", takesValue(), COMBINE_MODES);
        break;
      case "--order":
        if (kind === "smart") {
          smartOrder = oneOfFlag("--order", takesValue(), SMART_ORDERS);
        } else {
          combined["order"] = oneOfFlag("--order", takesValue(), COMBINE_ORDERS);
        }
        break;
      case "--keep":
        combined["keep"] = oneOfFlag("--keep", takesValue(), COMBINE_KEEPS);
        break;
      case "--exact-ids-only":
        combined["matchSongs"] = false;
        break;
      case "--archive":
        archive = true;
        break;
      case "--hires":
      case "--cd":
        rules.push({ type: "quality", quality: flag === "--hires" ? "hires" : "cd" });
        break;
      case "--decades":
        rules.push({
          type: "decades",
          decades: commaList(takesValue()).map((decade) => (/^\d{2}s$/.test(decade) ? `19${decade}` : decade)),
        });
        break;
      case "--genres":
        rules.push({ type: "genres", genres: commaList(takesValue()) });
        break;
      case "--favourited-within":
        rules.push({ type: "favourited-within", days: positiveInteger(arg, takesValue(), 3650) });
        break;
      case "--explicit":
        rules.push({ type: "explicit", explicit: oneOfFlag("--explicit", takesValue(), ["only", "none"] as const) });
        break;
      case "--released-within":
      case "--added-within":
        rules.push({ type: flag.slice(2), days: positiveInteger(arg, takesValue(), 36_500) });
        break;
      case "--in":
      case "--not-in": {
        const input = playlistInput(takesValue(), flag);
        gather(inputRules, () => ({ type: flag.slice(2), inputs: [] }), flag).inputs.push(input);
        break;
      }
      case "--title":
      case "--album": {
        const term = takesValue();
        try {
          compileTerm(term);
        } catch (error) {
          throw new Error(`${flag}: ${error instanceof Error ? error.message : String(error)}`);
        }
        gather(termRules, () => ({ type: flag.slice(2), terms: [] }), flag).terms.push(term);
        break;
      }
      case "--rules":
        if (rulesFile !== undefined) {
          throw new Error("--rules may be given once");
        }
        rulesFile = takesValue();
        break;
      case "--min-length":
        minLength = lengthSeconds(arg, takesValue());
        break;
      case "--max-length":
        maxLength = lengthSeconds(arg, takesValue());
        break;
      case "--artists-per-rotation":
        discovery["artistsPerRotation"] = positiveInteger(arg, takesValue(), DISCOVERY_LIMITS.artistsPerRotation.max);
        break;
      case "--tracks-per-artist":
        discovery["tracksPerArtist"] = positiveInteger(arg, takesValue(), DISCOVERY_LIMITS.tracksPerArtist.max);
        break;
      case "--rotation":
        discovery["rotation"] = oneOfFlag("--rotation", takesValue(), ["day", "week"] as const);
        break;
      case "--avoid-repeats": {
        const n = Number(takesValue());
        if (!Number.isInteger(n) || n < 0 || n > 52) {
          throw new Error(`--avoid-repeats must be a whole number from 0 to 52, got "${value}"`);
        }
        discovery["avoidRepeatsFor"] = n;
        break;
      }
      case "--keep-favourite-tracks":
        discovery["skipFavouriteTracks"] = false;
        break;
      case "--never-list": {
        if (kind !== "new-releases" && kind !== "smart" && kind !== "discovery") {
          throw new Error("--never-list applies only to new-releases, smart and discovery");
        }
        const given = takesValue();
        if (!(NEVER_CHOICES as readonly string[]).includes(given)) {
          throw new Error(`--never-list must be one of: ${NEVER_CHOICES.join(", ")}`);
        }
        neverChoice = given as NeverChoice;
        break;
      }
      case "--notify": {
        const given = oneOfFlag("--notify", takesValue(), ["changes", ...JOB_NOTIFY] as const);
        notify = given === "changes" ? undefined : given;
        break;
      }
      case "--apply":
        apply = true;
        break;
      default:
        if (flag.startsWith("--")) {
          throw new Error(`Unknown argument: ${arg}`);
        }
        if (kind === "combined" || kind === "smart") {
          inputs.push(playlistInput(arg, `a ${kind} input`));
        } else {
          positionals.push(arg);
        }
    }
  }

  // The source.
  const artistQueries: string[] = [];
  const artistsOf = (): Record<string, unknown> => {
    const given = [positionals.length > 0, favourites, seedPlaylist !== undefined].filter(Boolean).length;
    if (given === 0) {
      throw new Error("Give the artists (names or links), --favourites or --playlist <id>");
    }
    if (given > 1) {
      throw new Error("Give only one source of artists: names, --favourites or --playlist");
    }
    artistQueries.push(...positionals);
    return favourites
      ? { type: "favourites" }
      : seedPlaylist !== undefined
        ? { type: "playlist", playlistId: seedPlaylist }
        : { type: "list", artists: [] };
  };
  const spec = filter.spec();
  const exclude =
    spec === undefined
      ? undefined
      : {
          ...(spec.excludeTracks?.length && { excludeTracks: [...spec.excludeTracks] }),
          ...(spec.excludeAlbums?.length && { excludeAlbums: [...spec.excludeAlbums] }),
          ...(spec.excludeArtists?.length && { excludeArtists: [...spec.excludeArtists] }),
        };
  const withExclude = (def: Record<string, unknown>) => (exclude === undefined ? def : { ...def, exclude });
  const withNever = (def: Record<string, unknown>) => (neverChoice === undefined ? def : { ...def, never: neverChoice });
  let source: Record<string, unknown> | undefined;
  let target: Record<string, unknown> | undefined;
  switch (kind) {
    case "new-releases":
      source = withNever(withExclude({
        type: "new-releases",
        artists: artistsOf(),
        window,
        include,
        hideFavourites,
        ...(similar !== undefined && { similar: { perArtist: similar, refreshDays: 30 } }),
      }));
      break;
    case "discovery":
      source = withNever(withExclude({
        type: "discovery",
        seeds: artistsOf(),
        ...(similar !== undefined && { similar: { perArtist: similar, refreshDays: 30 } }),
        // A size the flags left out is the saved one, else the job's own.
        ...(defaults.discoveryArtists !== null && { artistsPerRotation: defaults.discoveryArtists }),
        ...(defaults.discoveryTracksPerArtist !== null && { tracksPerArtist: defaults.discoveryTracksPerArtist }),
        ...discovery,
      }));
      break;
    case "combined":
      source = withExclude({ type: "combined", inputs, ...combined });
      break;
    case "smart":
      if (minLength !== undefined || maxLength !== undefined) {
        rules.push({
          type: "duration",
          ...(minLength !== undefined && { minSeconds: minLength }),
          ...(maxLength !== undefined && { maxSeconds: maxLength }),
        });
      }
      if (rules.length === 0 && rulesFile === undefined) {
        throw new Error(
          "A smart job needs at least one rule: --hires, --cd, --decades, --genres, --favourited-within, --min-length, --max-length, --explicit, --released-within, --added-within, --in, --not-in, --title, --album, or --rules <file>",
        );
      }
      source = withNever({ type: "smart", from: inputs, rules, ...(smartOrder !== undefined && { order: smartOrder }) });
      break;
    case "follow": {
      const [only, ...more] = positionals;
      if (only === undefined || more.length > 0) {
        throw new Error("jobs create follow takes one playlist (an id or a link)");
      }
      const input = playlistInput(only, "follow");
      if (input.type !== "playlist") {
        throw new Error("follow takes a playlist, not the favourites");
      }
      source = { type: "follow", playlistId: input.playlistId, keepRemoved: archive };
      break;
    }
    case "tidy": {
      const [only, ...more] = positionals;
      if (only === undefined || more.length > 0) {
        throw new Error('jobs create tidy takes one playlist (an id or a link) or "favourites"');
      }
      const input = playlistInput(only, "tidy");
      target = input.type === "favourites" ? { type: "favourites" } : { type: "adopted", playlistId: input.playlistId };
      if (Object.keys(tidy).length === 0) {
        throw new Error("Choose the tidy-ups: --dedupe, --upgrade and/or --repair");
      }
      break;
    }
  }
  if (target === undefined) {
    target = into === undefined ? { type: "created", isPublic } : { type: "adopted", playlistId: into };
  } else if (into !== undefined) {
    throw new Error("--into does not apply to a tidy job (give the playlist itself)");
  }
  if (target["type"] === "created" && name === undefined) {
    throw new Error("--name <playlist name> is required for a new playlist");
  }

  // Tidy-ups.
  for (const def of Object.values(tidy)) {
    if (suggest) {
      def["mode"] = "suggest";
    }
  }
  if (repairRemove) {
    (tidy["repair"] ??= {})["action"] = "remove";
  }
  if (dedupeKeep !== undefined) {
    (tidy["dedupe"] ??= {})["keep"] = dedupeKeep;
  }

  const schedule: Schedule =
    every === "hour" ? { every } : every === "day" ? { every, at } : { every, weekday, at };
  return {
    action: "create",
    apply,
    kind,
    definition: {
      ...(name !== undefined && { name }),
      kind: "playlist",
      enabled: true,
      target,
      edits,
      schedule,
      tidy,
      ...(notify !== undefined && { notify }),
      ...(source !== undefined && { source }),
      ...(Object.keys(shape).length > 0 && { shape }),
    },
    artistQueries,
    ...(rulesFile !== undefined && { rulesFile }),
  };
}

/** The smart job's flags that make rules (and so exclude `--rules`). */
const RULE_FLAGS = new Set([
  "--hires", "--cd", "--decades", "--genres", "--favourited-within", "--min-length", "--max-length",
  "--explicit", "--released-within", "--added-within", "--in", "--not-in", "--title", "--album", "--rules",
]);

/** Flags every kind of job takes. */
const SHARED_FLAGS = new Set([
  "--name", "--into", "--edits", "--every", "--at", "--weekday", "--max-tracks", "--fit", "--public",
  "--dedupe", "--upgrade", "--repair", "--repair-remove", "--dedupe-keep", "--suggest", "--notify", "--apply",
]);

/** `run-due [--dry-run]`. */
export function parseRunDueArgs(argv: readonly string[]): { dryRun: boolean } {
  let dryRun = false;
  for (const arg of argv) {
    if (arg !== "--dry-run") {
      throw new Error(`Unknown argument: ${arg}`);
    }
    dryRun = true;
  }
  return { dryRun };
}

/** `serve [--no-open] [--port <n>]`; undefined means the flag was not given. */
export interface ServeArgs {
  port?: number;
  open?: boolean;
}

export function parseServeArgs(argv: readonly string[]): ServeArgs {
  const result: ServeArgs = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-open") {
      result.open = false;
    } else if (arg === "--port") {
      i += 1;
      result.port = positiveInteger("--port", argv[i], 65_535);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return result;
}

/** `schedule print --cron|--systemd|--launchd|--windows`. */
export function parseScheduleArgs(argv: readonly string[]): { target: ScheduleTarget } {
  const [action, ...flags] = argv;
  if (action !== "print") {
    throw new Error("Use: crosstune schedule print --cron|--systemd|--launchd|--windows");
  }
  const targets = flags.map((flag) => {
    const target = flag.replace(/^--/, "");
    if (target !== "cron" && target !== "systemd" && target !== "launchd" && target !== "windows") {
      throw new Error(`Unknown argument: ${flag}`);
    }
    return target;
  });
  const [target] = targets;
  if (target === undefined || targets.length > 1) {
    throw new Error("Give one of --cron, --systemd, --launchd or --windows");
  }
  return { target };
}

/** `login [--print-url]`. */
export interface LoginArgs {
  printUrl: boolean;
  service: ServiceName;
  /** The id of the app the user registered with the service. */
  clientId?: string;
}

export function parseLoginArgs(argv: readonly string[]): LoginArgs {
  let printUrl = false;
  let service: ServiceName | undefined;
  let clientId: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--print-url") {
      printUrl = true;
    } else if (arg === "--client-id") {
      clientId = argv[i + 1];
      i += 1;
      if (clientId === undefined || clientId.startsWith("--")) {
        throw new Error("--client-id needs the client id of your app");
      }
    } else if (isServiceName(arg)) {
      if (service !== undefined) {
        throw new Error("login takes one service at a time");
      }
      service = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { printUrl, service: service ?? "qobuz", ...(clientId !== undefined && { clientId }) };
}

export interface CopyArgs {
  source: { type: "playlist"; playlistId: PlaylistId } | { type: "favourites"; service: ServiceName };
  to: ServiceName;
  /** A name for the new playlist; the source playlist's name by default. */
  name?: string;
  apply: boolean;
  /** Write likely matches (their best option) too, unseen. */
  acceptLikely: boolean;
}

/**
 * Parse `copy (--playlist <id> | --favourites --from <service>) --to <service>
 * [--name <name>] [--apply] [--accept-likely]`.
 */
export function parseCopyArgs(argv: readonly string[]): CopyArgs {
  let playlistId: PlaylistId | undefined;
  let favourites = false;
  let from: ServiceName | undefined;
  let to: ServiceName | undefined;
  let name: string | undefined;
  let apply = false;
  let acceptLikely = false;
  const service = (flag: string, value: string | undefined): ServiceName => {
    if (!isServiceName(value)) {
      throw new Error(`${flag} must be qobuz, tidal or spotify`);
    }
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const value = argv[i + 1];
    switch (arg) {
      case "--playlist":
        playlistId = parsePlaylistId(value);
        if (playlistId === undefined) {
          throw new Error(`--playlist must be a playlist id or link, got "${value}"`);
        }
        i += 1;
        break;
      case "--favourites":
      case "--favorites":
        favourites = true;
        break;
      case "--from":
        from = service(arg, value);
        i += 1;
        break;
      case "--to":
        to = service(arg, value);
        i += 1;
        break;
      case "--name":
        if (value === undefined || value.trim() === "") {
          throw new Error("--name requires a value");
        }
        name = value.trim();
        i += 1;
        break;
      case "--apply":
        apply = true;
        break;
      case "--accept-likely":
        acceptLikely = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (to === undefined) {
    throw new Error("--to is required: the service to copy to");
  }
  if ((playlistId === undefined) === !favourites) {
    throw new Error("copy one playlist (--playlist) or the favourites (--favourites --from <service>)");
  }
  if (favourites && from === undefined) {
    throw new Error("--favourites needs --from <service>");
  }
  const source: CopyArgs["source"] =
    playlistId !== undefined ? { type: "playlist", playlistId } : { type: "favourites", service: from! };
  if ((source.type === "playlist" ? serviceOf(source.playlistId) : source.service) === to) {
    throw new Error("--to must be another service than the source's");
  }
  return { source, to, ...(name !== undefined && { name }), apply, acceptLikely };
}

export interface DoctorArgs {
  /** Skip what reaches the network. */
  offline: boolean;
}

/** `doctor [--offline]`. */
export function parseDoctorArgs(argv: readonly string[]): DoctorArgs {
  for (const arg of argv) {
    if (arg !== "--offline") {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { offline: argv.length > 0 };
}

/** What the `snapshots` command was asked to do. */
export type SnapshotsArgs =
  | { action: "show" | "off" | "now" }
  | { action: "forget"; yes: boolean }
  | { action: "on"; at?: string }
  | { action: "list"; list?: ListRef }
  | { action: "diff"; list: ListRef; from?: string; to?: string }
  | { action: "restore"; list: ListRef; version?: string; apply: boolean; asNew?: { name?: string } };

const FAVOURITE_WORDS: Record<string, "favourite-tracks" | "favourite-albums" | "favourite-artists"> = {
  favourites: "favourite-tracks",
  favorites: "favourite-tracks",
  "favourite-tracks": "favourite-tracks",
  "favourite-albums": "favourite-albums",
  "favorite-albums": "favourite-albums",
  "favourite-artists": "favourite-artists",
  "favorite-artists": "favourite-artists",
};

/**
 * Parse the arguments for `snapshots`: nothing or `show`, `on [--at HH:MM]`,
 * `off`, `now`, `forget [--yes]`, `list [<playlist>]`, `diff <playlist> [<version>
 * [<version>]]` and `restore <playlist> [<version>] [--apply] [--as-new [--name
 * <name>]]`. A `<playlist>` is an id or link, or `favourites`,
 * `favourite-albums` or `favourite-artists` (with `--service <name>` when more
 * than one service has that list).
 *
 * @throws {Error} on an unknown action or argument, or a bad value.
 */
export function parseSnapshotsArgs(argv: readonly string[]): SnapshotsArgs {
  const [action, ...rest] = argv;
  switch (action) {
    case "forget":
      if (rest.length > 1 || (rest[0] !== undefined && rest[0] !== "--yes")) {
        throw new Error("snapshots forget takes only --yes");
      }
      return { action, yes: rest[0] === "--yes" };
    case undefined:
    case "show":
    case "off":
    case "now":
      if (rest.length > 0) {
        throw new Error(`snapshots ${action ?? "show"} takes no arguments`);
      }
      return { action: action ?? "show" };
    case "on": {
      let at: string | undefined;
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i] !== "--at") {
          throw new Error(`Unknown argument: ${rest[i]}`);
        }
        at = optionValue(rest, i);
        i += 1;
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
          throw new Error("--at must be a time such as 04:30");
        }
      }
      return at === undefined ? { action } : { action, at };
    }
    case "list":
    case "diff":
    case "restore": {
      let service: ServiceName | undefined;
      let apply = false;
      let asNew = false;
      let name: string | undefined;
      const words: string[] = [];
      for (let i = 0; i < rest.length; i += 1) {
        if (action === "restore" && rest[i] === "--apply") {
          apply = true;
        } else if (action === "restore" && rest[i] === "--as-new") {
          asNew = true;
        } else if (action === "restore" && rest[i] === "--name") {
          name = optionValue(rest, i);
          i += 1;
          if (name.trim() === "") {
            throw new Error("--name must not be empty");
          }
        } else if (rest[i] === "--service") {
          const given = optionValue(rest, i);
          if (!isServiceName(given)) {
            throw new Error("--service must be qobuz, tidal or spotify");
          }
          service = given;
          i += 1;
        } else if (rest[i]?.startsWith("--")) {
          throw new Error(`Unknown argument: ${rest[i]}`);
        } else {
          words.push(rest[i] as string);
        }
      }
      const [which, ...versions] = words;
      if (which === undefined) {
        if (action !== "list") {
          throw new Error(`snapshots ${action} needs a playlist (an id or link) or favourites`);
        }
        return { action };
      }
      const favourite = Object.hasOwn(FAVOURITE_WORDS, which) ? FAVOURITE_WORDS[which] : undefined;
      let list: ListRef;
      if (favourite !== undefined) {
        list = service === undefined ? { kind: favourite } : { kind: favourite, service };
      } else {
        const id = parsePlaylistId(which);
        if (id === undefined) {
          throw new Error(`"${which}" is not a playlist id or link, nor favourites, favourite-albums or favourite-artists`);
        }
        if (service !== undefined) {
          throw new Error("--service applies to the favourites lists; a playlist's id names its service");
        }
        list = { kind: "playlist", id };
      }
      if (action === "list") {
        if (versions.length > 0) {
          throw new Error("snapshots list takes one playlist");
        }
        return { action, list };
      }
      if (action === "restore") {
        if (versions.length > 1) {
          throw new Error("snapshots restore takes at most one version");
        }
        if (name !== undefined && !asNew) {
          throw new Error("--name goes with --as-new");
        }
        if (asNew && list.kind !== "playlist") {
          throw new Error("--as-new applies to a playlist");
        }
        const [version] = versions;
        return {
          action,
          list,
          ...(version !== undefined && { version }),
          apply,
          ...(asNew && { asNew: name === undefined ? {} : { name } }),
        };
      }
      if (versions.length > 2) {
        throw new Error("snapshots diff takes at most two versions");
      }
      const [from, to] = versions;
      return { action, list, ...(from !== undefined && { from }), ...(to !== undefined && { to }) };
    }
    default:
      throw new Error(`Unknown snapshots action: ${action} (show, on, off, now, forget, list, diff, restore)`);
  }
}

/** Arguments for the `suggest-songs` command. */
export interface SuggestSongsArgs {
  playlistId: PlaylistId;
  count: number;
  cap: SeedCap;
  apply: boolean;
  ignoreNever: boolean;
  /** Where similar songs come from; absent: the saved default. */
  from?: SuggestFrom;
}

/**
 * Parse the arguments for `suggest-songs`: the playlist (an id or a link),
 * `--count N` (1-100), `--from-songs 50|100|250|500|all`, `--ignore-never`
 * (or `--no-never-list`), `--from lastfm|listenbrainz` and `--apply`.
 *
 * @throws {Error} on a missing playlist, a value out of range or an unknown argument.
 */
export function parseSuggestSongsArgs(argv: readonly string[], defaults: Defaults = NO_DEFAULTS): SuggestSongsArgs {
  let playlistId: PlaylistId | undefined;
  let count: number = defaults.suggestCount ?? SUGGEST_COUNT.fallback;
  let cap: SeedCap = defaults.suggestSeeds ?? DEFAULT_SEED_CAP;
  let apply = false;
  let ignoreNever = false;
  let from: SuggestFrom | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const value = argv[i + 1];
    switch (arg) {
      case "--from":
        if (!isSuggestFrom(value)) throw new Error(`--from needs one of: ${SUGGEST_SOURCES.join(", ")}`);
        from = value;
        i += 1;
        break;
      case "--count":
        count = wholeNumber(arg, value, SUGGEST_COUNT.min, SUGGEST_COUNT.max);
        i += 1;
        break;
      case "--from-songs": {
        const raw = oneOf(arg, value, SEED_CAPS.map(String));
        cap = raw === "all" ? "all" : (Number(raw) as SeedCap);
        i += 1;
        break;
      }
      case "--ignore-never":
      case "--no-never-list":
        ignoreNever = true;
        break;
      case "--apply":
        apply = true;
        break;
      default: {
        if (arg.startsWith("--") || playlistId !== undefined) {
          throw new Error(`Unknown argument: ${arg}`);
        }
        playlistId = parsePlaylistId(arg);
        if (playlistId === undefined) {
          throw new Error(`The playlist must be a numeric id or a playlist link, got "${arg}"`);
        }
      }
    }
  }
  if (playlistId === undefined) {
    throw new Error("A playlist is required: suggest-songs <playlist id or link>");
  }
  return { playlistId, count, cap, apply, ignoreNever, ...(from !== undefined && { from }) };
}
