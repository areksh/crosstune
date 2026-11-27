# Library Health Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One report on a service's library that finds what a person would tidy if they could see it: favourite songs in no playlist, albums mostly saved but not favourited, favourite artists with nothing saved, artists much saved but not followed, an album favourited in two editions, and playlists that are empty or nearly the same; with three one-step fixes.

**Architecture:** A pure `healthOf(library)` computes every finding from one read of the favourites (tracks, albums, artists) and the user's own playlists; `resolveHealth` does that read (and a bounded number of album reads for completeness) and reports what it could not read rather than failing. Fixes reuse what exists: a playlist from the orphan favourites goes through the existing playlist commit; favouriting albums and following artists go through one small commit function, as one History entry. Read-only otherwise.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, item A3.

## Global Constraints

- Zero runtime dependencies. Branch `library-health` (from `smart-rules`). No push, no merge.
- Commits are Conventional Commits (scopes `health`, `cli`, `server`, `web`, `docs`) with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest, stubs and fakes; no live service calls; each test written first and seen to fail. `npm test` and `npm run typecheck` pass before a task is done (`npm run build` too when `src/web` changed).
- The report only reads. Nothing is written without `--apply` (CLI) or a button (web); each fix is one History entry and can be undone.
- Only the user's own playlists are read and judged (a playlist is the user's when it has no owner id, the owner is the signed-in account, or it is collaborative), as the backup does; followed playlists are counted and named, not read.
- A playlist or an album that cannot be read is reported and left out of the findings; the report never fails because one read failed.
- The same song in two releases counts as one song (by id, ISRC, or artist and title with its version label, as Combine matches songs); the same artist is matched by id where both sides have one, else by normalised name.
- Logic in tested pure modules; `src/cli.ts` and `src/web/**` stay thin glue. Every process a check starts is stopped.

## Decisions made for the user (stated, not asked)

- Thresholds: an album counts as "mostly saved" with 3 or more favourite songs from it; an artist as "much saved" with 5 or more songs across the favourites and own playlists; two playlists as "nearly the same" when they have at least 5 songs each and 90% of the smaller one is in the other (identical when they hold the same songs).
- Album completeness ("7 of 12") needs the album's length; it is read for at most the 50 most-saved such albums, and shown without a total for the rest.
- Each list in the report shows at most 200 items, with the full count.
- Fixes offered: make a playlist of the favourite songs that are in no playlist; add the mostly-saved albums to the favourite albums; follow the much-saved artists. The other findings are reported with links (open the playlist, compare two in Combine); nothing is deleted from here.
- One service at a time (the service's own favourites and playlists).
- Not in this plan: songs that stopped playing (Upgrade & repair has it), duplicates inside a playlist (the Deduplicator), anything across services.

## Review Focus

1. **A very large library** (10,000 favourites, 300 playlists). Expected: one read of each playlist with the usual concurrency, linear work per finding except the playlist pairs (300 playlists are 45,000 pairs: must not be slow or huge), and bounded output. Pinned in Task 1.
2. **A playlist that cannot be read.** Expected: named under "could not be read", left out of every finding (so it is never called empty, and songs only in it are not called orphans wrongly: the report says the orphan list may be too long). Pinned in Task 1.
3. **Compilations and "Various Artists".** Expected: an album by various artists is not "an artist much saved"; an artist's count uses each track's own artist. Pinned in Task 1.
4. **A service that gives no album length or no artist ids.** Expected: findings degrade (no total; match by name), never a wrong claim. Pinned in Task 1.
5. **Pressing a fix twice, or after the library changed.** Expected: items already favourited or followed are skipped by the service or by the fix, and the result says how many were added. Pinned in Task 2.
6. **Followed playlists on Spotify** (their songs cannot be read). Expected: not read, not judged, counted. Pinned in Task 1.

---

### Task 1: The findings

**Files:**
- Create: `src/features/health.ts`, `src/features/health.test.ts`

**Interfaces:**
- Consumes: the same-song matching Combine and the Deduplicator use (`trackSignature`, ISRC normalising; find the smallest existing helper and reuse it), `normaliseArtistName`, the album-title normalising in `src/features/deduplicate.ts` (`normalise`), `mapWithConcurrency` / `DEFAULT_CONCURRENCY`, the model types.
- Produces:
  ```ts
  export const PART_ALBUM_MIN = 3; export const UNFOLLOWED_MIN = 5;
  export const TWIN_SHARE = 0.9; export const TWIN_MIN_TRACKS = 5;
  export const LIST_LIMIT = 200; export const ALBUM_READS = 50;
  export interface HealthLibrary {
    favouriteTracks: Track[]; favouriteAlbums: Album[]; favouriteArtists: Artist[];
    playlists: { playlist: Playlist; tracks: Track[] }[];              // own playlists that were read
    unread: { id: PlaylistId; name: string; error: string }[];
    followed: { id: PlaylistId; name: string }[];                      // not the user's: not read
    albumLengths: ReadonlyMap<AlbumId, number>;                        // what is known of albums' lengths
  }
  export interface Listed<T> { total: number; items: T[] }             // items: at most LIST_LIMIT
  export interface HealthReport {
    counts: { favouriteTracks: number; favouriteAlbums: number; favouriteArtists: number; playlists: number; followed: number };
    orphans: Listed<{ id: TrackId; title: string; artist?: string; album?: string }> & { trackIds: TrackId[] };   // trackIds: all of them, for the fix
    partAlbums: Listed<{ albumId: AlbumId; title: string; artist: string; saved: number; of?: number }>;
    quietArtists: Listed<{ id: ArtistId; name: string }>;
    unfollowedArtists: Listed<{ id?: ArtistId; name: string; saved: number }>;
    doubleAlbums: Listed<{ title: string; artist: string; editions: { albumId: AlbumId; version?: string; releaseDate?: string }[] }>;
    emptyPlaylists: Listed<{ id: PlaylistId; name: string }>;
    twinPlaylists: Listed<{ a: { id: PlaylistId; name: string; count: number }; b: { id: PlaylistId; name: string; count: number }; shared: number; identical: boolean }>;
    unread: { id: PlaylistId; name: string; error: string }[];
  }
  export function healthOf(library: HealthLibrary): HealthReport;
  export interface HealthClient { /* the reads below */ }
  export function resolveHealth(client: HealthClient, options?: { owner?: UserId }): Promise<HealthReport>;
  export function formatHealth(report: HealthReport): string;
  ```

Rules:
- **orphans**: favourite tracks that are in none of the read playlists (same song). Order: as favourited. Songs that are not songs (`Track.other`) are left out.
- **partAlbums**: albums (by `albumId` of favourite tracks) with `PART_ALBUM_MIN` or more distinct favourite tracks, that are not among the favourite albums (by id, or by the same normalised title and artist); most saved first; `of` from `albumLengths` when known; an album whose `of` is known and equals `saved` is still listed (all its songs are favourites but the album is not).
- **quietArtists**: favourite artists none of whose songs is in the favourite tracks or the read playlists (by id, else name); alphabetical.
- **unfollowedArtists**: artists (each track's own main artist; a blank artist and the names `Various Artists`, `Various`, `VA` ignoring case are skipped) with `UNFOLLOWED_MIN` or more distinct songs across the favourite tracks and read playlists, who are not favourite artists; most saved first; `id` when a track gave one.
- **doubleAlbums**: favourite albums sharing a normalised title and artist (edition and remaster words dropped, as the Deduplicator normalises); two or more editions; alphabetical by artist then title.
- **emptyPlaylists**: read playlists with no tracks.
- **twinPlaylists**: pairs of read playlists with `TWIN_MIN_TRACKS` or more songs each where the songs shared are at least `TWIN_SHARE` of the smaller one; `identical` when both hold exactly the same songs; most shared first. It must not compare every pair song by song: index songs to the playlists that hold them and count co-occurrences, so the work is proportional to the songs and their sharing, not to pairs times songs.
- Each `Listed` has the full `total` and the first `LIST_LIMIT` items.
- `resolveHealth`: reads the three favourites lists and the playlist list; own playlists (by `owner`, as the constraint says; without `owner` every listed playlist counts as own) are read with `mapWithConcurrency`, a failure going to `unread`; the others go to `followed` unread; then, for the `ALBUM_READS` most-saved part albums whose length is not known from the favourite albums or the tracks, reads the album for its `trackCount` (a failure just leaves `of` unknown).
- `formatHealth`: a heading per finding with its total, up to 10 lines each for the CLI (`... and N more`), `Nothing to tidy here.` under a finding with none; when `unread` is not empty, a first line `N playlists could not be read; songs only in them may be listed as in no playlist.`

- [ ] **Step 1: Write the failing tests** (a small `lib(overrides)` helper building a `HealthLibrary`)

```ts
it("finds favourite songs that are in no playlist, counting another release of a song as the same", ...);
it("does not call a song an orphan when only its id differs but its ISRC is in a playlist", ...);
it("leaves episodes, videos and local files out of the orphans", ...);
it("finds albums with three or more favourite songs that are not favourite albums, most saved first, with the length when known", ...);
it("does not list an album that is a favourite under another edition's id", ...);          // same normalised title and artist
it("finds favourite artists with nothing saved, by id and by name", ...);
it("finds artists with five or more songs who are not followed, and skips Various Artists and blank names", ...);
it("counts an artist's songs across favourites and playlists once each", ...);
it("finds an album favourited in two editions", ...);                                       // "Blue Train" and "Blue Train (Remastered 2012)"
it("finds empty playlists", ...);
it("finds identical and nearly identical playlists, and not ones that merely overlap", ...); // 10/10 identical; 9 of 10 shared -> listed; 5 of 10 -> not; a 4-song playlist is ignored
it("pairs 300 playlists of 30 songs quickly", ...);                                         // under 500 ms; a handful of twins found
it("caps each list at 200 and keeps the total", ...);
it("keeps every orphan's id for the fix, beyond the 200 shown", ...);
describe("resolveHealth", () => {
  it("reads own playlists only, and names the followed ones", ...);                         // getPlaylistTracks never called for another owner's
  it("reports a playlist that cannot be read and goes on", ...);
  it("reads album lengths for the most-saved part albums only, at most 50", ...);
  it("goes on when an album cannot be read", ...);
});
it("formatHealth says what could not be read first, and 'Nothing to tidy here.' where a finding is empty", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass. Step 5: `npm test && npm run typecheck`. Step 6: Commit** -- `git commit -m "feat(health): what a library has that wants tidying"`

---

### Task 2: The `health` command and the routes

**Files:**
- Modify: `src/features/health.ts` (+ test) for the commit function, `src/cli/args.ts` (+ test), `src/cli.ts` (a `health` command in the switch beside `stats`; `printUsage`; the header comment), `src/server/router.ts` (`POST /api/health`, `POST /api/health/apply`; `WRITE_ROUTES`) + test, `src/features/history.ts` (`TOOL_NAMES` gains `health: "Library health"`), `src/ui/writes.ts` if commit routes are listed there

**Interfaces:**
- Produces:
  - `commitHealth(client, fix: { type: "favourite-albums"; albumIds: AlbumId[] } | { type: "follow-artists"; artistIds: ArtistId[] }): Promise<{ added: number }>` in `src/features/health.ts`: refuses an empty list and more than 500 ids; checks every id is on the client's service before writing; adds only ids not already favourite (it reads the current favourites of that kind first) and answers how many it added.
  - `parseHealthArgs(argv): HealthArgs` with `{ fix?: "orphans-playlist" | "favourite-albums" | "follow-artists"; name?: string; isPublic: boolean; apply: boolean }`
  - CLI: `crosstune health [--orphans-playlist [--name <name>] [--public] | --favourite-albums | --follow-artists] [--apply]`
  - `POST /api/health` -> 200 the `HealthReport`; `POST /api/health/apply` body `{ type: "favourite-albums", albumIds } | { type: "follow-artists", artistIds }` -> 200 `{ added }`, one History entry with tool `health`, under the write lock; a malformed body is a 400.

Rules: without a fix flag the command prints `formatHealth` (and `--json` the report). With a fix flag and no `--apply`: the report's relevant part and `(dry run -- pass --apply to ...)`. `--orphans-playlist --apply` creates a private playlist named `Favourites in no playlist` (or `--name`) with the orphan songs, through the existing helper the other commands use to create a playlist with tracks; `--favourite-albums --apply` and `--follow-artists --apply` call `commitHealth` with every item the report found (all of them, not the 200 shown: the report must carry the ids the fix needs; add `albumIds` / `artistIds` beside `partAlbums` / `unfollowedArtists` as `orphans` has `trackIds`). Each prints `Added <n> ...` (and `Nothing to add.` for none). `--name` and `--public` only with `--orphans-playlist`. The page makes the orphans playlist through the existing `/api/commit`.

- [ ] **Step 1: Write the failing tests** (`commitHealth`: adds only what is not already favourite; refuses an empty list, 501 ids, an id of another service, before any write; the parser's accepted forms and refusals; the routes: the report; an apply as one History entry called "Library health"; a malformed body 400; nothing written on a refusal).
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Wire `src/cli.ts`. Step 5: `npm test && npm run typecheck`; pass. Step 6: Commit** -- `git commit -m "feat(cli): health command and routes"`

---

### Task 3: The page, and the docs

**Files:**
- Create: `src/web/views/health.ts`, `src/ui/health-view.ts` (+ test)
- Modify: `src/ui/tools.ts` (+ test) (`SOURCE_TOOLS` gains `"health"`, view `health`, label `Library health`, offered for "all playlists" of a service only), `src/ui/routes.ts` (+ test) if needed, `src/ui/ask.ts` (+ test) (the word `health`), `src/web/index.html` (`<section id="view-health">`), `src/web/main.ts`, `README.md` (Tools list; a Commands subsection; Web UI), `CHANGELOG.md`, the roadmap's Progress table

**Interfaces:**
- Produces, in `src/ui/health-view.ts` (tested): `headline(report): string` (`Nothing to tidy.` or `<n> things to look at.` counting findings that are not empty); `sectionTitle(key, total): string` (`Favourite songs in no playlist (12)`, `Albums mostly saved but not favourited (3)`, `Favourite artists with nothing saved (2)`, `Artists you save a lot but do not follow (4)`, `Albums favourited in two editions (1)`, `Empty playlists (1)`, `Playlists that are nearly the same (2)`); `albumLine(item)` (`<artist> -- <title>: 7 of 12 songs` / `...: 7 songs`); `twinLine(item)` (`<a> and <b>: the same 30 songs` / `<a> (30) and <b> (32): 28 songs in common`); `moreLine(total, shown)` (`and <n> more` or `""`).

The view (hosted on a service's "All playlists", like Library stats): **Check my library** runs the report; then the headline, the unread warning when there is one, and a section per finding that is not empty, each a list (at most 200, then `moreLine`), with: orphans -> the existing "save to a playlist" controls the other tools use (new playlist, name prefilled `Favourites in no playlist`, public tick) through `/api/commit`; part albums -> **Add these albums to my favourites** (`/api/health/apply`); unfollowed artists -> **Follow these artists**; twin playlists -> a **Compare** link per pair opening Combine on the two; empty playlists and the playlists of other sections link to the playlist's page. After a fix: its result line (`Added <n> ...`) and the report is run again. Everything as text.

- [ ] **Step 1: Write the failing `src/ui` tests. Step 2: Run; fail. Step 3: Implement the module, the view and the registration. Step 4: Run; pass.**
- [ ] **Step 5: README, CHANGELOG, roadmap row**, in the manual's voice, each sentence checked against the code (the thresholds, what is and is not read, the three fixes, one History entry each).
- [ ] **Step 6: `npm test && npm run typecheck && npm run build`; pass.**
- [ ] **Step 7: Check in the running page** (a throwaway stub server outside the repository over an in-memory fake service built to show each finding at least once, a temp `XDG_CONFIG_HOME`, the headless driver of `.claude/skills/run-crosstune/SKILL.md`; no live calls; stop every process you start): each section appears with the right count; **Add these albums** adds them and the section is gone after the re-run; the orphans playlist is created with the songs listed; History shows the entries. One screenshot.
- [ ] **Step 8: Commit** -- `git commit -m "feat(web): library health on a service's page"`
