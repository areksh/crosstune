# Compare playlists -- design

Status: draft for the user's approval, 2026-12-11.

## Why

The user built two playlists from one festival's lineup with Build from
artists: one with 10 songs per artist, one with 3. They have been pruning
artists they do not like from both, by hand, and at some point removed an
artist from only one of them; now one has artists the other lacks. They want
to put the two side by side, see which artists are in one and not the other,
and remove those extra artists -- in one go, with a review first.

They expect others to compare playlists for other reasons, so this is a
**Compare toolset**, general by design; the artist comparison is one tool in
it, not its centre.

## Goals

- Compare exactly **two** inputs: two playlists, or a playlist and the
  favourites. On one service or across services.
- Show, in tabs:
  - **Summary**: songs in each, songs only in each, songs in both, overlap
    (songs in both / songs in either, as a percentage), artists and albums
    each has and shares.
  - **Artists**: artists only in A, only in B, and in both, with their song
    count on each side. Artists in both whose counts are out of step are
    flagged (see "Out of step").
  - **Songs**: songs only in A, only in B, and in both.
  - **Versions**: songs both hold, but in a different version or quality on
    each side (A has the live take, B the studio one; A has 16-bit, B 24-bit).
- Act on what differs, always through review then save:
  - **Remove artists** from the side that has them (the user's case).
  - **Copy an artist's songs across**: the songs of the chosen artists that
    one side has, added to the other.
  - **Copy songs across**: chosen songs only in one side, added to the other.
  - **Remove songs** only in one side from that side.
  - **Make B like A**: one action that both copies A's missing songs to B and
    removes from B what A lacks, reviewed as one list of adds and removes.
    (The user liked the suggestions and asked for more; this is one.)
- **Swap** sides with one button, keeping the comparison.
- Every write is a History entry and can be undone, as every write is today.
- A CLI command that reports the comparison and can apply the two main
  actions.

## Non-goals

- Three or more inputs (can come later; every "only in A / only in B" action
  stays unambiguous with two).
- Comparing order or position.
- Keeping two playlists in step over time: that is linked playlists
  (ADR-0013). Compare is a one-off look.
- Replacing a version or quality with the other side's: Versions reports; the
  Upgrade tool already replaces copies.
- Writing to favourites: the favourites side can be compared, never edited
  (its actions are not offered).

## Anti-goals

- Removing anything not shown in the review.
- Treating two different artists who share a name as one, when the service's
  ids could tell them apart.
- A removal after Compare that hits different songs than Remove artists would
  for the same artist.

## Matching (the user's decision: ids within one service)

**Songs.** As Combine with `matchSongs` on (`src/features/combine.ts`, which
uses the deduplicator's groups): the same track id, else the same ISRC, else
the same normalised artist + title. Across services ids never match, so ISRC
then name.

**Artists.** Within one service, a song's **main artist is matched by id**
(`Track.artistId`) when both songs have one; otherwise, and across services,
by name, normalised as Remove artists does (`normaliseArtistName`: case,
accents, spacing). Services give ids for the main artist only: joint and
guest artists are matched by name, exactly as `matchArtists`
(`src/features/artist-match.ts`) does.

Which artists a song counts for is the same as Remove artists: main and joint
artists always; guests (credited, or "feat." in the title) only with
**Include guests**, which is off by default, as it is in Remove artists. So
removing an artist after comparing removes exactly the songs Remove artists
would.

An artist shown is keyed by id when every song of theirs on that side had an
id, else by normalised name; shown under the name their first song spells.

## Out of step (Artists tab)

For each artist in both, the ratio of their songs in A to in B. The playlist's
typical ratio is the median of those ratios. An artist is **out of step** when
their ratio is off the median by a factor of 2 or more either way. In the
user's pair (median 10:3), an artist cut to 1 song in B is flagged (10:1), and
one pruned to 4 in A is flagged (4:3). Shown as a filter, "Only out of step".
*(The factor of 2 is the designer's call; the builder may tune it with tests.)*

## Approaches considered

1. **A new Compare tool built on existing pieces -- chosen.** A pure
   comparison module reuses Combine's song matching and Remove artists'
   artist matching; each action hands its result to the write path that
   already does that job (removals, adds, transfers), so review, History and
   undo come with them.
2. **A Compare mode inside Combine.** Combine already counts only-first and
   shared songs. Rejected: Combine produces one new list; artist tabs and
   remove-from-the-other actions would muddle both tools, and Combine's order
   and keep options would leak into Compare.

## Shape of the build

Following the project's resolve/commit split (CLAUDE.md, "Architecture").

- **`src/features/compare.ts`** (new, pure, tested): `resolveCompare(client,
  a, b, options)` reads both inputs concurrently (`mapWithConcurrency`) and
  returns a `ComparePlan`: labels, both sides' entries (with
  `playlistTrackId`s), song groups (only A / only B / both), artist rows
  (key, name, ids, count A, count B, entries per side, out-of-step), album
  counts, version pairs, and the summary. A pure core,
  `compareTracks(a, b, options)`, does the work without I/O; tests drive it
  directly. `options.includeGuests` (default false).
- **Actions** are pure functions over the plan producing the inputs of the
  existing write paths:
  - remove artists / remove songs -> `PlaylistRemoval[]`, committed through
    `POST /api/manager/remove-artists/commit` (re-reads and removes only what
    is still there; one call per service);
  - copy songs / copy artists' songs -> track ids, committed through
    `POST /api/commit` with `{ type: "existing" }` on the same service, or the
    transfer review (`reviewTransfer`/`sendPicks`, as Combine's "Add these to")
    across services;
  - Make B like A -> both, adds first, then removes; one review list.
  After a removal of artists, the never-list offer follows the
  `offerNeverAfterRemove` setting, as in Remove artists.
- **Ownership**: remove and add are offered only on a side the user owns
  (`ownPlaylist`); favourites are never written.
- **Route**: `POST /api/compare/resolve` `{ a, b, includeGuests? }`, where each
  side is `{ type: "playlist", playlistId }` or `{ type: "favourites", service }`;
  on two services the page sends `X-Music-Service: all`, as Combine does.
  Read-only, so not in the write routes.
- **CLI**: `crosstune compare <a> <b> [--include-guests] [--json]` prints the
  summary, artist and song differences. `--remove-extra-artists a|b` and
  `--copy-missing-to a|b` plan those actions; `--apply` writes them (dry run
  otherwise, as every command). Parser in `args.ts`, tested.
- **Web**:
  - a new tool `compare` (`src/ui/tools.ts`): a playlist's tool ("Compare
    with...", the other side picked on the page) and a new-tool route
    `#/new/compare`;
  - a group action **Compare** when exactly two playlists are ticked
    (`groupActions` in `src/ui/library.ts`), across services too, like
    Combine;
  - `src/web/views/compare.ts` and its `<section id="view-compare">`: the two
    pickers with Swap, the four tabs, tickable lists, the actions with their
    review. View logic that can be pure (filters, what an action would send,
    labels) goes in `src/ui/compare-view.ts`, tested.
- **Docs**: README section, CHANGELOG under Unreleased, CLAUDE.md's tool
  mentions where they list tools.

## Constraints

- Zero runtime dependencies; NodeNext `.js` imports; strict typing.
- The browser never talks to a service; all reads and writes go through the
  local server.
- Spotify's entry ids are positional (ADR-0016/0017): a removal must re-read
  and remove what is still there, which `commitRemovals` already does. The
  plan's entry ids must not be kept or reused after a write.
- No live calls in tests; live checks only on scratch playlists named
  "... (delete me)".

## Settled after the builder check (the designer's calls)

1. **Removals are built from the compared entries.** The plan holds each
   artist row's entries per side; the action removes those `playlistTrackId`s
   (`PlaylistRemoval[]`), never re-matching by name. This is what Remove
   artists does for an artist given as a link: `matchArtists` already matches
   a main artist by id when the term carries one (`isMainArtist`). So both
   anti-goals hold: same-name artists stay apart within a service, and the
   songs removed are the songs shown.
2. **Writes are separate commits.** Each write (adds to one side, removes
   from one side) is one call and one History entry, undone on its own. Make B
   like A is one review list, saved as up to two writes, adds first. Across
   services the adds go through the transfer review; songs it cannot find are
   listed in that review and skipped, and the removals still go ahead (they
   do not depend on the adds). The result says what was added, skipped and
   removed.
3. **A new write route for Compare's removals**, `POST /api/compare/remove`,
   taking `PlaylistRemoval[]` for one playlist, checking ownership and calling
   `commitRemovals`, so History labels it "Compare: removed N songs from X"
   rather than as Remove artists. It joins the write routes. Removes on two
   services are two calls, each with its own service.
4. **Duplicates within a side count once.** Totals, overlap and artist counts
   are in distinct songs (Combine's `CombineCounts` already counts songs, not
   copies). Removing a song or an artist removes every copy of it on that
   side. Repeats inside one side are not shown; the Repeats tool does that.
5. **Out of step** is symmetric: compare log-ratios, flag when
   |log(ratio / median)| >= log 2. With fewer than 3 artists in both, nothing
   is flagged. The factor is fixed in this version (not a user setting).
6. **Versions** lists two kinds of pair: (a) songs in both whose copies
   differ in quality (by the upgrade ranking); (b) a song only in A and a song
   only in B with the same normalised artist and title but a different
   version label (`findOtherVersions` over the union). Kind (b) also stays in
   the only-in lists, marked "another version on the other side".
7. **Favourites as a side**: the actions that write to the other side (copy
   to B, Make B like A) are offered when that side is an owned playlist;
   actions that would write to favourites are hidden. Swap always works.
8. **CLI**: `--remove-extra-artists` and `--copy-missing-to` refuse
   (before any read of the other side's writes) a side that is favourites or
   not owned. Both together on one run are allowed, and mean "make like":
   adds first, then removes, as in 2.

## Left to the builder

- The exact layout of the page within the existing look (Cover glow, library
  first) and the wording of labels.
- How Versions decides "different version or quality": reuse
  `findOtherVersions` for versions and `qualityOf`/the upgrade ranking for
  quality.
- Album counts by album id within one service, by normalised album title +
  artist across services.
- Paging or virtualising long lists if a 2,000-song pair is slow to draw.
