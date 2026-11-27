/**
 * Library health: what a library has that wants tidying.
 *
 * {@link healthOf} is a pure computation of the findings over a library read
 * into a {@link HealthLibrary}: favourite songs in no playlist, albums with
 * several favourite songs but not favourited, artists with nothing saved or
 * much saved without being followed, albums favourited twice, empty playlists
 * and playlists that are (nearly) the same. {@link resolveHealth} reads the
 * library (the *resolve* step: it writes nothing) and {@link formatHealth}
 * prints a report for the CLI.
 *
 * Only the user's own playlists are read and judged ({@link isOwnPlaylist}, as
 * the backup does); followed ones are counted and named. The same song in two
 * releases is one song: by id, ISRC, or artist and title with its version
 * label ({@link SongSet}).
 */

import { ServiceError } from "../services/errors.js";
import { checkAllOn, type AlbumId, type ArtistId, type PlaylistId, type ServiceName, type TrackId, type UserId } from "../services/ids.js";
import { normaliseIsrc } from "../services/isrc.js";
import type { Album, Artist, Playlist, Track } from "../services/model.js";
import { DEFAULT_CONCURRENCY, mapWithConcurrency } from "./concurrency.js";
import { normalise, toDedupTrack, trackSignature } from "./deduplicate.js";
import { followedText, HEALTH_TITLES, type FindingKey } from "./health-titles.js";
import { isOwnPlaylist } from "./import-export.js";
import { normaliseArtistName } from "./track-filter.js";

/** An album is listed with this many favourite songs from it. */
export const PART_ALBUM_MIN = 3;
/** An artist counts as much saved with this many songs. */
export const UNFOLLOWED_MIN = 5;
/** Two playlists are nearly the same when this share of the smaller is in the other. */
export const TWIN_SHARE = 0.9;
/** Playlists with fewer songs than this are not compared. */
export const TWIN_MIN_TRACKS = 5;
/** Each list in a report shows at most this many items (the total is kept). */
export const LIST_LIMIT = 200;
/** At most this many albums are read for their length. */
export const ALBUM_READS = 50;
/**
 * A song held by more playlists than this cannot tell playlists apart and is
 * left out of the pairing (see {@link twinsOf}). Pairs that share a popular
 * song are still candidates, so one song in every playlist makes the pairing
 * quadratic in the playlists (fine for hundreds).
 */
const POPULAR_SONG = 50;
/** Lines of each finding the CLI prints. */
const CLI_LINES = 10;

export interface HealthLibrary {
  favouriteTracks: Track[];
  favouriteAlbums: Album[];
  favouriteArtists: Artist[];
  /** Own playlists that were read. */
  playlists: { playlist: Playlist; tracks: Track[] }[];
  unread: { id: PlaylistId; name: string; error: string }[];
  /** Not the user's: not read. */
  followed: { id: PlaylistId; name: string }[];
  /** What is known of albums' lengths. */
  albumLengths: ReadonlyMap<AlbumId, number>;
}

/** A finding: its full count and at most {@link LIST_LIMIT} items. */
export interface Listed<T> {
  total: number;
  items: T[];
}

export interface HealthReport {
  counts: { favouriteTracks: number; favouriteAlbums: number; favouriteArtists: number; playlists: number; followed: number };
  /** `trackIds`: all of them, for the fix. */
  orphans: Listed<{ id: TrackId; title: string; artist?: string; album?: string }> & { trackIds: TrackId[] };
  /**
   * `various`: shown as by Various Artists (a compilation). `albumIds`: every
   * album that is not, in order, for the CLI's fix (the page sends the rows it
   * shows that are ticked).
   */
  partAlbums: Listed<{ albumId: AlbumId; title: string; artist: string; saved: number; of?: number; various?: true }> & {
    albumIds: AlbumId[];
  };
  quietArtists: Listed<{ id: ArtistId; name: string }>;
  /** `artistIds`: all that have an id, in order, for the fix. */
  unfollowedArtists: Listed<{ id?: ArtistId; name: string; saved: number }> & { artistIds: ArtistId[] };
  doubleAlbums: Listed<{ title: string; artist: string; editions: { albumId: AlbumId; version?: string; releaseDate?: string }[] }>;
  emptyPlaylists: Listed<{ id: PlaylistId; name: string }>;
  twinPlaylists: Listed<{
    a: { id: PlaylistId; name: string; count: number };
    b: { id: PlaylistId; name: string; count: number };
    shared: number;
    identical: boolean;
  }>;
  /** Playlists the user follows: not read, so songs only in them count as in no playlist. */
  followed: Listed<{ id: PlaylistId; name: string }>;
  unread: { id: PlaylistId; name: string; error: string }[];
}

function listed<T>(items: T[]): Listed<T> {
  return { total: items.length, items: items.slice(0, LIST_LIMIT) };
}

/**
 * A set of songs, answering "is this track in it": by id, normalised ISRC or
 * {@link trackSignature}. (No existing helper answers this for a set; Combine
 * groups whole lists instead.)
 */
class SongSet {
  private readonly ids = new Set<string>();
  private readonly isrcs = new Set<string>();
  private readonly signatures = new Set<string>();

  has(track: Track): boolean {
    return (
      this.ids.has(track.id) ||
      (track.isrc !== undefined && this.isrcs.has(normaliseIsrc(track.isrc))) ||
      this.signatures.has(trackSignature(toDedupTrack(track)))
    );
  }

  add(track: Track): void {
    this.ids.add(track.id);
    if (track.isrc !== undefined) this.isrcs.add(normaliseIsrc(track.isrc));
    this.signatures.add(trackSignature(toDedupTrack(track)));
  }

  /** Add the track; whether it was new. */
  addNew(track: Track): boolean {
    if (this.has(track)) return false;
    this.add(track);
    return true;
  }
}

/** One key per song for indexing: the ISRC when there is one, else the signature. */
function songKey(track: Track): string {
  return track.isrc !== undefined ? `i:${normaliseIsrc(track.isrc)}` : `s:${trackSignature(toDedupTrack(track))}`;
}

const isSong = (track: Track): boolean => track.other === undefined;

/** An album title compared: normalised, or as written when that leaves nothing ("Deluxe"), as {@link trackSignature} does. */
const titleKey = (title: string): string => normalise(title) || title.trim().toLowerCase();

const albumKey = (title: string, artist: string): string => `${titleKey(title)}\u0000${normaliseArtistName(artist)}`;

const NOT_ARTISTS = new Set(["various artists", "various", "va"]);

const byName = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: "base" });

/** The findings over a library. */
export function healthOf(library: HealthLibrary): HealthReport {
  const { favouriteTracks, favouriteAlbums, favouriteArtists, playlists } = library;
  const favouriteSongs = favouriteTracks.filter(isSong);
  const playlistSongs = playlists.flatMap((entry) => entry.tracks.filter(isSong));

  // orphans
  const inPlaylists = new SongSet();
  for (const song of playlistSongs) inPlaylists.add(song);
  const orphanTracks = favouriteSongs.filter((song) => !inPlaylists.has(song));
  const orphans = {
    ...listed(
      orphanTracks.map((song) => ({
        id: song.id,
        title: song.title,
        ...(song.artist !== undefined && { artist: song.artist }),
        ...(song.album !== undefined && { album: song.album }),
      })),
    ),
    trackIds: orphanTracks.map((song) => song.id),
  };

  // part albums
  const favouriteAlbumIds = new Set<string>(favouriteAlbums.map((a) => a.id));
  const favouriteByTitle = new Map<string, Set<string>>(); // normalised title -> its artists, normalised
  for (const a of favouriteAlbums) {
    const title = titleKey(a.title);
    const artists = favouriteByTitle.get(title) ?? new Set<string>();
    artists.add(normaliseArtistName(a.artist));
    favouriteByTitle.set(title, artists);
  }
  const byAlbum = new Map<AlbumId, { first: Track; songs: SongSet; saved: number; artists: Set<string> }>();
  for (const song of favouriteSongs) {
    if (song.albumId === undefined) continue;
    let entry = byAlbum.get(song.albumId);
    if (entry === undefined) {
      entry = { first: song, songs: new SongSet(), saved: 0, artists: new Set() };
      byAlbum.set(song.albumId, entry);
    }
    if (song.artist !== undefined && normaliseArtistName(song.artist) !== "") entry.artists.add(normaliseArtistName(song.artist));
    if (entry.songs.addNew(song)) entry.saved += 1;
  }
  const part = [...byAlbum.entries()]
    .filter(([albumId, { first, saved, artists }]) => {
      if (saved < PART_ALBUM_MIN || favouriteAlbumIds.has(albumId)) return false;
      // Another edition is a favourite when its artist is one of this album's
      // saved songs' artists (Track has no album artist) or Various Artists.
      const same = first.album === undefined ? undefined : favouriteByTitle.get(titleKey(first.album));
      return same === undefined || ![...same].some((artist) => artists.has(artist) || NOT_ARTISTS.has(artist));
    })
    .sort((a, b) => b[1].saved - a[1].saved); // stable: ties keep the order favourited
  const partRows = part.map(([albumId, { first, saved, artists }]) => {
    const of = library.albumLengths.get(albumId);
    const various = artists.size > 1;
    return {
      albumId,
      title: first.album ?? "",
      artist: various ? "Various Artists" : (first.artist ?? ""),
      saved,
      ...(of !== undefined && { of }),
      ...(various && { various: true as const }),
    };
  });
  const partAlbums = {
    ...listed(partRows),
    albumIds: partRows.filter((row) => row.various !== true).map((row) => row.albumId),
  };

  // artists
  const savedSongs = [...favouriteSongs, ...playlistSongs];
  const savedIds = new Set<string>();
  const savedNames = new Set<string>();
  for (const song of savedSongs) {
    if (song.artistId !== undefined) savedIds.add(song.artistId);
    if (song.artist !== undefined) savedNames.add(normaliseArtistName(song.artist));
  }
  const quiet = favouriteArtists
    .filter((a) => !savedIds.has(a.id) && !savedNames.has(normaliseArtistName(a.name)))
    .sort((a, b) => byName(a.name, b.name));
  const quietArtists = listed(quiet.map((a) => ({ id: a.id, name: a.name })));

  const followedIds = new Set<string>(favouriteArtists.map((a) => a.id));
  const followedNames = new Set(favouriteArtists.map((a) => normaliseArtistName(a.name)));
  // The ids each artist name is seen with: a song with no id goes with the
  // one artist of its name that has an id, and stays apart when there are
  // several (it cannot be told which) or none.
  const idsByName = new Map<string, Set<ArtistId>>();
  for (const song of savedSongs) {
    if (song.artistId === undefined || song.artist === undefined) continue;
    const named = normaliseArtistName(song.artist);
    const ids = idsByName.get(named) ?? new Set<ArtistId>();
    ids.add(song.artistId);
    idsByName.set(named, ids);
  }
  const perArtist = new Map<string, { name: string; id?: ArtistId; songs: SongSet; saved: number }>();
  for (const song of savedSongs) {
    const name = song.artist?.trim() ?? "";
    const named = normaliseArtistName(name);
    if (named === "" || NOT_ARTISTS.has(named)) continue;
    // Same-named artists with different ids stay apart.
    const namedIds = idsByName.get(named);
    const id = song.artistId ?? (namedIds?.size === 1 ? [...namedIds][0] : undefined);
    const key = id !== undefined ? `id:${id}` : `name:${named}`;
    let entry = perArtist.get(key);
    if (entry === undefined) {
      entry = { name, songs: new SongSet(), saved: 0, ...(id !== undefined && { id }) };
      perArtist.set(key, entry);
    }
    if (entry.songs.addNew(song)) entry.saved += 1;
  }
  const unfollowed = [...perArtist.entries()]
    .filter(
      ([, entry]) =>
        entry.saved >= UNFOLLOWED_MIN &&
        (entry.id !== undefined ? !followedIds.has(entry.id) : !followedNames.has(normaliseArtistName(entry.name))),
    )
    .map(([, entry]) => entry)
    .sort((a, b) => b.saved - a.saved);
  const unfollowedArtists = {
    ...listed(unfollowed.map((e) => ({ ...(e.id !== undefined && { id: e.id }), name: e.name, saved: e.saved }))),
    artistIds: unfollowed.flatMap((e) => (e.id !== undefined ? [e.id] : [])),
  };

  // double albums
  const editions = new Map<string, Album[]>();
  for (const a of favouriteAlbums) {
    // TIDAL lists albums it no longer has as "Unavailable album" with no artist.
    if (normaliseArtistName(a.artist) === "") continue;
    const key = albumKey(a.title, a.artist);
    const group = editions.get(key);
    if (group === undefined) editions.set(key, [a]);
    else group.push(a);
  }
  const doubles = [...editions.values()]
    .filter((group) => new Set(group.map((a) => a.id)).size > 1)
    .sort((a, b) => byName(a[0]!.artist, b[0]!.artist) || byName(a[0]!.title, b[0]!.title));
  const doubleAlbums = listed(
    doubles.map((group) => ({
      title: group[0]!.title,
      artist: group[0]!.artist,
      editions: group.map((a) => ({
        albumId: a.id,
        ...(a.version !== undefined && { version: a.version }),
        ...(a.releaseDate !== undefined && { releaseDate: a.releaseDate }),
      })),
    })),
  );

  const emptyPlaylists = listed(
    playlists.filter((entry) => entry.tracks.length === 0).map(({ playlist }) => ({ id: playlist.id, name: playlist.name })),
  );

  return {
    counts: {
      favouriteTracks: favouriteTracks.length,
      favouriteAlbums: favouriteAlbums.length,
      favouriteArtists: favouriteArtists.length,
      playlists: playlists.length,
      followed: library.followed.length,
    },
    orphans,
    partAlbums,
    quietArtists,
    unfollowedArtists,
    doubleAlbums,
    emptyPlaylists,
    twinPlaylists: listed(twinsOf(playlists)),
    followed: listed(library.followed),
    unread: library.unread,
  };
}

/**
 * Playlists that are (nearly) the same. Songs are indexed to the playlists
 * that hold them and co-occurrences counted, so the work follows the songs and
 * their sharing, not pairs times songs. A song held by more than
 * {@link POPULAR_SONG} playlists is left out of the pairing (it cannot tell
 * playlists apart and would make the work quadratic); it is added back, by
 * looking at each candidate pair's own popular songs, when counting what they
 * share. A song with an ISRC and the same song without one have different
 * keys, which can only make two playlists look a little less alike.
 */
function twinsOf(playlists: HealthLibrary["playlists"]): HealthReport["twinPlaylists"]["items"] {
  const keysOf = playlists.map(({ tracks }) => new Set(tracks.filter(isSong).map(songKey)));
  const holders = new Map<string, number[]>();
  keysOf.forEach((keys, index) => {
    if (keys.size < TWIN_MIN_TRACKS) return;
    for (const key of keys) {
      const held = holders.get(key);
      if (held === undefined) holders.set(key, [index]);
      else held.push(index);
    }
  });
  const popular = keysOf.map(() => [] as string[]);
  const together = new Map<number, number>(); // a * count + b (a < b) -> indexed songs shared
  const count = playlists.length;
  for (const [key, held] of holders) {
    if (held.length > POPULAR_SONG) {
      for (const index of held) popular[index]!.push(key);
      continue;
    }
    for (let i = 0; i < held.length; i++) {
      for (let j = i + 1; j < held.length; j++) {
        const pair = held[i]! * count + held[j]!;
        together.set(pair, (together.get(pair) ?? 0) + 1);
      }
    }
  }
  // Pairs that share only popular songs have no entry in `together`; they are
  // found through the popular lists below.
  const candidates = new Set(together.keys());
  const popularHolders = new Map<string, number[]>();
  popular.forEach((keys, index) => {
    for (const key of keys) {
      const held = popularHolders.get(key);
      if (held === undefined) popularHolders.set(key, [index]);
      else held.push(index);
    }
  });
  for (const held of popularHolders.values()) {
    for (let i = 0; i < held.length; i++) {
      for (let j = i + 1; j < held.length; j++) candidates.add(held[i]! * count + held[j]!);
    }
  }

  const twins: (HealthReport["twinPlaylists"]["items"][number] & { order: number })[] = [];
  for (const pair of candidates) {
    const a = Math.floor(pair / count);
    const b = pair % count;
    const keysA = keysOf[a]!;
    const keysB = keysOf[b]!;
    const [fewer, more] = popular[a]!.length <= popular[b]!.length ? [popular[a]!, keysB] : [popular[b]!, keysA];
    const shared = (together.get(pair) ?? 0) + fewer.filter((key) => more.has(key)).length;
    const smaller = Math.min(keysA.size, keysB.size);
    if (shared < TWIN_SHARE * smaller) continue;
    twins.push({
      a: { id: playlists[a]!.playlist.id, name: playlists[a]!.playlist.name, count: keysA.size },
      b: { id: playlists[b]!.playlist.id, name: playlists[b]!.playlist.name, count: keysB.size },
      shared,
      identical: keysA.size === keysB.size && shared === keysA.size,
      order: pair,
    });
  }
  return twins.sort((x, y) => y.shared - x.shared || x.order - y.order).map(({ order: _order, ...twin }) => twin);
}

/** The reads {@link resolveHealth} makes. */
export interface HealthClient {
  getFavoriteTracks(): Promise<Track[]>;
  getFavoriteAlbums(): Promise<Album[]>;
  getFavoriteArtists(): Promise<Artist[]>;
  getUserPlaylists(): Promise<Playlist[]>;
  getPlaylistTracks(playlistId: PlaylistId): Promise<Track[]>;
  getAlbum(albumId: AlbumId): Promise<Album>;
}

/**
 * Read the library and work out its findings. A playlist or album that cannot
 * be read is reported (playlists) or left without a length (albums); a failed
 * favourites or playlist-list read propagates, as there is no report without it.
 *
 * @param options.owner the signed-in user; without it every listed playlist counts as the user's.
 */
export async function resolveHealth(client: HealthClient, options: { owner?: UserId } = {}): Promise<HealthReport> {
  const [favouriteTracks, favouriteAlbums, favouriteArtists, listedPlaylists] = await Promise.all([
    client.getFavoriteTracks(),
    client.getFavoriteAlbums(),
    client.getFavoriteArtists(),
    client.getUserPlaylists(),
  ]);
  const owners = options.owner === undefined ? undefined : new Set([options.owner]);
  const own = owners === undefined ? listedPlaylists : listedPlaylists.filter((p) => isOwnPlaylist(p, owners));
  const followed =
    owners === undefined ? [] : listedPlaylists.filter((p) => !isOwnPlaylist(p, owners)).map((p) => ({ id: p.id, name: p.name }));

  const read = await mapWithConcurrency(own, DEFAULT_CONCURRENCY, async (playlist) => {
    try {
      return { playlist, tracks: await client.getPlaylistTracks(playlist.id), error: undefined };
    } catch (error) {
      return { playlist, tracks: undefined, error: error instanceof Error ? error.message : String(error) };
    }
  });
  const playlists: HealthLibrary["playlists"] = [];
  const unread: HealthLibrary["unread"] = [];
  for (const result of read) {
    if (result.tracks !== undefined) playlists.push({ playlist: result.playlist, tracks: result.tracks });
    else unread.push({ id: result.playlist.id, name: result.playlist.name, error: result.error ?? "" });
  }

  const albumLengths = new Map<AlbumId, number>();
  for (const album of favouriteAlbums) {
    if (album.trackCount !== undefined) albumLengths.set(album.id, album.trackCount);
  }
  const library: HealthLibrary = { favouriteTracks, favouriteAlbums, favouriteArtists, playlists, unread, followed, albumLengths };
  // The most-saved part albums, compilations included (ALBUM_READS < LIST_LIMIT).
  const toRead = healthOf(library)
    .partAlbums.items.map((row) => row.albumId)
    .filter((id) => !albumLengths.has(id))
    .slice(0, ALBUM_READS);
  await mapWithConcurrency(toRead, DEFAULT_CONCURRENCY, async (albumId) => {
    try {
      const album = await client.getAlbum(albumId);
      if (album.trackCount !== undefined) albumLengths.set(albumId, album.trackCount);
    } catch {
      // the length stays unknown
    }
  });
  return healthOf(library);
}

export type { FindingKey };

const FINDING_KEYS: readonly FindingKey[] = [
  "orphans",
  "partAlbums",
  "quietArtists",
  "unfollowedArtists",
  "doubleAlbums",
  "emptyPlaylists",
  "twinPlaylists",
];

/**
 * One finding as text: its heading with the total, and up to ten lines. The
 * orphans are preceded by the line about followed playlists, when there are any.
 */
export function formatFinding(report: HealthReport, key: FindingKey): string {
  const lines: string[] = [];
  const section = <T>(finding: Listed<T>, line: (item: T) => string): string => {
    const followed = followedText(report.followed.total);
    if (key === "orphans" && followed !== "") lines.push(followed, "");
    lines.push(`${HEALTH_TITLES[key]} (${finding.total})`);
    if (finding.total === 0) lines.push("  Nothing to tidy here.");
    for (const item of finding.items.slice(0, CLI_LINES)) lines.push(`  ${line(item)}`);
    if (finding.total > CLI_LINES) lines.push(`  ... and ${finding.total - CLI_LINES} more`);
    return lines.join("\n");
  };
  switch (key) {
    case "orphans":
      return section(report.orphans, (s) => [s.artist, s.title].filter(Boolean).join(" - "));
    case "partAlbums":
      return section(report.partAlbums, (a) => `${a.artist} - ${a.title}: ${a.saved}${a.of !== undefined ? ` of ${a.of}` : ""} songs`);
    case "quietArtists":
      return section(report.quietArtists, (a) => a.name);
    case "unfollowedArtists":
      return section(report.unfollowedArtists, (a) => `${a.name}: ${a.saved} songs`);
    case "doubleAlbums":
      return section(report.doubleAlbums, (a) => `${a.artist} - ${a.title}: ${a.editions.length} editions`);
    case "emptyPlaylists":
      return section(report.emptyPlaylists, (p) => p.name);
    case "twinPlaylists":
      return section(report.twinPlaylists, (t) =>
        `${t.a.name} and ${t.b.name}: ${t.shared} songs shared${t.identical ? " (identical)" : ""}`,
      );
  }
}

function unreadText(report: HealthReport): string {
  return report.unread.length === 0
    ? ""
    : `${report.unread.length} playlists could not be read; songs only in them may be listed as in no playlist.`;
}

/** The report as text for the CLI: up to ten lines a finding. */
export function formatHealth(report: HealthReport): string {
  const parts: string[] = [];
  if (report.unread.length > 0) parts.push(unreadText(report));
  for (const key of FINDING_KEYS) parts.push(formatFinding(report, key));
  return parts.join("\n\n").trimEnd();
}

/** The CLI's fix flags. */
export type HealthFixFlag = "orphans-playlist" | "favourite-albums" | "follow-artists";

const FIX_FINDING: Record<HealthFixFlag, FindingKey> = {
  "orphans-playlist": "orphans",
  "favourite-albums": "partAlbums",
  "follow-artists": "unfollowedArtists",
};

const DRY_RUN: Record<HealthFixFlag, string> = {
  "orphans-playlist": "create the playlist",
  "favourite-albums": "add these albums to your favourites",
  "follow-artists": "follow these artists",
};

/** The ids the CLI's fix sends: every orphan, every album but the compilations, every artist with an id. */
export function fixIds(report: HealthReport, fix: HealthFixFlag): (TrackId | AlbumId | ArtistId)[] {
  return fix === "orphans-playlist"
    ? report.orphans.trackIds
    : fix === "favourite-albums"
      ? report.partAlbums.albumIds
      : report.unfollowedArtists.artistIds;
}

/** That the compilations are listed but not added; "" when none is. */
function compilationsText(report: HealthReport): string {
  const left = report.partAlbums.total - report.partAlbums.albumIds.length;
  if (left === 0) return "";
  return left === 1
    ? "1 compilation is listed but not added from the command line."
    : `${count(left, "compilation")} are listed but not added from the command line.`;
}

/**
 * What a fix flag prints before it acts: the unread playlists, the finding,
 * and, without `apply`, what the fix leaves out and that it is a dry run.
 * "Nothing to add." instead when the fix has nothing to send.
 */
export function formatFixPlan(report: HealthReport, fix: HealthFixFlag, apply: boolean): string {
  const parts = [unreadText(report), formatFinding(report, FIX_FINDING[fix])];
  if (fixIds(report, fix).length === 0) {
    parts.push("Nothing to add.");
  } else if (!apply) {
    if (fix === "favourite-albums") parts.push(compilationsText(report));
    parts.push(`(dry run -- pass --apply to ${DRY_RUN[fix]})`);
    if (fix === "orphans-playlist" && report.unread.length > 0) {
      parts.push("With --apply nothing would be created until every playlist can be read.");
    }
  }
  return parts.filter((part) => part !== "").join("\n\n");
}

/** What the CLI prints once the albums or artists fix is made. */
export function formatFixResult(report: HealthReport, fix: Exclude<HealthFixFlag, "orphans-playlist">, added: number): string {
  const done =
    added === 0
      ? "Nothing to add."
      : fix === "favourite-albums"
        ? `Added ${count(added, "album")} to your favourites.`
        : `Now following ${count(added, "artist")}.`;
  return [done, fix === "favourite-albums" ? compilationsText(report) : ""].filter((part) => part !== "").join("\n\n");
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString("en-US")} ${noun}${n === 1 ? "" : "s"}`;
}

/** What {@link commitHealth} needs of a service. */
export interface HealthFixClient {
  readonly name?: ServiceName;
  getFavoriteAlbums(): Promise<{ id: AlbumId }[]>;
  getFavoriteArtists(): Promise<{ id: ArtistId }[]>;
  addFavoriteAlbums(albumIds: readonly AlbumId[]): Promise<void>;
  addFavoriteArtists(artistIds: readonly ArtistId[]): Promise<void>;
}

export type HealthFix = { type: "favourite-albums"; albumIds: AlbumId[] } | { type: "follow-artists"; artistIds: ArtistId[] };

/** The most ids one fix takes. */
export const FIX_LIMIT = 500;

/**
 * Add the albums to the favourite albums, or follow the artists: only those
 * not already there, in one call (none when nothing is left).
 *
 * @throws {ServiceError} kind `bad-id`, before any read or write, on an empty
 *   list, more than {@link FIX_LIMIT} ids, or an id of another service.
 */
export async function commitHealth(client: HealthFixClient, fix: HealthFix): Promise<{ added: number }> {
  const ids: readonly (AlbumId | ArtistId)[] = fix.type === "favourite-albums" ? fix.albumIds : fix.artistIds;
  if (ids.length === 0) throw new ServiceError(client.name, "bad-id", "Nothing to add.");
  if (ids.length > FIX_LIMIT) throw new ServiceError(client.name, "bad-id", `Too many at once (the most is ${FIX_LIMIT}).`);
  checkAllOn(client, ids);
  const have = new Set<string>(
    (fix.type === "favourite-albums" ? await client.getFavoriteAlbums() : await client.getFavoriteArtists()).map((x) => x.id),
  );
  const fresh = [...new Set(ids)].filter((id) => !have.has(id));
  if (fresh.length === 0) return { added: 0 };
  if (fix.type === "favourite-albums") await client.addFavoriteAlbums(fresh as AlbumId[]);
  else await client.addFavoriteArtists(fresh as ArtistId[]);
  return { added: fresh.length };
}

/**
 * {@link commitHealth} for any number of ids: in batches of {@link FIX_LIMIT},
 * adding up what each added. Every id is checked before the first write.
 *
 * @throws {ServiceError} as {@link commitHealth} on an empty list or an id of
 *   another service; an error from the first batch as it is.
 * @throws {Error} `Added <n> before this failed: <message>` when a later batch fails (the rest are not sent).
 */
export async function commitHealthAll(client: HealthFixClient, fix: HealthFix): Promise<{ added: number }> {
  const ids: readonly (AlbumId | ArtistId)[] = fix.type === "favourite-albums" ? fix.albumIds : fix.artistIds;
  checkAllOn(client, ids);
  let added = 0;
  for (let at = 0; at === 0 || at < ids.length; at += FIX_LIMIT) {
    const batch = ids.slice(at, at + FIX_LIMIT);
    const part: HealthFix =
      fix.type === "favourite-albums"
        ? { type: "favourite-albums", albumIds: batch as AlbumId[] }
        : { type: "follow-artists", artistIds: batch as ArtistId[] };
    try {
      added += (await commitHealth(client, part)).added;
    } catch (error) {
      if (at === 0) throw error;
      throw new Error(`Added ${added} before this failed: ${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
  }
  return { added };
}
