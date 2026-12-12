#!/usr/bin/env node
/**
 * CLI entry point.
 *
 * On first use it signs in through the browser OAuth flow and saves the session
 * locally; later runs resume that session automatically until it expires or you
 * sign out. Commands:
 *
 *   crosstune login
 *       Sign in (or resume a saved session) and persist it.
 *
 *   crosstune logout
 *       Discard the saved session.
 *
 *   crosstune ui [--no-open] [--port N]
 *       Serve the local web UI and open it in the browser.
 *
 *   crosstune jobs digest [--days N]
 *       What the scheduled passes did in the last N days (7 by default, up to
 *       90), and what needs attention. Needs no sign-in.
 *
 *   crosstune doctor [--offline]
 *       Check the setup: Node, the config folder and the files in it, locks,
 *       the Qobuz web player, each service's sign-in, scheduled passes, the
 *       backup folder, the sign-in port and the web page's files. Changes
 *       nothing; needs no sign-in. Exits 1 when a check failed. --offline
 *       skips what reaches the network.
 *
 *   crosstune check
 *       Vertical-slice smoke test (extraction -> sign-in -> one API call).
 *
 *   crosstune playlist-from-artists --name "<name>" [--tracks N] [--public | --private] \
 *       [--exclude-track <term>]... [--exclude-album <term>]... \
 *       [--exclude-artist <name>]... [--order by-artist|take-turns|shuffle|spread] \
 *       [--skip-favourites] [--one-copy] [--fit <minutes> | --no-fit] "Artist One" ...
 *       Build a playlist from the given artists' top tracks. Artist names (or
 *       artist links) may also be piped on stdin, one per line. Tracks whose title, album's
 *       title or performer matches an exclude term -- or, with
 *       --skip-favourites, already in your favourites, or with --one-copy, a
 *       later copy of a song already in the playlist -- are replaced by the
 *       artist's next most popular tracks. --fit trims the playlist to at most
 *       about that many minutes, from the end of each artist's tracks in turn;
 *       --order chooses how it plays (default by-artist).
 *
 *   crosstune playlist-from-albums --name "<name>" [--prefer <preference>] \
 *       [--public | --private] [--discs <list>] [--exclude-track <term>]... \
 *       [--exclude-album <term>]... [--exclude-artist <name>]... \
 *       "Artist One - Album One" ...
 *       Build a playlist from whole albums. Each entry is "Artist - Album" or
 *       an album link (that exact release); entries may also be piped on
 *       stdin, one per line. When an album has
 *       several versions, --prefer picks one: highest-quality (default), newest,
 *       or oldest. Releases matching --exclude-album are never picked; tracks
 *       matching --exclude-track or --exclude-artist, or on a disc outside
 *       --discs, are left out. --skip-favourites, --one-copy, --fit <minutes>
 *       (trimming the end of the list) and --order as-listed|shuffle work as
 *       for playlist-from-artists, without replacements.
 *
 *   crosstune playlist-from-albums --name "<name>" --discography "<artist>" \
 *       [--include albums,eps,live,compilations] [--all-versions] \
 *       [--prefer <preference>] [--public | --private] [filters]
 *       The same, from an artist's releases (oldest first) instead of album
 *       lines: studio albums unless --include names other kinds, and one
 *       version of each album (chosen by --prefer) unless --all-versions.
 *
 *   crosstune deduplicate (--playlist <id> | --favourites | --all-playlists)
 *                            [--keep <strategy>[,<strategy>...]]
 *                            [--include-versions] [--apply]
 *       Report duplicate tracks (including remasters and same-song-different-
 *       album) in a playlist, in your favourites, or in each of your playlists,
 *       marking which copy to keep. --keep: first-added (default), last-added,
 *       highest-quality, oldest, newest; a comma-separated chain breaks ties in
 *       order. --all-playlists also lists songs saved in more than one
 *       playlist (report only; choose where each stays in the web UI). Without
 *       --apply it only reports; with --apply it removes the tracks marked
 *       "drop".
 *
 *   crosstune remove-artists (--playlist <id>... | --all-playlists)
 *                               [--include-guests] [--never] [--apply] <artist>...
 *       Report the songs by these artists (names, artist links or
 *       /patterns/, also on stdin) in your playlists; with --apply, remove
 *       them. Songs where they are only a guest are kept unless
 *       --include-guests is given. With --never (and --apply) the artists
 *       whose songs were removed also go on your never-list (a /pattern/
 *       line as that pattern).
 *
 *   crosstune notify
 *   crosstune notify add ntfy|gotify|discord|webhook <address> [--token <t>] [--header "Name: value"]...
 *   crosstune notify add desktop
 *   crosstune notify remove <id>
 *   crosstune notify events changes|failures|sign-in|conflicts|digest|outside on|off
 *   crosstune notify test [<id>]
 *
 *   crosstune backup
 *   crosstune backup set [--dir <folder>] [--keep N] [--every day|week] [--at HH:MM] [--weekday 0-6]
 *   crosstune backup off
 *   crosstune backup now
 *       A backup of every signed-in service, written to a folder on a schedule
 *       (kept: the newest N of each), run by `run-due` and `serve`. `now` runs it at once.
 *       Where run-due and serve tell you what a pass did (playlists that
 *       changed, jobs that keep failing, a sign-in needed, linked playlists in
 *       conflict). Only scheduled passes notify; an address or token is never
 *       shown again after it is added. `jobs create ... --notify
 *       failures|off` quiets one managed playlist.
 *
 *   crosstune snapshots [show]
 *   crosstune snapshots on [--at HH:MM]
 *   crosstune snapshots off | now | forget
 *   crosstune snapshots list [<playlist> | favourites | favourite-albums | favourite-artists] [--service <name>]
 *   crosstune snapshots diff <playlist | favourites ...> [<version> [<version>]] [--service <name>]
 *   crosstune snapshots restore <playlist | favourites> [<version>] [--apply] [--as-new [--name <name>]]
 *       Versions of every playlist of yours and of each favourites list, kept
 *       when one changed (read daily by `run-due` and `serve` when on; `now`
 *       reads at once). Capturing only reads the services. `list` and `diff`
 *       work offline; a version is a date or a number counted back from the
 *       newest. `restore` shows what putting the list (or a deleted playlist)
 *       back as a version would add, remove and move, and with --apply does it
 *       as one History entry you can undo; --as-new makes a new playlist
 *       instead and leaves the existing one alone.
 *
 *   crosstune settings
 *   crosstune settings never add|remove [--artist | --track | --album] <term>...
 *   crosstune settings never clear
 *   crosstune settings offer-never on|off
 *   crosstune settings never-in-managed on|off
 *   crosstune settings default keep <strategy>[,<strategy>]|none
 *   crosstune settings default public on|off
 *   crosstune settings default fit <minutes>|none
 *   crosstune settings default service qobuz|tidal|spotify|none
 *   crosstune settings default similar-from service|qobuz|tidal|lastfm|listenbrainz
 *   crosstune settings default suggest-from lastfm|listenbrainz
 *   crosstune settings default tracks-per-artist|suggest-count|new-releases-days|discovery-artists|discovery-tracks <number>|none
 *   crosstune settings default suggest-seeds 50|100|250|500|all|none
 *   crosstune settings default new-releases-include albums,eps,live,compilations|none
 *   crosstune settings lastfm [<username> <api-key> | check | off | clear-cache]
 *   crosstune settings listenbrainz [on | <token> | check | off | clear-cache]
 *   crosstune settings musicbrainz [on | off | clear-cache]
 *   crosstune settings preferences [reset]
 *   crosstune settings <ui|schedule|kept|advanced> <field> <value> [--yes] | reset [--yes]
 *       Show or change the never-list (artists, and song or album terms you
 *       never want added; plain terms or /patterns/) and the two switches
 *       around it. The never-list applies to the playlist builders,
 *       similar-artists, word-play and new-releases, unless --no-never-list
 *       is given to that command; managed playlists follow it only when
 *       never-in-managed is on, unless one says otherwise (`jobs create
 *       new-releases|smart|discovery ... --never-list apply|ignore`).
 *       `settings lastfm <username> <api-key>` turns Last.fm on (read-only,
 *       checked first; only the key's last four characters are ever shown).
 *       `settings listenbrainz on` turns ListenBrainz on without a token (an
 *       existing token is kept; `off` then `on` drops it); a 36-character User
 *       Token from listenbrainz.org/settings is checked first, and only its last
 *       four characters are ever shown. `settings musicbrainz on` turns on
 *       MusicBrainz lookups (ListenBrainz's own lookups need no switch).
 *
 *   crosstune upgrade (--favourites | --playlist <id> | --all-playlists)
 *                        [--allow-signature-match] [--remove-unplayable] [--apply]
 *       Find tracks with a better-quality release of the same recording (same
 *       ISRC), and tracks Qobuz no longer streams, proposing a streamable
 *       replacement for each. --allow-signature-match also proposes upgrades
 *       matched by artist+title only (maybe a different recording);
 *       --remove-unplayable removes unplayable tracks with no replacement.
 *       Without --apply it only reports.
 *
 *   crosstune export (--favourites | --favourite-albums | --favourite-artists
 *       | --playlist <id> | --account) [--format <json|csv|text|m3u>] [--out <file>]
 *       Export favourites or a playlist (or the whole account, with --account)
 *       to a file or stdout. --account always writes a lossless JSON backup;
 *       otherwise --format chooses the format (inferred from --out's extension
 *       when omitted, else JSON).
 *
 *   crosstune export --all-playlists --out-dir <dir> [--format <json|csv|text|m3u>]
 *       Export every playlist to its own file in <dir> (JSON unless --format),
 *       named after the playlist (made safe and unique).
 *
 *   crosstune import (--favourites | --favourite-albums | --favourite-artists
 *       | --playlist <id> | --new-playlist <name> | --account)
 *       [--format <json|csv|text|m3u|spotify|apple-xml|apple-text|shazam|tunemymusic|soundiiz>]
 *       [--list <name>] [--public | --private] [--apply]
 *       [--accept-likely] <file>
 *       Import a file into favourites or a playlist, resolving each entry to a
 *       Qobuz item (by its id when present, else by its ISRC, else by search).
 *       A line with only a title is one to check (listed with "?"): it is left
 *       out unless --accept-likely takes the first song of that title.
 *       --account restores a full backup. Without --apply it resolves and
 *       reports only. Without --format the file is recognised from its content
 *       (an Exportify CSV; an Apple Music, Shazam, TuneMyMusic or Soundiiz
 *       file, whatever it is called), else by its extension. The file is read
 *       as UTF-8, UTF-16 or a Windows/Mac text. --list <name> reads one list of
 *       a file that holds several (an Apple library, a TuneMyMusic file).
 *
 *   crosstune similar-artists --name "<name>" [--similar N] [--depth D] \
 *       [--tracks M] [--max-artists A] [--seed-tracks K] [--public | --private] [--yes] \
 *       [--replace-repeats] [filters] "Artist" ...
 *   crosstune similar-artists --playlist <id> [--seeds S] [--similar N] \
 *       [--depth D] [--tracks M] [--max-artists A] [--yes] [--replace-repeats] \
 *       [filters] [--apply]
 *       Add the top tracks of Qobuz's similar artists, walked to depth D from
 *       the given artists (alongside K of their own tracks, in a new playlist)
 *       or from a playlist's S most frequent artists (added to that playlist;
 *       without --apply it only reports). Artists already in the playlist are
 *       never suggested. Each artist is kept to its own top N: one that already
 *       came up uses a slot and is listed again (added once), unless
 *       --replace-repeats takes the next most similar instead. The walk stops
 *       after A similar artists (default 100); a run estimated to be very large
 *       is refused unless --yes is given. A similar artist matching
 *       --exclude-artist is left out (and not walked from), and the next most
 *       similar one takes its place; seeds are used regardless.
 *       --skip-favourite-artists treats your favourite artists like the
 *       playlist's own; --order, --skip-favourites, --one-copy and --fit work
 *       as for playlist-from-artists. --similar-from lastfm|listenbrainz|qobuz|tidal|service
 *       takes similar artists from that source this time; without it the saved
 *       default applies. The command runs on Qobuz alone: TIDAL is refused here
 *       (use the web page), and Last.fm needs `settings lastfm`.
 *
 *   crosstune compare <a> <b> [--include-credits] [--remove-extra-artists a|b] \
 *       [--copy-missing-to a|b] [--apply]
 *       Put two playlists (ids or links, on any services), or a playlist and
 *       `favourites`, side by side: songs, artists and albums only in each and
 *       in both, artists out of step, other versions. Artists are main
 *       artists unless --include-credits counts joint and featured ones too. --remove-extra-artists
 *       takes out of that side the artists the other lacks; --copy-missing-to
 *       adds to that side the songs it lacks (same service only). Reports
 *       unless --apply is given.
 *
 *   crosstune combine --playlist <id> --playlist <id> [...] [--favourites] \
 *       [--mode merge|only-first|common] [--order sequential|interleave|shuffle|spread] \
 *       [--keep highest-quality|first] [--exact-ids-only] [--name <name>] \
 *       [--public | --private] [--apply]
 *       Merge two or more playlists (and/or your favourites) into a new
 *       playlist, each song once; or keep only the songs of the first that the
 *       others lack, or only the songs all of them share. Remasters count as
 *       the same song unless --exact-ids-only. Without --apply it only reports.
 *
 *   crosstune stats (--favourites | --playlist <id> | --everything) [--json]
 *       [--decade-playlist <decade> [--name <name>] [--public | --private] [--apply]]
 *       Report track and artist counts, total length, quality split, tracks
 *       by decade and the most-saved artists and albums. --decade-playlist
 *       (e.g. 1990s) makes a playlist of one decade's tracks (with --apply).
 *
 *   crosstune health [--orphans-playlist [--name <name>] [--public | --private] |
 *       --favourite-albums | --follow-artists] [--apply]
 *       Report what the library has that wants tidying: favourite songs in
 *       no playlist, albums with 3 or more favourite songs not favourited,
 *       artists with many songs but not followed, empty or near-identical
 *       playlists. A fix flag shows that finding only; with --apply it makes
 *       a playlist of the loose songs, adds the albums (not the compilations)
 *       to your favourites or follows the artists.
 *
 *   crosstune suggest-songs <playlist> [--count N] [--from-songs 50|100|250|500|all] \
 *       [--ignore-never] [--from lastfm|listenbrainz] [--apply]
 *       Ask Last.fm or ListenBrainz (--from; default the saved one) for songs
 *       that fit a playlist, find them on the service and list them (exact or
 *       likely); --apply adds the exact ones. Needs `settings lastfm` or
 *       `settings listenbrainz on`.
 *
 *   crosstune split (--favourites | --playlist <id or link>) \
 *       --by <decade|genre|artist|year-added|quality|length|count> \
 *       [--top N] [--no-rest] [--minutes N] [--tracks N] \
 *       [--name-template <t>] [--public | --private] [--yes] [--apply]
 *       Split a playlist, or your favourites, into several new playlists:
 *       by decade, genre, top artists, the year added, quality, or into
 *       parts of at most N minutes or N songs. The source is not changed.
 *       Without --apply it only reports; more than 20 playlists need --yes.
 *
 *   crosstune word-play (--sentence "<text>" [--split fewest|words|any] \
 *       [--max-span K] | --contains <word> [--count N] | --exact <word> \
 *       [--count N] | --acrostic <word> (--favourites | --playlist <id>) \
 *       | --a-to-z (--favourites | --playlist <id>)) [--close-forms] \
 *       [--keep-punctuation] [--keep-versions] [--allow-repeat-artists] \
 *       [--prefer-hires] [--name <name>] [--public | --private] [--add-to <id>] \
 *       [filters] [--apply]
 *       Make a playlist out of song titles: titles containing or equal to a
 *       word, titles that read as a sentence in order, or (from favourites or
 *       a playlist) titles whose first letters spell a word or run A to Z.
 *       Reports the plan only unless --apply is given.
 *
 *   crosstune new-releases [--since YYYY-MM-DD | --days N] [--playlist <id>] \
 *       [--include albums,eps,live,compilations] [filters] \
 *       [--name "<name>" [--public | --private] --apply | --favourite-albums --apply]
 *       List what your favourite artists (or a playlist's artists) released
 *       lately: by default albums, EPs and singles from the last 30 days,
 *       without releases already in your favourite albums or reissues of older
 *       albums. With --apply, put them in a new playlist (--name) or add them
 *       to your favourite albums; otherwise it only reports.
 *
 *   crosstune history [--limit N]
 *       List the changes crosstune made to your account (newest first):
 *       each entry's id, time, what it did, and how much it added/removed.
 *
 *   crosstune undo [<id>] [--apply]
 *       Show how an entry (by default the latest change not yet undone) would
 *       be reversed; with --apply, reverse it. The undo is recorded too.
 *
 * With no command, `check` runs. The session is stored at
 * $XDG_CONFIG_HOME/crosstune/session.json (owner-only), and every change a
 * command makes is recorded in history.jsonl beside it (see
 * src/features/journal.ts).
 *
 * A global `--loglevel <silent|error|warn|info|debug>` option (default `info`)
 * controls how much is logged; it may appear anywhere in the arguments.
 *
 * A global `--json` option (also anywhere) makes a command print exactly one
 * JSON document -- its plan or result -- to stdout, with every log line on
 * stderr instead (see src/cli/output.ts).
 */

import { cacheSettingsReader, fileCacheSettings } from "./cli/cache-store.js";
import { clearCache, removeServiceCache, serviceCacheStore } from "./cli/service-cache-store.js";
import { CACHE_DEFAULT_DAYS, CACHE_KINDS, CACHE_LABELS, readCacheSettings } from "./settings/cache.js";
import { cachedService } from "./services/cached-service.js";
import { serviceOf, shortId, tagId, type ArtistId, type EntryId, type PlaylistId, type TrackId, type UserId } from "./services/ids.js";
import { addConfirmed } from "./features/playlist-add.js";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import {
  extractLogLevel,
  parseAlbumArgs,
  parseCombineArgs,
  parseDedupeArgs,
  parseExportArgs,
  parseHistoryArgs,
  parseImportArgs,
  LIST_REFUSED,
  importFormatUnknown,
  parseJobsArgs,
  parseLoginArgs,
  parseDoctorArgs,
  type DoctorArgs,
  parseCopyArgs,
  parseCompareArgs,
  type CompareArgs,
  type CopyArgs,
  type LoginArgs,
  parseRunDueArgs,
  parseScheduleArgs,
  parseServeArgs,
  type ServeArgs,
  parseNewReleasesArgs,
  parsePlaylistArgs,
  parseNotifyArgs,
  parseBackupArgs,
  parseSnapshotsArgs,
  parseSettingsArgs,
  parseSimilarArgs,
  parseSplitArgs,
  parseSuggestSongsArgs,
  parseStatsArgs,
  parseHealthArgs,
  parseUndoArgs,
  parseWordPlayArgs,
  parseRemoveArtistsArgs,
  parseUpgradeArgs,
  type DedupeSource,
  type RemoveArtistsArgs,
  type ExportArgs,
  type ImportArgs,
  type ImportTargetArg,
  type UndoArgs,
  type JobsArgs,
  type NotifyArgs,
  type BackupArgs,
  type SnapshotsArgs,
  type SettingsArgs,
} from "./cli/args.js";
import { clearCredentials } from "./cli/bundle-store.js";
import { fileHistoryStore, readHistoryEntriesStrict } from "./cli/history-store.js";
import { cacheDir, configDir } from "./cli/config-dir.js";
import { fileCredentialStore, initClientWithCache } from "./cli/init.js";
import { count, publicNote, shellWord } from "./cli/text.js";
import { commitHealthAll, fixIds, formatFixPlan, formatFixResult, formatHealth, resolveHealth } from "./features/health.js";
import { createLogger, DEFAULT_LOG_LEVEL, defaultSinks, type Logger } from "./cli/logger.js";
import { authenticateByPaste, authenticateViaBrowser } from "./cli/oauth-login.js";
import { acquireLockWithin, tryAcquireLock } from "./cli/file-lock.js";
import { underLock } from "./cli/under-lock.js";
import {
  fileGlobalStore,
  fileJobStateStore,
  fileJobStore,
  fileRunLog,
} from "./cli/job-store.js";
import {
  describeResult,
  formatAccept,
  formatJobList,
  formatPreview,
  formatRunSummary,
  formatSuggestions,
} from "./jobs/format.js";
import { readRulesFile } from "./cli/rules-file.js";
import { emptyJobState, validateJob, type Job } from "./jobs/model.js";
import { runPass } from "./jobs/refresh.js";
import type { ManagedNever } from "./jobs/recipes/common.js";
import { acceptNow, runDue, type JobRunReport, type RunDueDeps, type RunSummary } from "./jobs/run-due.js";
import { randomBytes } from "node:crypto";
import { scheduleSnippet } from "./jobs/schedule-print.js";
import { jobsService, type JobsService } from "./jobs/service.js";
import { formatDoctor, runDoctor, type DoctorReport } from "./cli/doctor.js";
import { buildConnectors } from "./cli/connectors.js";
import { doctorAccounts as doctorAccountsOf } from "./cli/doctor-accounts.js";
import { realProbes } from "./cli/doctor-probes.js";
import { filePreferences, preferencesReader } from "./cli/preferences-store.js";
import { serveStart, fellBackLine } from "./cli/serve-options.js";
import {
  applyPreferencesChange,
  ceilingQuality,
  PREFERENCE_DEFAULTS,
  PREFERENCE_GROUPS,
  PREFERENCE_LABELS,
  resetPreferences,
  type Preferences,
} from "./settings/preferences.js";
import { confirmShortening } from "./settings/shortening.js";
import { keptCounts } from "./cli/kept-counts.js";
import type { PreferencesDeps } from "./server/preferences-routes.js";
import { shared } from "./server/shared.js";
import { openInBrowser } from "./cli/open-browser.js";
import {
  createOutput,
  extractJsonFlag,
  logSinksFor,
  omitKeys,
  toJson,
  type CommandOutput,
} from "./cli/output.js";
import { fileTokenStore, restoreOrLogin } from "./cli/session.js";
import { createInterface } from "node:readline/promises";
import { startServer, type RunningServer } from "./server/http.js";
import type { ApiDeps } from "./server/router.js";
import {
  deduplicateTracks,
  formatOtherVersions,
  otherVersions,
  enrichReleaseDates,
  formatAcrossPlaylistsReport,
  formatResolutionReport,
  KEEP_LABELS,
  removePlaylistEntries,
  resolveDuplicateGroups,
  scanAllPlaylists,
  strategyNeedsReleaseDates,
  tracksToRemove,
  type DedupTrack,
  type KeepStrategy,
  type PlaylistEntry,
} from "./features/deduplicate.js";
import {
  addTracksToExistingPlaylist,
  buildPlaylistFromArtists,
  createPlaylistWithTracks,
  lookUpArtist,
  shapeArtistGroups,
} from "./features/playlist-from-artists.js";
import { formatDuration } from "./features/playlist-shape.js";
import { createSongPicker } from "./features/song-picker.js";
import {
  describeEstimate,
  estimateSimilar,
  favouriteArtistIds,
  planFromArtists,
  planFromPlaylist,
  similarTrackGroups,
  type SimilarPlan,
} from "./features/similar-artists.js";
import { compileTrackFilter, withStanding, type TrackFilter, type TrackFilterSpec } from "./features/track-filter.js";
import {
  addToNever,
  EMPTY_NEVER,
  neverCount,
  neverSpec,
  removedNotOnNever,
  removedTerms,
  removeFromNever,
  type NeverList,
  type RemovedArtists,
} from "./features/never-list.js";
import { SOURCE_LABELS } from "./sources/names.js";
import { changeSettings, NO_DEFAULTS, SIMILAR_LABELS, type Defaults, type Settings, type SimilarFrom, type SuggestFrom, type SettingsStore } from "./settings/model.js";
import {
  commitUpgrades,
  formatUpgradeReport,
  planChanges,
  resolveUpgrades,
} from "./features/upgrade.js";
import {
  FOREIGN_FORMATS,
  chooseImportFormat,
  decodeImportBytes,
  describeRead,
  readForCommandLine,
  type ForeignFormat,
} from "./features/import-formats.js";
import {
  buildBackup,
  collectCollection,
  commitImport,
  countMatchMethods,
  describeMatchCounts,
  effectiveImportFormat,
  exportAllPlaylists,
  formatFromFilename,
  looksLikeBackup,
  parseBackup,
  parseCollection,
  resolveImport,
  restoreBackup,
  serializeBackup,
  serializeCollection,
  type CollectionKind,
  type Format,
  type ImportFormat,
  type ImportOption,
  type ImportTarget,
  type ParsedCollection,
} from "./features/import-export.js";
import {
  buildPlaylistFromAlbums,
  parseAlbumLine,
  type AlbumEntry,
  type AlbumLinkEntry,
  type BuildAlbumPlaylistResult,
} from "./features/playlist-from-albums.js";
import {
  combinedTrackIds,
  formatCombineReport,
  resolveCombine,
} from "./features/combine.js";
import {
  copiesFor,
  formatCompare,
  removalOf,
  resolveCompare,
  songsOfArtists,
  type ComparePlan,
  type Which,
} from "./features/compare.js";
import { CONFIRM_PARTS, commitSplit, formatSplit, resolveSplit } from "./features/split.js";
import {
  collectLibrary,
  computeStats,
  findDecade,
  formatStatsReport,
} from "./features/stats.js";
import {
  commitWordPlay,
  resolveWordPlay,
  splitTrackIds,
  type WordPlayPlan,
  type WordPlaySlot,
  type WordPlaySplit,
} from "./features/word-play.js";
import { buildPlaylistFromDiscography } from "./features/discography.js";
import {
  commitNewReleases,
  daysBefore,
  DEFAULT_WINDOW_DAYS,
  findNewReleases,
} from "./features/new-releases.js";
import { formatHistoryList, selectEntry, toSummary, type HistorySource } from "./features/history.js";
import { suggestSongs } from "./features/suggest-songs.js";
import { suggestClient } from "./cli/suggest-choice.js";
import { suggestionLine, throttledProgress } from "./cli/suggest-print.js";
import { Journal, recordingClient } from "./features/journal.js";
import {
  commitRemovals,
  formatRemoveArtists,
  removalsOf,
  removalsDone,
  removedArtists,
  resolveRemoveArtists,
} from "./features/playlist-manager.js";
import {
  applyUndo,
  describeStep,
  formatUndoPlan,
  formatUndoResult,
  planUndo,
} from "./features/undo.js";
import { QobuzClient, QobuzError } from "./services/qobuz/index.js";
import { Accounts, type AccountStore, type Connector } from "./accounts/accounts.js";
import { fileAccountStore, fileTokenVault, hasSavedSignIn, removeTokens } from "./cli/account-store.js";
import { fileLinkStateStore, fileLinkStore } from "./cli/link-store.js";
import { fileMatches } from "./cli/match-store.js";
import { needsDefaults, takesDefaultFlags, usedLine, withDefaultFlags } from "./cli/default-flags.js";
import { fileSettings } from "./cli/settings-store.js";
import { similarClient } from "./cli/similar-choice.js";
import { fileLastfm, fileListenbrainz, fileMusicbrainz, processSources, pruneCacheFolder, cacheFolderSize } from "./cli/source-store.js";
import { checkLastfm, publicLastfm } from "./lastfm/settings.js";
import { checkListenbrainz, publicListenbrainz } from "./listenbrainz/settings.js";
import { publicMusicbrainz } from "./musicbrainz/settings.js";
import { fileNotify, fileNotifyState } from "./cli/notify-store.js";
import { TEST_MESSAGE } from "./notify/message.js";
import {
  addChannel,
  channelName,
  DEFAULT_NOTIFY,
  EVENT_NAMES,
  publicNotify,
  removeChannel,
  setEvents,
  type Channel,
  type EventName,
  type PublicChannel,
} from "./notify/model.js";
import { changedBackup } from "./backup/change.js";
import { BackupBusy, type BackupDeps } from "./server/backup-routes.js";
import type { SnapshotsDeps as SnapshotsApi } from "./server/snapshot-routes.js";
import { backupConfig, BackupError, readBackupConfig, type BackupConfig, type BackupOutcome, type UpkeepState } from "./backup/model.js";
import { afterScheduleChange, describeOutcome, sameSchedule } from "./backup/plan.js";
import type { ExportClient } from "./features/import-export.js";
import { runBackup, type ServiceToBackUp } from "./backup/run.js";
import { withUnconnected } from "./backup/unconnected.js";
import { backUpNow as backUpNowWith, onceWarnedConfig, runUpkeep, type UpkeepMemo } from "./backup/upkeep.js";
import { fileBackupFiles } from "./cli/backup-files.js";
import { fileLastPass } from "./cli/last-pass-store.js";
import { leaveHeartbeat } from "./jobs/heartbeat.js";
import { fileUpkeepState } from "./cli/upkeep-store.js";
import { describeSchedule } from "./jobs/format.js";
import { digestOf, formatDigest } from "./jobs/digest.js";
import { notifyAfterPass, onceWarned, type NotifyDeps } from "./notify/pass.js";
import { send, type SendDeps } from "./notify/send.js";
import { passFacts, standingAttention } from "./cli/pass-facts.js";
import { onceWarned as onceWarnedRead } from "./settings/once-warned.js";
import { fileSnapshotStore } from "./cli/snapshot-store.js";
import { fileSnapshotsLock, fileSnapshotsState, forgetSnapshots, runForget } from "./cli/snapshots-state-store.js";
import { readOnly, type CaptureClient } from "./snapshots/capture.js";
import { keepOf } from "./snapshots/thin.js";
import { diffVersions, formatDiff } from "./snapshots/diff.js";
import { commitRestore, formatRestorePlan, resolveRestore, restoreLabel, resultLine, type RestoreClient } from "./features/restore-version.js";
import { pickVersion, resolveList, rowLine, rowsOf, versionLines } from "./snapshots/list.js";
import { captureNow, runSnapshots, type PassResult, type SnapshotsDeps, type SnapshotsMemo } from "./snapshots/pass.js";
import { DEFAULT_SNAPSHOT_SCHEDULE, readSnapshotsConfig, snapshotsConfig, type SnapshotsConfig } from "./snapshots/settings.js";
import type { LinkConnect, LinksSummary } from "./sync/runner.js";
import { linksService, type LinksService } from "./sync/service.js";
import { signInListener, type SignInListener } from "./cli/sign-in-listener.js";
import { SIGN_IN_MINUTES } from "./accounts/sign-in.js";
import { forgetInHistoryText } from "./features/forget.js";
import { setReadsAtOnce } from "./features/concurrency.js";
import { setLengthSlack } from "./features/match.js";
import { commitTransfer, resolveTransfer } from "./features/transfer.js";
import { homeService, jobServices } from "./jobs/model.js";
import { unflag } from "./jobs/stores.js";
import { labelOf, ServiceError } from "./services/errors.js";
import { readableSimilarFrom, similarLayers, withSimilarSource } from "./services/similar-source.js";
import type { LastfmClient } from "./lastfm/client.js";
import { ServiceHub } from "./services/hub.js";
import { isServiceName, SERVICE_LABELS, SERVICES, type ServiceName } from "./services/names.js";
import { QobuzService } from "./services/qobuz/service.js";
import { ByteCache } from "./services/qobuz/audio/byte-cache.js";
import { QobuzAudio } from "./services/qobuz/audio/qobuz-audio.js";
import { AudioTickets } from "./server/audio-tickets.js";
import type { PlayerDeps } from "./server/audio-route.js";
import type { Account, MusicService } from "./services/service.js";

/**
 * Whether the current run was primed from cached bundle credentials. Tracked so
 * the top-level handler can discard a cache that turns out to be stale.
 */
let usedCachedCredentials = false;

/**
 * Active logger. Replaced in {@link main} once `--loglevel` is parsed; the
 * default-level instance covers the top-level error handler when parsing the
 * level itself fails.
 */
let logger: Logger = createLogger(DEFAULT_LOG_LEVEL);

/**
 * The command's machine-readable output. Replaced in {@link main} once
 * `--json` is parsed; commands record their plan/result into it, and it is
 * written (in JSON mode only) when the command finishes.
 */
let output: CommandOutput = createOutput(false, "");

let warnedUnreadableDefaults = false;

/** The saved defaults; an unreadable settings file means none, said once. */
function savedDefaults(): Defaults {
  try {
    return fileSettings().read().settings.defaults;
  } catch {
    if (!warnedUnreadableDefaults) {
      warnedUnreadableDefaults = true;
      logger.warn("settings.json could not be read; saved defaults were not applied.");
    }
    return NO_DEFAULTS;
  }
}

/**
 * The command's arguments with the person's saved defaults added (see
 * `default-flags.ts`). Settings are read only where a default could apply to
 * the command as given; an unreadable file means no defaults, said once.
 */
function withSavedDefaults(command: string, args: string[], json: boolean): string[] {
  if (!takesDefaultFlags(command)) {
    return args;
  }
  const defaults = needsDefaults(command, args.slice(1)) ? savedDefaults() : NO_DEFAULTS;
  const { argv, used } = withDefaultFlags(command, args.slice(1), defaults);
  const line = usedLine(used);
  if (line !== undefined && !json) {
    logger.error(line); // stderr, unprefixed: stdout stays for the command's own output
  }
  return [command, ...argv];
}

async function main(): Promise<void> {
  const { level, rest: afterLevel } = extractLogLevel(process.argv.slice(2));
  const { json, rest: given } = extractJsonFlag(afterLevel);
  logger = createLogger(level, logSinksFor(json, defaultSinks));
  const command = given[0] ?? "check";
  const args = withSavedDefaults(command, given, json);
  output = createOutput(json, command);
  setReadsAtOnce(oneShotPreferences().advanced.readsAtOnce);
  setLengthSlack(oneShotPreferences().advanced.lengthSlackSeconds);
  if (command === "--help" || command === "-h") {
    printUsage();
    return;
  }

  // `doctor` reads what is kept and changes nothing: no sign-in, whatever is broken.
  if (command === "doctor") {
    await runDoctorCommand(parseDoctorArgs(args.slice(1)));
    output.flush();
    return;
  }

  // `logout` needs neither the network nor a session: just drop the saved token.
  if (command === "logout") {
    const store = fileTokenStore();
    const hadSession = store.load() !== undefined;
    store.clear();
    logger.info(hadSession ? "Signed out." : "No saved session to clear.");
    output.set("cleared", hadSession);
    output.flush();
    return;
  }

  // Every change a command makes is recorded here (see recordingClient below).
  const journal = openJournal("cli");

  // `history` only reads the local history file.
  if (command === "history") {
    const { limit } = parseHistoryArgs(args.slice(1));
    const items = journal.items().slice(0, limit);
    output.set("entries", items.map(toSummary));
    logger.info(formatHistoryList(items));
    if (items.length > 0) {
      logger.info("\nSee how one would be undone with: crosstune undo <id>");
    }
    output.flush();
    return;
  }

  // `schedule print` only prints a snippet for the OS scheduler.
  if (command === "schedule") {
    const { target } = parseScheduleArgs(args.slice(1));
    const text = scheduleSnippet(target, {
      node: process.execPath,
      script: realpathSync(process.argv[1] ?? "."),
      logFile: join(configDir(), "run-due.log"),
    });
    output.set("snippet", text);
    logger.info(text);
    if (/[\\/]_npx[\\/]/.test(realpathSync(process.argv[1] ?? "."))) {
      logger.warn(
        "\nThis points into npx's temporary cache, which npm may clear; install crosstune (npm install -g) and run schedule print from there.",
      );
    }
    if (/\.[cm]?ts$/.test(process.argv[1] ?? "")) {
      logger.warn(
        "\nThis points at the TypeScript source; run schedule print from a built install (npm run build, then node dist/cli.js) so the scheduler can run it.",
      );
    }
    output.flush();
    return;
  }

  // `run-due` signs in (without a browser) only when a job is due.
  if (command === "run-due") {
    const { dryRun } = parseRunDueArgs(args.slice(1));
    await runDueCommand(journal, dryRun);
    output.flush();
    return;
  }

  // The web UI opens whatever is connected: accounts are signed in to from it.
  if (command === "ui") {
    await runUi(parseServeArgs(args.slice(1)));
    return;
  }
  if (command === "serve") {
    await runServe(parseServeArgs(args.slice(1)));
    return;
  }

  // Other services than Qobuz sign in through the accounts.
  if (command === "login") {
    const login = parseLoginArgs(args.slice(1));
    if (login.service !== "qobuz") {
      await signIn(login, journal);
      output.flush();
      return;
    }
  }

  // `sync`: sync every linked playlist now, due or not.
  if (command === "sync") {
    const connections = openConnections(journal);
    await connections.accounts.resume();
    await runLinksNow(openLinks(journal, connections), { all: true });
    output.flush();
    return;
  }

  // `copy`: a playlist or the favourites, to another service.
  if (command === "copy") {
    const copy = parseCopyArgs(args.slice(1));
    const connections = openConnections(journal);
    await connections.accounts.resume();
    await journal.run({ tool: "transfer" }, () => runCopy(connections.hub, copy));
    output.flush();
    return;
  }

  // `compare <a> <b>`: two playlists side by side, on any services.
  if (command === "compare") {
    const parsed = parseCompareArgs(args.slice(1));
    const connections = openConnections(journal);
    await connections.accounts.resume();
    await runCompare(connections.hub, journal, parsed);
    output.flush();
    return;
  }

  // `forget <service>`: sign out and delete what is kept about it.
  if (command === "forget") {
    const service = args[1];
    if (!isServiceName(service) || args.length > 2) {
      throw new Error("forget takes one service: qobuz, tidal or spotify");
    }
    // What is kept is forgotten first: a capture running refuses before anything is signed out or removed.
    forgetService(service);
    openConnections(journal).accounts.forget(service);
    output.flush();
    return;
  }

  // `accounts` only reads what is saved.
  if (command === "accounts") {
    showAccounts();
    output.flush();
    return;
  }

  // `settings` only reads and writes the settings file.
  if (command === "settings") {
    await runSettings(parseSettingsArgs(args.slice(1)));
    output.flush();
    return;
  }

  // `notify` only reads and writes the settings file (and sends a test).
  if (command === "notify") {
    await runNotify(parseNotifyArgs(args.slice(1)));
    output.flush();
    return;
  }

  // `backup` shows or sets the scheduled backup; `backup now` signs in from what is saved.
  if (command === "backup") {
    await runBackupCommand(parseBackupArgs(args.slice(1)));
    output.flush();
    return;
  }

  // `snapshots` shows or sets the scheduled capture; `list` and `diff` read the files kept; `now` signs in from what is saved.
  if (command === "snapshots") {
    await runSnapshotsCommand(parseSnapshotsArgs(args.slice(1)));
    output.flush();
    return;
  }

  // Most `jobs` actions only touch the local job files.
  let jobsArgs: JobsArgs | undefined;
  if (command === "jobs") {
    jobsArgs = parseJobsArgs(args.slice(1), args[1] === "create" && args[2] === "discovery" ? savedDefaults() : NO_DEFAULTS, args[1] === "create" ? savedScheduleDefaults() : undefined);
    if (jobsArgs.action === "create" && jobsArgs.rulesFile !== undefined && jobsArgs.definition.source !== undefined) {
      // Read and check the rules before any sign-in.
      const rules = readRulesFile(jobsArgs.rulesFile, (file) => readFileSync(file, "utf8"));
      jobsArgs = { ...jobsArgs, definition: { ...jobsArgs.definition, source: { ...jobsArgs.definition.source, rules } } };
    }
    if (runJobsOffline(jobsArgs)) {
      output.flush();
      return;
    }
  }

  // Resolve the command and validate its arguments *before* any network or
  // sign-in, so bad input fails fast without opening a browser. `login` just
  // establishes (and persists) a session, so its action is a no-op.
  let run: (client: MusicService, signedIn: SignedIn) => Promise<void>;
  let printLoginUrl = false;
  switch (command) {
    case "login":
      printLoginUrl = parseLoginArgs(args.slice(1)).printUrl;
      run = async () => clearSignInFlag();
      break;
    case "jobs": {
      const parsed = jobsArgs;
      if (parsed === undefined) {
        throw new Error("unreachable: jobs arguments not parsed");
      }
      run = (client) => runJobsOnline(client, journal, parsed);
      break;
    }
    case "check":
      run = (_client, { qobuz }) => runCheck(qobuz);
      break;
    case "playlist-from-artists": {
      const plan = planPlaylistFromArtists(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "playlist-from-albums": {
      const plan = planPlaylistFromAlbums(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "similar-artists": {
      const plan = planSimilarArtists(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "deduplicate": {
      const plan = planDeduplicate(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "remove-artists": {
      const given = parseRemoveArtistsArgs(args.slice(1));
      const parsed = { ...given, artists: given.artists.length > 0 ? given.artists : readLinesFromStdin() };
      if (parsed.artists.length === 0) {
        throw new Error("No artists given. Pass them as arguments or pipe them on stdin.");
      }
      run = (client, { account }) => runRemoveArtists(client, account, parsed);
      break;
    }
    case "upgrade": {
      const plan = planUpgrade(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "export": {
      const plan = planExport(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "import": {
      const plan = planImport(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "new-releases": {
      const plan = planNewReleases(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "combine": {
      const plan = planCombine(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "split": {
      const plan = planSplitCommand(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "suggest-songs": {
      const plan = planSuggestSongs(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "stats": {
      const plan = planStats(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "health": {
      const plan = planHealth(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "word-play": {
      const plan = planWordPlay(args.slice(1));
      run = (client) => plan(client);
      break;
    }
    case "undo": {
      const parsed = parseUndoArgs(args.slice(1));
      run = (client) => runUndo(client, journal, parsed);
      break;
    }
    default:
      logger.error(`Unknown command: ${command}`);
      printUsage();
      process.exitCode = 2;
      return;
  }

  const client = new QobuzClient({ logger });
  const { fromCache } = await initClientWithCache(client, fileCredentialStore());
  usedCachedCredentials = fromCache;
  logger.info(
    fromCache
      ? `Using cached Qobuz credentials (app id ${client.appId}).`
      : `Extracted Qobuz bundle tokens (app id ${client.appId}).`,
  );

  const { session, restored } = await restoreOrLogin(
    client,
    fileTokenStore(),
    printLoginUrl
      ? () => authenticateByPaste(client, consoleIO())
      : () => authenticateViaBrowser(client, { log: (message) => logger.info(message) }),
    (message) => logger.info(message),
    (session) => {
      // One account per service: the web UI refuses another, and so does this.
      const known = fileAccountStore().account("qobuz");
      if (known !== undefined && known.id !== tagId<UserId>("qobuz", session.userId)) {
        throw new Error(
          `crosstune knows ${known.displayName} on Qobuz, and this is ${session.displayName}. Run \`crosstune forget qobuz\` to use another account.`,
        );
      }
    },
  );
  logger.info(
    `  ${restored ? "resumed session" : "signed in"} as ${session.displayName} (${session.subscriptionLabel})`,
  );

  const service = new QobuzService(client);
  const account = service.account();
  if (account === undefined) {
    throw new Error("unreachable: not signed in");
  }
  const signedIn: SignedIn = { account, qobuz: client };
  // The command sees a client that records every change it makes, all of it
  // one history entry (an undo records its own "Undid: ..." entry).
  const hub = new ServiceHub();
  hub.connect(recordingClient<MusicService>(service, journal));
  const recorded = hub.scoped("qobuz");
  await (command === "undo"
    ? run(recorded, signedIn)
    : journal.run({ tool: command === "jobs" ? "managed" : command }, () => run(recorded, signedIn)));
  output.flush();
}

/** Who is signed in, and Qobuz's client for what only it can do. */
interface SignedIn {
  account: Account;
  qobuz: QobuzClient;
}

/** The history journal, writing to the history file beside the session. */
function openJournal(source: HistorySource): Journal {
  return new Journal({
    store: fileHistoryStore(),
    source,
    onWriteError: (error) =>
      logger.warn(
        `could not write the history file (${error instanceof Error ? error.message : String(error)}); this change cannot be undone with crosstune`,
      ),
  });
}

/**
 * Executor for `undo`: show how the chosen entry would be reversed, and with
 * --apply reverse it (recorded as an entry of its own).
 */
async function runUndo(client: MusicService, journal: Journal, args: UndoArgs): Promise<void> {
  const items = journal.items();
  const item = selectEntry(items, args.id);
  if (item === undefined) {
    if (args.id !== undefined) {
      throw new Error(`No history entry ${args.id} (see crosstune history).`);
    }
    output.assign({ entry: null, applied: false });
    logger.info("Nothing to undo.");
    return;
  }
  const plan = await planUndo(client, item, items);
  output.assign({
    entry: toSummary(item),
    plan: {
      steps: plan.steps.map(describeStep),
      notes: plan.notes,
      warnings: plan.warnings,
      ...(plan.blocked !== undefined && { blocked: plan.blocked }),
    },
    applied: false,
  });
  logger.info(formatUndoPlan(plan));
  if (plan.blocked !== undefined) {
    process.exitCode = 1;
    return;
  }
  if (!args.apply) {
    logger.info(`\n(dry run -- pass --apply to undo it: crosstune undo ${item.id} --apply)`);
    return;
  }
  // Paused first, so that no sync reads the undo half-done as the user's edits.
  const paused = await openLinks(journal, undefined).undone(item.id, item.link);
  if (paused.length > 0) {
    logger.info(`The linked playlist this synced is paused; resume it when its copies are as you want them.`);
  }
  const outcome = await applyUndo(journal, client, item, plan);
  output.assign({ applied: true, result: outcome });
  logger.info(`\n${formatUndoResult(outcome)}`);
  if (outcome.undone) {
    logger.info(`\nUndone; recorded as ${outcome.entryId}.`);
  } else {
    logger.warn(
      outcome.done.length > 0
        ? `only part of it could be undone (recorded as ${outcome.entryId}); undo it again to do the rest: crosstune undo ${item.id} --apply`
        : "nothing could be undone; the entry is left as it was so you can try again",
    );
    process.exitCode = 1;
  }
}

/**
 * The accounts the doctor asks: resumed as a normal start resumes them (a
 * refreshed sign-in is saved), but a sign-in is never dropped, the bundle cache
 * never written or cleared and no job unflagged, whatever the answer.
 */
function doctorAccounts(): Accounts {
  return doctorAccountsOf({
    store: fileAccountStore(),
    credentials: fileCredentialStore(),
    tokens: fileTokenStore(),
    vault: (service) => fileTokenVault(service),
    connectors: (parts) => buildConnectors(parts, { logger }),
    signInWarnMs: () => livePreferences().schedule.signInWarnDays * DAY_MS,
  });
}

/** `crosstune doctor`'s checks, over the real probes. */
function doctorReport(offline: boolean, ownsSignInPort: boolean): Promise<DoctorReport> {
  return runDoctor(
    realProbes({
      dir: configDir(),
      cacheRoot: cacheDir(),
      offline,
      accounts: doctorAccounts(),
      fetch,
      ownsSignInPort,
      sources: processSources(),
      attention: savedAttentionOptions(),
    }),
    { endsSoonDays: livePreferences().schedule.signInWarnDays },
  );
}

async function runDoctorCommand(args: DoctorArgs): Promise<void> {
  const report = await doctorReport(args.offline, false);
  logger.info(formatDoctor(report));
  output.assign({ ...report });
  if (report.failed > 0) {
    process.exitCode = 1;
  }
}

/** The connected services and the sign-ins to them, for the web UI and jobs. */
interface Connections {
  /** A service with similar artists taken from the given source, whatever is saved. */
  similarVia: NonNullable<ApiDeps["similarVia"]>;
  hub: ServiceHub;
  accounts: Accounts;
  listener: SignInListener;
  /** Playback of Qobuz songs: the audio while Qobuz is connected, and the tickets the page redeems. */
  player: PlayerDeps;
}

/** The audio held in memory, for the whole process, within the saved cap. */
const audioCache = new ByteCache(() => livePreferences().player.memoryCacheMb * 2 ** 20);

/** The cache settings, read again every few seconds by every process's lookups. */
const cacheSettings = cacheSettingsReader();

/** `service` with its reads kept in its account's own cache folder (ADR-0023). */
function withCache(service: MusicService): MusicService {
  const account = service.account();
  return account === undefined ? service : cachedService(service, serviceCacheStore(cacheDir(), service.name, account.id), cacheSettings);
}

/** Keeps the cache folder under its size limit; a cache never breaks a run. */
function pruneCache(): void {
  try {
    pruneCacheFolder(cacheDir(), cacheSettings().maxMegabytes * 1_000_000);
  } catch (error) {
    logger.warn(`The cache could not be pruned: ${(error as Error).message}`);
  }
}

function openConnections(journal: Journal): Connections {
  const hub = new ServiceHub();
  // The raw Qobuz client of the latest sign-in, and the audio built over it (replaced on a new sign-in).
  let qobuzAudio: { client: unknown; audio: QobuzAudio } | undefined;
  const store = fileAccountStore();
  const matches = fileMatches();
  // Gaps filled from the other connected services, below the saved similar-artist source; the saved
  // one is read wherever a capability is read: a bad settings file must not break a write or a job.
  const layers = similarLayers({
    connected: () => hub.connected(),
    savedFrom: readableSimilarFrom(() => fileSettings().read().settings.defaults.similarFrom, (message) => logger.warn(message)),
    factSource: (name) => processSources().similarArtists(name),
    matches,
  });
  const accounts = new Accounts({
    hub,
    store,
    connectors: connectors(store),
    // Reads are kept in the cache (beneath the gap filler, so its answers are rebuilt from kept parts);
    // what a service cannot say is asked of the others; every write is recorded.
    wrap: (service) => {
      if (service instanceof QobuzService) {
        const client = service.audioClient();
        qobuzAudio = { client, audio: new QobuzAudio({ client, cache: audioCache }) };
      }
      return recordingClient<MusicService>(layers.wrap(withCache(service)), journal);
    },
    onSignOut: (service) => removeServiceCache(cacheDir(), service),
    signInWarnMs: () => livePreferences().schedule.signInWarnDays * DAY_MS,
    onChange: (service) => {
      // A service that works again lets the jobs it stopped run.
      if (hub.connected().includes(service)) {
        const global = fileGlobalStore();
        global.save(unflag(global.load(), [service]));
      }
    },
  });
  const listener = signInListener({
    complete: async (target) => {
      try {
        const { service, displayName } = await accounts.complete(target);
        return { ok: true, message: `${labelOf(service)} is connected as ${displayName}.` };
      } catch (error) {
        return { ok: false, message: errorMessage(error) };
      }
    },
    // Two sign-ins started together both come back here.
    stillNeeded: () => SERVICES.some((service) => accounts.waiting(service)),
  });
  const player: PlayerDeps = {
    audio: () => (hub.connected().includes("qobuz") ? qobuzAudio?.audio : undefined),
    tickets: new AudioTickets(),
  };
  return { hub, accounts, listener, similarVia: layers.similarVia, player };
}

/** How each service is signed in to, over the real stores. */
function connectors(store: AccountStore): Connector[] {
  return buildConnectors(
    {
      clientId: (service) => store.clientId(service),
      credentials: fileCredentialStore(),
      tokens: fileTokenStore(),
      vault: (service) => fileTokenVault(service),
      dropTokens: (service) => removeTokens(service),
    },
    { logger },
  );
}

/** `login <service>`: sign in from the terminal, by redirect or a pasted address. */
async function signIn(login: LoginArgs, journal: Journal): Promise<void> {
  const { hub, accounts, listener } = openConnections(journal);
  const { service } = login;
  if (login.clientId !== undefined) {
    accounts.setClientId(service, login.clientId);
  }
  const { url } = await accounts.start(service);
  const listening = login.printUrl ? undefined : await listener.listen();
  if (listening?.ok === true) {
    logger.info(`Opening your browser to sign in to ${labelOf(service)}...`);
    logger.info(`If it does not open, visit this URL manually:\n  ${url}`);
    openInBrowser(url);
    try {
      await signInComesBack(listener, () => accounts.waiting(service));
    } finally {
      listener.close();
    }
  } else {
    if (listening !== undefined) {
      logger.warn(listening.problem);
    }
    const io = consoleIO();
    io.print(`Open this link in a browser on any device and sign in to ${labelOf(service)}:\n\n  ${url}\n`);
    io.print("Then copy the address of the page it ends on (it may not load) and paste it here.");
    await accounts.complete(await io.readLine("Address: "));
  }
  if (!hub.connected().includes(service)) {
    throw new Error(`${labelOf(service)} was not connected; run crosstune login ${service} again.`);
  }
  logConnected(accounts);
}

/**
 * Wait for the browser to come back to the listener. A result that did not
 * work but left the sign-in waiting (a stray address) is not the end of it;
 * one that ended the sign-in is, and its reason is the error.
 */
async function signInComesBack(listener: SignInListener, waiting: () => boolean): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The sign-in took too long.")), SIGN_IN_MINUTES * 60_000);
  });
  try {
    for (;;) {
      const result = await Promise.race([listener.nextResult(), expired]);
      if (result.ok) {
        return;
      }
      if (!waiting()) {
        throw new Error(result.message);
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Start the web server over the connected services. */
async function startUi(
  { hub, accounts, listener, similarVia: chooseSimilar, player }: Connections,
  journal: Journal,
  jobs: RunDueDeps,
  options: { port?: number; fallbackPort?: boolean } = {},
  links?: LinksService,
): Promise<RunningServer> {
  return startServer({
    player,
    similarVia: chooseSimilar,
    ...(links !== undefined && { links }),
    accounts: { accounts, hub, listen: () => listener.listen(), forget: (service) => forgetService(service) },
    history: { journal },
    matches: fileMatches(),
    preferences: livePreferences,
    settings: fileSettings(),
    notify: {
      store: fileNotify(),
      newId: () => randomBytes(4).toString("hex"),
      test: (channels) => send(channels, TEST_MESSAGE, realSendDeps()),
    },
    preferencesApi: preferencesApi(),
    cache: {
      settings: fileCacheSettings(),
      size: () => cacheFolderSize(cacheDir()),
      clear: (kind) => clearCache(cacheDir(), kind),
    },
    sources: {
      registry: processSources(),
      stores: { lastfm: fileLastfm(), listenbrainz: fileListenbrainz(), musicbrainz: fileMusicbrainz() },
    },
    backup: backupApi(jobs.connect),
    snapshots: snapshotsApi(jobs.connect, hub),
    // One run at a time; the port is the server's own while a sign-in holds it.
    doctor: shared(() => doctorReport(false, listener.listening())),
    jobs: jobsApi(jobs, hub),
    acquireWriteLock: () => acquireLockWithin(jobsLockPath(), WRITE_LOCK_WAIT_MS),
    ...(options.port !== undefined && { port: options.port }),
    ...(options.fallbackPort === true && { fallbackPort: true }),
  });
}

/** What is connected, one line each; or how to connect something. */
function logConnected(accounts: Accounts): void {
  for (const account of accounts.view()) {
    if (account.status === "connected") {
      logger.info(`  ${account.label}: signed in as ${account.displayName}${account.plan === undefined ? "" : ` (${account.plan})`}`);
    } else if (account.problem !== undefined) {
      logger.warn(`${account.label}: ${account.problem}`);
    }
  }
}

/**
 * Forget what is kept about a service, once its sign-in is dropped: its
 * matches, the links and jobs that use it, and its entries in History.
 */
function forgetService(service: ServiceName): void {
  const dir = configDir();
  // First: while a capture runs this refuses, and nothing is left half-forgotten.
  forgetSnapshots(dir, service);
  fileMatches(dir).forgetService(service);
  const links = fileLinkStore(dir);
  const linkStates = fileLinkStateStore(dir);
  const { links: all } = links.load();
  const gone = all.filter((link) => link.copies[service] !== undefined);
  links.save(all.filter((link) => !gone.includes(link)));
  gone.forEach((link) => linkStates.remove(link.id));
  const jobs = fileJobStore(dir);
  const states = fileJobStateStore(dir);
  const { file } = jobs.load();
  const unused = file.jobs.filter((job) => jobServices(job).includes(service));
  jobs.save({ ...file, jobs: file.jobs.filter((job) => !unused.includes(job)) });
  unused.forEach((job) => states.remove(job.id));
  // Nothing of it needs a sign-in any more: its flags would be told for ever.
  const global = fileGlobalStore(dir);
  global.save(unflag(global.load(), [service]));
  const history = fileHistoryStore();
  const rewrite = (): number => {
    const { text, dropped } = forgetInHistoryText(history.read(), service);
    history.replace(text);
    return dropped;
  };
  const dropped = history.exclusive === undefined ? rewrite() : history.exclusive(rewrite);
  if (dropped === undefined) {
    throw new Error(`History is busy; its ${labelOf(service)} entries were not removed. Forget ${labelOf(service)} again in a moment.`);
  }
  logger.info(
    `Forgot ${labelOf(service)}: ${gone.length} linked and ${unused.length} managed playlist(s) that used it, and ${dropped} History entr${dropped === 1 ? "y" : "ies"}.`,
  );
}

/**
 * Serve the web UI locally and open it in the browser, with the accounts that
 * are saved; others are connected from its Accounts page. The server runs until
 * interrupted, recording every change the UI commits as web entries.
 */
async function runUi(args: ServeArgs): Promise<void> {
  const options = serveStart(args, savedUi());
  const journal = openJournal("web");
  const connections = openConnections(journal);
  const jobs = jobRunnerDeps(journal, connectThrough(connections));
  await connections.accounts.resume();
  pruneCache();
  const server = await startUi(connections, journal, jobs, options, openLinks(journal, connections));
  logger.info(`\nWeb UI running at ${server.url}`);
  if (server.fellBack) {
    logger.info(fellBackLine(options.port, server.url));
  }
  logConnected(connections.accounts);
  if (options.open) {
    logger.info("Open it in your browser (it should open automatically).");
  }
  logger.info("Press Ctrl-C to stop.");
  if (options.open) {
    openInBrowser(server.url);
  }
  await waitForInterrupt();
  logger.info("\nStopping...");
  connections.listener.close();
  await server.close();
}

/** Resolve when the process receives an interrupt (Ctrl-C). */
function waitForInterrupt(): Promise<void> {
  return new Promise((resolve) => {
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });
}

/** Read a line from the terminal (for the pasted sign-in). */
function consoleIO(): { print(text: string): void; readLine(prompt: string): Promise<string> } {
  return {
    print: (text) => logger.info(text),
    readLine: async (prompt) => {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      try {
        return await rl.question(prompt);
      } finally {
        rl.close();
      }
    },
  };
}

/** A successful sign-in lets stopped jobs run again. */
function clearSignInFlag(): void {
  const global = fileGlobalStore();
  const { needsSignIn: _cleared, ...rest } = global.load();
  if (_cleared !== undefined) {
    global.save(rest);
    logger.info("Jobs stopped by the expired session will run again.");
  }
}

function openJobsService(): JobsService {
  const dir = configDir();
  return jobsService({
    jobs: fileJobStore(dir),
    state: fileJobStateStore(dir),
    runs: savedRunLog(dir),
    global: fileGlobalStore(dir),
    scheduleDefaults: savedScheduleDefaults,
  });
}

/** The lock held while a managed playlist is refreshed or the playlist manager writes. */
function jobsLockPath(dir: string = configDir()): string {
  return join(dir, "jobs.lock");
}

/** How long a playlist manager change waits for a refresh to finish. */
const WRITE_LOCK_WAIT_MS = 5000;

/** The job runner's files and lock, with each refresh one history entry. */
function jobRunnerDeps(journal: Journal, connect: RunDueDeps["connect"]): RunDueDeps {
  const dir = configDir();
  return {
    jobs: fileJobStore(dir),
    state: fileJobStateStore(dir),
    runs: savedRunLog(dir),
    global: fileGlobalStore(dir),
    acquireLock: () => tryAcquireLock(jobsLockPath(dir)),
    connect,
    journalRun: (label, fn) => journal.run({ tool: "managed", label }, fn),
    never: managedNever(dir),
    ceiling: () => ceilingQuality(livePreferences().advanced.upgradeCeiling),
  };
}

/** The never-list as managed playlists see it, read from settings.json when called. */
function managedNever(dir: string = configDir()): () => ManagedNever {
  return () => {
    const { settings } = fileSettings(dir).read();
    return { list: settings.never, byDefault: settings.neverInManaged };
  };
}

/**
 * Connect for unattended runs, from what is saved -- never a browser sign-in.
 * A service that was not connected, or stopped working, is tried again, so that
 * a sign-in made elsewhere is picked up.
 */
function connectThrough({ hub, accounts }: Connections): RunDueDeps["connect"] {
  return async (services) => {
    for (const service of services) {
      if (!hub.connected().includes(service)) {
        await accounts.resumeOne(service);
      }
      const view = accounts.view().find((account) => account.service === service);
      if (view?.problemKind === "bundle-extraction") {
        return { ok: false, reason: "bundle-broken", message: view.problem ?? "", service };
      }
      if (view?.status === "unreachable") {
        throw new ServiceError(service, view.problemKind ?? "network", view.problem ?? `${labelOf(service)} could not be reached`);
      }
      if (view?.status !== "connected") {
        const message = view?.problem ?? `${labelOf(service)} is not signed in; run crosstune login${service === "qobuz" ? "" : ` ${service}`}`;
        return { ok: false, reason: "needs-sign-in", message, service };
      }
    }
    return { ok: true, client: hub.scoped(services[0] ?? "qobuz") };
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Executor for `run-due`: run the jobs and links that are due, then exit. */
async function runDueCommand(journal: Journal, dryRun: boolean): Promise<void> {
  const connections = openConnections(journal);
  const deps = jobRunnerDeps(journal, connectThrough(connections));
  const summary = dryRun
    ? await runDue(deps, new Date(), { dryRun })
    : await runScheduledPass(deps, openLinks(journal, connections), connections.accounts, {});
  output.set("summary", summary);
  logger.info(`${new Date().toISOString()} ${formatRunSummary(summary)}`);
  for (const bad of summary.invalid) {
    logger.warn(`job ${bad.id ?? `#${bad.index + 1}`} in jobs.json is invalid and skipped: ${bad.error}`);
  }
  if (summary.status === "jobs-file-error") {
    process.exitCode = 1;
  }
}

/** `jobs` actions that need no Qobuz session; true when handled. */
function runJobsOffline(args: JobsArgs): boolean {
  const service = openJobsService();
  switch (args.action) {
    case "list": {
      const list = service.list();
      output.assign(list);
      logger.info(formatJobList(list));
      return true;
    }
    case "digest": {
      const journal = openJournal("cli");
      const links = openLinks(journal, undefined);
      const digest = digestOf(fileRunLog(configDir()).read(), {
        now: new Date(),
        ...(args.days !== undefined && { days: args.days }),
        linked: new Set(links.list().links.map(({ link }) => link.id)),
      });
      output.assign({ ...digest });
      logger.info(formatDigest(digest, standingAttention(configDir(), openConnections(journal).accounts, links, savedAttentionOptions())));
      return true;
    }
    case "show": {
      const view = service.get(args.id);
      if (view === undefined) {
        throw new Error(`No job ${args.id} (see crosstune jobs list)`);
      }
      output.assign({ ...view });
      logger.info(formatJobList({ jobs: [view], invalid: [], flags: {} }));
      logger.info(toJson(view.job).trimEnd());
      for (const run of view.recentRuns) {
        logger.info(`  ${run.at}  ${describeResult(run.result)}`);
      }
      return true;
    }
    case "pause":
      output.set("job", service.setEnabled(args.id, false));
      logger.info(`Paused ${args.id}; it will not run until resumed.`);
      return true;
    case "resume": {
      service.setEnabled(args.id, true);
      const state = service.resume(args.id);
      output.set("state", state);
      logger.info(`Resumed ${args.id}; it runs on the next run-due or serve tick.`);
      return true;
    }
    case "suggestions": {
      const view = service.get(args.id);
      if (view === undefined) {
        throw new Error(`No job ${args.id} (see crosstune jobs list)`);
      }
      output.set("suggestions", view.state.suggestions);
      logger.info(formatSuggestions(view));
      return true;
    }
    case "ignore": {
      const state = service.ignore(args.id, args.keys);
      output.set("state", state);
      logger.info(`Ignored; ${state.suggestions.length} suggestion(s) left.`);
      return true;
    }
    case "remove":
      if (args.deletePlaylist) {
        return false;
      }
      output.assign(service.remove(args.id));
      logger.info(`Removed ${args.id}; its playlist is left as it is.`);
      return true;
    default:
      return false;
  }
}

/** `jobs` actions that talk to Qobuz: create (with a preview), run, remove a playlist. */
async function runJobsOnline(client: MusicService, journal: Journal, args: JobsArgs): Promise<void> {
  const service = openJobsService();
  if (args.action === "remove") {
    const { job, playlistId } = service.remove(args.id);
    if (playlistId !== undefined) {
      await client.deletePlaylist(playlistId);
    }
    output.assign({ job, playlistId, playlistDeleted: playlistId !== undefined });
    logger.info(
      playlistId === undefined
        ? `Removed ${args.id}; it had not made a playlist yet.`
        : `Removed ${args.id} and deleted its playlist "${job.name}".`,
    );
    return;
  }
  if (args.action === "accept") {
    const outcome = await acceptNow(
      jobRunnerDeps(journal, async () => ({ ok: true, client })),
      args.id,
      args.keys,
      new Date(),
    );
    output.set("outcome", outcome);
    logger.info(formatAccept(outcome));
    return;
  }
  if (args.action === "run") {
    const summary = await runDue(
      jobRunnerDeps(journal, async () => ({ ok: true, client })),
      new Date(),
      { onlyJobId: args.id, dryRun: args.dryRun },
    );
    output.set("summary", summary);
    logger.info(formatRunSummary(summary));
    return;
  }
  if (args.action !== "create") {
    return;
  }

  const definition: Record<string, unknown> = { ...args.definition };
  if (args.artistQueries.length > 0) {
    const found: { id: ArtistId; name: string }[] = [];
    const problems: string[] = [];
    for (const query of args.artistQueries) {
      const match = await lookUpArtist(client, query);
      if ("problem" in match) {
        problems.push(match.problem);
      } else {
        found.push({ id: match.artist.id, name: match.artist.name });
        logger.info(`  ${query} -> ${match.artist.name}`);
      }
    }
    if (problems.length > 0) {
      throw new Error(`No Qobuz artist found for: ${problems.join(", ")}`);
    }
    const field = args.kind === "discovery" ? "seeds" : "artists";
    definition["source"] = { ...args.definition.source, [field]: { type: "list", artists: found } };
  }
  if (definition["name"] === undefined) {
    // A job on an existing playlist is named after it.
    const target = definition["target"] as { type: string; playlistId?: PlaylistId };
    definition["name"] =
      target.type === "favourites" || target.playlistId === undefined
        ? "Favourites"
        : (await client.getPlaylist(target.playlistId)).name;
  }
  const now = new Date();
  // Validate and preview the first refresh before saving anything.
  const draft: Job = validateJob({ ...definition, id: "00000000", createdAt: now.toISOString() });
  const { preview } = await runPass(client, draft, emptyJobState(), { now, dryRun: true, never: managedNever() });
  output.assign({ definition: draft, preview });
  logger.info(formatPreview(draft.name, preview));
  if (!args.apply) {
    logger.info(
      draft.target.type === "created"
        ? "\n(dry run -- pass --apply to save the job and make the playlist)"
        : "\n(dry run -- pass --apply to save the job and run it)",
    );
    return;
  }
  const job = service.create(definition, now);
  const summary = await runDue(
    jobRunnerDeps(journal, async () => ({ ok: true, client })),
    now,
    { onlyJobId: job.id },
  );
  output.assign({ job, summary });
  logger.info(`\nSaved job ${job.id}. ${formatRunSummary(summary)}`);
  logger.info("It refreshes on its schedule whenever run-due or serve runs (see crosstune schedule print).");
}

/** The web UI's job routes, run with the UI's (recording) client. */
function jobsApi(deps: RunDueDeps, hub: ServiceHub): NonNullable<ApiDeps["jobs"]> {
  return {
    service: openJobsService(),
    readRuns: () => fileRunLog(configDir()).read(),
    runNow: (id, dryRun) => runDue(deps, new Date(), { onlyJobId: id, dryRun }),
    preview: async (input) => {
      const now = new Date();
      const job = validateJob({ ...(input as object), id: "00000000", createdAt: now.toISOString() });
      return (await runPass(hub.scoped(homeService(job)), job, emptyJobState(), { now, dryRun: true, never: managedNever() }))
        .preview;
    },
    accept: (id, keys) => acceptNow(deps, id, keys, new Date()),
  };
}

/** The saved preferences, read again at most every few seconds (the defaults when the file cannot be read). */
const livePreferences = preferencesReader();

/** The preferences for a one-shot command: the defaults when the file cannot be read. */
function oneShotPreferences(): Preferences {
  try {
    return filePreferences().read();
  } catch {
    return PREFERENCE_DEFAULTS;
  }
}

/** The run log, trimmed to the days the preferences keep, read at each append. */
function savedRunLog(dir: string = configDir()): ReturnType<typeof fileRunLog> {
  return fileRunLog(dir, {}, () => livePreferences().kept.runLogDays);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The time and weekday a new job takes where it names none. */
function savedScheduleDefaults(): { at: string; weekday: number } {
  const { jobAt, jobWeekday } = livePreferences().schedule;
  return { at: jobAt, weekday: jobWeekday };
}

/** What `noticesOf`, `passFacts` and `standingAttention` take from the saved schedule choices. */
function savedAttentionOptions(): { signInWarnMs: number; failuresBeforeTelling: number } {
  const { signInWarnDays, failuresBeforeNotice } = livePreferences().schedule;
  return { signInWarnMs: signInWarnDays * DAY_MS, failuresBeforeTelling: failuresBeforeNotice };
}

/** The saved web UI start-up choices; the defaults when the settings cannot be read. */
function savedUi(): Preferences["ui"] {
  try {
    return filePreferences().read().ui;
  } catch {
    return PREFERENCE_DEFAULTS.ui;
  }
}

/**
 * `serve`: the web UI plus a ticker that runs due jobs every minute, until
 * interrupted. Meant to stay up on an always-on machine.
 */
async function runServe(args: ServeArgs): Promise<void> {
  const options = serveStart(args, savedUi());
  const journal = openJournal("web");
  const connections = openConnections(journal);
  const deps = jobRunnerDeps(journal, connectThrough(connections));
  const links = openLinks(journal, connections);
  await connections.accounts.resume();
  const server = await startUi(connections, journal, deps, options, links);
  logger.info(`\nWeb UI running at ${server.url}`);
  if (server.fellBack) {
    logger.info(fellBackLine(options.port, server.url));
  }
  logConnected(connections.accounts);
  logger.info("Running due jobs every minute. Press Ctrl-C to stop.");
  if (options.open) {
    openInBrowser(server.url);
  }
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) {
      return;
    }
    running = true;
    try {
      setReadsAtOnce(livePreferences().advanced.readsAtOnce);
      setLengthSlack(livePreferences().advanced.lengthSlackSeconds);
      await runScheduledPass(deps, links, connections.accounts, {
        exitCode: false,
        afterJobs: (summary) => {
          if (summary.status !== "nothing-due") {
            logger.info(`${new Date().toISOString()} ${formatRunSummary(summary)}`);
          }
        },
      });
    } catch (error) {
      logger.warn(`job run failed: ${errorMessage(error)}`);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), 60_000);
  await waitForInterrupt();
  clearInterval(timer);
  logger.info("\nStopping...");
  connections.listener.close();
  await server.close();
}

/**
 * The linked playlists' service. With connections, they are synced with what
 * is connected; without, only what needs no service works (pausing, undo).
 */
function openLinks(journal: Journal, connections: Connections | undefined): LinksService {
  const dir = configDir();
  return linksService({
    links: fileLinkStore(dir),
    state: fileLinkStateStore(dir),
    runs: savedRunLog(dir),
    matches: fileMatches(dir),
    lengthSlackSeconds: () => livePreferences().advanced.lengthSlackSeconds,
    connect:
      connections === undefined
        ? async () => ({ ok: false, reason: "needs-sign-in", message: "not connected" })
        : linkConnect(connections),
    journalRun: (label, fn, link) => journal.run({ tool: "link", label, ...(link !== undefined && { link }) }, fn),
    lock: async (fn) => {
      const lock = await acquireLockWithin(jobsLockPath(dir), WRITE_LOCK_WAIT_MS);
      if (lock === undefined) {
        throw new Error("A managed playlist is being refreshed; try again in a moment.");
      }
      try {
        return await fn();
      } finally {
        lock.release();
      }
    },
  });
}

/** Connect to the services a link joins, from what is saved. */
function linkConnect(connections: Connections): LinkConnect {
  const connect = connectThrough(connections);
  return async (services) => {
    const connected = await connect(services);
    return connected.ok
      ? { ok: true, clients: new Map(services.map((service) => [service, connections.hub.service(service)])) }
      : connected;
  };
}

/** What a run of the due links did, for whoever wants to tell of it. */
interface LinksRun {
  /** How many links are enabled, as the run read them. */
  enabled: number;
  reports: JobRunReport[];
  blocked: NonNullable<LinksSummary["blocked"]>[];
}

/** Sync the links that are due; conflicts are reported and leave a non-zero exit. */
async function runLinksNow(links: LinksService, options: { all?: boolean; exitCode?: boolean } = {}): Promise<LinksRun> {
  const ran: LinksRun = { enabled: 0, reports: [], blocked: [] };
  const listed = links.list().links;
  ran.enabled = listed.filter((view) => view.link.enabled).length;
  for (const view of listed) {
    const due =
      view.link.enabled &&
      view.state.paused === undefined &&
      (options.all === true || view.state.nextRunAt === undefined || Date.parse(view.state.nextRunAt) <= Date.now());
    if (!due) {
      continue;
    }
    try {
      const summary = await links.run(view.link.id);
      ran.reports.push(...summary.reports);
      for (const report of summary.reports) {
        logger.info(`${new Date().toISOString()} ${report.name}: ${describeResult(report.result)}`);
      }
      if (summary.blocked !== undefined) {
        ran.blocked.push(summary.blocked);
        logger.warn(`${labelOf(summary.blocked.service)}: ${summary.blocked.message}`);
      }
    } catch (error) {
      logger.warn(`${view.link.name}: ${errorMessage(error)}`);
    }
  }
  const conflicts = links.list().links.filter((view) => view.state.conflicts.length > 0);
  for (const view of conflicts) {
    logger.warn(`${view.link.name}: its copies disagree; nothing is written until you settle it in the web UI.`);
  }
  // A run of `run-due` or `sync` that leaves a conflict says so in its exit code.
  if (conflicts.length > 0 && options.exitCode !== false) {
    process.exitCode = process.exitCode === undefined || process.exitCode === 0 ? EXIT_CONFLICT : process.exitCode;
  }
  return ran;
}

/**
 * A scheduled pass, for `run-due` and the `serve` ticker: the jobs that are
 * due, then the links that are due, then what there is to tell the channels.
 */
async function runScheduledPass(
  deps: RunDueDeps,
  links: LinksService,
  accounts: Accounts,
  options: { exitCode?: boolean; afterJobs?: (summary: RunSummary) => void },
): Promise<RunSummary> {
  // What the jobs file held, as `runDue` read it: for the heartbeat, which is left only when something is scheduled.
  let enabledJobs = 0;
  const summary = await runDue(
    {
      ...deps,
      jobs: {
        ...deps.jobs,
        load: () => {
          const loaded = deps.jobs.load();
          enabledJobs = loaded.file.jobs.filter((job) => job.enabled).length;
          return loaded;
        },
      },
    },
    new Date(),
  );
  options.afterJobs?.(summary);
  const linksRun = await runLinksNow(links, options.exitCode === false ? { exitCode: false } : {});
  await runUpkeep(
    {
      config: readScheduledBackupSettings,
      state: upkeepState(),
      run: (config) => backUpEverything(deps.connect, config),
      now: () => new Date(),
      log: (line) => logger.info(line),
      warn: (line) => logger.warn(line),
    },
    summary.status,
    upkeepMemo,
  );
  const captured = await runSnapshots(snapshotsDeps(deps.connect, readScheduledSnapshotSettings), summary.status, snapshotsMemo);
  const snapshotFacts = captured.at === undefined ? undefined : { at: captured.at, outside: captured.outside };
  await notifyAfterPass(() => passFacts(configDir(), summary, linksRun, links, accounts, snapshotFacts, savedAttentionOptions()), notifyDeps(links, accounts), summary.status);
  pruneCache();
  leaveHeartbeat(
    fileLastPass(configDir()),
    new Date(),
    { status: summary.status, scheduled: enabledJobs > 0 || linksRun.enabled > 0 || backupIsSet() || snapshotsAreSet() },
    (line) => logger.warn(line),
  );
  return summary;
}

/** Whether scheduled snapshots are on: like the backup, read from the settings file alone. */
function snapshotsAreSet(): boolean {
  try {
    return readScheduledSnapshotSettings().config !== undefined;
  } catch {
    return false;
  }
}

/** Whether a scheduled backup is set: the settings file is the one thing an idle pass may read (ADR-0020). */
function backupIsSet(): boolean {
  try {
    return readScheduledBackupSettings().config !== undefined;
  } catch {
    return false;
  }
}

/**
 * Kept for the life of the process: a backup whose state cannot be saved is
 * not retried every minute, and one backup runs at a time (the scheduled one
 * or the page's Back up now).
 */
const upkeepMemo: UpkeepMemo = {};

/** The backup settings, read at each use (a throw: an unreadable settings.json). */
function readBackupSettings(): { config?: BackupConfig; problems: string[] } {
  return readBackupConfig(fileSettings(configDir()).section("backup").read(), isAbsolute);
}

/** The backup settings for the scheduled pass: an unreadable settings.json is warned of once, not at every pass. */
const readScheduledBackupSettings = onceWarnedConfig(readBackupSettings);

/** Keep a backup's settings (the whole section); a new schedule moves the next run. */
function storeBackupSettings(config: BackupConfig): void {
  const before = readBackupSettings().config;
  fileSettings(configDir()).section("backup").update(() => ({ directory: config.directory, keep: config.keep, schedule: config.schedule }));
  if (before !== undefined && !sameSchedule(before.schedule, config.schedule)) {
    const state = upkeepState();
    const stored = state.load();
    if (stored.backup !== undefined) {
      state.save({ ...stored, backup: afterScheduleChange(stored.backup, config.schedule, new Date()) });
    }
  }
}

/** Turn the scheduled backup off: its settings and its state go; the files it wrote stay. */
function turnBackupOff(): void {
  fileSettings(configDir()).section("backup").update(() => undefined);
  const state = upkeepState();
  const { backup: _backup, ...rest } = state.load();
  state.save(rest);
}

/**
 * Back up now, whatever the schedule, and keep the state it leaves.
 *
 * @throws {BackupBusy} while a backup is running in this process.
 */
async function backUpNow(connect: RunDueDeps["connect"], config: BackupConfig): Promise<BackupOutcome> {
  const outcome = await backUpNowWith(
    { config: readBackupSettings, state: upkeepState(), run: (settings) => backUpEverything(connect, settings), now: () => new Date() },
    config,
    upkeepMemo,
  );
  if (outcome === undefined) {
    throw new BackupBusy();
  }
  return outcome;
}

/** The web page's view of the scheduled backup; one backup at a time per process. */
function backupApi(connect: RunDueDeps["connect"]): BackupDeps {
  return {
    read: readBackupSettings,
    set: (raw) => {
      const config = backupConfig(raw, isAbsolute);
      storeBackupSettings(config);
      return config;
    },
    off: turnBackupOff,
    state: () => upkeepState().load().backup,
    run: async () => {
      const { config } = readBackupSettings();
      if (config === undefined) {
        throw new BackupError("Set up a scheduled backup first.");
      }
      return await backUpNow(connect, config);
    },
  };
}

function upkeepState(): { load: () => UpkeepState; save: (state: UpkeepState) => void } {
  return { load: () => fileUpkeepState(configDir()).load(), save: (state) => fileUpkeepState(configDir()).save(state) };
}

/**
 * Back up every service that has a saved sign-in, each connected as an
 * unattended pass connects it. A service that cannot be connected is a failed
 * entry of the outcome, not an exception.
 */
async function backUpEverything(connect: RunDueDeps["connect"], config: BackupConfig): Promise<BackupOutcome> {
  const connected: ServiceToBackUp[] = [];
  const unconnected: { service: ServiceName; error: string }[] = [];
  for (const service of SERVICES.filter((candidate) => hasSavedSignIn(candidate))) {
    try {
      const result = await connect([service]);
      if (result.ok) {
        const client = result.client as unknown as ExportClient & Pick<MusicService, "account">;
        const account = client.account()?.id;
        connected.push({ service, client, ...(account !== undefined && { account }) });
      } else {
        unconnected.push({
          service,
          error: result.reason === "bundle-broken" ? "Qobuz changed its web player; crosstune needs updating" : "needs you to sign in again",
        });
      }
    } catch (error) {
      unconnected.push({ service, error: errorMessage(error) });
    }
  }
  const outcome = await runBackup(config, { services: async () => connected, files: fileBackupFiles(), now: () => new Date() });
  return withUnconnected(outcome, unconnected);
}

/** The real fetch and command runner: no shell, and a notifier that hangs is killed after 10 seconds. */
function realSendDeps(): SendDeps {
  return {
    fetch: (url, init) => globalThis.fetch(url, init),
    run: (command, args) =>
      new Promise<void>((resolve, reject) => {
        execFile(command, [...args], { timeout: 10_000, killSignal: "SIGKILL" }, (error) => (error === null ? resolve() : reject(error)));
      }),
    platform: process.platform,
  };
}

/** The notification settings, read at each pass; an unreadable file is warned of once a process. */
const readNotifyConfig = onceWarned(() => fileNotify(configDir()).read());

function notifyDeps(links: LinksService, accounts: Accounts): NotifyDeps {
  // Built lazily: nothing is opened or read until a pass has a channel to tell.
  return {
    config: readNotifyConfig,
    state: {
      load: () => fileNotifyState(configDir()).load(),
      update: (change) => fileNotifyState(configDir()).update(change),
    },
    send: (channels, message) => send(channels, message, realSendDeps()),
    now: () => new Date(),
    warn: (line) => logger.warn(line),
    platform: process.platform,
    // Read only when a weekly summary is due: no pass, no network.
    digest: () => ({
      records: fileRunLog(configDir()).read(),
      linked: new Set(links.list().links.map(({ link }) => link.id)),
      attention: standingAttention(configDir(), accounts, links, savedAttentionOptions()),
    }),
    schedule: () => livePreferences().schedule,
  };
}

/** The snapshots settings, read at each use (a throw: an unreadable settings.json). */
function readSnapshotSettings(): { config?: SnapshotsConfig; problems: string[] } {
  return readSnapshotsConfig(fileSettings(configDir()).section("snapshots").read());
}

/** The snapshots settings for the scheduled pass: an unreadable settings.json is warned of once, not at every pass. */
const readScheduledSnapshotSettings = onceWarnedRead(readSnapshotSettings, () => ({ problems: [] }));

/** Kept for the life of the process: a failed capture is not retried every minute, and one runs at a time. */
const snapshotsMemo: SnapshotsMemo = {};

const warnedUnconnected = new Set<string>();

/** The services with a saved sign-in, each connected as an unattended pass connects it and handed over as reads only. */
async function connectedForSnapshots(connect: RunDueDeps["connect"]): Promise<CaptureClient[]> {
  const clients: CaptureClient[] = [];
  const unconnected = (service: ServiceName, why: string): void => {
    if (!warnedUnconnected.has(service)) {
      warnedUnconnected.add(service);
      logger.warn(`Snapshots: ${labelOf(service)} was skipped (${why}).`);
    }
  };
  for (const service of SERVICES.filter((candidate) => hasSavedSignIn(candidate))) {
    try {
      const result = await connect([service]);
      if (result.ok) {
        clients.push(readOnly(service, result.client as unknown as Omit<CaptureClient, "service">));
        warnedUnconnected.delete(service);
      } else {
        unconnected(service, result.reason === "bundle-broken" ? "Qobuz changed its web player; crosstune needs updating" : "needs you to sign in again");
      }
    } catch (error) {
      unconnected(service, errorMessage(error));
    }
  }
  return clients;
}

function snapshotsDeps(connect: RunDueDeps["connect"], config: SnapshotsDeps["config"] = readSnapshotSettings): SnapshotsDeps {
  const dir = configDir();
  return {
    config,
    state: fileSnapshotsState(dir),
    store: fileSnapshotStore(dir),
    services: () => connectedForSnapshots(connect),
    // Strict: a History that cannot be read must not read as "crosstune wrote nothing".
    history: () => readHistoryEntriesStrict(),
    lock: fileSnapshotsLock(dir),
    now: () => new Date(),
    warn: (line) => logger.warn(line),
    keep: () => keepOf(livePreferences().kept),
  };
}

/** The web page's view of the snapshots: the files kept, the settings, a capture at once, and a service to restore on. */
function snapshotsApi(connect: RunDueDeps["connect"], hub: ServiceHub): SnapshotsApi {
  const dir = configDir();
  const section = () => fileSettings(dir).section("snapshots");
  return {
    store: fileSnapshotStore(dir),
    read: readSnapshotSettings,
    set: (config) => section().update(() => config),
    off: () => section().update(() => undefined),
    state: () => fileSnapshotsState(dir).load(),
    capture: () => captureNow(snapshotsDeps(connect), snapshotsMemo),
    // Connected services record each change into History.
    client: (service) => hub.scoped(service),
  };
}

/** What a capture found, as lines. */
function describeCapture(result: PassResult): string[] {
  const lines = result.outcomes.map((outcome) => {
    const label = labelOf(outcome.service);
    if (!outcome.ok) {
      return `${label}: could not be read (${outcome.error ?? "unknown error"})`;
    }
    const failed = outcome.failed.length === 0 ? "" : `, ${count(outcome.failed.length, "list")} could not be kept`;
    return `${label}: read ${count(outcome.read, "list")}, ${outcome.changed} changed, ${outcome.deleted} deleted${failed}`;
  });
  for (const list of result.outside) {
    lines.push(`${list.name} ${list.deleted === true ? "was deleted" : "changed"} outside crosstune.`);
  }
  return lines;
}

/** `snapshots`: show the scheduled capture, switch it on or off, capture now, or read what is kept. */
async function runSnapshotsCommand(args: SnapshotsArgs): Promise<void> {
  const dir = configDir();
  const section = fileSettings(dir).section("snapshots");
  const store = fileSnapshotStore(dir);
  const state = fileSnapshotsState(dir);
  const histories = () =>
    store.keys().flatMap((key) => {
      try {
        const history = store.load(key);
        return history === undefined ? [] : [history];
      } catch (error) {
        logger.warn(errorMessage(error));
        return [];
      }
    });
  if (args.action === "show") {
    const { config, problems } = readSnapshotsConfig(section.read());
    const kept = state.load();
    output.set("snapshots", config ?? null);
    output.set("state", kept);
    for (const problem of problems) {
      logger.warn(`The snapshots settings are not usable: ${problem}`);
    }
    const lists = store.keys().length;
    logger.info(config === undefined ? "Snapshots are off. Switch them on with: crosstune snapshots on" : `Snapshots are on: ${describeSchedule(config.schedule).replace(/^Daily/, "daily")}.`);
    logger.info(`${count(lists, "list")} kept.`);
    logger.info(kept.lastRunAt === undefined ? "No capture has run yet." : `Last captured ${kept.lastRunAt}`);
    for (const [service, run] of Object.entries(kept.services)) {
      logger.info(`  ${labelOf(service as ServiceName)}: ${run.ok ? `read ${count(run.read, "list")}, ${run.changed} changed, ${run.deleted} deleted` : `could not be read (${run.error ?? "unknown error"})`}`);
    }
    return;
  }
  if (args.action === "on") {
    const current = readSnapshotsConfig(section.read()).config;
    const at = args.at ?? current?.schedule.at ?? DEFAULT_SNAPSHOT_SCHEDULE.at;
    const config = snapshotsConfig({ schedule: { every: "day", at } });
    section.update(() => config);
    output.set("snapshots", config);
    logger.info(`Snapshots are on: ${describeSchedule(config.schedule).replace(/^Daily/, "daily")}. Every list of yours is read, and a version kept when it changed.`);
    return;
  }
  if (args.action === "off") {
    section.update(() => undefined);
    const lists = store.keys().length;
    logger.info(
      lists === 0
        ? "Snapshots are off."
        : `Snapshots are off. The ${count(lists, "list")} kept stay on this computer; "crosstune snapshots forget" removes them.`,
    );
    return;
  }
  if (args.action === "forget") {
    logger.info(runForget(dir, args.yes));
    return;
  }
  if (args.action === "list") {
    if (args.list === undefined) {
      const rows = rowsOf(histories());
      output.set("lists", rows);
      for (const row of rows) {
        logger.info(rowLine(row));
      }
      if (rows.length === 0) {
        logger.info("Nothing is kept yet. Switch snapshots on with: crosstune snapshots on");
      }
      return;
    }
    const history = store.load(resolveList(args.list, store.keys()));
    if (history === undefined) {
      throw new Error("No versions of that list are kept.");
    }
    output.set("versions", history.versions);
    logger.info(`${history.versions.at(-1)?.name ?? ""}: newest first, numbered back from the newest`);
    for (const line of versionLines(history)) {
      logger.info(line);
    }
    return;
  }
  if (args.action === "diff") {
    const history = store.load(resolveList(args.list, store.keys()));
    if (history === undefined || history.versions.length < 2) {
      throw new Error("Fewer than two versions of that list are kept: there is nothing to compare.");
    }
    const last = history.versions.length - 1;
    const to = args.to === undefined ? last : pickVersion(history, args.to);
    const from = args.from === undefined ? last - 1 : pickVersion(history, args.from);
    const [before, after] = [history.versions[from], history.versions[to]];
    if (before === undefined || after === undefined) {
      throw new Error("No such version.");
    }
    const diff = diffVersions(before, after, history.songs);
    output.set("diff", { from: before.at, to: after.at, ...diff });
    logger.info(`${after.name}: ${before.at} -> ${after.at}`);
    logger.info(formatDiff(diff));
    return;
  }
  if (args.action === "restore") {
    await restoreCommand(args, store);
    return;
  }
  // now
  if (readSnapshotsConfig(section.read()).config === undefined) {
    throw new Error("Snapshots are off. Switch them on with: crosstune snapshots on");
  }
  const journal = openJournal("cli");
  const connections = openConnections(journal);
  const result = await captureNow(snapshotsDeps(connectThrough(connections)), snapshotsMemo);
  if (result === undefined) {
    throw new Error("A capture is already running.");
  }
  output.set("outcomes", result.outcomes);
  output.set("outside", result.outside);
  if (!result.ran) {
    throw new Error("No music service is connected. Sign in with: crosstune login");
  }
  for (const line of describeCapture(result)) {
    logger.info(line);
  }
  if (!result.outcomes.some((outcome) => outcome.ok)) {
    process.exitCode = 1;
  }
}

/**
 * `snapshots restore`: plan putting a list back as one of its versions; with
 * `--apply`, write it as one History entry.
 */
async function restoreCommand(args: Extract<SnapshotsArgs, { action: "restore" }>, store: ReturnType<typeof fileSnapshotStore>): Promise<void> {
  const key = resolveList(args.list, store.keys());
  const history = store.load(key);
  if (history === undefined) {
    throw new Error("No versions of that list are kept.");
  }
  const last = history.versions.length - 1;
  const picked = history.versions[args.version === undefined ? Math.max(last - 1, 0) : pickVersion(history, args.version)];
  if (picked === undefined) {
    throw new Error("No such version.");
  }
  const journal = openJournal("cli");
  const connections = openConnections(journal);
  const connected = await connectThrough(connections)([key.service]);
  if (!connected.ok) {
    throw new Error(connected.message);
  }
  const client = connected.client as unknown as RestoreClient;
  const asNew = args.asNew === undefined ? undefined : { name: args.asNew.name ?? `${history.versions[last]?.name ?? picked.name} (restored)` };
  const plan = await resolveRestore(client, store, key, picked.at, asNew === undefined ? {} : { asNew });
  output.set("plan", plan);
  logger.info(formatRestorePlan(plan));
  if (plan.same) {
    return;
  }
  if (!args.apply) {
    logger.info("\n(dry run -- pass --apply to restore)");
    return;
  }
  // Under the lock that keeps a command's writes apart from a managed playlist's refresh and the web page's saves.
  const result = await underLock(() => acquireLockWithin(jobsLockPath(), WRITE_LOCK_WAIT_MS), () =>
    journal.run({ tool: "snapshots", label: restoreLabel(plan) }, async () => {
      const done = await commitRestore(client, plan);
      if (done.failed !== undefined) {
        // History shows that it did not finish.
        journal.failed(`${done.failed.step}: ${done.failed.reason}`);
      }
      return done;
    }),
  );
  output.set("result", result);
  logger.info(resultLine(plan, result));
  if (result.failed !== undefined) {
    process.exitCode = 1;
  }
}

/** `backup`: show the scheduled backup, set it up, turn it off, or run it now. */
async function runBackupCommand(args: BackupArgs): Promise<void> {
  const section = fileSettings().section("backup");
  const state = fileUpkeepState();
  if (args.action === "show") {
    const { config, problems } = readBackupConfig(section.read(), isAbsolute);
    const backup = state.load().backup;
    output.set("backup", config ?? null);
    output.set("state", backup ?? null);
    for (const problem of problems) {
      logger.warn(`The backup settings are not usable: ${problem}`);
    }
    if (config === undefined) {
      logger.info("No scheduled backup. Set one up with: crosstune backup set --dir <folder>");
      return;
    }
    logger.info(`Backups go to ${config.directory}`);
    logger.info(`Keeping the newest ${config.keep} of each service.`);
    logger.info(describeSchedule(config.schedule));
    if (backup?.lastRunAt === undefined) {
      logger.info("It has not run yet.");
    } else {
      logger.info(`Last ran ${backup.lastRunAt}${backup.failures > 0 ? ` (failed ${count(backup.failures, "time")} in a row)` : ""}`);
      for (const line of backup.last === undefined ? [] : describeOutcome(backup.last)) {
        logger.info(`  ${line}`);
      }
    }
    logger.info(`Runs next at ${backup?.nextRunAt ?? "the next scheduled pass"}`);
    return;
  }
  if (args.action === "set") {
    const current = readBackupConfig(section.read(), isAbsolute).config;
    const change = args.change.directory === undefined ? args.change : { ...args.change, directory: resolve(args.change.directory) };
    const config = changedBackup(current, change, isAbsolute);
    storeBackupSettings(config);
    output.set("backup", config);
    logger.info(`Backups go to ${config.directory}, ${describeSchedule(config.schedule).replace(/^Daily/, "daily")}, keeping ${config.keep}.`);
    return;
  }
  if (args.action === "off") {
    turnBackupOff();
    logger.info("Scheduled backup turned off. The files already written stay where they are.");
    return;
  }
  const { config } = readBackupConfig(section.read(), isAbsolute);
  if (config === undefined) {
    throw new Error("No scheduled backup. Set one up with: crosstune backup set --dir <folder>");
  }
  const journal = openJournal("cli");
  const connections = openConnections(journal);
  const outcome = await backUpNow(connectThrough(connections), config);
  output.set("outcome", outcome);
  for (const line of describeOutcome(outcome)) {
    logger.info(line);
  }
  if (outcome.status !== "ok") {
    process.exitCode = 1;
  }
}

/** How each event group is named on the command line and in its output. */
const EVENT_LABELS: Record<EventName, string> = { changes: "changes", failures: "failures", signIn: "sign-in", conflicts: "conflicts", digest: "a weekly summary (Mondays)", outside: "a playlist changed outside crosstune" };

/** A channel as it may be shown: its type, host and id, never its address. */
function channelLabel(channel: Channel): string {
  return channelName(publicNotify({ channels: [channel], events: DEFAULT_NOTIFY.events }).channels[0] as PublicChannel);
}

/** `notify`: show the channels, add or remove one, switch events, or send a test. */
async function runNotify(args: NotifyArgs): Promise<void> {
  const store = fileNotify();
  if (args.action === "show") {
    const { config, problems } = store.read();
    const view = publicNotify(config);
    output.set("notify", view);
    output.set("problems", problems);
    for (const problem of problems) {
      logger.warn(problem);
    }
    if (view.channels.length === 0) {
      logger.info("No channels yet. Add one with: crosstune notify add ...");
    }
    for (const channel of view.channels) {
      const extras = [
        ...(channel.hasToken === true ? ["token set"] : []),
        ...(channel.headerNames !== undefined ? [`headers: ${channel.headerNames.join(", ")}`] : []),
      ];
      logger.info(`Channel ${channelName(channel)}${extras.length > 0 ? `; ${extras.join("; ")}` : ""}`);
    }
    for (const event of EVENT_NAMES) {
      logger.info(`Notifications of ${EVENT_LABELS[event]}: ${onOff(view.events[event])}`);
    }
    return;
  }
  if (args.action === "add") {
    const config = store.update((current) => addChannel(current, args.channel, () => randomBytes(4).toString("hex")));
    const added = config.channels[config.channels.length - 1] as Channel;
    output.set("added", publicNotify({ channels: [added], events: config.events }).channels[0]);
    logger.info(`Added ${channelLabel(added)}.`);
    return;
  }
  if (args.action === "remove") {
    let removed: Channel | undefined;
    store.update((current) => {
      removed = current.channels.find((channel) => channel.id === args.id);
      return removeChannel(current, args.id);
    });
    output.set("removed", args.id);
    logger.info(`Removed ${channelLabel(removed as Channel)}.`);
    return;
  }
  if (args.action === "events") {
    store.update((current) => setEvents(current, args.change));
    for (const [event, on] of Object.entries(args.change) as [EventName, boolean][]) {
      output.set(event, on);
      logger.info(`Notifications of ${EVENT_LABELS[event]}: ${onOff(on)}.`);
    }
    return;
  }
  const { config } = store.read();
  const channels = args.id === undefined ? config.channels : config.channels.filter((channel) => channel.id === args.id);
  if (args.id !== undefined && channels.length === 0) {
    throw new Error(`No channel ${args.id}`);
  }
  if (channels.length === 0) {
    logger.info("No channels yet. Add one with: crosstune notify add ...");
    return;
  }
  const results = await send(channels, TEST_MESSAGE, realSendDeps());
  output.set("results", results);
  for (const result of results) {
    logger.info(
      result.skipped === true
        ? `${result.name}: skipped (no desktop notifications on this system)`
        : result.ok
          ? `${result.name}: sent`
          : `${result.name}: failed (${result.error ?? "failed"})`,
    );
  }
  if (results.some((result) => !result.ok)) {
    process.exitCode = 1;
  }
}

/** The exit code of a run that left linked playlists in conflict. */
const EXIT_CONFLICT = 3;

/** Executor for `copy`: what would be copied, and with --apply copy it. */
/** `compare`: report two playlists side by side and, with --apply, act on what differs. */
async function runCompare(hub: ServiceHub, journal: Journal, args: CompareArgs): Promise<void> {
  const playlistSides = [args.a, args.b].flatMap((side) => (side.type === "playlist" ? [side.playlistId] : []));
  const services = [...new Set(playlistSides.map((id) => serviceOf(id)))];
  const first = services[0];
  if (first === undefined) {
    throw new Error("compare: give at least one playlist");
  }
  const client = services.length > 1 ? hub.all(first) : hub.scoped(first);
  logger.info("Reading both sides...");
  const plan = await resolveCompare(client, args.a, args.b, { includeCredits: args.includeCredits });
  logger.info(formatCompare(plan));
  output.assign({ plan, applied: false });

  const writes: Array<{ side: Which; add: TrackId[]; skipped: number; remove: EntryId[] }> = [];
  const target = (which: Which) => {
    let write = writes.find((one) => one.side === which);
    if (write === undefined) {
      write = { side: which, add: [], skipped: 0, remove: [] };
      writes.push(write);
    }
    return write;
  };
  if (args.copyMissingTo !== undefined) {
    const to = args.copyMissingTo;
    const side = plan.sides[to === "a" ? 0 : 1];
    const copies = copiesFor(plan, to, plan.songs.map((_, i) => i));
    const here = side.type === "playlist" ? serviceOf(side.playlistId) : undefined;
    const write = target(to);
    write.add = copies.filter((track) => serviceOf(track.id) === here).map((track) => track.id);
    write.skipped = copies.length - write.add.length;
  }
  if (args.removeExtraArtists !== undefined) {
    const from = args.removeExtraArtists;
    const extra = plan.artists.filter((row) => (from === "a" ? row.b === 0 : row.a === 0)).map((row) => row.key);
    target(from).remove = [...removalOf(plan, from, songsOfArtists(plan, from, extra)).entries];
  }
  if (writes.length === 0) {
    return;
  }
  // Refuse before anything is written: the favourites, or a playlist not yours.
  for (const write of writes) {
    await ownSide(hub, plan, write.side);
  }
  for (const write of writes) {
    const label = plan.labels[write.side === "a" ? 0 : 1];
    if (write.skipped > 0) {
      logger.info(`\n${count(write.skipped, "song")} for ${label} ${write.skipped === 1 ? "is" : "are"} on another service: copy ${write.skipped === 1 ? "it" : "them"} from the web page or with crosstune copy.`);
    }
    logger.info(`\n${label}: ${write.add.length} to add, ${write.remove.length} to remove.`);
  }
  if (!args.apply) {
    logger.info("\n(dry run -- pass --apply to make these changes)");
    return;
  }
  const lock = await acquireLockWithin(jobsLockPath(), WRITE_LOCK_WAIT_MS);
  if (lock === undefined) {
    throw new Error("A managed playlist is being refreshed, or another change is being saved. Try again in a moment.");
  }
  try {
    const results = [];
    for (const write of writes) {
      const side = plan.sides[write.side === "a" ? 0 : 1];
      if (side.type !== "playlist") {
        continue;
      }
      const name = plan.labels[write.side === "a" ? 0 : 1];
      if (write.add.length > 0) {
        const added = await journal.run({ tool: "compare" }, () =>
          addConfirmed(client, { type: "existing", playlistId: side.playlistId, name }, write.add),
        );
        logger.info(`Added ${count(added.added.length, "song")} to ${name}.`);
        results.push({ side: write.side, added: added.added.length });
      }
      if (write.remove.length > 0) {
        const [report] = await journal.run({ tool: "compare", label: `Removed songs from ${name}` }, () =>
          commitRemovals(client, [{ playlistId: side.playlistId, entries: write.remove }]),
        );
        if (report?.error !== undefined) {
          logger.warn(`${name}: ${report.error}`);
          process.exitCode = 1;
        }
        logger.info(`Removed ${count(report?.removed ?? 0, "song")} from ${name}.`);
        results.push({ side: write.side, removed: report?.removed ?? 0 });
      }
    }
    output.assign({ applied: true, results });
    logger.info("(crosstune undo puts them back)");
  } finally {
    lock.release();
  }
}

/** Refuse a side that is the favourites, or a playlist the signed-in account does not own. */
async function ownSide(hub: ServiceHub, plan: ComparePlan, which: Which): Promise<void> {
  const side = plan.sides[which === "a" ? 0 : 1];
  const label = plan.labels[which === "a" ? 0 : 1];
  if (side.type !== "playlist") {
    throw new Error("compare: your favourites are compared, never changed here");
  }
  const service = hub.service(serviceOf(side.playlistId));
  const playlist = await service.getPlaylist(side.playlistId);
  const owner = service.account()?.id;
  if (playlist.ownerId !== undefined && owner !== undefined && playlist.ownerId !== owner) {
    throw new Error(`compare: "${label}" belongs to someone else, so it cannot be changed`);
  }
}

async function runCopy(hub: ServiceHub, args: CopyArgs): Promise<void> {
  const { source, to } = args;
  const tracks =
    source.type === "playlist" ? await hub.getPlaylistTracks(source.playlistId) : await hub.service(source.service).getFavoriteTracks();
  const name =
    args.name ?? (source.type === "playlist" ? (await hub.getPlaylist(source.playlistId)).name : "Favourites");
  const matches = fileMatches();
  const plan = await resolveTransfer(hub.service(to), tracks, matches, { lengthSlackSeconds: oneShotPreferences().advanced.lengthSlackSeconds });
  // Keys ending in Id: Qobuz's ids are written in its own form (src/cli/output.ts).
  output.assign({
    to,
    counts: plan.counts,
    matches: plan.matches.map(({ source: from, grade, track, reason }) => ({ sourceId: from.id, grade, trackId: track?.id ?? null, reason })),
  });
  const { exact, likely, missing } = plan.counts;
  logger.info(`On ${labelOf(to)}: ${exact} found exactly, ${likely} likely, ${missing} not found.`);
  for (const match of plan.matches.filter((one) => one.grade !== "exact")) {
    const song = `${match.source.title}${match.source.artist === undefined ? "" : ` - ${match.source.artist}`}`;
    const found = match.track === undefined ? "" : ` -> ${match.track.title}${match.track.album === undefined ? "" : ` [${match.track.album}]`}`;
    logger.info(`  ${match.grade === "likely" ? "?" : "-"} ${song}${found}${match.reason === undefined ? "" : ` (${match.reason})`}`);
  }
  if (!args.apply) {
    logger.info(`\n(dry run -- pass --apply to copy them${likely > 0 && !args.acceptLikely ? "; likely ones only with --accept-likely" : ""})`);
    return;
  }
  const picks = plan.matches.map((match) => ({
    source: match.source.id,
    track: match.grade === "exact" || (match.grade === "likely" && args.acceptLikely) ? (match.track?.id ?? null) : null,
    decided: false,
  }));
  const destination = source.type === "favourites" ? ({ type: "favourites" } as const) : ({ type: "new", name, isPublic: false } as const);
  const result = await commitTransfer(hub.service(to), destination, picks, matches);
  output.set("result", result);
  logger.info(`\nCopied ${result.added} to ${source.type === "favourites" ? "Favourites" : `"${name}"`} on ${labelOf(to)}${result.leftOut > 0 ? `; ${result.leftOut} left out` : ""}${result.missing.length > 0 ? `; ${labelOf(to)} did not take ${result.missing.length}` : ""}.`);
}

/**
 * The filter a tool runs with: its own flags plus the never-list. Undefined
 * when there is neither (an empty or ignored list changes nothing).
 *
 * @throws {SettingsFileError} if settings.json cannot be read.
 */
function toolFilter(spec: TrackFilterSpec | undefined, ignoreNever: boolean): TrackFilter | undefined {
  const never = ignoreNever ? EMPTY_NEVER : fileSettings().read().settings.never;
  const entries = neverCount(never);
  if (spec === undefined && entries === 0) {
    return undefined;
  }
  if (entries > 0) {
    logger.info(`Your never-list is applied (${entries} ${entries === 1 ? "entry" : "entries"}); --no-never-list ignores it.`);
  }
  return withStanding(compileTrackFilter(spec ?? {}), neverSpec(never));
}

/** `toolFilter` as the optional `filter` option of a feature. */
function withNeverFilter(spec: TrackFilterSpec | undefined, ignoreNever: boolean): { filter?: TrackFilter } {
  const filter = toolFilter(spec, ignoreNever);
  return filter === undefined ? {} : { filter };
}

const onOff = (on: boolean): string => (on ? "on" : "off");

/**
 * Write the settings, warning of each bad value the write dropped from the
 * file (a lenient read keeps the rest, and the write keeps only that).
 */
function updateSettings(store: SettingsStore, change: (settings: Settings) => Settings): Settings {
  const { settings, problems } = store.update(change);
  for (const problem of problems) {
    logger.warn(`Dropped from settings.json: ${problem}`);
  }
  return settings;
}

/** The saved defaults, one line each. */
function showDefaults(defaults: Defaults): void {
  logger.info("Defaults:");
  logger.info(`  Keep of duplicates: ${defaults.keep.length === 0 ? "(not saved)" : defaults.keep.map((k) => KEEP_LABELS[k]).join(", then ")}`);
  logger.info(`  New playlists: ${defaults.publicPlaylists ? "public" : "private"}`);
  logger.info(`  Fit to length: ${defaults.fitMinutes === null ? "(not saved)" : `${defaults.fitMinutes} minutes`}`);
  logger.info(`  Service: ${defaults.service === null ? "(not saved)" : SERVICE_LABELS[defaults.service]}`);
  logger.info(`  Similar artists from: ${defaults.similarFrom === "service" ? "the service the tool runs on" : SIMILAR_LABELS[defaults.similarFrom]}`);
  logger.info(`  Similar songs from: ${SOURCE_LABELS[defaults.suggestFrom]}`);
  const saved = (value: unknown, unit = ""): string => (value === null ? "(not saved)" : `${Array.isArray(value) ? value.join(", ") : String(value)}${unit}`);
  logger.info(`  Tracks per artist: ${saved(defaults.tracksPerArtist)}`);
  logger.info(`  Suggested songs: ${saved(defaults.suggestCount)}`);
  logger.info(`  Songs suggestions are based on: ${saved(defaults.suggestSeeds)}`);
  logger.info(`  New releases window: ${saved(defaults.newReleasesDays, " days")}`);
  logger.info(`  New releases kinds: ${saved(defaults.newReleasesInclude)}`);
  logger.info(`  Discovery artists per rotation: ${saved(defaults.discoveryArtists)}`);
  logger.info(`  Discovery tracks per artist: ${saved(defaults.discoveryTracksPerArtist)}`);
}

/** `settings lastfm ...`: the public view only; the key is never printed. */
async function runLastfmSettings(args: Extract<SettingsArgs, { action: `lastfm-${string}` }>): Promise<void> {
  const store = fileLastfm();
  const showPublic = (): void => {
    const view = publicLastfm(store.read());
    output.set("lastfm", view);
    logger.info(view.on ? `Last.fm: on, user ${view.username}, key ending ${view.keyEnds}` : "Last.fm: off");
  };
  const lastfm = (): LastfmClient | undefined => processSources().lastfm();
  switch (args.action) {
    case "lastfm-show":
      showPublic();
      return;
    case "lastfm-set": {
      const config = checkLastfm({ username: args.username, apiKey: args.apiKey });
      const { playcount } = await processSources().lastfmFor(config).check();
      store.write(config);
      output.set("playcount", playcount);
      showPublic();
      logger.info(`Checked: ${playcount} plays.`);
      return;
    }
    case "lastfm-check": {
      const client = lastfm();
      if (client === undefined) {
        throw new Error("Last.fm is not turned on. Use: crosstune settings lastfm <username> <api-key>");
      }
      const { username, playcount } = await client.check();
      output.set("lastfm", { ...publicLastfm(store.read()), playcount });
      logger.info(`Signed in as ${username}, ${playcount} plays.`);
      return;
    }
    case "lastfm-off":
      store.write(undefined);
      processSources().clearCache("lastfm");
      showPublic();
      return;
    case "lastfm-clear-cache":
      processSources().clearCache("lastfm");
      logger.info("Last.fm's cached answers are cleared.");
      return;
  }
}

/** `settings listenbrainz ...`: the public view only; the token is never printed. */
async function runListenbrainzSettings(args: Extract<SettingsArgs, { action: `listenbrainz-${string}` }>): Promise<void> {
  const store = fileListenbrainz();
  const showPublic = (): void => {
    const view = publicListenbrainz(store.read());
    output.set("listenbrainz", view);
    if (!view.on) {
      logger.info("ListenBrainz: off");
    } else if (view.tokenEnds === undefined) {
      logger.info("ListenBrainz: on, no token");
    } else {
      logger.info(`ListenBrainz: on, signed in as ${view.user ?? "(unknown)"} (token …${view.tokenEnds})`);
    }
  };
  switch (args.action) {
    case "listenbrainz-show":
      showPublic();
      return;
    case "listenbrainz-on": {
      if (args.token !== undefined) {
        const config = checkListenbrainz({ token: args.token });
        const { user } = await processSources().listenbrainzFor(config).check();
        store.write({ ...config, ...(user !== undefined && { user }) });
      } else if (store.read() === undefined) {
        store.write({});
      }
      showPublic();
      return;
    }
    case "listenbrainz-check": {
      const client = processSources().listenbrainz();
      if (client === undefined) {
        throw new Error("ListenBrainz is not turned on. Use: crosstune settings listenbrainz on");
      }
      const { user } = await client.check();
      logger.info(user !== undefined ? `Signed in as ${user}.` : "ListenBrainz answers (no token).");
      return;
    }
    case "listenbrainz-off":
      store.write(undefined);
      processSources().clearCache("listenbrainz");
      showPublic();
      return;
    case "listenbrainz-clear-cache":
      processSources().clearCache("listenbrainz");
      logger.info("ListenBrainz's cached answers are cleared.");
      return;
  }
}

/** `settings musicbrainz ...`. */
function runMusicbrainzSettings(args: Extract<SettingsArgs, { action: `musicbrainz-${string}` }>): void {
  const store = fileMusicbrainz();
  const showPublic = (): void => {
    const view = publicMusicbrainz(store.read());
    output.set("musicbrainz", view);
    logger.info(view.on ? "MusicBrainz: on" : "MusicBrainz: off");
  };
  switch (args.action) {
    case "musicbrainz-show":
      showPublic();
      return;
    case "musicbrainz-on":
      store.write({});
      showPublic();
      return;
    case "musicbrainz-off":
      store.write(undefined);
      processSources().clearCache("musicbrainz");
      showPublic();
      return;
    case "musicbrainz-clear-cache":
      processSources().clearCache("musicbrainz");
      logger.info("MusicBrainz's cached answers are cleared.");
      return;
  }
}

/** `settings`: show or change the never-list and the two switches around it. */
/** `settings cache ...`: the cache's times, its size limit and Clear (ADR-0023). */
function runCacheSettings(args: Extract<SettingsArgs, { action: `cache-${string}` }>): void {
  const store = fileCacheSettings();
  let settings = store.read();
  switch (args.action) {
    case "cache-set":
      settings = store.update(args.change);
      break;
    case "cache-reset": {
      const defaults = readCacheSettings(undefined);
      settings = store.update({ days: defaults.days, playlists: defaults.playlists, maxMegabytes: defaults.maxMegabytes });
      break;
    }
    case "cache-clear":
      clearCache(cacheDir(), args.kind);
      logger.info(args.kind === undefined ? "The cache is cleared." : `Cleared: ${args.kind === "playlists" ? "saved playlists" : CACHE_LABELS[args.kind]}.`);
      return;
    case "cache-show":
      break;
  }
  const width = Math.max(...CACHE_KINDS.map((kind) => CACHE_LABELS[kind].length));
  logger.info("Kept in the cache (days; 0 is off):");
  for (const kind of CACHE_KINDS) {
    const days = settings.days[kind];
    const mark = days === CACHE_DEFAULT_DAYS[kind] ? "" : `  (default ${CACHE_DEFAULT_DAYS[kind]})`;
    logger.info(`  ${CACHE_LABELS[kind].padEnd(width)}  ${String(days).padStart(3)}  ${kind}${mark}`);
  }
  logger.info(`  ${"Playlists, while unchanged".padEnd(width)}  ${settings.playlists ? " on" : "off"}  playlists`);
  logger.info(`Size: ${Math.round(cacheFolderSize(cacheDir()) / 1_000_000)} MB of ${settings.maxMegabytes} MB (size).`);
  output.set("cache", settings);
}

/** The preferences' routes: the file, what a shortening would remove, and the process taking a change at once. */
function preferencesApi(): PreferencesDeps {
  return {
    store: filePreferences(),
    counts: (current, next) => keptCounts(configDir(), current, next, new Date()),
    onChanged: applyLivePreferences,
  };
}

/** What the running process holds from the preferences (the rest is read again where it is used). */
function applyLivePreferences(preferences: Preferences): void {
  livePreferences.invalidate();
  setReadsAtOnce(preferences.advanced.readsAtOnce);
  setLengthSlack(preferences.advanced.lengthSlackSeconds);
}

/** `settings preferences`, `settings <group> <field> <value>` and `settings <group> reset`. */
function runPreferencesSettings(args: Extract<SettingsArgs, { action: `preferences-${string}` }>): void {
  const store = filePreferences();
  let preferences = store.read();
  if (args.action !== "preferences-show") {
    const current = preferences;
    const next =
      args.action === "preferences-set" ? applyPreferencesChange(current, args.change) : resetPreferences(current, args.group);
    const check = confirmShortening(current.kept, next.kept, args.yes === true, () =>
      keptCounts(configDir(), current.kept, next.kept, new Date()),
    );
    if (check.kind !== "ok") {
      logger.error(check.kind === "ask" ? `${check.message} Run it again with --yes to go ahead.` : check.message);
      process.exitCode = 1;
      return;
    }
    preferences = args.action === "preferences-set" ? store.update(args.change) : store.reset(args.group);
    applyLivePreferences(preferences);
  }
  for (const group of PREFERENCE_GROUPS) {
    logger.info(`${group}:`);
    const values: Record<string, unknown> = preferences[group];
    const defaults: Record<string, unknown> = PREFERENCE_DEFAULTS[group];
    const labels: Record<string, string> = PREFERENCE_LABELS[group];
    for (const field of Object.keys(values)) {
      const value = typeof values[field] === "boolean" ? onOff(values[field] === true) : String(values[field]);
      const mark = values[field] === defaults[field] ? "" : "  (changed)";
      logger.info(`  ${field.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: ${value}  ${labels[field] ?? ""}${mark}`);
    }
  }
  output.set("preferences", preferences);
}

async function runSettings(args: SettingsArgs): Promise<void> {
  if (args.action.startsWith("preferences-")) {
    runPreferencesSettings(args as Extract<SettingsArgs, { action: `preferences-${string}` }>);
    return;
  }
  if (args.action.startsWith("cache-")) {
    runCacheSettings(args as Extract<SettingsArgs, { action: `cache-${string}` }>);
    return;
  }
  if (args.action.startsWith("lastfm-")) {
    await runLastfmSettings(args as Extract<SettingsArgs, { action: `lastfm-${string}` }>);
    return;
  }
  if (args.action.startsWith("listenbrainz-")) {
    await runListenbrainzSettings(args as Extract<SettingsArgs, { action: `listenbrainz-${string}` }>);
    return;
  }
  if (args.action.startsWith("musicbrainz-")) {
    runMusicbrainzSettings(args as Extract<SettingsArgs, { action: `musicbrainz-${string}` }>);
    return;
  }
  const store = fileSettings();
  if (args.action === "show") {
    const { settings, problems } = store.read();
    output.set("settings", settings);
    output.set("problems", problems);
    for (const problem of problems) {
      logger.warn(problem);
    }
    const list = (terms: readonly string[]): string => (terms.length === 0 ? "(none)" : terms.join(", "));
    logger.info(`Never-list artists: ${list(settings.never.artists)}`);
    logger.info(`Never-list songs: ${list(settings.never.tracks)}`);
    logger.info(`Never-list albums: ${list(settings.never.albums)}`);
    logger.info(`Offer to add removed artists to the never-list: ${onOff(settings.offerNeverAfterRemove)}`);
    logger.info(`Managed playlists follow the never-list: ${onOff(settings.neverInManaged)}`);
    showDefaults(settings.defaults);
    return;
  }
  if (args.action === "default") {
    const { change } = args;
    const saved = updateSettings(store, (settings) => changeSettings(settings, { defaults: change }));
    output.set("defaults", saved.defaults);
    showDefaults(saved.defaults);
    return;
  }
  if (args.action === "never-add" || args.action === "never-remove") {
    const adding = args.action === "never-add";
    let changed: string[] = [];
    updateSettings(store, (settings) => {
      const result = adding
        ? addToNever(settings.never, args.kind, args.terms)
        : removeFromNever(settings.never, args.kind, args.terms);
      changed = "added" in result ? result.added : result.removed;
      return { ...settings, never: result.never };
    });
    output.set(adding ? "added" : "removed", changed);
    if (changed.length === 0) {
      logger.info(adding ? "Nothing to add: already on your never-list." : "Nothing to remove: not on your never-list.");
    } else {
      logger.info(`${adding ? "Added" : "Removed"} ${changed.length} ${adding ? "to" : "from"} your never-list: ${changed.join(", ")}.`);
    }
    return;
  }
  if (args.action === "never-clear") {
    let cleared = 0;
    updateSettings(store, (settings) => {
      cleared = neverCount(settings.never);
      return { ...settings, never: { artists: [], tracks: [], albums: [] } };
    });
    output.set("cleared", cleared);
    logger.info(cleared === 0 ? "Your never-list was already empty." : "Your never-list is now empty.");
    return;
  }
  if (!("on" in args)) {
    return;
  }
  const { on } = args;
  const key: keyof Settings = args.action === "offer-never" ? "offerNeverAfterRemove" : "neverInManaged";
  updateSettings(store, (settings) => ({ ...settings, [key]: on }));
  output.set(args.action === "offer-never" ? "offerNeverAfterRemove" : "neverInManaged", on);
  logger.info(
    args.action === "offer-never"
      ? on
        ? "After removing artists, crosstune will offer to add them to your never-list."
        : "crosstune will no longer offer to add removed artists to your never-list."
      : on
        ? "Managed playlists now follow your never-list, unless one says otherwise."
        : "Managed playlists no longer follow your never-list, unless one says otherwise.",
  );
}

/** `accounts`: who is signed in to what, from what is saved (nothing is asked of the services). */
function showAccounts(): void {
  const store = fileAccountStore();
  const list = SERVICES.map((service) => {
    const account = store.account(service);
    return {
      service,
      label: labelOf(service),
      ...(account !== undefined && { displayName: account.displayName }),
      signedIn: hasSavedSignIn(service),
    };
  });
  output.set("accounts", list);
  for (const { label, displayName, signedIn } of list) {
    // A sign-in saved before accounts were recorded is known by its first use.
    const who = displayName ?? (signedIn ? "signed in (the account is recorded on the next ui, serve or run-due)" : undefined);
    logger.info(`${label}: ${who === undefined ? "not connected" : signedIn ? who : `${who}, signed out`}`);
  }
}

async function runCheck(client: QobuzClient): Promise<void> {
  logger.info("Fetching favourite tracks...");
  const favorites = (await client.getUserFavorites("tracks")) as {
    tracks?: { total?: number };
  };
  logger.info(`  favourite tracks: ${favorites.tracks?.total ?? "unknown"}`);
  output.set("favouriteTracks", favorites.tracks?.total ?? null);
  logger.info("\nOK: extraction -> OAuth sign-in -> authenticated call.");
}

/**
 * Validate the playlist command's arguments (and read any piped artist names)
 * up front, returning an executor to run once the client is signed in.
 */
function planPlaylistFromArtists(
  argv: string[],
): (client: MusicService) => Promise<void> {
  const parsed = parsePlaylistArgs(argv, savedDefaults());
  const artists =
    parsed.artists.length > 0 ? parsed.artists : readLinesFromStdin();
  if (artists.length === 0) {
    throw new Error(
      "No artists given. Pass them as arguments or pipe them on stdin.",
    );
  }

  return async (client: MusicService): Promise<void> => {
    logger.info(
      `Building playlist "${parsed.playlistName}" from ${count(artists.length, "artist")}...`,
    );
    const result = await buildPlaylistFromArtists(client, {
      artists,
      playlistName: parsed.playlistName,
      isPublic: parsed.isPublic,
      ...(parsed.tracksPerArtist !== undefined && {
        tracksPerArtist: parsed.tracksPerArtist,
      }),
      ...withNeverFilter(parsed.filter, parsed.ignoreNever),
      ...parsed.plan,
    });
    output.assign({ applied: true, order: parsed.plan?.order ?? "by-artist", result });

    logger.info(
      `\nCreated "${result.playlist.name}"${publicNote(parsed.isPublic)} (id ${shortId(result.playlist.id)}) with ${count(result.trackCount, "track")} (${formatDuration(result.durationSeconds)}):`,
    );
    for (const resolved of result.resolvedArtists) {
      logger.info(
        `  ${resolved.artist.name}: ${count(resolved.trackCount, "track")}${excludedNote(resolved.excludedCount)}`,
      );
    }
    logFitNote(result.droppedToFit, parsed.plan?.fitMinutes);
    for (const partial of result.partialArtists) {
      logger.info(
        `  (only ${partial.trackCount} of ${partial.requested} available for ${partial.artist.name})`,
      );
    }
    if (result.emptyArtists.length > 0) {
      logger.warn(
        `no tracks available for: ${result.emptyArtists
          .map((a) => a.artist.name)
          .join(", ")}`,
      );
    }
    if (result.unresolvedArtists.length > 0) {
      logger.warn(`not found: ${result.unresolvedArtists.join(", ")}`);
    }
  };
}

/**
 * Validate the album command's arguments (and read any piped "Artist - Album"
 * lines) up front, returning an executor to run once the client is signed in.
 */
function planPlaylistFromAlbums(
  argv: string[],
): (client: MusicService) => Promise<void> {
  const parsed = parseAlbumArgs(argv);
  const { discography } = parsed;
  if (discography !== undefined) {
    return async (client: MusicService): Promise<void> => {
      const versions = discography.allVersions
        ? "every version"
        : `one version each, preferring ${parsed.preference}`;
      logger.info(
        `Building playlist "${parsed.playlistName}" from ${discography.artist}'s discography (${discography.include.join(", ")}; ${versions})...`,
      );
      const result = await buildPlaylistFromDiscography(client, {
        artist: discography.artist,
        include: discography.include,
        oneVersion: !discography.allVersions,
        playlistName: parsed.playlistName,
        preference: parsed.preference,
        isPublic: parsed.isPublic,
        ...withNeverFilter(parsed.filter, parsed.ignoreNever),
        ...parsed.plan,
      });
      reportAlbumPlaylist(result, parsed.isPublic, parsed.plan?.fitMinutes);
      if (result.truncated) {
        logger.warn(
          `${result.artist.name} has more releases than were fetched; the oldest may be missing.`,
        );
      }
    };
  }
  const lines = parsed.entries.length > 0 ? parsed.entries : readLinesFromStdin();
  if (lines.length === 0) {
    throw new Error(
      "No albums given. Pass them as arguments or pipe them on stdin.",
    );
  }

  // Split each "Artist - Album" line (or album link) up front so bad input
  // fails before sign-in.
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
    throw new Error(
      'No albums in the expected "Artist - Album" format, or album links, were given.',
    );
  }

  return async (client: MusicService): Promise<void> => {
    if (malformed.length > 0) {
      logger.warn(`ignored (not "Artist - Album" or an album link): ${malformed.join(", ")}`);
    }
    logger.info(
      `Building playlist "${parsed.playlistName}" from ${entries.length} albums (preferring ${parsed.preference})...`,
    );
    const result = await buildPlaylistFromAlbums(client, {
      entries,
      playlistName: parsed.playlistName,
      preference: parsed.preference,
      isPublic: parsed.isPublic,
      ...withNeverFilter(parsed.filter, parsed.ignoreNever),
      ...parsed.plan,
    });
    reportAlbumPlaylist(result, parsed.isPublic, parsed.plan?.fitMinutes);
  };
}

/** Log the outcome of an album playlist build (from album lines or a discography). */
function reportAlbumPlaylist(result: BuildAlbumPlaylistResult, isPublic: boolean, fitMinutes?: number): void {
  output.assign({ applied: true, result });
  logger.info(
    `\nCreated "${result.playlist.name}"${publicNote(isPublic)} (id ${shortId(result.playlist.id)}) with ${count(result.trackCount, "track")} (${formatDuration(result.durationSeconds)}):`,
  );
  for (const resolved of result.resolvedAlbums) {
    const version =
      resolved.album.version === undefined ? "" : ` [${resolved.album.version}]`;
    logger.info(
      `  ${resolved.album.artist} - ${resolved.album.title}${version}: ${count(resolved.trackCount, "track")}${excludedNote(resolved.excludedCount)}`,
    );
  }
  logFitNote(result.droppedToFit, fitMinutes);
  if (result.unresolvedAlbums.length > 0) {
    logger.warn(`not found: ${result.unresolvedAlbums.join(", ")}`);
  }
  if (result.excludedAlbums.length > 0) {
    logger.warn(
      `every release excluded by --exclude-album: ${result.excludedAlbums.join(", ")}`,
    );
  }
  if (result.failedAlbums.length > 0) {
    logger.warn(`could not fetch tracks: ${result.failedAlbums.join(", ")}`);
  }
}

/**
 * Validate the similar-artists command's arguments (and read any piped artist
 * names) up front, returning an executor to run once the client is signed in.
 */
function planSimilarArtists(
  argv: string[],
): (client: MusicService) => Promise<void> {
  const parsed = parseSimilarArgs(argv);
  const { source } = parsed;
  // A flag wins over the saved default. This command runs on Qobuz alone: its own answer is
  // "service" and "qobuz"; TIDAL is not reachable here, so it is refused rather than guessed.
  const from: SimilarFrom =
    parsed.similarFrom ?? readableSimilarFrom(() => fileSettings().read().settings.defaults.similarFrom, (message) => logger.warn(message))();
  if (from === "tidal") {
    throw new Error(
      `The command line runs on Qobuz alone; choose TIDAL in the web page${parsed.similarFrom === undefined ? ", or pass --similar-from service for this run (the saved default is TIDAL)" : ""}.`,
    );
  }
  const artists =
    source.type === "artists"
      ? source.artists.length > 0
        ? source.artists
        : readLinesFromStdin()
      : [];
  if (source.type === "artists" && artists.length === 0) {
    throw new Error("No artists given. Pass them as arguments or pipe them on stdin.");
  }
  const walk = {
    similarPerArtist: parsed.similarPerArtist,
    depth: parsed.depth,
    tracksPerSimilar: parsed.tracksPerSimilar,
    maxArtists: parsed.maxArtists,
    replaceRepeats: parsed.replaceRepeats,
    ...withNeverFilter(parsed.filter, parsed.ignoreNever),
  };

  // Size the run before signing in, and refuse a very large one unless asked.
  const estimate = estimateSimilar({
    ...walk,
    seedCount: source.type === "artists" ? artists.length : source.maxSeeds,
    tracksPerSeed: source.type === "artists" ? source.tracksPerSeed : 0,
  });
  if (estimate.large && !parsed.yes) {
    throw new Error(
      `This run could add ${describeEstimate(estimate)}. Lower --similar, --depth, --tracks or --max-artists, or pass --yes to go ahead.`,
    );
  }

  return async (signedIn: MusicService): Promise<void> => {
    const client = similarClient(signedIn, from, parsed.similarFrom !== undefined, (name) => processSources().similarArtists(name));
    if (estimate.large) {
      logger.warn(`large run: ${describeEstimate(estimate)}`);
    }
    logger.info(
      `Finding ${parsed.similarPerArtist} similar artist${parsed.similarPerArtist === 1 ? "" : "s"} per artist, ${parsed.depth} level${parsed.depth === 1 ? "" : "s"} deep (${describeEstimate(estimate)})...`,
    );
    const picker = await createSongPicker(client, parsed.plan ?? {});
    const extras = {
      picker,
      ...(parsed.skipFavouriteArtists === true && {
        skipArtistIds: await favouriteArtistIds(client),
      }),
    };
    const plan =
      source.type === "artists"
        ? await planFromArtists(client, {
            ...walk,
            ...extras,
            artists,
            tracksPerSeed: source.tracksPerSeed,
          })
        : await planFromPlaylist(client, {
            ...walk,
            ...extras,
            playlistId: source.playlistId,
            maxSeeds: source.maxSeeds,
          });
    const shaped = shapeArtistGroups(
      similarTrackGroups(plan.seeds, plan.similar, plan.appearances),
      parsed.plan ?? {},
    );
    const trackIds = shaped.ordered.map((track) => track.id);
    output.assign({
      source,
      plan,
      trackIds,
      order: parsed.plan?.order ?? "by-artist",
      durationSeconds: shaped.seconds,
      droppedToFit: shaped.dropped.length,
      applied: false,
    });
    reportSimilarPlan(
      plan,
      source.type === "artists" && source.tracksPerSeed > 0,
      parsed.maxArtists,
    );
    logFitNote(shaped.dropped.length, parsed.plan?.fitMinutes);
    if (trackIds.length === 0) {
      logger.warn("No tracks found to add.");
      return;
    }

    if (source.type === "artists") {
      const playlist = await createPlaylistWithTracks(client, {
        name: source.playlistName,
        trackIds,
        isPublic: source.isPublic,
      });
      output.assign({ applied: true, result: { playlist, trackCount: trackIds.length } });
      logger.info(
        `\nCreated "${playlist.name}"${publicNote(source.isPublic)} (id ${shortId(playlist.id)}) with ${count(trackIds.length, "track")} (${formatDuration(shaped.seconds)}).`,
      );
      return;
    }
    if (!source.apply) {
      logger.info(
        `\n(dry run -- pass --apply to add up to ${count(trackIds.length, "track")}, ${formatDuration(shaped.seconds)}, to the playlist)`,
      );
      return;
    }
    const { added, skipped } = await addTracksToExistingPlaylist(client, {
      playlistId: source.playlistId,
      trackIds,
    });
    output.assign({ applied: true, result: { playlistId: source.playlistId, added, skipped } });
    logger.info(
      `\nAdded ${count(added.length, "track")} to the playlist${skipped.length > 0 ? ` (${skipped.length} already present, skipped)` : ""}.`,
    );
  };
}

/** Log a similar-artists plan: per seed, its tracks and the similar artists found. */
function reportSimilarPlan(
  plan: SimilarPlan,
  showSeedTracks: boolean,
  maxArtists: number,
): void {
  const byArtist = new Map(plan.similar.map((entry) => [entry.artist.id, entry]));
  const shown = new Set<ArtistId>();
  for (const seed of plan.seeds) {
    logger.info(
      showSeedTracks
        ? `  ${seed.artist.name}: ${count(seed.tracks.length, "track")}${excludedNote(seed.excluded.length)}`
        : `  ${seed.artist.name}`,
    );
    const listed = new Set<ArtistId>();
    for (const appearance of plan.appearances.filter((a) => a.seed.id === seed.artist.id)) {
      const entry = byArtist.get(appearance.artist.id);
      if (entry === undefined) {
        continue; // no tracks; reported below
      }
      const repeat = shown.has(appearance.artist.id) || listed.has(appearance.artist.id);
      listed.add(appearance.artist.id);
      logger.info(
        repeat
          ? `    = ${entry.artist.name} (similar to ${appearance.via.name}; already listed, added once)`
          : `    + ${entry.artist.name} (similar to ${entry.similarTo.map((a) => a.name).join(", ")}): ${count(entry.tracks.length, "track")}${excludedNote(entry.excluded.length)}`,
      );
    }
    for (const id of listed) {
      shown.add(id);
    }
  }
  if (plan.seeds.length === 0) {
    logger.warn("no artists to start from (the playlist has no tracks with an artist id)");
  }
  if (plan.truncated) {
    logger.warn(
      `stopped at ${maxArtists} similar artists; raise --max-artists, or lower --similar or --depth for a fuller walk`,
    );
  }
  if (plan.excludedArtists.length > 0) {
    logger.info(
      `  Left out (--exclude-artist): ${plan.excludedArtists.map((a) => a.name).join(", ")}`,
    );
  }
  if (plan.emptyArtists.length > 0) {
    logger.warn(
      `no tracks available for: ${plan.emptyArtists.map((a) => a.artist.name).join(", ")}`,
    );
  }
  if (plan.unresolvedArtists.length > 0) {
    logger.warn(`not found: ${plan.unresolvedArtists.join(", ")}`);
  }
}

/** Say how many tracks were dropped to fit the length asked for, if any. */
function logFitNote(dropped: number, fitMinutes: number | undefined): void {
  if (fitMinutes !== undefined && dropped > 0) {
    logger.info(
      `  (${dropped} track${dropped === 1 ? "" : "s"} left out to fit about ${fitMinutes} minutes)`,
    );
  }
}

/** " (N excluded)" for a summary line, or nothing when the filter left everything in. */
function excludedNote(count: number): string {
  return count > 0 ? ` (${count} excluded)` : "";
}

/**
 * Validate the deduplicate command's source up front, returning an executor to
 * run once the client is signed in.
 */
function planDeduplicate(
  argv: string[],
): (client: MusicService) => Promise<void> {
  const { source, keep, apply, includeVersions } = parseDedupeArgs(argv);
  if (source.type === "all-playlists") {
    return planDeduplicateAllPlaylists(keep, apply, includeVersions);
  }

  return async (client: MusicService): Promise<void> => {
    const where =
      source.type === "playlist"
        ? `playlist ${shortId(source.playlistId)}`
        : "your favourites";
    logger.info(`Fetching tracks from ${where}...`);
    const tracks =
      source.type === "playlist"
        ? await client.getPlaylistTracks(source.playlistId)
        : await client.getFavoriteTracks();
    logger.info(`  ${count(tracks.length, "track")} fetched`);

    let groups = deduplicateTracks(tracks, { includeVersions });
    if (strategyNeedsReleaseDates(keep) && groups.length > 0) {
      logger.info("  looking up release dates...");
      groups = await enrichReleaseDates(groups, (albumId) =>
        client.getAlbumReleaseDate(albumId),
      );
    }

    const resolved = resolveDuplicateGroups(groups, keep);
    logger.info(`  keeping the ${keep.join(", then ")} copy of each duplicate\n`);
    logger.info(formatResolutionReport(resolved));
    const versions = otherVersions(tracks, { includeVersions }, resolved);
    if (versions.length > 0) {
      logger.info(`\n${formatOtherVersions(versions)}`);
    }

    const removals = tracksToRemove(resolved);
    output.assign({ source, keep, groups: resolved, versions, toRemove: removals.length, applied: false });
    if (!apply) {
      if (removals.length > 0) {
        logger.info(
          `\n(dry run -- pass --apply to remove the ${removals.length} 'drop' track${removals.length === 1 ? "" : "s"})`,
        );
      }
      return;
    }
    await applyRemovals(client, source, removals);
  };
}

/**
 * Executor for `deduplicate --all-playlists`: report each playlist's own
 * duplicates (removed with --apply) and the songs saved in more than one
 * playlist (report only).
 */
function planDeduplicateAllPlaylists(
  keep: readonly KeepStrategy[],
  apply: boolean,
  includeVersions: boolean,
): (client: MusicService) => Promise<void> {
  return async (client: MusicService): Promise<void> => {
    logger.info("Fetching all your playlists...");
    const scan = await scanAllPlaylists(client, keep, { includeVersions });
    output.assign({
      source: { type: "all-playlists" },
      keep,
      playlistCount: scan.playlistCount,
      within: scan.within,
      across: scan.across,
    });
    logger.info(
      `  ${scan.playlistCount} playlists scanned; keeping the ${keep.join(", then ")} copy of each duplicate\n`,
    );
    const removals: PlaylistEntry[] = [];
    if (scan.within.every((entry) => entry.groups.length === 0)) {
      logger.info("No duplicates within any playlist.");
    }
    for (const { playlist, groups, versions } of scan.within) {
      logger.info(`"${playlist.name}" (id ${shortId(playlist.id)}):`);
      logger.info(`${formatResolutionReport(groups)}\n`);
      if (versions.length > 0) {
        logger.info(`${formatOtherVersions(versions)}\n`);
      }
      for (const track of tracksToRemove(groups)) {
        if (track.playlistTrackId !== undefined) {
          removals.push({ playlistId: playlist.id, playlistTrackId: track.playlistTrackId });
        }
      }
    }
    logger.info(`\n${formatAcrossPlaylistsReport(scan.across)}`);
    output.assign({ toRemove: removals.length, applied: false });
    if (scan.across.length > 0) {
      logger.info("(nothing is removed for these; choose where each stays in the web UI)");
    }

    if (!apply) {
      if (removals.length > 0) {
        logger.info(
          `\n(dry run -- pass --apply to remove the ${removals.length} 'drop' track${removals.length === 1 ? "" : "s"})`,
        );
      }
      return;
    }
    if (removals.length === 0) {
      output.assign({ applied: true, removed: 0 });
      logger.info("\nNothing to remove.");
      return;
    }
    logger.info(`\nRemoving ${removals.length} track(s)...`);
    await removePlaylistEntries(client, removals);
    output.assign({ applied: true, removed: removals.length });
    logger.info("  done.");
  };
}

/** `remove-artists`: report (or, with --apply, remove) artists' songs from playlists. */
async function runRemoveArtists(
  client: MusicService,
  account: Account,
  args: RemoveArtistsArgs,
): Promise<void> {
  const { artists } = args;
  const mine = await client.getUserPlaylists();
  const isMine = (ownerId: UserId | undefined): boolean => ownerId === undefined || ownerId === account.id;
  let playlists: Array<{ id: PlaylistId; name: string }>;
  if (args.playlists.type === "all") {
    playlists = mine.filter((p) => isMine(p.ownerId));
    for (const other of mine.filter((p) => !isMine(p.ownerId))) {
      logger.info(`Skipping "${other.name}": it belongs to someone else.`);
    }
  } else {
    playlists = args.playlists.ids.map((id) => {
      const known = mine.find((p) => p.id === id);
      if (known === undefined || !isMine(known.ownerId)) {
        throw new Error(`${known === undefined ? `Playlist ${shortId(id)}` : `"${known.name}"`} is not one of your playlists`);
      }
      return known;
    });
  }
  const refs = playlists.map(({ id, name }) => ({ id, name }));
  logger.info(`Looking in ${count(refs.length, "playlist")}...\n`);
  const plan = await resolveRemoveArtists(client, refs, artists);
  logger.info(formatRemoveArtists(plan, args.includeGuests));
  const removals = removalsOf(plan, args.includeGuests);
  const total = removals.reduce((n, removal) => n + removal.entries.length, 0);
  output.assign({ ...plan, includeGuests: args.includeGuests, toRemove: total, applied: false });
  // A playlist that could not be read may well hold some of their songs.
  if (plan.playlists.some((entry) => entry.error !== undefined)) {
    process.exitCode = 1;
  }
  if (total === 0) {
    logger.info("\nNothing to remove.");
    return;
  }
  // With --never, read now: an unreadable settings file stops the run before anything is removed.
  const never = args.never ? fileSettings().read().settings.never : undefined;
  if (!args.apply) {
    logger.info(`\n(dry run -- pass --apply to remove the ${total} 'drop' song${total === 1 ? "" : "s"})`);
    const adding = never === undefined ? [] : removedTerms(removedNotOnNever(never, removedArtists(plan, removals)));
    if (adding.length > 0) {
      logger.info(`(would also add to your never-list: ${adding.join(", ")})`);
    }
    return;
  }
  const lock = await acquireLockWithin(jobsLockPath(), WRITE_LOCK_WAIT_MS);
  if (lock === undefined) {
    throw new Error("A managed playlist is being refreshed, or another change is being saved. Try again in a moment.");
  }
  try {
    const reports = await commitRemovals(client, removals);
    const removed = reports.reduce((n, report) => n + report.removed, 0);
    output.assign({ applied: true, removed, reports });
    for (const { playlistId, error } of reports) {
      if (error !== undefined) {
        logger.warn(`Playlist ${shortId(playlistId)}: ${error}`);
      }
    }
    logger.info(`\nRemoved ${count(removed, "song")}. (crosstune undo puts them back)`);
    if (reports.some((report) => report.error !== undefined)) {
      process.exitCode = 1;
    }
    if (removed > 0) {
      // Only the artists of the playlists whose removal went through.
      afterRemoval(never, removedArtists(plan, removalsDone(removals, reports)));
    }
  } finally {
    lock.release();
  }
}

/**
 * After `remove-artists --apply` removed something: with `--never` (the list
 * read before the removal), put the artists on the never-list; otherwise say
 * how to, when settings.json can be read.
 */
function afterRemoval(never: NeverList | undefined, removed: RemovedArtists): void {
  if (never === undefined) {
    let list: NeverList;
    try {
      list = fileSettings().read().settings.never;
    } catch {
      return; // Only a hint: an unreadable file is not worth stopping for.
    }
    const terms = removedTerms(removedNotOnNever(list, removed));
    if (terms.length > 0) {
      logger.info(`To keep them out of new playlists too: crosstune settings never add ${terms.map(shellWord).join(" ")}`);
    }
    return;
  }
  if (removedTerms(removedNotOnNever(never, removed)).length === 0) {
    return;
  }
  let added: string[] = [];
  updateSettings(fileSettings(), (settings) => {
    const result = addToNever(settings.never, "artists", removedTerms(removedNotOnNever(settings.never, removed)));
    added = result.added;
    return { ...settings, never: result.never };
  });
  output.assign({ neverAdded: added });
  logger.info(`Added ${added.length} to your never-list: ${added.join(", ")}.`);
}

/** Execute the removals for an --apply run, using the id each source needs. */
async function applyRemovals(
  client: MusicService,
  source: Exclude<DedupeSource, { type: "all-playlists" }>,
  removals: readonly DedupTrack[],
): Promise<void> {
  if (removals.length === 0) {
    output.assign({ applied: true, removed: 0 });
    logger.info("\nNothing to remove.");
    return;
  }
  logger.info(`\nRemoving ${removals.length} track(s)...`);
  if (source.type === "playlist") {
    const ids = removals
      .map((track) => track.playlistTrackId)
      .filter((id) => id !== undefined);
    const skipped = removals.length - ids.length;
    if (skipped > 0) {
      logger.warn(`skipped ${skipped} track(s) with no playlist-track id`);
    }
    await client.removeTracksFromPlaylist(source.playlistId, ids);
    output.assign({ applied: true, removed: ids.length });
  } else {
    await client.removeFavoriteTracks(removals.map((track) => track.id));
    output.assign({ applied: true, removed: removals.length });
  }
  logger.info("  done.");
}

/**
 * Validate the upgrade command's arguments up front, returning an executor that
 * resolves the plan, reports it, and (with --apply) writes it.
 */
function planUpgrade(argv: string[]): (client: MusicService) => Promise<void> {
  const args = parseUpgradeArgs(argv);

  return async (client: MusicService): Promise<void> => {
    const where =
      args.source.type === "playlist"
        ? `playlist ${shortId(args.source.playlistId)}`
        : args.source.type === "all-playlists"
          ? "all your playlists"
          : "your favourites";
    logger.info(`Checking ${where} for upgrades and unplayable tracks...`);
    const plan = await resolveUpgrades(client, args.source, {
      allowSignatureMatch: args.allowSignatureMatch,
      removeUnplayable: args.removeUnplayable,
      ceiling: ceilingQuality(oneShotPreferences().advanced.upgradeCeiling),
    });
    logger.info(`\n${formatUpgradeReport(plan)}`);

    const changes = planChanges(plan.items);
    output.assign({ source: args.source, plan, changes, applied: false });
    if (!args.apply) {
      if (changes.length > 0) {
        logger.info(
          `\n(dry run -- pass --apply to make the ${changes.length} change${changes.length === 1 ? "" : "s"})`,
        );
      }
      return;
    }
    if (changes.length === 0) {
      logger.info("\nNothing to change.");
      return;
    }
    logger.info(`\nApplying ${changes.length} change(s)...`);
    const result = await commitUpgrades(client, changes);
    output.assign({ applied: true, result });
    logger.info(`  replaced ${result.replaced}, removed ${result.removed}.`);
    if (result.movedToEnd > 0) {
      logger.warn(
        `${result.movedToEnd} replacement(s) could not be moved into place and are at the end of their playlist`,
      );
    }
    for (const failure of result.failed) {
      logger.warn(`track ${shortId(failure.change.trackId)}: ${failure.reason}`);
    }
  };
}

/**
 * Validate the export command's arguments up front, returning an executor that
 * reads the chosen source and writes it to a file (`--out`) or stdout.
 *
 * When streaming to stdout the content is the only thing written there, so it
 * pipes cleanly; progress notes are shown only when writing to a file.
 */
function planExport(argv: string[]): (client: MusicService) => Promise<void> {
  const args = parseExportArgs(argv);
  const { source } = args;
  if (output.json && args.out === undefined && args.outDir === undefined) {
    throw new Error(
      "--json prints a summary of what was exported: give --out <file> (without it the export itself goes to stdout)",
    );
  }
  output.set("source", source);
  if (source.type === "all-playlists") {
    return planExportAllPlaylists(args.format ?? "json", args.outDir!);
  }
  const toFile = args.out !== undefined;
  const note = (message: string): void => {
    if (toFile) logger.info(message);
  };

  return async (client: MusicService): Promise<void> => {
    let content: string;
    if (source.type === "account") {
      note("Backing up your account...");
      const owner = client.account()?.id;
      const backup = await buildBackup(client, owner === undefined ? {} : { owner });
      content = serializeBackup(backup);
      output.assign({
        format: "json",
        favourites: {
          tracks: backup.favourites.tracks.length,
          albums: backup.favourites.albums.length,
          artists: backup.favourites.artists.length,
        },
        playlists: backup.playlists.length,
        followed: backup.followed?.length ?? 0,
      });
      note(
        `  ${backup.favourites.tracks.length} favourite tracks, ` +
          `${backup.favourites.albums.length} albums, ` +
          `${count(backup.favourites.artists.length, "artist")}, ` +
          `${backup.playlists.length} playlists`,
      );
      if (backup.followed !== undefined && backup.followed.length > 0) {
        note(`  ${count(backup.followed.length, "followed playlist")} listed by name only`);
      }
    } else {
      const format = resolveExportFormat(args);
      const collection = await collectCollection(client, source);
      if (format === "m3u" && collection.kind !== "tracks") {
        throw new Error("M3U can only hold tracks; choose another format");
      }
      content = serializeCollection(collection, format);
      output.assign({ format, kind: collection.kind, count: collection.items.length });
      note(`  ${collection.items.length} ${collection.kind}`);
    }

    if (args.out !== undefined) {
      writeFileSync(args.out, content);
      output.set("out", args.out);
      logger.info(`Wrote ${args.out}`);
    } else {
      process.stdout.write(content);
    }
  };
}

/** Executor for `export --all-playlists`: one file per playlist in `outDir`. */
function planExportAllPlaylists(
  format: Format,
  outDir: string,
): (client: MusicService) => Promise<void> {
  return async (client: MusicService): Promise<void> => {
    logger.info(`Exporting every playlist as ${format}...`);
    const files = await exportAllPlaylists(client, format);
    mkdirSync(outDir, { recursive: true });
    for (const file of files) {
      writeFileSync(join(outDir, file.filename), file.content);
      logger.info(`  ${file.filename} (${count(file.trackCount, "track")})`);
    }
    output.assign({
      format,
      outDir,
      files: files.map(({ filename, playlist, trackCount }) => ({ filename, playlist, trackCount })),
    });
    logger.info(`Wrote ${files.length} playlist file${files.length === 1 ? "" : "s"} to ${outDir}`);
  };
}

/** Format for an export: an explicit `--format`, else inferred from `--out`, else JSON. */
function resolveExportFormat(args: ExportArgs): Format {
  if (args.format !== undefined) {
    return args.format;
  }
  if (args.out !== undefined) {
    const inferred = formatFromFilename(args.out);
    if (inferred !== undefined) {
      return inferred;
    }
  }
  return "json";
}

/**
 * Validate the import command's arguments and read the file up front, returning
 * an executor. Resolving to Qobuz ids and (with `--apply`) writing happen once
 * the client is signed in; without `--apply` it resolves and reports only.
 */
function planImport(argv: string[]): (client: MusicService) => Promise<void> {
  const args = parseImportArgs(argv);
  const content = decodeImportBytes(readFileSync(args.file));
  output.assign({ file: args.file, target: args.target });

  if (args.target.type === "account") {
    return planRestore(content, args.apply);
  }
  if (looksLikeBackup(content)) {
    throw new Error(
      "This looks like a full-account backup; restore it with `import --account`.",
    );
  }

  const format = effectiveImportFormat(content, resolveImportFormat(args, content));
  const kind = kindForTarget(args.target);
  const target = toImportTarget(args.target, args.isPublic);
  const foreign = (FOREIGN_FORMATS as readonly string[]).includes(format);
  if (args.list !== undefined && !foreign) {
    throw new Error(LIST_REFUSED);
  }
  // Parse before signing in, so a malformed file fails fast.
  let parsed: ParsedCollection;
  let readLines: string[];
  if (foreign) {
    const read = readForCommandLine(content, format as ForeignFormat, kind, args.list);
    parsed = { kind: "tracks", items: read.songs };
    readLines = read.lines;
  } else {
    parsed = parseCollection(content, format, kind);
    readLines = describeRead(format, undefined, undefined);
  }

  return async (client: MusicService): Promise<void> => {
    for (const line of readLines) logger.info(line);
    if (format === "spotify") {
      logger.info("Reading a Spotify (Exportify) export: matching by ISRC first.");
    }
    logger.info(`Resolving ${parsed.items.length} ${kind} from ${args.file}...`);
    const plan = await resolveImport(client, parsed);
    const counts = countMatchMethods(plan);
    output.assign({ format, plan, counts, applied: false });
    const how = describeMatchCounts(counts);
    logger.info(
      `  matched ${plan.matched.length} of ${parsed.items.length}${how.length > 0 ? ` (${how})` : ""}`,
    );
    if (plan.unmatched.length > 0) {
      logger.warn(`not found: ${plan.unmatched.join(", ")}`);
    }
    // Title-only lines: nothing is taken for them unless asked to take the first song.
    const toCheck = plan.toCheck ?? [];
    if (toCheck.length > 0) {
      logger.info(`  ${toCheck.length} to check (only a title given):`);
      for (const line of toCheck) {
        logger.info(`  ? ${line.label} -> ${describeOption(line.options[0]!)}${line.options.length > 1 ? ` (+${line.options.length - 1} more)` : ""}`);
      }
    }
    const later = toCheck.length > 0 && !args.acceptLikely ? `; the ${toCheck.length} to check only with --accept-likely` : "";

    if (!args.apply) {
      if (plan.matched.length > 0 || toCheck.length > 0) {
        logger.info(
          `\n(dry run -- pass --apply to import the ${plan.matched.length} matched ${kind}${args.acceptLikely && toCheck.length > 0 ? ` and the first song for each of the ${toCheck.length} to check` : later})`,
        );
      }
      return;
    }
    const picks = args.acceptLikely ? toCheck.map((line) => line.options[0]!.id) : [];
    if (plan.matched.length === 0 && picks.length === 0) {
      logger.info(`\nNothing to import${later.length > 0 ? ` (the ${toCheck.length} to check only with --accept-likely)` : ""}.`);
      return;
    }
    const result = await commitImport(client, plan, target, picks);
    output.assign({ applied: true, result });
    const skipped = result.skipped > 0 ? ` (${result.skipped} to check left out; pass --accept-likely to take them)` : "";
    if (result.playlist !== undefined) {
      logger.info(
        `\nCreated "${result.playlist.name}" (id ${shortId(result.playlist.id)}) with ${count(result.written, "track")}${skipped}.`,
      );
    } else {
      logger.info(`\nImported ${result.written} ${kind}${skipped}.`);
    }
  };
}

/** A song offered for a line to check: "Yesterday – The Beatles [Help!, 1965]". */
function describeOption(option: ImportOption): string {
  const title = option.version === undefined ? option.title : `${option.title} (${option.version})`;
  const where = [option.album, option.releaseDate?.slice(0, 4)].filter((part) => part !== undefined && part.length > 0);
  return `${title}${option.artist === undefined ? "" : ` – ${option.artist}`}${where.length > 0 ? ` [${where.join(", ")}]` : ""}`;
}

/** Executor for restoring a full-account backup (dry-run unless `apply`). */
function planRestore(
  content: string,
  apply: boolean,
): (client: MusicService) => Promise<void> {
  const backup = parseBackup(content);
  return async (client: MusicService): Promise<void> => {
    const counts =
      `${backup.favourites.tracks.length} favourite tracks, ` +
      `${backup.favourites.albums.length} albums, ` +
      `${count(backup.favourites.artists.length, "artist")}, ` +
      `${backup.playlists.length} playlists`;
    output.assign({
      backup: {
        exportedAt: backup.exportedAt,
        favouriteTracks: backup.favourites.tracks.length,
        favouriteAlbums: backup.favourites.albums.length,
        favouriteArtists: backup.favourites.artists.length,
        playlists: backup.playlists.length,
      },
      applied: false,
    });
    if (!apply) {
      logger.info(`Backup contains ${counts}.`);
      logger.info("\n(dry run -- pass --apply to restore it)");
      return;
    }
    logger.info(`Restoring ${counts}...`);
    const result = await restoreBackup(client, backup);
    output.assign({ applied: true, result });
    logger.info(
      `\nRestored ${result.favouriteTracks} favourite tracks, ` +
        `${result.favouriteAlbums} albums, ${count(result.favouriteArtists, "artist")}, ` +
        `and recreated ${result.playlists.length} playlists.`,
    );
    for (const playlist of result.playlists) {
      if (playlist.missing.length > 0) {
        logger.info(`  ${playlist.name}: ${count(playlist.missing.length, "song")} did not arrive.`);
      }
    }
    if (result.followed > 0) {
      logger.info(`  ${count(result.followed, "followed playlist")} not restored: a backup lists them by name only.`);
    }
  };
}

/** Format for an import: an explicit `--format`, else what the file's content is, else its extension. */
function resolveImportFormat(args: ImportArgs, content: string): ImportFormat {
  const chosen = chooseImportFormat(args.format, content, args.file);
  if (chosen === undefined) {
    throw new Error(importFormatUnknown());
  }
  return chosen;
}

/** Which collection kind a target imports (favourite albums/artists aside, tracks). */
function kindForTarget(target: ImportTargetArg): CollectionKind {
  if (target.type === "favourite-albums") return "albums";
  if (target.type === "favourite-artists") return "artists";
  return "tracks";
}

/** Map a CLI import target to the feature module's write target. */
function toImportTarget(target: ImportTargetArg, isPublic: boolean): ImportTarget {
  switch (target.type) {
    case "favourites":
    case "favourite-albums":
    case "favourite-artists":
      // Favourites route by the plan's kind inside commitImport.
      return { type: "favourites" };
    case "playlist-existing":
      return { type: "playlist-existing", playlistId: target.playlistId };
    case "playlist-new":
      return { type: "playlist-new", name: target.name, isPublic };
    case "account":
      // Restores never reach here (planImport handles account separately).
      throw new Error("account restore is handled separately");
  }
}

/**
 * Validate the combine command's arguments up front, returning an executor that
 * reports the combined result and (with `--apply`) saves it as a new playlist.
 */
function planCombine(argv: string[]): (client: MusicService) => Promise<void> {
  const args = parseCombineArgs(argv);
  return async (client: MusicService): Promise<void> => {
    logger.info(`Fetching ${args.sources.length} track lists...`);
    const plan = await resolveCombine(client, args.sources, {
      mode: args.mode,
      order: args.order,
      keep: args.keep,
      matchSongs: args.matchSongs,
    });
    logger.info(formatCombineReport(plan, args.mode));

    const trackIds = combinedTrackIds(plan);
    const name = args.playlistName ?? plan.suggestedName;
    output.assign({ plan, name, trackIds, applied: false });
    if (trackIds.length === 0) {
      logger.warn("Nothing to save: the result is empty.");
      return;
    }
    if (!args.apply) {
      logger.info(
        `\n(dry run -- pass --apply to create "${name}" with ${trackIds.length} track${trackIds.length === 1 ? "" : "s"})`,
      );
      return;
    }
    const playlist = await createPlaylistWithTracks(client, {
      name,
      trackIds,
      isPublic: args.isPublic,
    });
    output.assign({ applied: true, result: { playlist, trackCount: trackIds.length } });
    logger.info(`\nCreated "${playlist.name}" (id ${shortId(playlist.id)}) with ${count(trackIds.length, "track")}.`);
  };
}

/**
 * Validate the suggest-songs command's arguments up front, returning an
 * executor that asks Last.fm what fits the playlist, finds it on the service
 * and, with `--apply`, adds the exact matches (one history entry).
 */
function planSuggestSongs(argv: string[]): (client: MusicService) => Promise<void> {
  const args = parseSuggestSongsArgs(argv, savedDefaults());
  const filter = toolFilter(undefined, args.ignoreNever) ?? compileTrackFilter({});
  return async (client: MusicService): Promise<void> => {
    const from: SuggestFrom =
      args.from ?? (fileSettings().read().settings.defaults.suggestFrom);
    const similar = suggestClient(from, (name) => processSources().similarSongs(name));
    const label = SERVICE_LABELS[client.name];
    const progress = output.json
      ? undefined
      : {
          asked: throttledProgress(`Asking ${SOURCE_LABELS[from]}`, (line) => logger.info(line)),
          found: throttledProgress(`Finding on ${label}`, (line) => logger.info(line)),
        };
    const playlist = await client.getPlaylistTracks(args.playlistId);
    const plan = await suggestSongs(similar, client, playlist, { cap: args.cap, count: args.count, filter }, progress);
    output.assign({ plan, applied: false });
    const { suggestions } = plan;
    if (suggestions.length === 0) {
      logger.info("No songs to suggest.");
    } else {
      logger.info(`\n${suggestions.map((suggestion, index) => suggestionLine(index + 1, suggestion)).join("\n")}`);
    }
    const exact = suggestions.filter((suggestion) => suggestion.grade === "exact");
    const likely = suggestions.length - exact.length;
    logger.info(
      `\n${count(suggestions.length, "suggestion")} (${exact.length} exact, ${likely} likely) from ${count(plan.seeds, "song")} asked about` +
        `${plan.unknown > 0 ? ` (${plan.unknown} unknown to Last.fm)` : ""}; ${count(plan.missing, "song")} not found on ${label}.`,
    );
    if (!args.apply) {
      if (exact.length > 0) {
        logger.info("(dry run -- pass --apply to add the exact ones)");
      }
      return;
    }
    if (likely > 0) {
      logger.info(`${count(likely, "song")} not added (check them in the web page).`);
    }
    if (exact.length === 0) {
      logger.info("Nothing to add.");
      return;
    }
    const { added, skipped } = await addTracksToExistingPlaylist(client, {
      playlistId: args.playlistId,
      trackIds: exact.map((suggestion) => suggestion.track.id),
    });
    output.assign({ applied: true, result: { playlistId: args.playlistId, added, skipped } });
    logger.info(`Added ${count(added.length, "song")} to the playlist${skipped.length > 0 ? ` (${skipped.length} already present, skipped)` : ""}.`);
  };
}

/**
 * Validate the split command's arguments up front, returning an executor that
 * reports the planned playlists and (with `--apply`) makes them, all inside the
 * command's one history entry.
 */
function planSplitCommand(argv: string[]): (client: MusicService) => Promise<void> {
  const args = parseSplitArgs(argv);
  return async (client: MusicService): Promise<void> => {
    const plan = await resolveSplit(client, args.source, args.by, args.template);
    logger.info(formatSplit(plan));
    output.assign({ plan, applied: false });
    const parts = plan.parts.length;
    if (parts === 0) {
      // formatSplit has printed the note, when there is one.
      if (plan.note === undefined) {
        logger.info("Nothing to split.");
      }
      return;
    }
    if (!args.apply) {
      const flags = parts > CONFIRM_PARTS ? "--apply --yes" : "--apply";
      logger.info(`\n(dry run -- pass ${flags} to create these ${parts} playlists)`);
      return;
    }
    if (parts > CONFIRM_PARTS && !args.yes) {
      logger.error(`That would create ${parts} playlists; pass --yes to go ahead.`);
      process.exitCode = 1;
      return;
    }
    const result = await commitSplit(client, plan.parts, { isPublic: args.isPublic });
    output.assign({ applied: true, result });
    logger.info(`\nCreated ${count(result.made.length, "playlist")}.`);
    for (const made of result.made) {
      logger.info(`  "${made.name}" (id ${shortId(made.playlistId)}), ${count(made.count, "song")}`);
    }
    for (const failure of result.failed) {
      logger.error(
        failure.playlistId === undefined
          ? `Could not create "${failure.name}": ${failure.error}`
          : `"${failure.name}" was created but could not be filled: ${failure.error}`,
      );
    }
    if (result.failed.length > 0) {
      logger.error("Running this again would make every playlist again; to start over, undo this first: crosstune undo --apply");
      process.exitCode = 1;
    }
  };
}

/**
 * Validate the stats command's arguments up front, returning an executor that
 * prints the stats (a report, or JSON on stdout) and, with --decade-playlist,
 * makes a playlist of one decade's tracks (only with --apply).
 */
function planStats(argv: string[]): (client: MusicService) => Promise<void> {
  const args = parseStatsArgs(argv);
  return async (client: MusicService): Promise<void> => {
    const stats = computeStats(await collectLibrary(client, args.source));
    // The stats are the document's top-level fields (as `stats --json` has
    // always printed them); the buckets' track ids are for making playlists,
    // so they are left out. (`--json` is taken by the global option before
    // parseStatsArgs sees it, so output.json is what decides.)
    output.assign(omitKeys(stats, ["trackIds"]) as Record<string, unknown>);
    if (!output.json) {
      logger.info(formatStatsReport(stats));
    }

    const request = args.decadePlaylist;
    if (request === undefined) {
      return;
    }
    const bucket = findDecade(stats, request.decade);
    if (bucket === undefined || bucket.count === 0) {
      logger.warn(`No tracks from the ${request.decade}.`);
      return;
    }
    const name = request.name ?? bucket.suggestedName;
    const decadePlaylist = { decade: request.decade, name, trackCount: bucket.count };
    output.set("decadePlaylist", { ...decadePlaylist, applied: false });
    if (!request.apply) {
      logger.info(
        `\n(dry run -- pass --apply to create "${name}" with ${bucket.count} track${bucket.count === 1 ? "" : "s"})`,
      );
      return;
    }
    const playlist = await createPlaylistWithTracks(client, {
      name,
      trackIds: bucket.trackIds,
      isPublic: request.isPublic,
    });
    output.set("decadePlaylist", { ...decadePlaylist, applied: true, playlist });
    logger.info(`\nCreated "${playlist.name}" (id ${shortId(playlist.id)}) with ${count(bucket.count, "track")}.`);
  };
}

/**
 * Validate the health command's arguments up front, returning an executor that
 * prints the library's report (or, with a fix flag, only that finding) and,
 * with --apply, makes the fix on what the report just found.
 */
function planHealth(argv: string[]): (client: MusicService) => Promise<void> {
  const args = parseHealthArgs(argv);
  return async (client: MusicService): Promise<void> => {
    const owner = client.account()?.id;
    const report = await resolveHealth(client, owner === undefined ? {} : { owner });
    output.assign({ ...report, applied: false });
    const fix = args.fix;
    if (fix === undefined) {
      logger.info(formatHealth(report));
      return;
    }
    logger.info(formatFixPlan(report, fix, args.apply));
    if (fixIds(report, fix).length === 0 || !args.apply) {
      return;
    }
    if (fix === "orphans-playlist") {
      const trackIds = report.orphans.trackIds;
      if (report.unread.length > 0) {
        logger.error(
          "Some playlists could not be read, so the list of favourites in no playlist may be too long; nothing was created.",
        );
        process.exitCode = 1;
        return;
      }
      const playlist = await createPlaylistWithTracks(client, {
        name: args.name ?? "Favourites in no playlist",
        trackIds,
        isPublic: args.isPublic,
      });
      output.set("applied", true);
      output.set("playlist", playlist);
      logger.info(`\nCreated "${playlist.name}" (id ${shortId(playlist.id)}) with ${count(trackIds.length, "track")}.`);
      return;
    }
    // Every id in batches of 500: one command, so one History entry.
    const { added } =
      fix === "favourite-albums"
        ? await commitHealthAll(client, { type: "favourite-albums", albumIds: report.partAlbums.albumIds })
        : await commitHealthAll(client, { type: "follow-artists", artistIds: report.unfollowedArtists.artistIds });
    output.assign({ applied: true, added });
    logger.info(`\n${formatFixResult(report, fix, added)}`);
  };
}

/**
 * Validate the new-releases command's arguments up front, returning an
 * executor that reports the new releases and, with --apply, writes them.
 */
function planNewReleases(argv: string[]): (client: MusicService) => Promise<void> {
  const parsed = parseNewReleasesArgs(argv, savedDefaults());
  const filter = toolFilter(parsed.filter, parsed.ignoreNever);

  return async (client: MusicService): Promise<void> => {
    const now = new Date();
    const since = parsed.since ?? daysBefore(now, parsed.days ?? DEFAULT_WINDOW_DAYS);
    logger.info(
      `Looking for releases since ${since} by ${parsed.source.type === "favourites" ? "your favourite artists" : "the playlist's artists"}...`,
    );
    const plan = await findNewReleases(client, {
      source: parsed.source,
      since,
      now,
      include: parsed.include,
      ...(filter !== undefined && { filter }),
    });

    output.assign({ plan, applied: false });
    if (plan.totalArtists === 0) {
      logger.warn(
        parsed.source.type === "favourites"
          ? "You have no favourite artists yet. Use --playlist <id> to check a playlist's artists instead."
          : "That playlist has no artists to check.",
      );
      return;
    }
    const artists = new Set(plan.releases.map((release) => release.artist)).size;
    logger.info(
      `\n${count(plan.releases.length, "release")} from ${count(artists, "artist")} since ${plan.since} (${count(plan.totalArtists, "artist")} checked):`,
    );
    for (const release of plan.releases) {
      const version = release.version === undefined ? "" : ` [${release.version}]`;
      const details = [
        release.releaseType,
        release.trackCount === undefined ? undefined : `${count(release.trackCount, "track")}`,
        release.bitDepth === undefined || release.samplingRate === undefined
          ? undefined
          : `${release.bitDepth}/${release.samplingRate}`,
      ].filter((part) => part !== undefined);
      logger.info(
        `  ${release.releaseDate ?? "?"}  ${release.artist} - ${release.title}${version} (${details.join(", ")})`,
      );
    }
    const { favourites, reissues } = plan.hidden;
    if (favourites + reissues > 0) {
      logger.info(
        `  (hidden: ${favourites} already in your favourite albums, ${reissues} reissues of older albums)`,
      );
    }
    if (plan.capped) {
      logger.warn(
        `checked only the first ${plan.checkedArtists} of ${count(plan.totalArtists, "artist")}`,
      );
    }
    if (plan.excludedArtists.length > 0) {
      logger.info(`  (left out: ${plan.excludedArtists.join(", ")})`);
    }
    if (plan.failedArtists.length > 0) {
      logger.warn(`could not fetch releases for: ${plan.failedArtists.join(", ")}`);
    }

    const { target } = parsed;
    if (target === undefined || plan.releases.length === 0) {
      return;
    }
    const where =
      target.type === "playlist" ? `a new playlist "${target.name}"` : "your favourite albums";
    if (!parsed.apply) {
      logger.info(`\n(dry run -- pass --apply to add these releases to ${where})`);
      return;
    }
    const result = await commitNewReleases(client, {
      albumIds: plan.releases.map((release) => release.id),
      target,
      ...(filter !== undefined && { filter }),
    });
    output.assign({ applied: true, result });
    if (result.type === "favourite-albums") {
      logger.info(`\nAdded ${count(result.added, "release")} to your favourite albums.`);
      return;
    }
    logger.info(
      `\nCreated "${result.playlist.name}" (id ${shortId(result.playlist.id)}) with ${count(result.trackCount, "track")}${excludedNote(result.excludedCount)}.`,
    );
    if (result.failedAlbumIds.length > 0) {
      logger.warn(`could not fetch tracks for releases: ${result.failedAlbumIds.map(shortId).join(", ")}`);
    }
  };
}

/** Read lines from piped stdin (one per line, trimmed); empty when stdin is a TTY. */
function readLinesFromStdin(): string[] {
  if (process.stdin.isTTY) {
    return [];
  }
  try {
    return readFileSync(0, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

/**
 * Validate the word-play command's arguments up front, returning an executor
 * that resolves the plan, reports it, and writes it only with --apply.
 */
function planWordPlay(argv: string[]): (client: MusicService) => Promise<void> {
  const parsed = parseWordPlayArgs(argv);
  const filter = toolFilter(parsed.filter, parsed.ignoreNever);

  return async (client: MusicService): Promise<void> => {
    logger.info("Finding songs...");
    const plan = await resolveWordPlay(client, parsed.request, {
      match: parsed.match,
      ...(filter !== undefined && { filter }),
    });
    const split = plan.splits[0]!;
    reportWordPlay(plan, split);

    const trackIds = splitTrackIds(split);
    output.assign({ plan, name: parsed.name ?? plan.suggestedName, trackIds, applied: false });
    if (trackIds.length === 0) {
      logger.warn("No songs found to add.");
      return;
    }
    const name = parsed.name ?? plan.suggestedName;
    if (!parsed.apply) {
      logger.info(
        parsed.addTo === undefined
          ? `\n(dry run -- pass --apply to create "${name}" with ${count(trackIds.length, "song")})`
          : `\n(dry run -- pass --apply to add ${count(trackIds.length, "song")} to playlist ${shortId(parsed.addTo)})`,
      );
      return;
    }
    const result = await commitWordPlay(client, {
      target:
        parsed.addTo === undefined
          ? { type: "new", name, isPublic: parsed.isPublic }
          : { type: "existing", playlistId: parsed.addTo },
      trackIds,
    });
    output.assign({ applied: true, result });
    logger.info(
      result.playlist === undefined
        ? `\nAdded ${count(result.added.length, "song")} to the playlist${result.skipped.length > 0 ? ` (${result.skipped.length} already present, skipped)` : ""}.`
        : `\nCreated "${result.playlist.name}" (id ${shortId(result.playlist.id)}) with ${count(result.added.length, "song")}.`,
    );
  };
}

/** Log a word-play plan: each slot and its song, then other splits and gaps. */
function reportWordPlay(plan: WordPlayPlan, split: WordPlaySplit): void {
  const numbered = plan.mode === "contains" || plan.mode === "exact";
  logger.info(`\n${split.songCount} song${split.songCount === 1 ? "" : "s"}:`);
  split.slots.forEach((slot, index) => {
    const label = numbered ? `${index + 1}.` : slot.label;
    logger.info(`  ${label}  ->  ${describeSlot(slot)}`);
  });
  if (plan.requested !== undefined && split.songCount < plan.requested) {
    logger.warn(`only ${split.songCount} of ${count(plan.requested, "song")} found`);
  }
  if (split.unmatched.length > 0) {
    logger.warn(`nothing found for: ${split.unmatched.join(", ")}`);
  }
  if (plan.splits.length > 1) {
    logger.info("\nOther ways to split it:");
    for (const other of plan.splits.slice(1)) {
      const gaps =
        other.unmatched.length > 0 ? `; nothing for: ${other.unmatched.join(", ")}` : "";
      logger.info(
        `  ${other.slots.map((slot) => slot.label).join(" / ")}  (${count(other.songCount, "song")}${gaps})`,
      );
    }
  }
  if (plan.skippedSearches > 0) {
    logger.warn(
      `searched ${plan.searches} phrases; ${plan.skippedSearches} longer ones were not searched (lower --max-span or shorten the sentence)`,
    );
  }
  if (plan.excludedCount > 0) {
    logger.info(`(${plan.excludedCount} matching tracks left out by the filters)`);
  }
}

function describeSlot(slot: WordPlaySlot): string {
  if (slot.chosen === undefined) {
    return "(nothing found)";
  }
  const { track } = slot.chosen;
  const notes = [
    slot.chosen.closeForm ? "close form" : undefined,
    slot.chosen.punctuationIgnored ? "punctuation ignored" : undefined,
    `${slot.matchCount} match${slot.matchCount === 1 ? "" : "es"}`,
  ].filter((note): note is string => note !== undefined);
  return `${track.artist ?? "?"} - ${track.title}${track.version === undefined ? "" : ` (${track.version})`}  [${notes.join(", ")}]`;
}

function printUsage(): void {
  logger.info(
    [
      "Usage:",
      "  crosstune login",
      "  crosstune logout",
      "  crosstune login [tidal|spotify] [--client-id <id>] [--print-url]",
      "  crosstune accounts",
      "  crosstune doctor [--offline]",
      "  crosstune notify",
      '  crosstune notify add ntfy|gotify|discord|webhook <address> [--token <t>] [--header "Name: value"]...',
      "  crosstune notify add desktop",
      "  crosstune notify remove <id>",
      "  crosstune notify events changes|failures|sign-in|conflicts|digest|outside on|off",
      "  crosstune notify test [<id>]",
      "  crosstune backup",
      "  crosstune backup set [--dir <folder>] [--keep N] [--every day|week] [--at HH:MM] [--weekday 0-6]",
      "  crosstune backup off",
      "  crosstune backup now",
      "  crosstune snapshots [show]",
      "  crosstune snapshots on [--at HH:MM]",
      "  crosstune snapshots off | now | forget",
      "  crosstune snapshots list [<playlist> | favourites | favourite-albums | favourite-artists] [--service <name>]",
      "  crosstune snapshots diff <playlist | favourites ...> [<version> [<version>]] [--service <name>]",
      "  crosstune snapshots restore <playlist | favourites> [<version>] [--apply] [--as-new [--name <name>]]",
      "  crosstune settings",
      "  crosstune settings never add|remove [--artist | --track | --album] <term>...",
      "  crosstune settings never clear",
      "  crosstune settings offer-never on|off",
      "  crosstune settings never-in-managed on|off",
      "  crosstune settings default keep <strategy>[,<strategy>]|none | public on|off | fit <minutes>|none | service <service>|none | similar-from service|qobuz|tidal|lastfm|listenbrainz | suggest-from lastfm|listenbrainz | tracks-per-artist|suggest-count|new-releases-days|discovery-artists|discovery-tracks <number>|none | suggest-seeds 50|100|250|500|all|none | new-releases-include <kinds>|none",
      "  crosstune settings cache [reset | clear [<kind> | playlists] | playlists on|off | size <megabytes> | <kind> <days>]",
      "  crosstune settings preferences [reset [--yes]]",
      "  crosstune settings ui|schedule|kept|advanced <setting> <value> [--yes]",
      "  crosstune settings ui|schedule|kept|advanced reset [--yes]",
      "  crosstune settings lastfm [<username> <api-key> | check | off | clear-cache]",
      "  crosstune settings listenbrainz [on | <token> | check | off | clear-cache]",
      "  crosstune settings musicbrainz [on | off | clear-cache]",
      "  crosstune forget <qobuz|tidal|spotify>",
      "  crosstune copy (--playlist <id> | --favourites --from <service>) --to <service> [--name <name>] [--apply] [--accept-likely]",
      "  crosstune sync",
      "  crosstune ui [--no-open] [--port N]",
      "  crosstune check",
      '  crosstune playlist-from-artists --name "<name>" [--tracks N] [--public | --private] [--exclude-track <term>]... [--exclude-album <term>]... [--exclude-artist <name>]... [plan options] "Artist" ... [--no-never-list]',
      '  crosstune playlist-from-albums --name "<name>" [--prefer <preference>] [--public | --private] [--discs <list>] [--exclude-track <term>]... [--exclude-album <term>]... [--exclude-artist <name>]... [plan options] "Artist - Album" ... [--no-never-list]',
      '  crosstune playlist-from-albums --name "<name>" --discography "<artist>" [--include albums,eps,live,compilations] [--all-versions] [--prefer <preference>] [--public | --private] [--discs <list>] [--exclude-track <term>]... [--exclude-album <term>]... [--exclude-artist <name>]... [plan options] [--no-never-list]',
      '  crosstune similar-artists --name "<name>" [--similar N] [--depth D] [--tracks M] [--max-artists A] [--seed-tracks K] [--public | --private] [--yes] [--replace-repeats] [--skip-favourite-artists] [--similar-from service|qobuz|tidal|lastfm|listenbrainz] [--exclude-track <term>]... [--exclude-album <term>]... [--exclude-artist <name>]... [plan options] "Artist" ... [--no-never-list]',
      "  crosstune similar-artists --playlist <id> [--seeds S] [--similar N] [--depth D] [--tracks M] [--max-artists A] [--yes] [--replace-repeats] [--skip-favourite-artists] [--similar-from service|qobuz|tidal|lastfm|listenbrainz] [--exclude-track <term>]... [--exclude-album <term>]... [--exclude-artist <name>]... [plan options] [--apply] [--no-never-list]",
      "  crosstune deduplicate (--playlist <id> | --favourites | --all-playlists) [--keep <strategy>[,<strategy>...]] [--include-versions] [--apply]",
      '  crosstune new-releases [--since YYYY-MM-DD | --days N] [--playlist <id>] [--include albums,eps,live,compilations] [--exclude-artist <name>]... [--exclude-album <term>]... [--exclude-track <term>]... [--name "<name>" [--public | --private] --apply | --favourite-albums --apply] [--no-never-list]',
      "  crosstune remove-artists (--playlist <id>... | --all-playlists) [--include-guests] [--never] [--apply] <artist>...",
      "  crosstune upgrade (--favourites | --playlist <id> | --all-playlists) [--allow-signature-match] [--remove-unplayable] [--apply]",
      "  crosstune export (--favourites | --favourite-albums | --favourite-artists | --playlist <id> | --account) [--format <json|csv|text|m3u>] [--out <file>]",
      "  crosstune export --all-playlists --out-dir <dir> [--format <json|csv|text|m3u>]",
      "  crosstune import (--favourites | --favourite-albums | --favourite-artists | --playlist <id> | --new-playlist <name> | --account) [--format <json|csv|text|m3u|spotify|apple-xml|apple-text|shazam|tunemymusic|soundiiz>] [--list <name>] [--public | --private] [--apply] [--accept-likely] <file>",
      "  crosstune compare <a> <b> [--include-credits] [--remove-extra-artists a|b] [--copy-missing-to a|b] [--apply]",
      "  crosstune combine --playlist <id> --playlist <id> [...] [--favourites] [--mode merge|only-first|common] [--order sequential|interleave|shuffle|spread] [--keep highest-quality|first] [--exact-ids-only] [--name <name>] [--public | --private] [--apply]",
      "  crosstune split (--favourites | --playlist <id or link>) --by <decade|genre|artist|year-added|quality|length|count> [--top N] [--no-rest] [--minutes N] [--tracks N] [--name-template <t>] [--public | --private] [--yes] [--apply]",
      "  crosstune suggest-songs <playlist id or link> [--count N] [--from-songs 50|100|250|500|all] [--ignore-never] [--from lastfm|listenbrainz] [--apply]",
      "  crosstune stats (--favourites | --playlist <id> | --everything) [--json] [--decade-playlist <decade> [--name <name>] [--public | --private] [--apply]]",
      "  crosstune health [--orphans-playlist [--name <name>] [--public | --private] | --favourite-albums | --follow-artists] [--apply]",
      "  crosstune history [--limit N]",
      "  crosstune undo [<id>] [--apply]",
      "  crosstune jobs digest [--days N]",
      "  crosstune jobs [list | show <id> | pause <id> | resume <id> | run <id> [--dry-run] | remove <id> [--delete-playlist]]",
      "  crosstune jobs [suggestions <id> | accept <id> <key...>|--all | ignore <id> <key...>|--all]",
      '  crosstune jobs create new-releases ("Artist" ... | --favourites | --playlist <id>) --name "<name>" [--similar N] [--window last-days:N|since:YYYY-MM-DD|latest:N] [--include albums,eps,live,compilations] [--max-releases N] [--hide-favourites] [--exclude-track <term>]... [--exclude-album <term>]... [--exclude-artist <name>]... [--never-list apply|ignore] [shared options]',
      '  crosstune jobs create combined <playlist|favourites>... --name "<name>" [--mode merge|only-first|common] [--order sequential|interleave|shuffle|spread] [--keep highest-quality|first] [--exact-ids-only] [shared options]',
      '  crosstune jobs create follow <playlist> --name "<name>" [--archive] [shared options]',
      '  crosstune jobs create smart <playlist|favourites>... --name "<name>" [--hires|--cd] [--decades 1990s,2000s] [--genres jazz,soul] [--favourited-within DAYS] [--min-length M:SS] [--max-length M:SS] [--explicit only|none] [--released-within DAYS] [--added-within DAYS] [--in <playlist|favourites>]... [--not-in <playlist|favourites>]... [--title <term>]... [--album <term>]... [--rules <file.json>] [--order as-listed|newest-favourited|newest-release|by-artist|shuffle|spread] [--never-list apply|ignore] [shared options]',
      '  crosstune jobs create discovery ("Artist" ... | --favourites | --playlist <id>) --name "<name>" [--similar N] [--artists-per-rotation M] [--tracks-per-artist K] [--rotation day|week] [--avoid-repeats N] [--keep-favourite-tracks] [--never-list apply|ignore] [shared options]',
      "  crosstune jobs create tidy <playlist|favourites> (--dedupe | --upgrade | --repair)... [shared options]",
      "    shared options: [--into <playlist>] [--edits respect|mirror] [--every hour|day|week] [--at HH:MM] [--weekday mon..sun] [--dedupe[=every-pass|weekly|monthly]] [--upgrade[=...]] [--repair[=...]] [--repair-remove] [--dedupe-keep <chain>] [--suggest] [--max-tracks N] [--fit <minutes> | --no-fit] [--public | --private] [--notify changes|failures|off] [--apply]",
      "  crosstune run-due [--dry-run]",
      "  crosstune serve [--no-open] [--port N]",
      "  crosstune schedule print (--cron | --systemd | --launchd | --windows)",
      "  crosstune login --print-url",
      '  crosstune word-play (--sentence "<text>" [--split fewest|words|any] [--max-span K] | --contains <word> [--count N] | --exact <word> [--count N] | --acrostic <word> (--favourites | --playlist <id>) | --a-to-z (--favourites | --playlist <id>)) [--close-forms] [--keep-punctuation] [--keep-versions] [--allow-repeat-artists] [--prefer-hires] [--name <name>] [--public | --private] [--add-to <id>] [--exclude-track <term>]... [--exclude-album <term>]... [--exclude-artist <name>]... [--apply] [--no-never-list]',
      "",
      "Global options:",
      "  --loglevel <silent|error|warn|info|debug>   how much to log (default info)",
      "  --json                                      print the plan or result as one JSON document on stdout (logs go to stderr)",
      "",
      "The session is saved after first sign-in and resumed automatically; use logout to clear it.",
      "Artist names (playlist-from-artists) and 'Artist - Album' lines (playlist-from-albums) may also be piped on stdin, one per line.",
      "Qobuz, Spotify and TIDAL links work wherever a list is typed: artist links for artists (also --discography), album links for albums (that exact release), and a playlist link wherever --playlist (or --add-to) takes an id. A link to another service than the one used is found again there by name (an album by its barcode first).",
      "Album version preferences: highest-quality (default), newest, oldest.",
      "--discography takes an artist's studio albums, oldest first, one version of each (per --prefer); --include widens the kinds (albums, eps, live, compilations), --all-versions keeps every edition.",
      "Exclude terms match whole words, ignoring case (\"live\" skips \"Live at Leeds\", not \"Alive\"); write /pattern/ for a regex. Repeat the flag for more terms.",
      "--exclude-artist matches the whole artist name, ignoring case and accents (\"Drake\" skips Drake, not Nick Drake); /pattern/ is a regex on the name. similar-artists never walks to an excluded artist.",
      "--no-never-list leaves your never-list out of that run (it applies to these commands by default; see crosstune settings).",
      "--discs keeps only the listed discs of each album, e.g. 1 or 1,3-4.",
      "Plan options (playlist-from-artists, similar-artists, playlist-from-albums): --order by-artist|take-turns|shuffle|spread (albums: as-listed|shuffle; default by-artist/as-listed), --skip-favourites (leave out tracks already in your favourites), --one-copy (one copy of each song, remasters included), --fit <minutes> (trim to at most about that length; --no-fit says not this time when a default is saved). --private likewise says not this time to a saved --public default.",
      "similar-artists defaults: --similar 3, --depth 1, --max-artists 100 (no upper limits), --tracks 3 (1-30), --seed-tracks 5 (0-100), --seeds 10 (1-50); --playlist adds only with --apply; very large runs need --yes.",
      "Keep strategies: first-added (default), last-added, highest-quality, oldest, newest; join several with commas to break ties (e.g. highest-quality,oldest).",
      "deduplicate reports only unless --apply is given; songs held in other versions (live, acoustic, remixes) are listed and kept, unless --include-versions counts them as duplicates.",
      "remove-artists reports only unless --apply is given; it takes names, artist links and /patterns/, also on stdin. Songs where they are only a guest are kept unless --include-guests is given. --never also puts the artists whose songs were removed on your never-list.",
      "new-releases defaults: the last 30 days, albums and eps, your favourite artists; it reports only unless --apply is given with --name or --favourite-albums.",
      "upgrade reports only unless --apply is given; it matches by ISRC unless --allow-signature-match is given.",
      "export writes to stdout unless --out is given; --account writes a full JSON backup; --all-playlists writes one file per playlist into --out-dir.",
      "import resolves and reports only unless --apply is given; --account restores a backup; a Spotify playlist exported with Exportify (CSV) is recognised and matched by ISRC first.",
      "compare takes two playlist ids or links, or one and favourites; it reports only unless --apply is given with --remove-extra-artists a|b (remove from that side the artists the other lacks) or --copy-missing-to a|b (add the songs that side lacks; songs on another service are left to the web page or crosstune copy).",
      'combine reports only unless --apply is given; the new playlist is named "A + B" unless --name is given.',
      'split reports only unless --apply is given; each new playlist is named "<source>: <part>" unless --name-template (with {name}, {part}, {n}) says otherwise; the source is only read.',
      "suggest-songs needs the chosen source on (--from lastfm|listenbrainz, default the saved one; settings lastfm or settings listenbrainz on); it reports only unless --apply is given, which adds the exact matches (likely ones are for the web page); --count defaults to 25 (1-100), --from-songs to 100.",
      'stats --decade-playlist takes a decade such as 1990s (or unknown); it creates "Favourites: 1990s" (or --name) only with --apply.',
      "Every change is recorded in history.jsonl beside the session (the last 200, up to 90 days); history lists them (--limit, default 20).",
      "undo shows how the latest change not yet undone (or the entry <id>) would be reversed, and reverses it only with --apply.",
      "jobs create previews the first pass and saves (and runs) the job only with --apply; defaults: --window last-days:30, albums and eps, --edits respect (tracks you remove stay out, tracks you add stay), --every day --at 06:00. --into manages one of your playlists instead of making one (respect edits only). Tidy-ups default to: repair weekly, upgrade monthly, dedupe every pass; they apply their changes (undoable in history) unless --suggest, which leaves them for jobs accept/ignore. --never-list apply|ignore makes a new-releases, smart or discovery playlist follow (or not) your never-list whatever settings never-in-managed says.",
      "A smart job's --in/--not-in/--title/--album repeat (one rule each); --rules <file.json> gives the whole list of rules as JSON (with any and not groups) and cannot be mixed with the rule flags.",
      "Jobs run whenever run-due (from your OS scheduler: see schedule print) or serve (web UI + a ticker, for an always-on machine) runs; missed runs catch up once.",
      "login --print-url signs in on a machine without a browser: open the printed link anywhere and paste back the address you end up on.",
      "word-play reports only unless --apply is given; --split defaults to fewest, --max-span to 6 (1-8), --count to 25 (1-100); the playlist is named after the text unless --name is given.",
    ].join("\n"),
  );
}

main().catch((error: unknown) => {
  // A run primed from cached credentials that then fails on a credential-related
  // error most likely has a stale cache (Qobuz rotated its app id or secret).
  // Drop it so the next run refetches, and say so.
  if (
    usedCachedCredentials &&
    error instanceof QobuzError &&
    (error.kind === "bundle-extraction" ||
      error.kind === "api-response" ||
      error.kind === "authentication")
  ) {
    clearCredentials();
    logger.warn(
      "\nCached Qobuz credentials may be stale; cleared them -- please re-run.",
    );
  }
  if (error instanceof QobuzError) {
    logger.error(`\nQobuz error [${error.kind}]: ${error.message}`);
  } else {
    logger.error(
      `\nError: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  process.exitCode = 1;
});
