# ADR-0023: Caching what the services answer

- Status: accepted
- Date: 2026-12-11

## Context

crosstune read everything from the services every time: opening a 1,393-song
Qobuz playlist took 5-6 seconds on every open, a 172-song TIDAL one 4-7. Qobuz
and TIDAL send every song's details in the pages of a playlist's songs, so the
time is paging, not looking songs up: caching song details alone does not
help. The user asked for song facts to be kept for a week or a month and fast
changing answers (an artist's top songs) for about a day, with the times shown
and changeable, and set one rule: a playlist itself stays fresh.

## Decision

- **A caching layer over each service** (`src/services/cached-service.ts`),
  applied where each connected service is wrapped, beneath the gap filler, so
  the web UI, commands and scheduled passes share it. Catalogue reads are kept
  by kind (song details, ISRC lookups found and not found, albums, artists, top
  songs, releases, similar artists, searches), each for the user's time in
  whole days (0 turns it off), with the times applied when an entry is read,
  so a change applies at once. The playlist itself, the user's playlists and
  favourites, and every write go straight to the service.
- **A playlist's songs are kept against its change mark.** `getPlaylist` (never
  cached) gives the service's mark -- Qobuz's `updated_at`, TIDAL's
  `lastModifiedAt` -- with the number of songs; while it matches the saved
  copy's, the copy is the playlist as it is. Probed live on 2026-12-11: both
  move with every add, move, removal and rename. Spotify's `snapshot_id`, as a
  read reports it, moves only on a rename, so Spotify's playlists are always
  read whole (`STAMP_TRUSTED`). Qobuz's mark is in whole seconds: an edit
  elsewhere in the same second as our read would be missed until the next
  change. Writes through the connected services (the web UI, jobs, linked
  playlists, the multi-service commands) drop the copy; the older Qobuz-only
  commands do not go through the layer and rely on the mark like an outside
  edit.
- **Fresh by default.** A saved copy is used only inside `withSavedPlaylists`
  (an `AsyncLocalStorage` context that passes through every wrapper), which
  only views that show a playlist enter: opening it and Compare's resolve.
  Every other read, and so every read that leads to a write, reads the
  playlist whole; a tool added later is fresh without doing anything.
  Spotify's entry ids are positional (ADR-0016), so a write must never act on
  a copy. Whatever judges whether songs play runs in `withFreshSongs`, which
  reads every kind fresh (songs come from searches and albums too): Upgrade &
  repair, Library health, and the checks inside matching (a remembered match),
  linked-playlist sync (a song gone from one copy) and snapshot restore. The
  page bundle, which imports some of these modules without running them, maps
  `node:async_hooks` to a stand-in (`src/web/shims/`).
- **Per account, disposable.** Kept under
  `$XDG_CACHE_HOME/crosstune/services/<service>/<sha256 of the account id>/`
  (256 shards, written per shard in one go for a batch of ISRCs; each saved
  playlist a file of its own);
  signing out or forgetting a service removes its folders, so one account's
  private playlists are never served to another. A cache file that cannot be
  read is a miss; one that cannot be written only makes crosstune slower.
  Shard writes re-read the shard under a lock, so the server and a command
  never lose each other's entries.
- **Shown and changed by the user**: the `cache` section of `settings.json`
  (only what differs from the defaults), `GET/PUT /api/cache`, reset and
  clear, the Settings page's Cache area, `settings cache`, and a `doctor`
  line. The fact sources' 30/7-day times (ADR-0021, ADR-0022) become two of
  these kinds. One size limit (default 200 MB) covers the whole cache folder,
  pruned least recently written first at `serve` start and after each
  scheduled pass.
- **The page** keeps the playlists opened since it loaded (ten) and shows one
  at once when the user goes back to it, then checks it behind; any write the
  page makes forgets them all, and a change found under unsaved edits is
  announced, never applied over them.

## Consequences

- Opening an unchanged Qobuz or TIDAL playlist costs one small request
  (measured: 4.9 s to 0.3 s for 1,393 songs); Spotify playlists do not gain.
- Song details shown may be up to their kept time old (a changed title,
  quality or availability) unless the kind is set lower; the tools that act on
  availability do not use them.
- A new read on `MusicService` passes straight through until it is added to
  the layer's table; a new write whose name holds "Playlist" drops a copy by
  itself.
