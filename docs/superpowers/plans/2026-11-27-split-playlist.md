# Split a Playlist Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn one playlist, or the favourites, into several new playlists: one per decade, genre, artist, year added or quality, or parts of at most so many minutes or songs. The source is never changed.

**Architecture:** A pure `planSplit` groups a source's tracks into named parts; `resolveSplit` reads the source (through the `Library` the stats tool already builds) and plans; `commitSplit` creates the parts the user kept, each through the existing `createPlaylistWithTracks`, as ONE History entry. The CLI composes the two (`--apply` writes); the web page reviews between them, letting the user untick and rename parts. It is the inverse of Combine and follows the same resolve/commit shape.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, item A2.

## Global Constraints

- Zero runtime dependencies. Branch `split-playlist` (from `notifications`). No push, no merge.
- Commits are Conventional Commits (scope `split`, `cli`, `server`, `web`, `docs`) with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest, stubbed clients; no live service calls. Each test is written first and seen to fail. `npm test` and `npm run typecheck` pass before a task is done (`npm run build` too when `src/web` changed).
- The source playlist or favourites is only read: nothing is removed from it, reordered or renamed.
- Every playlist made is new and private unless the user asks for public; nothing is written without `--apply` (CLI) or the Save button (web).
- At most 50 playlists per split (`MAX_PARTS`); more than 20 (`CONFIRM_PARTS`) needs `--yes` on the CLI and a confirmation in the page.
- A split writes on the source's own service only. The never-list does not apply (a split copies what you already have).
- Logic in tested pure modules; `src/cli.ts` and `src/web/**` stay thin glue.

## Decisions made for the user (stated, not asked)

- Ways to split: `decade`, `genre`, `artist` (the top N artists by songs, default 10, then one "Other artists" part unless `--no-rest`), `year-added` (when the song was added to the playlist or favourited), `quality` (hi-res, CD quality, other), `length` (parts of at most N minutes), `count` (parts of at most N songs).
- A part is named `<source name>: <part>` (as the stats tool's "Favourites: 1990s"), or by a template with `{name}`, `{part}` and `{n}` (the part's number from 1).
- Within a part the songs keep the source's order, repeats included.
- Songs that cannot be placed go to a last part of their own ("Unknown decade", "Unknown genre", "Unknown year") rather than being left out; the report says how many.
- Genre comes from the service; only Qobuz gives one, so on TIDAL and Spotify a genre split puts everything in "Unknown genre" and the tool says so instead of making that one playlist.
- If creating one playlist fails, the ones made so far stay (they are in the History entry and can be undone) and the report names what failed.

## Review Focus

1. **A source of thousands of songs split by artist.** Expected: at most 50 playlists; over 20 asks first; never hundreds made by accident. Pinned in Task 1 and Task 2.
2. **Songs with no release date, no genre, no added date.** Expected: an "Unknown ..." part, counted, never dropped silently. Pinned in Task 1.
3. **A part longer than the service's playlist limit, or a name longer than it allows.** Expected: the service's refusal is reported for that part and the others are still made. Pinned in Task 1.
4. **A failure half way through.** Expected: what was made is reported and undoable; nothing is made twice on a retry of the same plan without the user seeing it. Pinned in Task 1 (the result lists made and failed parts).
5. **Two parts that would get the same name** (a template without `{part}`). Expected: refused before anything is made. Pinned in Task 1.
6. **A playlist that is not the user's own** as the source. Expected: allowed (it is only read); the new playlists are the user's. Pinned in Task 2.

---

### Task 1: The split itself

**Files:**
- Create: `src/features/split.ts`, `src/features/split.test.ts`

**Interfaces:**
- Consumes: `Library`, `StatsSource`, `StatsClient`, `collectLibrary`, `decadeOf`, `qualityOf`, `UNKNOWN_DECADE` from `src/features/stats.ts`; `createPlaylistWithTracks`, `PlaylistWriterClient` from `src/features/playlist-from-artists.ts`; `normaliseArtistName` from `track-filter.ts`; `fitToLength` is NOT used (length parts are cut in order, see below).
- Produces:
  ```ts
  export const SPLIT_WAYS = ["decade", "genre", "artist", "year-added", "quality", "length", "count"] as const;
  export type SplitWay = (typeof SPLIT_WAYS)[number];
  export type SplitBy =
    | { way: "decade" | "genre" | "year-added" | "quality" }
    | { way: "artist"; top: number; rest: boolean }   // top 1..50, default 10; rest default true
    | { way: "length"; minutes: number }               // 1..1440
    | { way: "count"; tracks: number };                // 1..10000
  export const MAX_PARTS = 50;
  export const CONFIRM_PARTS = 20;
  export const DEFAULT_TEMPLATE = "{name}: {part}";
  export interface SplitPart { key: string; label: string; name: string; trackIds: TrackId[]; count: number; seconds: number }
  export interface SplitPlan {
    source: string;          // the source's label
    by: SplitBy;
    parts: SplitPart[];
    /** Songs that went to an "Unknown ..." part. */
    unknown: number;
    /** Why there is nothing worth making, when so (e.g. a genre split where no song has a genre). */
    note?: string;
  }
  export function planSplit(library: Pick<Library, "label" | "tracks">, by: SplitBy, template?: string): SplitPlan;   // throws Error on a bad template or too many parts
  export function resolveSplit(client: StatsClient, source: Exclude<StatsSource, { type: "everything" }>, by: SplitBy, template?: string): Promise<SplitPlan>;
  export interface SplitChoice { name: string; trackIds: readonly TrackId[] }
  export interface SplitResult { made: { name: string; playlistId: PlaylistId; count: number }[]; failed: { name: string; error: string }[] }
  export function commitSplit(client: PlaylistWriterClient, parts: readonly SplitChoice[], options?: { isPublic?: boolean }): Promise<SplitResult>;
  export function formatSplit(plan: SplitPlan): string;   // the CLI's report
  ```

Rules:
- **decade**: `decadeOf(track.releaseDate)`; parts oldest first, `Unknown decade` last. **genre**: `track.genre`, parts by size (largest first, ties by name), `Unknown genre` last; when no track has a genre: `parts` is empty and `note` is `None of these songs has a genre: only Qobuz gives one.` **artist**: by `normaliseArtistName(track.artist)`, labelled with the first spelling met; the `top` artists by number of songs (ties by first appearance), in that order; then `Other artists` with everything else when `rest` and there is any; a song with no artist counts as other. **year-added**: the year of `track.addedAt ?? track.favouritedAt`; oldest first; `Unknown year` last; when no track has either date: empty `parts` and `note` `These songs do not say when they were added.` **quality**: `Hi-res`, `CD quality`, `Other quality` (from `qualityOf`), in that order, empty ones left out. **length**: walk the tracks in order, starting a new part whenever adding the next would pass `minutes` (a track longer than the limit is a part by itself; an unknown length counts as 4 minutes); labels `Part 1`, `Part 2`, ... **count**: the same with a number of songs.
- An empty part is never made. A split that would give one part holding everything gets `note` `Everything would go into one playlist.` and that part is still listed.
- Names: the template with `{name}` (the source's label), `{part}` (the part's label) and `{n}` (1-based). A template with none of `{part}` and `{n}` is refused: `The name template needs {part} or {n}, or every playlist would be called the same.` Two parts with the same name after templating (case-insensitive, trimmed) are refused, naming the name. An unknown `{placeholder}` is refused naming it.
- More than `MAX_PARTS` parts: `That would make <n> playlists; the most at once is 50. Choose fewer artists or longer parts.`
- `commitSplit` creates the parts in order, one `createPlaylistWithTracks` each; a part with no track ids is refused before anything is made (`"<name>" has no songs`); duplicate names among the choices are refused before anything is made; more than `MAX_PARTS` choices refused. A failure creating one part is recorded in `failed` with its message and the rest are still attempted.
- `formatSplit`: one line per part, `  <name>  <count> songs, <h:mm>`; then `<unknown> songs have no <decade|genre|year>.` when `unknown > 0`; the note when there is one.

- [ ] **Step 1: Write the failing tests** (tracks built with a small helper `t(id, { artist, releaseDate, genre, addedAt, duration, bitDepth, ... })`)

```ts
describe("planSplit", () => {
  it("splits by decade, oldest first, unknown last, keeping the source's order within a part", ...);
  //   release years 1994, 1971, undefined, 1999, 2003 -> parts "1970s" [2], "1990s" [1, 4], "2000s" [5], "Unknown decade" [3]; unknown === 1
  it("names parts from the source's label, and from a template", ...);
  //   label "Road Trip" -> "Road Trip: 1990s"; template "{n}. {part} ({name})" -> "2. 1990s (Road Trip)"
  it.each([
    ["{name}", /needs \{part\} or \{n\}/],
    ["{name} {decade}", /unknown placeholder \{decade\}/i],
  ])("refuses the template %s", ...);
  it("refuses two parts with the same name", ...);                       // artists "Air" and "AIR " cannot both exist (same key) -> construct via template "{name}" + n collision instead: count split with template "Part" is refused by the first rule; use genre labels differing only in case
  it("splits by genre, largest first, and says so when no song has one", ...);
  //   3 Jazz, 1 Soul, 1 without -> ["Jazz" (3), "Soul" (1), "Unknown genre" (1)]; none with a genre -> parts [], note "None of these songs has a genre: only Qobuz gives one."
  it("splits by artist: the top N, then the rest", ...);
  //   Air x3, Björk x2 ("bjork" spelt twice ways counts as one, labelled by the first spelling), Can x1, no artist x1; top 2 -> ["Air" (3), "Björk" (2), "Other artists" (2)]; rest false -> two parts
  it("splits by the year a song was added, falling back to when it was favourited", ...);
  it("splits by quality, leaving out empty classes", ...);
  it("cuts parts of at most N minutes, in order", ...);
  //   durations 200, 200, 200, 700, 100 s with minutes 10 -> [1,2,3] (600 s), [4] (700 s, alone), [5]; labels Part 1..3; seconds summed
  it("counts an unknown length as four minutes", ...);
  it("cuts parts of at most N songs", ...);                              // 5 songs, tracks 2 -> 2, 2, 1
  it("keeps repeats of a song as the source has them", ...);
  it("notes when everything would go into one playlist", ...);           // all 1990s -> one part, note "Everything would go into one playlist."
  it("refuses more than 50 parts, saying how many", ...);                // 51 songs, count 1 -> /That would make 51 playlists; the most at once is 50/
  it("gives no parts for an empty source", ...);
});
describe("resolveSplit", () => {
  it("reads a playlist and names the parts after it", ...);              // stub client; getUserPlaylists gives the name
  it("reads the favourites", ...);                                        // label "Favourites"
});
describe("commitSplit", () => {
  it("creates each part in order, private unless asked", ...);           // createPlaylist called with (name, { isPublic: false }) per part; made lists ids and counts
  it("goes on after a part fails, and reports it", ...);                 // second createPlaylist rejects Error("name too long") -> made has parts 1 and 3, failed [{ name, error: "name too long" }]
  it.each([
    [[{ name: "A", trackIds: [] }], /"A" has no songs/],
    [[{ name: "A", trackIds: [x] }, { name: " a ", trackIds: [y] }], /two playlists called "A"/i],
  ])("refuses %j before making anything", ...);                           // createPlaylist not called
  it("refuses more than 50 parts before making anything", ...);
});
it("formatSplit lists the parts, the unknown count and the note", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement `split.ts`. Step 4: Run; pass. Step 5: `npm test && npm run typecheck`. Step 6: Commit** -- `git commit -m "feat(split): split a playlist or the favourites into several"`

---

### Task 2: The `split` command and the routes

**Files:**
- Modify: `src/cli/args.ts` (+ test), `src/cli.ts` (a `split` command in the switch beside `combine`; `printUsage`; the header comment), `src/server/router.ts` (`POST /api/split/resolve`, `POST /api/split/commit`; `WRITE_ROUTES`), `src/server/router.test.ts`, `src/features/history.ts` (`TOOL_NAMES` gains `split: "Split"`) + its test if the list is asserted, `src/ui/writes.ts` if commit routes are listed there

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `parseSplitArgs(argv): SplitArgs` with `SplitArgs { source: { type: "favourites" } | { type: "playlist"; playlistId: PlaylistId }; by: SplitBy; template?: string; isPublic: boolean; apply: boolean; yes: boolean }`
  - CLI: `crosstune split (--favourites | --playlist <id or link>) --by <decade|genre|artist|year-added|quality|length|count> [--top N] [--no-rest] [--minutes N] [--tracks N] [--name-template <t>] [--public] [--yes] [--apply]`
  - `POST /api/split/resolve` body `{ source: { type: "favourites" } | { type: "playlist", playlistId }, by, template? }` -> 200 the `SplitPlan`; 400 `{ error }` for a bad body or a refusal from `planSplit`
  - `POST /api/split/commit` body `{ parts: [{ name, trackIds }], isPublic?: boolean }` -> 200 the `SplitResult`; recorded as one History entry with tool `split`; under the write lock like other commits

Rules: `--top` and `--no-rest` only with `--by artist`; `--minutes` required with `--by length` and refused otherwise; `--tracks` required with `--by count` and refused otherwise; exactly one of `--favourites` / `--playlist`. Without `--apply` the command prints `formatSplit` and `(dry run -- pass --apply to create these N playlists)`. With `--apply` and more than `CONFIRM_PARTS` parts and no `--yes`: nothing is made and it says `That would create N playlists; pass --yes to go ahead.` (exit code 1). After applying: `Created N playlists.` and one line per failure; exit code 1 when any failed. `--json` output: the plan, `applied`, and the result. The commit route refuses more than 50 parts, a part with no ids, ids that are not of one service, and names that are not 1 to 200 characters (400), before writing.

- [ ] **Step 1: Write the failing tests**

```ts
// args.test.ts
it.each([
  [["--playlist", "12345678", "--by", "decade"], { by: { way: "decade" } }],
  [["--favourites", "--by", "artist"], { by: { way: "artist", top: 10, rest: true } }],
  [["--favourites", "--by", "artist", "--top", "5", "--no-rest"], { by: { way: "artist", top: 5, rest: false } }],
  [["--favourites", "--by", "length", "--minutes", "80"], { by: { way: "length", minutes: 80 } }],
  [["--favourites", "--by", "count", "--tracks", "100", "--name-template", "{name} {n}", "--public", "--yes", "--apply"],
    { by: { way: "count", tracks: 100 }, template: "{name} {n}", isPublic: true, yes: true, apply: true }],
])("parseSplitArgs(%j)", (argv, expected) => expect(parseSplitArgs(argv)).toMatchObject(expected));
it.each([
  [["--by", "decade"], /--favourites or --playlist/],
  [["--favourites", "--playlist", "1", "--by", "decade"], /not both/],
  [["--favourites"], /--by is required/],
  [["--favourites", "--by", "mood"], /--by must be one of: decade, genre, artist, year-added, quality, length, count/],
  [["--favourites", "--by", "length"], /--minutes is required with --by length/],
  [["--favourites", "--by", "decade", "--minutes", "80"], /--minutes goes with --by length/],
  [["--favourites", "--by", "count"], /--tracks is required with --by count/],
  [["--favourites", "--by", "decade", "--top", "3"], /--top goes with --by artist/],
  [["--favourites", "--by", "artist", "--top", "0"], /--top must be a whole number from 1 to 50/],
  [["--favourites", "--by", "decade", "--wat"], /Unknown argument: --wat/],
])("parseSplitArgs(%j) throws", ...);

// router.test.ts (the stub service of the neighbouring combine or stats tests)
it("resolves a split of a playlist by decade", ...);                       // 200; parts named "<playlist name>: 1990s" ...
it("refuses a bad split with the reason", ...);                            // template "{name}" -> 400 with the template message; by.way "mood" -> 400
it("lets a playlist that is not the user's own be split", ...);            // owner differs -> still 200 (it is only read)
it("commits the parts as one history entry called Split", ...);            // two parts -> two playlists created; the journal has ONE entry with tool "split"
it("refuses to commit an empty part, a 51st part, or ids of two services", ...);   // 400 each; nothing created
```

- [ ] **Step 2: Run; fail. Step 3: Implement the parser and the routes. Step 4: Wire `cli.ts`** (glue: compose `resolveSplit`, `formatSplit`, the confirm rule, `commitSplit` inside the journal as the other writing commands do). **Step 5: `npm test && npm run typecheck`; pass. Step 6: Commit** -- `git commit -m "feat(cli): split command and routes"`

---

### Task 3: The page, and the docs

**Files:**
- Create: `src/web/views/split.ts`, `src/ui/split-view.ts` (+ test) for whatever the view must decide
- Modify: `src/ui/tools.ts` (`SOURCE_TOOLS` gains `"split"`; its view, label "Split"; offered for a playlist and for favourites, not for "all"), `src/ui/tools.test.ts`, `src/ui/routes.ts` (+ test) if tools are named there, `src/web/index.html` (a `<section id="view-split">`), `src/web/main.ts` (`VIEWS`, init), whatever lists a playlist's actions (`src/web/views/playlist-actions.ts`, `src/web/library.ts`) if they do not derive from `toolsFor`, `README.md` (Tools list; a Commands subsection; Web UI), `CHANGELOG.md`, `docs/superpowers/specs/2026-11-26-roadmap-design.md` (Progress row for A2)

**Interfaces:**
- Consumes: Task 2's routes; `SPLIT_WAYS`, `CONFIRM_PARTS`, `MAX_PARTS`, `SplitPlan`, `SplitResult`.
- Produces, in `src/ui/split-view.ts` (tested): `wayLabel(way: SplitWay): string` ("By decade", "By genre", "By artist", "By year added", "By quality", "Into parts of a length", "Into parts of a number of songs"); `byFrom(fields: { way: string; top: string; rest: boolean; minutes: string; tracks: string }): SplitBy` (throws with the message to show for a bad number); `partLine(part: { count: number; seconds: number }): string` (`12 songs, 0:48`); `saveLabel(n: number): string` (`Create 1 playlist` / `Create <n> playlists`, `Nothing to create` for 0).

The view (hosted on a playlist or the favourites, like the other source tools): a "Split" choice of way with the fields that way needs; **Preview**; then the parts as a list, each with a tick-box (ticked), an editable name, and `partLine`; the unknown count and the note when there are any; a "Public" tick-box; a save button labelled by `saveLabel` of the ticked parts. Saving more than `CONFIRM_PARTS` asks first (`openDialog`: `Create <n> playlists?`). After saving: `Created <n> playlists.`, any failures listed with their reason, and the library sidebar refreshed. A preview that is not saved is one of the "unsaved previews" the page asks about before reloading (follow how another tool view registers that). Everything is put into the page as text.

- [ ] **Step 1: Write the failing `src/ui` tests** (the four functions, with the strings above; `byFrom` errors: `Top must be a whole number from 1 to 50.`, `Minutes must be a whole number from 1 to 1440.`, `Songs must be a whole number from 1 to 10000.`; `toolsFor("playlist")` and `toolsFor("favourites")` include `split`, `toolsFor("all")` does not). **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass.**
- [ ] **Step 5: Build the view and its section; register the tool.**
- [ ] **Step 6: README, CHANGELOG, roadmap row.** In the manual's voice (`--` for a dash, British spelling, `npm run dev -- split ...` examples in a fenced `sh` block with a comment above each, a paragraph after it explaining the flags); state the decisions above that a user meets (unknown parts, genre on Qobuz only, the 50 and 20 limits, the source untouched, one History entry).
- [ ] **Step 7: `npm test && npm run typecheck && npm run build`; pass.**
- [ ] **Step 8: Check in the running page** (a throwaway stub server outside the repository over an in-memory fake service with a scratch playlist of a dozen songs across decades and artists, a temp `XDG_CONFIG_HOME`, the headless driver of `.claude/skills/run-crosstune/SKILL.md`; no live calls; stop every process you start): open Split on the playlist; preview by decade; rename one part and untick another; save; the new playlists exist with the songs previewed, the unticked one does not, the source is unchanged, and History shows one "Split" entry whose undo removes them. Take a screenshot of the preview.
- [ ] **Step 9: Commit** -- `git commit -m "feat(web): split a playlist from its page"`
