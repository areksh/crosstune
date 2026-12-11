# Compare Playlists Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Compare tool that puts two playlists (or a playlist and the favourites) side by side -- summary, artists, songs, versions -- and acts on what differs through review then save.

**Architecture:** A pure feature module `src/features/compare.ts` (resolve + pure core + action builders) reusing Combine's song grouping and the artist matcher's notion of who a song is by. Reads go through a new `POST /api/compare/resolve`; removals through a new write route `POST /api/compare/remove`; adds through the existing `POST /api/commit` (same service) or the transfer review (across services). A CLI `compare` command, a web view, a sidebar group action.

**Tech Stack:** TypeScript (NodeNext, strict, `noUncheckedIndexedAccess`), Vitest, vanilla DOM bundled by esbuild. Zero runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-11-compare-playlists-design.md` (read it, including "Settled after the builder check").

## Global Constraints

- Zero runtime dependencies; relative imports end in `.js`.
- The browser never talks to a service; every read and write goes through the local server.
- Exactly two inputs; each is `{ type: "playlist", playlistId }` or `{ type: "favourites" }`. The same playlist twice is refused.
- Songs match as Combine with `matchSongs` on: same id, else ISRC, else normalised artist + title.
- Artists: main artist by `artistId` when both songs carry one, else by `normaliseArtistName`; joint artists always count, guests only with `includeGuests` (default false); guest detection is the artist matcher's (`guestArtists` plus "feat."/"ft."/"featuring"/"(with ...)" in title or version).
- Counts are in distinct songs; a removal removes every copy on that side.
- Out of step: artist in both; flagged when `|ln(ratio) - ln(median ratio)| >= ln 2`, ratio = songs in A / songs in B; nothing flagged with fewer than 3 artists in both.
- Never write to favourites, nor to a playlist the user does not own.
- Removals re-read and remove only what is still there (`commitRemovals`); never keep a plan's entry ids past a write (ADR-0016/0017).
- Each write is one History entry under tool `compare` ("Compare playlists").
- Tests use stubs and fakes only; no live calls.
- Run `npm test` and `npm run typecheck` before calling a task done.

## Review Focus

1. **A side that cannot be read** (deleted playlist, service error): resolve fails with a 4xx/502 naming which side, not a half-filled comparison. -> Task 2 test "names the side it could not read".
2. **Songs with no artist** (local files, episodes, `other` tracks): counted in songs, never as an empty-named artist row; never matched by name across sides. -> Task 1 test "songs without an artist are in Songs, not Artists".
3. **An empty side**: everything of the other side is "only in"; out of step flags nothing; overlap 0%, no division by zero. -> Task 1 test "an empty side".
4. **A duplicated song on one side** (same song twice): counts once; removing the artist or song removes both entries. -> Task 2 test "removes every copy".
5. **A side not owned, or favourites**: no write action offered for it in the page, the CLI refuses before writing, the remove route answers 403-style refusal. -> Tasks 3, 4, 5 tests.

---

### Task 1: The pure comparison core

**Files:**
- Create: `src/features/compare.ts`
- Test: `src/features/compare.test.ts`
- Modify: `src/features/combine.ts` (export the song grouping)

**Interfaces:**
- Consumes: `findDuplicateGroups`, `toDedupTrack` (`deduplicate.ts`); `normaliseArtistName` (`track-filter.ts`); `Track` (`services/model.ts`).
- Produces:
  ```ts
  // combine.ts: export the existing grouping, unchanged in behaviour
  export function groupSongs<C extends { track: Track }>(copies: readonly C[], matchSongs: boolean): C[][];

  export type CompareSide = { type: "favourites" } | { type: "playlist"; playlistId: PlaylistId };
  export interface CompareInput { label: string; side: CompareSide; tracks: readonly Track[] }
  export interface CompareOptions { includeGuests?: boolean }
  /** One song: its copies on each side (every copy, in playlist order). */
  export interface ComparedSong { a: Track[]; b: Track[]; title: string; artist?: string }
  export interface ArtistRow {
    key: string;            // "i:<artistId>" or "n:<normalised name>"
    name: string;           // as the first song spells it
    a: number; b: number;   // distinct songs on each side
    songsA: number[]; songsB: number[]; // indexes into ComparePlan.songs
    outOfStep: boolean;
  }
  export interface CompareSummary {
    songsA: number; songsB: number; onlyA: number; onlyB: number; both: number;
    overlap: number;        // both / (onlyA + onlyB + both), 0..1; 0 when empty
    artistsA: number; artistsB: number; artistsBoth: number;
    albumsA: number; albumsB: number; albumsBoth: number;
  }
  export interface ComparePlan {
    labels: [string, string]; sides: [CompareSide, CompareSide];
    songs: ComparedSong[];   // only A, only B, both, in first-seen order (A then B)
    artists: ArtistRow[];    // only A, only B, then both; each by count desc, then name
    versions: VersionPair[]; // filled by Task 2; [] here
    summary: CompareSummary;
  }
  export function compareTracks(a: CompareInput, b: CompareInput, options?: CompareOptions): ComparePlan;
  ```

- [ ] **Step 1: Export `groupSongs` from `combine.ts`** generic over any copy with a `track` (the internal `Copy` still works); run `npx vitest run src/features/combine.test.ts` -- PASS unchanged.

- [ ] **Step 2: Write the failing tests** in `compare.test.ts`, building tracks with a local `track(id, title, artist, extra?)` helper:
  - "splits songs into only A, only B and both": A = [x, y], B = [y', z] where y' has y's ISRC and another id -> `summary` `{ onlyA:1, onlyB:1, both:1, overlap: 1/3 }`; the `both` song has `a.length===1 && b.length===1`.
  - "counts a duplicated song once": A = [x, x(same id, other entry)] -> `songsA === 1`; the song's `a.length === 2`.
  - "matches main artists by id within a service": two songs by "Nova" with `artistId` `qobuz:1` and `qobuz:2` -> two artist rows, both named "Nova".
  - "matches by name when either side has no id": A "Björk" id `qobuz:1`, B "bjork" no id -> one row, `a:1, b:1`.
  - "joint artists count; guests only with includeGuests": song by "A" with `jointArtists:["B"]` and title "Song (feat. C)" -> rows A, B without the option; A, B, C with it.
  - "orders rows: only A, only B, then both, each by count then name".
  - "flags out of step": both sides share artists P (10:3), Q (10:3), R (10:1), S (4:3) -> R and S `outOfStep`, P and Q not.
  - "flags nothing with fewer than 3 shared artists": P (10:3), R (10:1) only -> none flagged.
  - "songs without an artist are in Songs, not Artists": a track with `artist: undefined` and one with `artist: "  "` -> in `songs`, no artist row, not matched to each other by name.
  - "an empty side": A empty -> `overlap 0`, every B song only in B, no flags.
  - "counts albums by albumId within a service, by artist + album title across".

- [ ] **Step 3: Run** `npx vitest run src/features/compare.test.ts` -- FAIL (module missing).

- [ ] **Step 4: Implement `compareTracks`** in `compare.ts`. Copies are `{ track, side: 0|1 }` grouped by `groupSongs(copies, true)`. A song's artist keys come from its first copy's track: main (`i:` id or `n:` name), each joint (`n:`), and with `includeGuests` the guests found as `artist-match.ts` finds them -- export that file's `guestsInTitle` as `guestNamesOf(track: MatchableTrack): string[]` (credited guests + title/version) and use it, rather than copying the regex. An artist key keyed `n:` on one side and `i:` on the other for the same normalised name merges into the `i:` row only when that name has a single id across both sides (otherwise kept apart). Median of the ratios of artists in both (even count: mean of the two middle values in log space).

- [ ] **Step 5: Run** the file -- PASS; `npm run typecheck` clean.

- [ ] **Step 6: Commit** `feat(compare): the pure comparison of two playlists`

---

### Task 2: Versions, resolve, and the action builders

**Files:**
- Modify: `src/features/compare.ts`, `src/features/compare.test.ts`

**Interfaces:**
- Consumes: Task 1; `findOtherVersions`, `toDedupTrack`; `compareQuality` (`upgrade.ts`); `mapWithConcurrency`, `DEFAULT_CONCURRENCY`; `PlaylistRemoval` (`playlist-manager.ts`); `labelOf`, `shortId`, `parseId`.
- Produces:
  ```ts
  export type VersionPair =
    | { kind: "quality"; song: number; better: "a" | "b" }   // copies in both differ in bitDepth/samplingRate
    | { kind: "version"; a: number; b: number };             // song indexes: only-A and only-B, same artist+title, other version
  export interface CompareClient {
    getFavoriteTracks(): Promise<Track[]>;
    getPlaylistTracks(id: PlaylistId): Promise<Track[]>;
    getUserPlaylists(): Promise<Playlist[]>;
  }
  export class CompareReadError extends Error { readonly side: "a" | "b" }
  export function sidesProblem(a: CompareSide, b: CompareSide): string | undefined; // same playlist twice, two favourites
  export function resolveCompare(client: CompareClient, a: CompareSide, b: CompareSide, options?: CompareOptions): Promise<ComparePlan>;
  export type Which = "a" | "b";
  /** Entries to remove from one side: every copy of the given songs there. Throws for favourites. */
  export function removalOf(plan: ComparePlan, from: Which, songs: readonly number[]): PlaylistRemoval;
  /** The songs (indexes) of the given artist rows on one side. */
  export function songsOfArtists(plan: ComparePlan, on: Which, keys: readonly string[]): number[];
  /** Track ids to add to `to`: one copy (the first) of each song from the other side, only songs `to` lacks. */
  export function copiesFor(plan: ComparePlan, to: Which, songs: readonly number[]): Track[];
  /** Make `to` like the other side: what to add and what to remove. */
  export function makeLike(plan: ComparePlan, to: Which): { add: Track[]; remove: PlaylistRemoval };
  export function formatCompare(plan: ComparePlan): string; // the CLI's report
  ```

- [ ] **Step 1: Write the failing tests:**
  - "pairs copies in both that differ in quality": A copy 16/44.1, B copy 24/96 -> `{ kind:"quality", better:"b" }`; equal or unknown quality -> no pair.
  - "pairs other versions across the sides": A "Song" by X, B "Song (Live)" by X, different ISRCs -> both stay only-in, one `{ kind:"version" }` pair.
  - "refuses the same playlist twice" and "two favourites" (`sidesProblem` strings; `resolveCompare` throws).
  - "labels each side, with the service when they differ" (as Combine: "Mix on TIDAL").
  - "names the side it could not read": B's `getPlaylistTracks` rejects -> `CompareReadError` with `side: "b"` and the service error as `cause`.
  - "removes every copy": song with two copies on A -> `removalOf(plan,"a",[i]).entries` has both `playlistTrackId`s.
  - "refuses to remove from favourites": `removalOf` on a favourites side throws.
  - "copies only what the other side lacks": `copiesFor(plan,"b",[onlyA, both])` -> only the onlyA song's track.
  - "make like": A=[x,y], B=[y,z] -> `makeLike(plan,"b")` adds x, removes z's entries.
  - "formats a report" with the summary line `"<A>: 12 songs · <B>: 8 songs · 6 in both (43%)"` and sections "Artists only in <A>", "Artists only in <B>", "Out of step", "Songs only in <A>", "Songs only in <B>".

- [ ] **Step 2: Run** -- FAIL.

- [ ] **Step 3: Implement.** `resolveCompare` reads both sides with `mapWithConcurrency(…, DEFAULT_CONCURRENCY, …)`, wrapping each read's error in `CompareReadError`, and labels as `resolveCombine` does (only call `getUserPlaylists` when a side is a playlist). Quality pairs use `compareQuality` on the best copy of each side; version pairs run `findOtherVersions` over the first copy of every only-in song.

- [ ] **Step 4: Run** -- PASS; typecheck clean.

- [ ] **Step 5: Commit** `feat(compare): versions, reading both sides and the actions`

---

### Task 3: Server routes

**Files:**
- Create: `src/server/compare-routes.ts`, `src/server/compare-routes.test.ts`
- Modify: `src/server/router.ts` (dispatch, `FOR_ALL` gets `/api/compare/resolve`, `WRITE_ROUTES` gets `"/api/compare/remove": "compare"`), `src/features/history.ts` (`TOOL_NAMES.compare = "Compare playlists"`)

**Interfaces:**
- Consumes: Task 2; `ownPlaylist`, `commitRemovals`; the router's `readId`, `isRecord`, history `journal.label`.
- Produces:
  - `POST /api/compare/resolve` body `{ a: Side, b: Side, includeGuests?: boolean }`, Side = `{ type:"playlist", playlistId }` | `{ type:"favourites" }` -> 200 `ComparePlan`; 400 on a bad body or `sidesProblem`; a `CompareReadError` maps as the router maps a service error, its message prefixed `"Could not read <label>: "`.
  - `POST /api/compare/remove` body `{ removal: { playlistId, entries: EntryId[] } }` -> 200 `{ report: RemovalReport }`; refused (as `ownPlaylist` refuses) for a playlist not owned; journal label `"Removed N songs from <name>"`. Runs under the router's write lock like other writes.
  - `/api/commit` accepts `tool: "compare"` (via `HISTORY_TOOLS`).

- [ ] **Step 1: Write the failing tests** (stub service as the other route tests do): resolve answers a plan; same playlist twice -> 400; a failing side -> error naming it; resolve works with `X-Music-Service: all`; remove on an owned playlist calls `removeTracksFromPlaylist` with the entries still present and records one history entry with tool `compare` and the label; remove on a playlist not owned is refused and writes nothing; `WRITE_ROUTES["/api/compare/remove"] === "compare"`.
- [ ] **Step 2: Run** `npx vitest run src/server/compare-routes.test.ts` -- FAIL.
- [ ] **Step 3: Implement** `compareRoutes(req, deps): Promise<ApiResponse | undefined>` and wire it in `route()` beside the combine route.
- [ ] **Step 4: Run** the file and `src/server/router.test.ts` -- PASS; typecheck clean.
- [ ] **Step 5: Commit** `feat(server): compare routes`

---

### Task 4: CLI `compare`

**Files:**
- Modify: `src/cli/args.ts`, `src/cli/args.test.ts`, `src/cli.ts` (dispatch case, help lines at the usage list and the notes)

**Interfaces:**
- Produces:
  ```ts
  export interface CompareArgs {
    a: CompareSide; b: CompareSide;      // a playlist id/link, or "favourites"
    includeGuests: boolean; json: boolean;
    removeExtraArtists?: Which;          // remove from this side the artists the other lacks
    copyMissingTo?: Which;               // copy to this side the songs it lacks
    apply: boolean;
  }
  export function parseCompareArgs(argv: readonly string[]): CompareArgs;
  ```
  Usage: `crosstune compare <a> <b> [--include-guests] [--json] [--remove-extra-artists a|b] [--copy-missing-to a|b] [--apply]`.

- [ ] **Step 1: Write the failing parser tests:** two positionals required; `favourites` accepted for either; `--remove-extra-artists c` rejected; both action flags together accepted; unknown flag rejected (same error style as `parseCombineArgs`).
- [ ] **Step 2: Run** `npx vitest run src/cli/args.test.ts -t compare` -- FAIL.
- [ ] **Step 3: Implement** the parser, then the command in `cli.ts`: resolve with the connected hub (all services when the sides differ), print `formatCompare` (or JSON). With an action: refuse a favourites side or one not owned *before any write*; without `--apply` print what would change; with it, adds first (same service: `addConfirmed`; across services: print that copying across services needs the page or `transfer`, and skip -- the CLI keeps to one service for writes), then removals via `commitRemovals`, each as one journal entry with tool `compare`. Both flags together on the same side = make like; on different sides they are applied as given.
- [ ] **Step 4: Run** tests -- PASS; typecheck clean; `npm run dev -- compare --help` lists it.
- [ ] **Step 5: Commit** `feat(cli): compare two playlists`

---

### Task 5: Page logic (DOM-free)

**Files:**
- Create: `src/ui/compare-view.ts`, `src/ui/compare-view.test.ts`
- Modify: `src/ui/tools.ts` (+ test), `src/ui/library.ts` (+ test)

**Interfaces:**
- Produces:
  ```ts
  export type CompareTab = "summary" | "artists" | "songs" | "versions";
  export interface SideFacts { owned: boolean; favourites: boolean }
  /** What may be offered: writing to a side needs an owned playlist. */
  export function writable(side: SideFacts): boolean;
  export function artistGroups(plan: ComparePlan, onlyOutOfStep: boolean): { onlyA: ArtistRow[]; onlyB: ArtistRow[]; both: ArtistRow[] };
  export function songGroups(plan: ComparePlan): { onlyA: number[]; onlyB: number[]; both: number[] };
  export function swapped(plan: ComparePlan): ComparePlan; // a <-> b everywhere, rows re-sorted
  export function summaryLine(plan: ComparePlan): string;  // same text as formatCompare's first line
  ```
  `tools.ts`: `"compare"` in `SOURCE_TOOLS` (view `compare`, label `"Compare with…"`, playlist fill sets field `compare-a` to the id) and in `NEW_TOOLS` (label `"Compare playlists"`). `library.ts` `groupActions` gains `compare: ticked.length === 2`.
- [ ] **Step 1: Write the failing tests** for each function, plus `writable({owned:false,favourites:false}) === false`, `writable({owned:true,favourites:true}) === false`, `swapped(swapped(p))` deep-equals `p`, and `groupActions` offering compare for exactly two ticked (across services) and not for one or three.
- [ ] **Step 2: Run** -- FAIL. **Step 3: Implement.** **Step 4: Run** -- PASS; typecheck.
- [ ] **Step 5: Commit** `feat(ui): compare view logic, tool and group action`

---

### Task 6: The web view

**Files:**
- Create: `src/web/views/compare.ts`
- Modify: `src/web/index.html` (`<section id="view-compare">`), `src/web/main.ts` (`VIEWS`), `src/web/library.ts` (group button "Compare" -> `#/new/compare` with both sides filled, service tab = theirs or `all`)

**Interfaces:**
- Consumes: Task 5's functions; `api()` (service per call; `all` when the sides' services differ); `reviewTransfer`/`sendPicks`/`describeTransfer` as `src/web/views/combine.ts` uses them; the never-list offer after an artist removal as Remove artists' view does it (`offerNeverAfterRemove`).

- [ ] **Step 1: Build the section**: two pickers (playlists + Favourites) with Swap and Include guests; the summary line and a stacked only-A / both / only-B bar (reuse Combine's bar styles); tabs Summary, Artists (three lists with counts, "Only out of step" filter, tick boxes), Songs (three tickable lists), Versions. Actions under each list, shown only when `writable` for the target side: "Remove from <A>", "Add to <B>" (artists: their songs from the other side), "Make <B> like <A>" in Summary. Each opens a review list (adds and removes, untickable rows kept to what is shown) and saves: removes via `POST /api/compare/remove` on the playlist's own service; adds via `/api/commit` with `tool:"compare"` (same service) or the transfer review (across). After any save, compare again (never reuse the old entry ids).
- [ ] **Step 2: Verify**: `npm run build`, then with the `run-crosstune` skill open `#/new/compare` against the fake/stub server, pick two playlists, screenshot each tab; tick two playlists in the sidebar and check Compare appears and fills both sides.
- [ ] **Step 3: Run** `npm test` and `npm run typecheck` -- clean.
- [ ] **Step 4: Commit** `feat(web): compare playlists view`

---

### Task 7: Docs

**Files:** `README.md` (a Compare section beside Combine: what each tab shows, the actions, the CLI line), `CHANGELOG.md` (`[Unreleased]` -> Added), `CLAUDE.md` (mention `compare.ts` where Combine's tools are described; the `compare` route).

- [ ] **Step 1: Write them.** **Step 2:** `npm test`, `npm run typecheck`, `npm run build` clean. **Step 3: Commit** `docs(compare): README, CHANGELOG, CLAUDE.md`
