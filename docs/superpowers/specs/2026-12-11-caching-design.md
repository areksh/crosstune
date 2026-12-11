# Caching -- design

Status: draft for the user's approval, 2026-12-11.

## Why

crosstune feels sluggish all round, worst when opening a large playlist or
moving quickly between playlists. Measured (read-only, the user's accounts,
2026-12-11): opening a 1,393-song Qobuz playlist takes 5-6 s every time; a
172-song TIDAL playlist 4-7 s. Nothing a service answers is kept today except
Last.fm, ListenBrainz and MusicBrainz answers (a fixed 30 days).

The user's request: keep what rarely changes (a song's id, quality and other
details) for a week or a month, what changes often (an artist's most popular
songs) for about a day, show the user how long each thing is kept, and let them
change it, with sensible defaults. And their rule for playlists: **a playlist
itself stays fresh; the songs in it need not.**

## The finding that shapes it

Qobuz and TIDAL send every song's details in the same pages as the playlist's
list of songs (Qobuz `playlist/get` with `extra=tracks`; TIDAL
`/playlists/{id}/relationships/items` with the tracks included). The 5 s is
paging, not looking songs up, so caching song details alone does not make a
playlist open faster. What does: each service says when a playlist last changed
(Qobuz `updated_at`, TIDAL `lastModifiedAt`, Spotify `snapshot_id`, which
changes with every edit). If the stamp has not moved, the saved list of songs
is the playlist as it is now -- fresh -- and one quick request replaces the
whole read.

## Goals

- **Playlists open fast and stay fresh.** Opening a playlist asks the service
  only for the playlist's details; when its change stamp matches the saved
  copy, the saved songs are used; otherwise it is read in full and saved.
- **The page keeps the playlists opened this session in memory**, so going back
  and forth costs nothing, and a load the user has clicked away from is
  abandoned (its answer is ignored and does not hold up the next).
- **Song and catalogue reads are cached by kind**, each with its own time:
  song details, ISRC lookups, albums, artists, artist top songs, artist
  releases, similar artists, searches, and the fact sources' answers.
- **The times are shown and can be changed**: a Cache area in Settings and a
  `settings cache` command, with sensible defaults, a size, and a Clear button.
- Everything kept is disposable: deleting the cache folder loses nothing.

## Non-goals

- Caching the favourites or the list of playlists (no change stamp; the list
  is quick, 0.5 s for all three services).
- Offline use.
- Caching anything in the browser beyond this session's memory.
- Prefetching playlists the user has not opened.

## Anti-goals

- **A write based on a saved copy.** Removing, moving and syncing read the
  playlist fresh before writing, as now; Spotify's entry ids are positional
  (ADR-0016/0017), so a stale list could remove the wrong copy.
- **A changed playlist shown as unchanged.** Where a service's stamp is not
  reliable for every kind of edit, that service's playlists are read in full.
- A cache that can break a run: a broken or unreadable cache file is a miss,
  never an error.
- Account data in the cache: tokens, names or emails never go in it.

## Approaches considered (the user chose 3)

1. **Saved playlist checked against the service's change stamp, plus cached
   song details by kind.** Unchanged large playlists open in well under a
   second; relies on the stamps, checked live per service.
2. **Show the last copy at once, refresh behind it.** Needs no stamps, but still
   reads in full every time (first open stays slow) and shows a stale playlist
   for seconds, against "a playlist stays fresh".
3. **Both: 1 on the server, and the page keeps this session's opened playlists
   in memory and abandons superseded loads.** Chosen.

## Defaults (the designer's proposal; every one changeable)

| Kind | Kept for | Why |
|---|---|---|
| Song details (by id) | 30 days | a song's title, artists, quality rarely change |
| ISRC lookups, found | 30 days | |
| ISRC lookups, nothing found | 1 day | new releases appear |
| Albums (details and songs) | 30 days | |
| Artists (name, picture) | 7 days | |
| Artist top songs | 1 day | the user's example of what changes daily |
| Artist releases | 1 day | new releases |
| Similar artists (from a service) | 7 days | |
| Searches | 1 day | matching and imports repeat them |
| Playlists | checked against the service each open (no time) | the user's rule |
| Last.fm / ListenBrainz / MusicBrainz answers | 30 days ("not known": 7) | today's values, now shown and changeable |

A time of 0 turns that kind off. "Playable" (streamable) is part of song
details: Upgrade & repair and Library health, which act on it, read songs
fresh (see Constraints).

## Shape of the build

- **A caching layer over each service** (`src/services/cached-service.ts`),
  applied where `Accounts` wraps each adapter (`src/accounts/accounts.ts`,
  `wrap(music)`), below the gap filler, so every caller -- web, CLI, scheduled
  passes -- shares it. It serves the cached reads above, and for
  `getPlaylistTracks` checks the stamp (one `getPlaylist`). Any write through
  it to a playlist drops that playlist's saved copy before and after the write.
- **A fresh view** of the service for reads that precede writes and for tools
  that judge playability (removals, moves, sync, managed passes' writes,
  Upgrade, Library health): `fresh()` on the layer, or an option, the
  builder's choice; every such path is listed in the plan and tested.
- **Spotify's model gains the snapshot id** (`Playlist.version?: string`, or
  `updatedAt` filled from it), read by `getPlaylist`.
- **Storage**: the existing sharded disk cache (`src/sources/cache.ts`)
  generalised: a TTL per entry instead of the fixed 30/7 days, keys that keep
  their case (Spotify ids are case-sensitive), a folder per service under
  `$XDG_CACHE_HOME/crosstune/` (beside `lastfm/`, ...), and writes that cannot
  lose another process's entries (the CLI and the server may run at once:
  re-read the shard under a lock before writing, or the builder's equivalent).
  A cap on the folder's size with oldest-first pruning (default 200 MB).
- **Settings**: a `cache` section in `settings.json` (`{ days: { <kind>: n } }`,
  only what differs from the defaults), its pure model in `src/settings/` with
  validation (whole days, 0-365; 0 = off). `GET/PUT /api/cache`,
  `POST /api/cache/clear` (per kind or all), and the size.
- **Settings page**: a *Cache* area under Your data -- each kind with its time
  (a number of days, 0 = off), the size on disk, *Clear cache*; *Reset to
  defaults*.
- **CLI**: `settings cache` (show), `settings cache <kind> <days>`,
  `settings cache clear [<kind>]`.
- **The page**: `src/web/views/playlist-editor.ts` keeps the last ~10 opened
  playlists (their open answer) in memory for the page's life; reopening one
  shows it at once and checks it again behind (the stamp check makes that
  cheap); a newer open supersedes an older one (request counter, as Combine's
  view does). Any write the page makes drops that playlist from memory.
- `doctor`: a check that the cache folder is writable and its size.
- Docs: README (a Cache section), CHANGELOG, CLAUDE.md, and an ADR for the
  layer (it changes how every read is served).

## Constraints

- Zero runtime dependencies; NodeNext `.js` imports; strict typing.
- The browser never talks to a service; tokens never reach the page or the
  cache.
- Tests use fakes and a fake clock; no live calls in the suite. The stamp
  probe (below) is a live check on scratch playlists named "... (delete me)",
  deleted afterwards.

## To find out while building

- **The stamp probe, per service**: on a scratch playlist, add, remove, reorder
  and rename, reading the stamp after each. A service whose stamp misses any
  content edit is read in full (its saved copy is not used). Recorded at the
  top of the service's `service.ts` with the date, as the earlier probes are.
- Qobuz's `updated_at` is in seconds: an outside edit within the same second as
  the saved read would be missed. Accepted (crosstune's own edits drop the
  copy); noted in the ADR.

## Settled after the builder check (the designer's calls)

1. **Fresh before any write, by rule, not by list.** Every route and command
   that writes reads fresh what it writes to: the playlist it changes (all
   tools: removals, moves, dedupe, import, copy, Compare, undo and History,
   managed and tidy-up passes, sync) and the songs whose playability it judges
   (Upgrade, Library health). The plan lists the paths it found and a test
   asserts each uses the fresh view; anything added later defaults to fresh
   when it writes.
2. **A saved playlist is one entry, kept until its stamp moves.** It holds the
   whole read (entries with their song details, as the service sent them); the
   song-details time does not apply inside it. It goes when the stamp differs,
   when crosstune writes to that playlist, when it has not been opened for 90
   days, or by the size cap. *Playlists* has its own row in Settings: on/off
   (no time), and Clear.
3. **The stamp probe is the first task**, and each service's playlist saving is
   behind a per-service switch in code that the probe's result sets. Shipping
   with some services' playlists read in full is acceptable (their song and
   catalogue caching still applies). Spotify's snapshot id goes in a new
   `Playlist.version?: string`, never in `updatedAt`. No stamp = read in full.
4. **`getPlaylist` is never cached**: it is the stamp check.
5. **Per account.** The folder is per service and account
   (`services/<service>/<account id hash>/`), and signing out of or forgetting a
   service deletes that service's folders, so one account's private playlists
   are never served to another.
6. **Only the services' own calls are cached**, beneath the gap filler and the
   similar-artists source wrapper; what those derive is recomputed from cached
   parts.
7. **Times apply when read**: each entry stores when it was written, and the
   current setting decides whether it is still good, so changing a time
   applies to what is kept at once. Existing fact-source entries stay readable;
   if their format lacks a write time, they are read as written at their file's
   time, or dropped (a miss) -- no migration step either way.
8. **The page's memory holds clean server answers only**; unsaved edits keep
   today's flow (`reloadHere` asks first). A change made elsewhere (another
   tab, the CLI, a scheduled pass) shows through the check behind.
9. **One size cap over the whole cache folder**, fact sources included, default
   200 MB, changeable in the Cache area (`cache.maxMegabytes`, 10-10,000).
   Pruned oldest-used first.

## Left to the builder

- The exact kinds' keys and how each read maps to one.
- The fresh-view mechanism.
- The lock or merge strategy for shard writes.
- The Cache area's layout within the Settings page's look.
