# Preview runs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Previews made of several snippets per song, previewing a whole playlist or a selection song after song from a small preview bar with Keep and Remove, plus Play and Shuffle buttons on a playlist page.

**Architecture:** Two pure, tested modules in `src/ui/player/` (where the snippets fall; the run's state) drive a new page module `src/web/player/preview-player.ts` that replaces the single-preview code in `buttons.ts`. It plays on two `<audio>` elements in turn (one loads the next snippet ahead) while holding the main player paused through `pauseForInterruption`. The playlist editor starts runs and registers itself as the run's host for Remove and the highlight.

**Tech Stack:** TypeScript (NodeNext, strict, `noUncheckedIndexedAccess`), Vitest, vanilla DOM, esbuild.

**Spec:** `docs/superpowers/specs/2026-12-12-preview-runs-design.md`

## Global Constraints

- Zero runtime dependencies; relative imports end in `.js`.
- Logic in DOM-free modules under `src/ui/`, tested; `src/web/**` is untested glue, kept thin.
- Audio only from `/audio/<ticket>` via `playerTicket(trackId)`; one ticket per song.
- Remove only changes the editor's draft (`takeOut`), never writes to a service.
- The main player's queue is never touched by a preview run; a run ends by releasing its hold (resume only if it was playing).
- Preferences: `previewStartSeconds` 0-600 (30), `previewLengthSeconds` **1**-60 (10), `previewCount` 1-20 (1), `previewEverySeconds` 1-600 (30); no cross-field refusal (spacing used is `max(every, length)`).
- Commits: Conventional Commits, scopes `player`, `web`, `settings`; no trailers.
- Before calling a task done: `npm test` and `npm run typecheck`.

## Review Focus

1. **A new run (Preview all, Preview selected, ♪) while one plays** replaces it; the main player is resumed once, at the very end, and only if it was playing before the first run. (Task 4: manual check; the hold is kept with `??=` as today.)
2. **Every song in a run fails to open** (sample-only, unavailable): each is skipped with a note and the run ends, releasing the hold; never a stuck bar. (Task 3 test `ends when every song is skipped`; Task 4 wiring.)
3. **Save during a run** gives the rows new entry ids: Keep and Remove disappear; Remove never takes out a different entry. (Task 3 nothing; Task 5 `host.has(entryId)` gate, manual check.)
4. **Main bar Play / media key / Space during a run, including while the run is paused or loading ahead** silences both audio elements and drops the run without resuming. (Task 4, manual check.)
5. **A song shorter than the first snippet, or with unknown duration**, still previews (one snippet from 0, or snippets as asked, stopping at `ended`). (Task 2 tests.)

---

### Task 1: Preferences for snippet count and spacing

**Files:**
- Modify: `src/settings/preferences.ts` (type line ~21, defaults ~29, labels ~53-59, validation ~118-119)
- Modify: `src/ui/preferences-form.ts:76-85` (player fields)
- Modify: `src/server/player-routes.ts:22-30` (config body)
- Modify: `src/web/api.ts:208-212` (`PlayerConfig`)
- Test: `src/settings/preferences.test.ts`, `src/ui/preferences-form.test.ts`, `src/server/player-routes.test.ts`
- Docs: `README.md` Playback section (~1770) and the preference key list (~1870)

**Interfaces:**
- Produces: `Preferences["player"]` gains `previewCount: number`, `previewEverySeconds: number`; `PlayerConfig` gains the same two fields.

- [ ] **Step 1: Update the failing tests**
  - `preferences.test.ts`: defaults include `previewCount: 1, previewEverySeconds: 30`; `applyPreferencesChange(D, { player: { previewLengthSeconds: 2 } })` is now accepted (length 2); `{ previewLengthSeconds: 0 }` throws `"Preview snippet length (seconds)"`; `{ previewCount: 21 }` throws `"Preview snippets per song"`; `{ previewEverySeconds: 0 }` throws `"Preview snippets every (seconds)"`; `{ previewEverySeconds: 5 }` with length 10 is accepted.
  - `player-routes.test.ts`: config body is `{ available: true, previewStartSeconds: 30, previewLengthSeconds: 10, previewCount: 1, previewEverySeconds: 30 }`.
  - `preferences-form.test.ts`: `changeFromForm("player", {..., previewCount: "3", previewEverySeconds: "20"})` yields numbers 3 and 20.
- [ ] **Step 2: Run** `npx vitest run src/settings/preferences.test.ts src/server/player-routes.test.ts src/ui/preferences-form.test.ts` — expect FAIL.
- [ ] **Step 3: Implement.** Labels: `previewLengthSeconds: "Preview snippet length (seconds)"`, `previewCount: "Preview snippets per song"`, `previewEverySeconds: "Preview snippets every (seconds)"`. Validators: `wholeIn(1, 60)`, `wholeIn(1, 20)` ("a whole number from 1 to 20"), `wholeIn(1, 600)`. Form fields of kind `"number"` after `previewLengthSeconds`. Check the CLI key list (`player preview-count`, `player preview-every-seconds`) follows from the tables; if a key table exists elsewhere, add them.
- [ ] **Step 4: Run** the same tests and `npm run typecheck` — expect PASS.
- [ ] **Step 5: Update README** (preference list; Preview bullet says "one or more snippets, spaced …"), then commit `feat(settings): preview snippet count and spacing`.

### Task 2: Where the snippets fall

**Files:**
- Modify: `src/ui/player/preview.ts`
- Test: `src/ui/player/preview.test.ts`

**Interfaces:**
- Produces: `previewWindows(duration: number | undefined, start: number, length: number, count: number, every: number): PreviewWindow[]` (never empty). `previewWindow` stays, unchanged, for Compare.

- [ ] **Step 1: Write failing tests** in `describe("previewWindows")`:
  - `previewWindows(240, 30, 10, 3, 30)` → `[{30,40},{60,70},{90,100}]`
  - `previewWindows(240, 30, 2, 10, 10)` → 10 windows, first `{30,32}`, last `{120,122}`
  - drops what ends past the song: `previewWindows(75, 30, 10, 3, 30)` → `[{30,40},{60,70}]`
  - none fits: `previewWindows(35, 30, 10, 3, 30)` → `[{from:0,to:10}]`; and `previewWindows(6, 30, 10, 3, 30)` → `[{from:0,to:6}]` (cut to the song)
  - unknown duration: `previewWindows(undefined, 30, 10, 3, 30)` → all three
  - spacing below length plays back to back: `previewWindows(240, 30, 10, 3, 5)` → `[{30,40},{40,50},{50,60}]`
- [ ] **Step 2: Run** `npx vitest run src/ui/player/preview.test.ts` — FAIL.
- [ ] **Step 3: Implement** `previewWindows`.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(player): previews of several snippets`.

### Task 3: The run model

**Files:**
- Create: `src/ui/player/preview-run.ts`
- Test: `src/ui/player/preview-run.test.ts`

**Interfaces:**
- Produces (generic over the item, DOM-free):
  ```ts
  export interface RunState<T> {
    readonly items: readonly T[];
    readonly song: number;      // index into items
    readonly snippet: number;   // index into the song's windows
    readonly snippets: number;  // windows of the current song (that fit); 1 until known
    readonly paused: boolean;
  }
  export type Skip<T> = (item: T) => boolean;
  export function startRun<T>(items: readonly T[], skip?: Skip<T>): RunState<T> | undefined;
  export function withSnippets<T>(s: RunState<T>, count: number): RunState<T>;
  export function nextSnippet<T>(s: RunState<T>, skip?: Skip<T>): RunState<T> | undefined; // past the last snippet: next song
  export function nextSong<T>(s: RunState<T>, skip?: Skip<T>): RunState<T> | undefined;    // undefined: the run is over
  export function previousSong<T>(s: RunState<T>, skip?: Skip<T>): RunState<T>;            // first song: restarts it
  export function setPaused<T>(s: RunState<T>, paused: boolean): RunState<T>;
  export function lookAhead<T>(s: RunState<T>, skip?: Skip<T>): { song: number; snippet: number } | undefined;
  export function runLabel<T>(s: RunState<T>): string; // "Song 3 of 40 · snippet 2 of 3" (no snippet part when snippets === 1)
  ```
  `skip` says an item is to be passed over (its entry was removed from the draft, or it failed to open). Moving to a new song resets `snippet` to 0, `snippets` to 1, `paused` to false.

- [ ] **Step 1: Write failing tests:** start on an empty list → undefined; start skips leading skipped items; `nextSnippet` walks snippets then songs then returns undefined after the last; `nextSong` from the last → undefined; `previousSong` from song 0 snippet 2 → song 0 snippet 0; `previousSong` skips skipped items backwards; `lookAhead` gives the next snippet in the song, else the next song's first, else undefined; `ends when every song is skipped` (a `skip` that is true for all: `startRun` → undefined, and `nextSong` from the first → undefined when the rest are skipped); `runLabel` both forms.
- [ ] **Step 2: Run** `npx vitest run src/ui/player/preview-run.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(player): the preview run model`.

### Task 4: The preview player and its bar

**Files:**
- Create: `src/web/player/preview-player.ts` (takes over `silence`, `endPreview`, `dropPreview`, `mainVolume`, `preview` from `buttons.ts`)
- Modify: `src/web/player/buttons.ts` (♪ starts a run of one; `endPreview` re-exported or callers updated — `src/web/views/compare-songs.ts:559-560` imports it)
- Modify: `src/web/index.html` (new `<div id="preview-bar" class="preview-bar" hidden>` as the first child of `#player-bar`, before `#player-queue`)
- Modify: `src/web/player/bar.ts` (show the footer while a run is on even if nothing has played; hide `.pb-row` then)
- Modify: `src/web/styles.css` (preview bar: the now-playing bar's look, smaller)

**Interfaces:**
- Consumes: `previewWindows`, `previewGain` (Task 2); everything in `preview-run.ts` (Task 3); `playerConfig()` with `previewCount`/`previewEverySeconds` (Task 1); `pauseForInterruption`, `onTakeBack`, `view` from `engine.ts`.
- Produces:
  ```ts
  export interface PreviewItem { track: Track; playlistId?: string; entryId?: EntryId }
  export interface PreviewHost {
    playlistId: string;
    canRemove: boolean;                       // the playlist is owned
    has(entryId: EntryId): boolean;           // the entry is in the live draft
    remove(entryId: EntryId): void;           // takeOut + announce
    highlight(entryId: EntryId | undefined): void;
  }
  export function startPreviewRun(items: PreviewItem[]): void;
  export function setPreviewHost(host: PreviewHost | undefined): void;
  export function endPreview(): void;        // stop and release the hold (Compare uses it)
  export function previewRunning(): boolean;
  export function onPreviewChange(listener: () => void): void; // bar.ts uses it for visibility
  ```
  `songButtons(track, list, preview?: { playlistId: string; entryId: EntryId })` — the optional third argument goes into the ♪ run's single item.

- [ ] **Step 1: Write the bar markup**: a label line (`#pv-title`, `#pv-meta` showing `runLabel`, `#pv-note` role=status for skip notes), buttons `#pv-prev` ⏮ "Previous song", `#pv-play` ⏯ "Pause preview"/"Resume preview", `#pv-stop` ⏹ "Stop preview", `#pv-next` ⏭ "Next song", `#pv-keep` "Keep", `#pv-remove` "Remove" (class `danger small`).
- [ ] **Step 2: Implement `preview-player.ts`.** One run at a time; a new run silences the old one and keeps the existing hold (`resumePlayer ??= pauseForInterruption()`). Two audio elements in turn: the current plays its window with the fade; the other is set to the `lookAhead` target (its ticket, `currentTime = window.from`, paused, volume 0) so the swap is immediate. Tickets are cached per song id for the run. A song's windows come from `previewWindows(duration from metadata ?? track.duration, …config)`; call `withSnippets`. Window end or `ended` → `nextSnippet`. A ticket or open failure → note in the bar, mark the item skipped, move on. Run over → `endPreview()`. `onTakeBack` → drop (silence both elements, no resume). Keep/Remove are shown only when `host?.playlistId === item.playlistId && host.canRemove && item.entryId !== undefined && host.has(item.entryId)`; Keep = `nextSong`, Remove = `host.remove(entryId)` then `nextSong`. The `skip` passed to the model is "failed to open, or (host matches and `!host.has(entryId)`)". Call `host.highlight` on each song change and with `undefined` at the end; re-check visibility and highlight when `setPreviewHost` changes.
- [ ] **Step 3: Wire `buttons.ts` and `bar.ts`**; keep `compare-songs.ts` calling `endPreview`.
- [ ] **Step 4: Run** `npm run typecheck && npm test` — PASS.
- [ ] **Step 5: Manual check with the `run-crosstune` skill** (snippet count 3, every 30): ♪ on a song plays 3 snippets with the bar showing "snippet n of 3" and no Keep/Remove (no host yet); ⏯ pauses and resumes; ⏹ hides the bar and resumes a main song that was playing, not one that was paused; main bar Play during a run silences it (Review Focus 1, 4). Screenshot the bar.
- [ ] **Step 6: Commit** `feat(player): preview runs and the preview bar`.

### Task 5: The playlist page: Play, Shuffle, Preview all, Preview selected, Keep and Remove

**Files:**
- Modify: `src/web/views/playlist-editor.ts` (`renderActions` ~1427, `renderMenus` ~815, `createRow` ~482, showing/hiding the editor)
- Modify: `src/web/styles.css` (row class `previewing`)
- Docs: `README.md` (playlist page actions, Playback), `CHANGELOG.md` `[Unreleased]` Added

**Interfaces:**
- Consumes: `startPreviewRun`, `setPreviewHost`, `PreviewItem`, `PreviewHost` (Task 4); `playList`, `setShuffle`, `view`, `playerAvailable` from `engine.ts`; `takeOut` (already used by `removeSelected`).

- [ ] **Step 1: Implement.**
  - A helper `shownPlayable(): Entry[]` — `shownIds()` mapped to entries, filtered by `playable`.
  - `renderActions()`: first **Play** (`setShuffle("off")`, `playList(list, 0)`), **Shuffle** (`setShuffle("songs")` unless `view().state.shuffle === "artists"`, then `playList(list, Math.floor(Math.random() * list.length))`), then **Preview all** (`startPreviewRun(list.map(e => ({ track: e, playlistId: id, entryId: e.playlistTrackId })))`); all three disabled with a `title` reason when the list is empty or `!playerAvailable()`.
  - `renderMenus()`: **Preview selected** beside Compare selected, from `selectedPlayable()` in the same way; disabled when it is empty.
  - `createRow()`: pass `{ playlistId: id, entryId: entry.playlistTrackId }` to `songButtons`.
  - Register a `PreviewHost` when the editor shows a playlist (and again after it reopens one, so `has` reads the new draft), `setPreviewHost(undefined)` when it is left: `has` = `edits.now.order.includes(entryId)`; `remove` = `edit(takeOut(edits.now, [entryId]), "Removed <title> from the draft.")`; `highlight` toggles `previewing` on `rows.get(entryId)` (clearing the previous) and `scrollIntoView({ block: "nearest" })`.
- [ ] **Step 2: Run** `npm run typecheck && npm test` — PASS.
- [ ] **Step 3: Manual check with `run-crosstune`** on a scratch playlist "… (delete me)": Preview all walks the songs with the row highlighted; Keep moves on; Remove adds to the draft bar and moves on; undo restores it; leaving and coming back keeps the run and brings Keep/Remove back; Save mid-run hides Keep/Remove (Review Focus 3); Preview selected plays only the selection; Play and Shuffle start the main player as described. Delete the scratch playlist.
- [ ] **Step 4: Update README and CHANGELOG**, commit `feat(web): Play, Shuffle and preview runs on a playlist`.
