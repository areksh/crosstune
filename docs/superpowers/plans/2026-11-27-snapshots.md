# Snapshots and Restore Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** crosstune keeps versions of every playlist and of the favourites, so a person can see what changed (and what changed outside crosstune), and put a playlist back as it was, or bring a deleted one back.

**Architecture:** A scheduled upkeep pass reads each connected service's own playlists and favourites and stores, per list, a new version only when its name or its songs changed. Versions are plain files under the config folder, thinned with age. A pure `diffVersions` compares two versions by song (never by a stored entry id). Restore is a resolve/commit tool like the others: resolve builds a reviewable plan from the playlist as it is now to the chosen version; commit writes it through the journal, so it is one History entry and can be undone.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, item C1; ADR-0016 and ADR-0017 (entry ids are positional on Spotify: nothing may treat a stored entry id as identifying a copy over time); ADR-0019 (notices); ADR-0020 (what a pass may read and write; upkeep).

## Global Constraints

- Zero runtime dependencies. Branch `snapshots` (from `import-formats`). No push, no merge.
- Commits are Conventional Commits (scopes `snapshots`, `cli`, `server`, `web`, `docs`) with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest, stubs, fakes and temp directories; no live service calls; each test written first and seen to fail (record the failing run). `npm test` and `npm run typecheck` pass before a task is done (`npm run build` too when `src/web` changed).
- Snapshots are OFF until switched on. With them off a pass reads nothing more than it does today and no snapshot file is made (ADR-0020).
- Capturing only READS the services. Nothing is ever written to a service except by Restore's commit, which the person asked for after seeing the plan.
- A version stores songs, in order, and the playlist's name: track ids plus what names a song that later vanishes (title, artist, album, ISRC). It never stores an entry id, and nothing compares or restores by one (ADR-0016, ADR-0017).
- A read that fails, or a service that answers with an empty list where there were songs, must never be recorded as "the playlist is now empty" nor as "the playlist was deleted": a version is kept only from a read that succeeded, and a playlist is called deleted only after the service's list of playlists was read in full and did not have it on two passes in a row.
- Only the user's own playlists are captured (the rule the backup and Library health use); followed ones are not.
- Capturing never makes a pass fail, and a pass's own result, exit code and notifications are as they were (as `runUpkeep` and `notifyAfterPass` are guarded).
- Restore's commit is one History entry, undoable, under the write lock; it refuses when the playlist changed since the plan was made.
- No token, address or account name in a snapshot file; files are written 0600 in a folder 0700, atomically.
- Logic in tested pure modules; `src/cli.ts` and `src/web/**` stay thin glue. Every process a check starts is stopped.

## Decisions made for the user (stated, not asked)

- No live probe was made for a cheap "unchanged since" marker on any service (the spec asks for one before the design is final): every capture reads every list. The store is written so a marker can be used later without changing the files.
- When on, a capture runs once a day (04:30 by default, after the backup), and can be run at once (`snapshots now`, a button).
- Kept: every version for 7 days, then one a day up to 60 days, then one a week up to a year; the newest version of a list is always kept, and so is the last version of a deleted playlist, for a year.
- Favourites are captured as three lists a service (tracks, albums, artists): what was added and removed is shown; favourite TRACKS can be restored (added back, taken out); albums and artists are shown only.
- "Changed outside crosstune": a list whose songs or name changed between two versions while History holds no entry that wrote to it in between. It is listed on the Library page and by `snapshots list`; as a notification it is its own event, `outside`, OFF by default (people change their playlists in the apps every day).
- A song that the service no longer has under the same id is looked for by ISRC, then by artist and title, when restoring; what cannot be found is listed and left out.
- Restore puts the playlist's SONGS and ORDER back, and its name; not its description, cover or visibility.

## Review Focus

1. **A bad read stored as truth.** A rate limit half-way, a service outage, Spotify answering an empty page. Expected: no version from it, no "deleted", the previous version stays the newest, and the next good pass carries on. Pinned in Task 2.
2. **Restore removing more than shown.** The playlist changed between the preview and the commit; a song appears twice; the version has a song the playlist has under another id. Expected: commit refuses a stale plan; copies are counted, not sets; the plan shows every add, remove and move it will make. Pinned in Task 3.
3. **Growth.** 300 playlists of 500 songs, changed daily, for a year. Expected: bounded by the thinning; a capture that changes nothing writes nothing; reading the versions of one playlist does not read every file. Pinned in Tasks 1 and 2.
4. **Spotify's positional entry ids.** Expected: no stored entry id anywhere in a version, a diff or a restore plan; removals are by song with a count. Pinned in Tasks 1 and 3.
5. **Two processes.** A cron pass and the `serve` ticker capturing at once; a restore while a capture runs. Expected: one capture at a time (a lock), version files never half-written, a restore's write under the existing write lock. Pinned in Task 2.

---

### Task 1: Versions, thinning, the diff, and the store

**Files:**
- Create: `src/snapshots/model.ts`, `src/snapshots/thin.ts`, `src/snapshots/diff.ts` (+ tests), `src/cli/snapshot-store.ts` (+ test)

**Interfaces:**
- Produces:
  ```ts
  // model.ts
  export type ListKind = "playlist" | "favourite-tracks" | "favourite-albums" | "favourite-artists";
  export interface ListKey { service: ServiceName; kind: ListKind; id: string }      // id: the playlist's tagged id; "" for a favourites list
  export interface SongInfo { title?: string; artist?: string; album?: string; isrc?: string }
  export interface Version { at: string; name: string; ids: string[]; /** set on the version that records the list was gone */ deleted?: true }
  export interface ListHistory { key: ListKey; versions: Version[]; /** every id any kept version names */ songs: Record<string, SongInfo> }
  export function sameContent(a: Version, b: { name: string; ids: readonly string[] }): boolean;
  export function addVersion(history: ListHistory | undefined, key: ListKey, read: { at: string; name: string; ids: string[]; songs: Record<string, SongInfo> }): { history: ListHistory; added: boolean };
  export function markDeleted(history: ListHistory, at: string): ListHistory;
  // thin.ts
  export const KEEP = { allDays: 7, dailyDays: 60, weeklyDays: 365 } as const;
  export function thin(history: ListHistory, now: Date): ListHistory;                 // drops versions by the rule; drops songs no kept version names
  // diff.ts
  export interface VersionDiff {
    renamed?: { from: string; to: string };
    added: { id: string; info?: SongInfo; count: number }[];
    removed: { id: string; info?: SongInfo; count: number }[];
    /** a removed id and an added id that are the same song (same ISRC): the service swapped one for the other */
    swapped: { from: string; to: string; info?: SongInfo }[];
    moved: number;                     // songs in both whose relative order changed
    same: boolean;
  }
  export function diffVersions(before: Version, after: Version, songs: Record<string, SongInfo>): VersionDiff;
  export function formatDiff(diff: VersionDiff): string;
  // snapshot-store.ts
  export interface SnapshotStore {
    load(key: ListKey): ListHistory | undefined;
    save(history: ListHistory): void;
    keys(service?: ServiceName): ListKey[];
    remove(key: ListKey): void;
    removeService(service: ServiceName): void;
  }
  export function fileSnapshotStore(dir?: string): SnapshotStore;
  ```
  One file a list under `snapshots/<service>/` in the config folder, named from the kind and a safe form of the id; folder 0700, files 0600, written by temp file and rename; a file that cannot be parsed is reported by `load` throwing (never read as "no history", which would start it afresh and thin nothing).

Rules:
- A version is added only when `sameContent` is false against the newest version (name and the ordered ids); `added` says which.
- Copies count: a playlist may hold a song twice. `added` / `removed` in a diff are per id with how many more or fewer copies; an id whose count did not change is neither.
- `swapped`: a removed id and an added id whose `songs` entries have the same ISRC (ignoring case and hyphens) are reported once as swapped and taken out of added and removed (count for count).
- `moved`: among the songs in both, the number not on a longest common subsequence of the two orders (so moving one song counts one, not everything after it).
- `thin`: the newest version always stays; a `deleted` version stays until it is a year old; within each age band the LATEST version of each day (or ISO week) stays.

- [ ] **Step 1: Write the failing tests**

```ts
it("adds a version only when the name or the ordered songs changed", ...);
it("keeps the songs' names for every id a version holds", ...);
it("diff: added, removed and renamed, counting copies", ...);              // [a,a,b] -> [a,b,c]: removed a x1, added c x1
it("diff: a service swapping one id for another with the same ISRC is a swap, not a removal and an addition", ...);
it("diff: moving one song is one move", ...);                              // [a,b,c,d,e] -> [b,c,d,e,a]: moved 1
it("diff: 2,000 songs reversed is computed in under a second", ...);
it("diff: identical versions are the same", ...);
it("thin: keeps everything for 7 days, one a day to 60, one a week to a year, nothing older; always the newest", ...);
it("thin: keeps the last version of a deleted list for a year, and drops songs no version names", ...);
it("thin: 365 daily versions thin to at most 7 + 53 + 44", ...);
it("the store round-trips a list, lists its keys, and writes nothing readable by others", ...);
it("the store throws for a file it cannot parse, and never for one that is missing", ...);
it("a stored version holds no entry id", ...);                             // a schema check on what save writes
it("formatDiff says each kind of change in a line", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass. Step 5: `npm test && npm run typecheck`. Step 6: Commit** -- `git commit -m "feat(snapshots): versions of a list, thinned with age, and what changed between two"`

---

### Task 2: Capturing, on a schedule

**Files:**
- Create: `src/snapshots/capture.ts`, `src/snapshots/pass.ts`, `src/snapshots/settings.ts`, `src/snapshots/outside.ts` (+ tests), `src/cli/snapshots-state-store.ts` (+ test)
- Modify: `src/settings/` or the settings store's sections for `snapshots` (as the backup's settings are kept), `src/notify/model.ts` + `notices.ts` + `src/ui/notify-view.ts` (event `outside`, off by default; the notice) (+ tests), `src/cli/pass-facts.ts` (the fact), `src/cli/args.ts` + `src/cli.ts` (`snapshots [show] | on | off | now | list [<playlist>] | diff <playlist> [<version> [<version>]]`; the pass's call; `forget <service>` removes that service's snapshots), `src/cli/doctor-probes.ts` `KEPT_FILES` / folders (the new files, with their cost phrase)

**Interfaces:**
- Consumes: Task 1; `isOwnPlaylist` (`src/features/import-export.ts`); the schedule helpers the backup uses (`src/backup/plan.ts` `isDue`); the journal's entries (`HistoryEntry.ops`); `mapWithConcurrency`.
- Produces:
  ```ts
  // capture.ts
  export interface CaptureClient { /* getUserPlaylists, getPlaylistTracks, getFavoriteTracks, getFavoriteAlbums, getFavoriteArtists, account() */ }
  export interface CaptureOutcome { service: ServiceName; ok: boolean; read: number; changed: number; deleted: number; failed: { key: ListKey; error: string }[]; error?: string }
  export function captureService(client: CaptureClient, store: SnapshotStore, state: ServiceSeen, now: Date): Promise<{ outcome: CaptureOutcome; seen: ServiceSeen }>;
  // ServiceSeen: per playlist id, how many passes in a row the full list of playlists was read without it
  // pass.ts
  export function runSnapshots(deps: SnapshotsDeps, jobsStatus?: string, memo?: object): Promise<void>;     // never throws; nothing when off, not due, or the pass was busy
  // outside.ts
  export function changedOutside(history: ListHistory, entries: readonly HistoryEntry[]): { at: string; previous: string }[];   // versions with no History entry writing to this list since the version before
  ```

Rules:
- A list is read, then `addVersion`; a read that throws goes to `failed` and stores nothing for that list; when the service's list of playlists itself could not be read, nothing of that service is captured or marked deleted this pass.
- An empty read of a list whose newest version has songs is NOT stored on the first pass that sees it: it is stored only when the next pass reads it empty again (a `pendingEmpty` mark in the state). (A person who really emptied a playlist gets the version a day late.)
- Deleted: a playlist with a history that is absent from a fully read list of playlists on two passes in a row gets a `deleted` version.
- One capture at a time across processes (a lock file taken with `tryAcquireLock`; a pass that cannot take it skips capturing).
- The state (`snapshots-state.json`): when a capture last ran, each service's outcome, `seen` and `pendingEmpty`; changed through an atomic update under a lock.
- After a capture every changed list is thinned.
- The notice: one `outside` notice a pass, naming up to three lists and how many more, built from `changedOutside` for the versions this pass added; sent only when the event is on.
- CLI: `snapshots` shows whether it is on, when it last ran and what it holds; `on` / `off`; `now` captures at once (it needs the services connected: it runs as `run-due` connects, from what is saved); `list` shows every list with its number of versions and the date of the newest, marking those changed outside crosstune; `list <playlist>` shows that playlist's versions; `diff <playlist> [<v1> [<v2>]]` prints `formatDiff` between two versions (by date-time or by a number counted back from the newest: `1` is the one before the newest), defaulting to the two newest.

- [ ] **Step 1: Write the failing tests** (capture: a first pass stores a version of each own list and none of a followed one; a second pass with nothing changed writes nothing (a counting store); a changed list gets a version; a failed list read stores nothing and is reported; a failed playlists read captures nothing and deletes nothing; an empty read is held back one pass, stored on the second; a playlist gone on one pass is not deleted, on two it is; `changedOutside` with and without a History entry in between, and for a managed playlist's own writes; `runSnapshots` over several passes with a fake clock: off -> nothing read; on and not due -> nothing; due -> captured once that day; a busy pass -> nothing; a throwing client -> a warning, no throw, the pass's result untouched; two overlapping captures -> one runs; the parser's forms; `forget` removes a service's snapshots).
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Wire. Step 5: `npm test && npm run typecheck`; pass. Step 6: Commit** -- `git commit -m "feat(snapshots): capture every list on a schedule, and say what changed elsewhere"`

---

### Task 3: Restore, and the routes

**Files:**
- Create: `src/features/restore-version.ts` (+ test), `src/server/snapshot-routes.ts` (+ test)
- Modify: `src/cli/args.ts` + `src/cli.ts` (`snapshots restore <playlist> [<version>] [--apply] [--as-new [--name <name>]]`), `src/server/router.ts` (the routes; `WRITE_ROUTES`), `src/features/history.ts` (`TOOL_NAMES`: `snapshots` "Restore a version"), `src/ui/writes.ts`

**Interfaces:**
- Consumes: Tasks 1 and 2; how a playlist is written to an exact list of songs today (`savePlaylist` in `src/features/playlist-manager.ts`: read it; restore goes through the same writer so the same safeguards apply); `matchTracks` (`src/features/match.ts`) for a song the service no longer has under its id; `createPlaylistWithTracks`.
- Produces:
  ```ts
  export interface RestorePlan {
    key: ListKey; version: string; name: string;
    /** the playlist as it was read to make this plan: commit refuses when it no longer matches */
    basis: { name: string; ids: string[] } | "deleted";
    rename?: { from: string; to: string };
    add: { id: string; info?: SongInfo; count: number; foundAs?: string }[];        // foundAs: another id found for a song the service no longer has under `id`
    remove: { id: string; info?: SongInfo; count: number }[];
    moved: number;
    missing: { id: string; info?: SongInfo }[];                                      // could not be found again: left out
    result: string[];                                                                // the ordered ids the playlist will hold
    same: boolean;
  }
  export function resolveRestore(client, store, key: ListKey, version: string, options?: { asNew?: { name: string } }): Promise<RestorePlan>;
  export function commitRestore(client, plan: RestorePlan): Promise<{ playlistId: string; added: number; removed: number }>;
  export function formatRestorePlan(plan: RestorePlan): string;
  ```
  Routes: `GET /api/snapshots` (settings, state, every list with its newest version and whether it changed outside), `PUT /api/snapshots` (on/off), `POST /api/snapshots/now`, `GET /api/snapshots/list?service=&kind=&id=` (versions), `GET /api/snapshots/diff?...&from=&to=`, `POST /api/snapshots/restore/resolve`, `POST /api/snapshots/restore/commit` (a write route, tool `snapshots`).

Rules:
- Resolve reads the playlist as it is now (or finds it gone), checks which of the version's ids the service still has (by reading them as the editor's or import's resolve does; find the cheapest existing read), looks for the vanished ones with `matchTracks` on the same service, and computes the plan to the version's order with copies counted.
- Commit re-reads the playlist and refuses (`The playlist changed since this was previewed; preview it again.`) when its name or ordered ids differ from `basis`; then writes through the existing playlist writer (a deleted playlist, or `asNew`, is created). Favourite tracks: adds and removes only.
- `asNew` never touches the existing playlist.
- CLI: without `--apply` it prints `formatRestorePlan` and `(dry run -- pass --apply to restore)`.

- [ ] **Step 1: Write the failing tests** (the plan from [a,b,c] to version [c,a,x] with x vanished and found under x2 by ISRC, and with x not found; copies ([a,a,b] to [a,b]); the same version -> `same`; a deleted playlist -> created with the version's name; `asNew`; commit refuses a changed playlist and writes nothing; commit writes the result's order (assert the fake's playlist equals `result`); favourite tracks add and remove; the plan and the stored version hold no entry id; the routes: each answer, a commit as one History entry named "Restore a version", a malformed body 400, the commit under the write lock; the parser).
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Wire. Step 5: `npm test && npm run typecheck`; pass. Step 6: Commit** -- `git commit -m "feat(snapshots): put a playlist back as it was, or bring a deleted one back"`

---

### Task 4: The page, the docs and the ADR

**Files:**
- Create: `src/ui/snapshots-view.ts` (+ test), `src/web/views/versions.ts`, `docs/adr/0021-snapshots-and-restore.md`
- Modify: `src/web/playlist-page.ts` (a "Versions" action), `src/web/library.ts` or the Library page (a "Changed outside crosstune" list), the Settings view + `src/web/index.html` (a "Versions of my playlists" section: the switch, when it last ran, **Capture now**), `README.md`, `CHANGELOG.md`, the roadmap's Progress table, CLAUDE.md (a `src/snapshots/` line)

**Interfaces:**
- Produces, in `src/ui/snapshots-view.ts` (tested, DOM-free): `versionLabel(version, now, locale)` (`Today 04:30`, `3 days ago`, a date), `diffLines(diff)` (the lines the panel shows), `planLines(plan)`, `outsideLine(item)`, `canRestore(kind)`.

The Versions panel on a playlist's page: the versions newest first (label, the name if it changed, `+3 -1, 2 moved` against the one before); choosing one shows what would change to go back to it (the restore plan: adds, removes, what cannot be found), with **Restore this version** and **Restore as a new playlist**; each asks first, then shows the result with a link to History. Deleted playlists are reached from the Library's "Changed outside crosstune" list (`<name> was deleted on <service>: bring it back`). Everything as text.

- [ ] **Step 1: Write the failing `src/ui` tests. Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass.**
- [ ] **Step 5: ADR-0021** (what is kept and why by song; why every capture reads everything and what a marker would change; the empty-read and deleted rules; thinning; outside-crosstune; restore through the playlist writer and the journal; what is not restored), **README** (a Versions section; Commands; Settings), **CHANGELOG, roadmap row, CLAUDE.md**, each sentence checked against the code.
- [ ] **Step 6: `npm test && npm run typecheck && npm run build`; pass.**
- [ ] **Step 7: Check in the running page** (a throwaway stub server outside the repository over an in-memory fake service and a temp `XDG_CONFIG_HOME` with snapshots written for the check: a playlist with four versions, one changed outside crosstune, a deleted playlist; the headless driver of `.claude/skills/run-crosstune/SKILL.md`; no live calls; stop every process you start): the panel lists the versions; choosing one shows the plan; Restore asks, writes, and the fake's playlist equals the version; History shows "Restore a version" and undoing it puts the playlist back; the deleted playlist is brought back; Settings switches snapshots on and Capture now adds a version after a change in the fake. One screenshot.
- [ ] **Step 8: Commit** -- `git commit -m "feat(web): versions of a playlist, and restoring one"`
