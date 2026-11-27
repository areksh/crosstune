# Scheduled Backup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a schedule, crosstune writes a lossless backup file of each connected service's library (favourites and every playlist) into a folder the user chooses, keeps the newest few, and writes nothing when nothing changed.

**Architecture:** Scheduled work that is not a playlist ("upkeep", roadmap F4) is a setting with a schedule, not a job kind: the configuration is a `backup` section of `settings.json`, its state is `upkeep-state.json`, and the scheduled pass (`runScheduledPass`, used by `run-due` and `serve`) runs it after the jobs and links and before notifying. The backup itself is the existing `buildBackup` / `serializeBackup`; a pure planner decides the file's name, whether it differs from the newest one, and which old files go; a runner with injected file access and services does the work and never throws.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Node >= 18 built-ins only, Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, items F4 (upkeep) and B3 (scheduled backup). The 2026-11-02 jobs design's `backup` job kind (section 8F) is superseded, as the roadmap says.

## Global Constraints

- Zero runtime dependencies. Branch `scheduled-backup` (from `split-playlist`). No push, no merge.
- Commits are Conventional Commits (scopes `backup`, `cli`, `server`, `web`, `notify`, `docs`) with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest, stubbed clients, temp directories; no live service calls; each test written first and seen to fail. `npm test` and `npm run typecheck` pass before a task is done (`npm run build` too when `src/web` changed).
- A backup only READS the music services. It never writes to an account.
- An incomplete read writes no file for that service: a backup file is always whole.
- Files are written to a temp name and renamed, mode 0600; a folder that has to be made is made 0700. Only files named by this feature's own pattern, for that service, are ever deleted.
- A scheduled backup cannot fail, delay beyond its own work, or change the outcome of the jobs and links of a pass; it does not run in a pass that was `busy`, nor in a dry run.
- With no backup configured a pass does exactly what it does today and no state file is written.
- `settings.json` rules are unchanged; `GET /api/settings` does not include the `backup` section.
- Logic in tested pure modules; `src/cli.ts` and `src/web/**` stay thin glue. Every process a check starts is stopped.

## Decisions made for the user (stated, not asked)

- One file per service per day: `crosstune-<service>-YYYY-MM-DD.json` (the UTC date), the same lossless format `export --account` writes and `import --account` restores.
- A backup whose content equals the newest file for that service (ignoring its timestamp) is not written.
- Kept: the newest 14 per service by default (1 to 365).
- Schedule: every day at 04:00 by default, or weekly; missed while the computer was off, it runs at the next pass.
- Every connected service with a saved sign-in is backed up; one failing does not stop the others. A failure is retried with the same back-off jobs use, and told through notifications (the failures group) as one standing notice.
- A playlist's description and visibility are now in a backup and are restored with it.
- `crosstune backup now` runs it at once, whatever the schedule.
- Not in this plan: per-playlist CSV/M3U extras; backing up crosstune's own files (jobs, links, settings); snapshots and restore-to-a-date (roadmap C1).

## Review Focus

1. **A service that fails half way through reading** (rate limit on the 40th playlist). Expected: no file for that service, the other services' files written, a failure recorded and told. Pinned in Task 1.
2. **The folder missing, not writable, or on a disk that is full.** Expected: a failure with a plain message, no partial file left under the final name, and the pass goes on. Pinned in Tasks 1 and 2.
3. **Nothing changed for weeks.** Expected: no new files, nothing deleted, the last result says "unchanged". Pinned in Task 1.
4. **Other files in the folder** (the user's own, another service's, a file named almost like ours). Expected: never read as ours, never deleted. Pinned in Task 1.
5. **Two runs on one day** (the scheduled one and `backup now`). Expected: one file for the day, replaced only if the library changed in between. Pinned in Task 1.
6. **A huge library.** Expected: the comparison with the newest file does not need both in memory twice over or minutes of work; say what it costs. Reviewed in the final review.

---

### Task 1: Configuration, planning and the run

**Files:**
- Create: `src/backup/model.ts`, `src/backup/plan.ts`, `src/backup/run.ts`, and a test beside each
- Modify: `src/features/import-export.ts` (`buildBackup` fills a playlist's description and visibility; `restoreBackup` uses them), its test

**Interfaces:**
- Consumes: `buildBackup`, `serializeBackup`, `ExportClient` (`src/features/import-export.ts`); `Schedule` (`src/jobs/model.ts`), `nextRunAt`, `retryAt` (`src/jobs/schedule.ts`); `ServiceName`.
- Produces:
  ```ts
  // model.ts
  export interface BackupConfig { directory: string; keep: number; schedule: Exclude<Schedule, { every: "hour" }> }
  export const DEFAULT_KEEP = 14; export const MAX_KEEP = 365;
  export const DEFAULT_BACKUP_SCHEDULE = { every: "day", at: "04:00" } as const;
  export class BackupError extends Error {}
  /** Strict, for a command or a request: `directory` an absolute path of at most 1000 characters; `keep` 1..365 (default 14); `schedule` day or week (default daily at 04:00). */
  export function backupConfig(raw: unknown, isAbsolute: (path: string) => boolean): BackupConfig;
  /** Lenient, for the file: `undefined` when absent or unusable, with a problem saying why. */
  export function readBackupConfig(raw: unknown, isAbsolute: (path: string) => boolean): { config?: BackupConfig; problems: string[] };
  export interface ServiceOutcome { service: ServiceName; result: "written" | "unchanged" | "failed"; file?: string; removed: number; error?: string }
  export interface BackupOutcome { at: string; status: "ok" | "partial" | "failed"; services: ServiceOutcome[]; error?: string }
  export interface BackupState { lastRunAt?: string; nextRunAt?: string; failures: number; last?: BackupOutcome }
  export interface UpkeepState { backup?: BackupState }
  // plan.ts
  export function backupFileName(service: ServiceName, at: Date): string;                 // crosstune-<service>-YYYY-MM-DD.json (UTC)
  export function ownFiles(names: readonly string[], service: ServiceName): string[];     // ours for that service, newest first
  export function sameBackup(a: string, b: string): boolean;                              // equal apart from `exportedAt`; false when either is not a backup
  export function filesToRemove(names: readonly string[], service: ServiceName, keep: number): string[];
  export function isDue(state: BackupState | undefined, now: Date): boolean;
  export function afterRun(state: BackupState | undefined, config: BackupConfig, outcome: BackupOutcome, now: Date): BackupState;
  export function describeOutcome(outcome: BackupOutcome): string[];                      // one line per service, for the CLI and the page
  // run.ts
  export interface BackupFiles { list(directory: string): string[]; read(directory: string, name: string): string; write(directory: string, name: string, content: string): void; remove(directory: string, name: string): void }
  export interface BackupDeps { services(): Promise<{ service: ServiceName; client: ExportClient }[]>; files: BackupFiles; now(): Date }
  /** Back up every service. Never throws. */
  export function runBackup(config: BackupConfig, deps: BackupDeps): Promise<BackupOutcome>;
  ```

Rules:
- `ownFiles` matches exactly `^crosstune-<service>-\d{4}-\d{2}-\d{2}\.json$`; sorted newest first by name.
- `runBackup`, per service in the order given: `buildBackup` then `serializeBackup`; if the newest own file exists and `sameBackup` says equal -> `unchanged` (nothing written, nothing removed); otherwise `write` under today's name (replacing today's file if there is one) and then `remove` each of `filesToRemove` (computed from the listing after the write) -> `written` with `file` and `removed`. Any throw for a service (reading the service, listing, reading, writing) -> `failed` with the error's message, and the next service is still done; a failure to remove an old file does not fail the service (the count is of files actually removed). `services()` throwing or giving none -> status `failed` with `error` (`No music service is connected.` for none) and no service outcomes.
- Status: `ok` when no service failed, `failed` when all did (or none ran), `partial` otherwise.
- `afterRun`: `lastRunAt` now; `last` the outcome; on `ok` or `partial`, `failures` 0 and `nextRunAt` = `nextRunAt(schedule, now)`; on `failed`, `failures` + 1 and `nextRunAt` = `retryAt(schedule, now, failures)`. `isDue`: no state or no `nextRunAt`, or `nextRunAt` <= now.
- `describeOutcome` lines: `<Label>: backed up to <file>` (plus `, <n> older removed` when above zero), `<Label>: nothing changed since the last backup`, `<Label>: failed (<error>)`; for no services, the outcome's `error`.
- `buildBackup`: each playlist carries `description` when the service gives a non-empty one and `isPublic` when the service says; `restoreBackup` passes them to `createPlaylist` when present. A backup written before this change restores exactly as before.

- [ ] **Step 1: Write the failing tests**

```ts
// model.test.ts
it("fills the defaults", ...);                    // { directory: "/b" } -> keep 14, schedule { every: "day", at: "04:00" }
it.each([
  [{}, /a folder is needed/], [{ directory: "backups" }, /must be an absolute path/],
  [{ directory: "/b", keep: 0 }, /keep must be a whole number from 1 to 365/],
  [{ directory: "/b", schedule: { every: "hour" } }, /every day or every week/],
  [{ directory: "/b", schedule: { every: "day", at: "25:00" } }, /at must be a time such as 04:00/],
  [{ directory: "/b", extra: 1 }, /unknown setting: extra/], ["text", /must be an object/],
])("refuses %j", ...);                            // BackupError
it("reads a stored config leniently", ...);       // undefined -> { problems: [] } and no config; a bad one -> no config and one problem without the directory in it

// plan.test.ts
it("names a file by service and UTC date", ...);  // ("tidal", 2026-11-27T23:30:00-05:00) -> "crosstune-tidal-2026-11-28.json"
it("knows its own files, newest first, and no others", ...);
//   ["crosstune-qobuz-2026-11-01.json", "crosstune-qobuz-2026-11-03.json", "crosstune-tidal-2026-11-02.json", "crosstune-qobuz-2026-11-03.json.bak", "notes.txt", "xcrosstune-qobuz-2026-11-04.json", "crosstune-qobuz-2026-1-04.json"] for qobuz -> the 03 then the 01
it("says two backups are the same when only their time differs, and not when a song does", ...);
it("says a file that is not a backup is not the same", ...);          // "{", "", "[]"
it("removes what is beyond the newest N, of that service only", ...);
it("is due without a state, and when its time has come", ...);
it("schedules the next run after a good one and a retry after a failed one", ...);   // failures 0 -> nextRunAt(schedule, now); failed twice -> failures 2, nextRunAt = retryAt(schedule, now, 2)
it("describes each outcome", ...);

// run.test.ts -- an in-memory BackupFiles and stub clients
it("writes one file per service, private and whole", ...);            // two services -> two writes with the serialised backups; status ok
it("writes nothing when nothing changed", ...);                       // newest file equals today's content apart from exportedAt -> unchanged; write and remove not called
it("replaces today's file when the library changed", ...);
it("keeps the newest N of a service and touches nothing else", ...);  // keep 2; folder has 3 of ours, 1 of another service, notes.txt -> removes exactly the oldest of ours
it("writes no file for a service whose reading fails, and still does the others", ...);   // getPlaylistTracks rejects on the 2nd playlist -> failed with the message; the other service written; status partial
it("fails plainly when the folder cannot be written", ...);           // files.write throws Error("EACCES: permission denied, open '/b/...'") -> failed with that message; status failed
it("does not fail a service because an old file could not be removed", ...);
it("fails when no service is connected, or the services cannot be had", ...);
it("never throws", ...);                                              // files.list throwing a non-Error
// import-export.test.ts
it("puts a playlist's description and visibility in a backup, and restores them", ...);
it("restores a backup without them as before", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass. Step 5: `npm test && npm run typecheck`. Step 6: Commit** -- `git commit -m "feat(backup): plan and run a backup of every service"`

---

### Task 2: Running it on schedule, telling of a failure, and the `backup` command

**Files:**
- Create: `src/cli/backup-files.ts` (+ test, in temp directories), `src/cli/upkeep-store.ts` (+ test), `src/backup/upkeep.ts` (+ test)
- Modify: `src/notify/notices.ts` (+ test), `src/cli/args.ts` (+ test), `src/cli.ts` (`runScheduledPass`; `passFacts`; a `backup` command beside `notify`; `printUsage`; the header comment)

**Interfaces:**
- Consumes: Task 1; `SettingsStore.section` (`src/settings/model.ts`); `PassFacts`, `noticesOf`.
- Produces:
  - `src/cli/backup-files.ts`: `fileBackupFiles(): BackupFiles` (list: file names only, `[]` when the folder does not exist; write: make the folder 0700 if missing, temp file in the same folder then rename, mode 0600, the temp file removed if the write fails; remove: unlink)
  - `src/cli/upkeep-store.ts`: `fileUpkeepState(dir?): { load(): UpkeepState; save(state: UpkeepState): void }` (`upkeep-state.json`, 0600, atomic; missing or unreadable loads as `{}`)
  - `src/backup/upkeep.ts`: `interface UpkeepDeps { config(): { config?: BackupConfig; problems: string[] }; state: { load(): UpkeepState; save(state: UpkeepState): void }; run(config: BackupConfig): Promise<BackupOutcome>; now(): Date; log(line: string): void; warn(line: string): void }` and `runUpkeep(deps: UpkeepDeps, jobsStatus?: string): Promise<void>` -- never throws
  - `PassFacts.backup?: { failures: number }`; a notice kind `backup`
  - `type BackupArgs = { action: "show" } | { action: "set"; change: { directory?: string; keep?: number; every?: "day" | "week"; at?: string; weekday?: number } } | { action: "off" } | { action: "now" }`, `parseBackupArgs(argv)`

Rules:
- `runUpkeep`: returns at once when `jobsStatus` is `busy`; reads the config (a throw -> one warning `Backup skipped: <message>` and done); no config -> returns, touching nothing (no state read, no state written); not due -> returns; otherwise `run`, logs `Backup: <line>` for each of `describeOutcome`, and saves `afterRun`. Anything unexpected is caught and warned as `Backup skipped: <message>`.
- In `runScheduledPass`: `runUpkeep` runs after the links and before `notifyAfterPass`. Its `run` backs up every service that has a saved sign-in, connecting each as an unattended pass does (never a browser sign-in); a service that cannot be connected is a failed service outcome, not an exception.
- Notice: when `facts.backup.failures >= 1`: key `backup`, kind `backup`, event `failures`, standing, urgent, text `The scheduled backup has failed; see crosstune for why.` `passFacts` reads `failures` from the upkeep state (absent or unreadable: no `backup` fact).
- CLI: `crosstune backup` shows the folder, how many are kept, the schedule in words, when it last ran with `describeOutcome`'s lines, and when it runs next (or `No scheduled backup. Set one up with: crosstune backup set --dir <folder>`); `--json` gives `{ backup: config | null, state }`. `backup set --dir <folder> [--keep N] [--every day|week] [--at HH:MM] [--weekday 0-6]` (a relative `--dir` is resolved against the current directory; `--dir` is required the first time; later calls change only what they name; `--weekday` only with a weekly schedule) prints `Backups go to <folder>, <schedule in words>, keeping <n>.` `backup off` removes the section and the backup's state and prints `Scheduled backup turned off. The files already written stay where they are.` `backup now` signs in as `run-due` does, runs at once whatever the schedule, prints the lines, saves the state, and exits 1 when the status is not `ok`.

- [ ] **Step 1: Write the failing tests**

```ts
// backup-files.test.ts (temp dirs)
it("lists nothing for a folder that does not exist", ...);
it("writes a private file whole, making a private folder", ...);        // modes 0600 / 0700; content as given; no *.tmp left
it("leaves no temp file and no final file when the write fails", ...);  // write into a path whose parent is a FILE -> throws; nothing new in the parent
it("replaces a file of the same name", ...);
// upkeep-store.test.ts
it("loads empty when missing or broken, and saves atomically and privately", ...);
// upkeep.test.ts (all deps vi.fn / in-memory)
it("does nothing without a configuration", ...);                        // state.load and state.save not called
it("does nothing when it is not due", ...);
it("runs when due, logs each line, and saves the next time", ...);
it("does not run in a busy pass", ...);
it("skips, with one warning, when the configuration cannot be read", ...);
it("never throws, whatever breaks", ...);                               // run rejecting; state.save throwing
it("retries later after a failure, and counts it", ...);                // outcome failed -> saved state has failures 1 and a nextRunAt before the normal one
// notices.test.ts
it("tells of a failed backup, once it has failed", ...);                // backup: { failures: 1 } -> the notice above; { failures: 0 } or absent -> none
// args.test.ts
it.each([
  [[], { action: "show" }],
  [["set", "--dir", "/b"], { action: "set", change: { directory: "/b" } }],
  [["set", "--keep", "30", "--every", "week", "--weekday", "0", "--at", "03:30"], { action: "set", change: { keep: 30, every: "week", weekday: 0, at: "03:30" } }],
  [["off"], { action: "off" }], [["now"], { action: "now" }],
])("parseBackupArgs(%j)", ...);
it.each([
  [["set"], /nothing to change/], [["set", "--keep", "0"], /--keep must be a whole number from 1 to 365/],
  [["set", "--every", "hour"], /--every must be day or week/], [["set", "--at", "4"], /--at must be a time such as 04:00/],
  [["set", "--weekday", "7"], /--weekday must be 0 \(Sunday\) to 6/], [["frob"], /Unknown backup action: frob/],
])("parseBackupArgs(%j) throws", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement the modules and the parser. Step 4: Run; pass.**
- [ ] **Step 5: Wire `src/cli.ts`** (glue: the stores, the real `BackupFiles`, the services of a pass, the command).
- [ ] **Step 6: Check by hand** with a temp `XDG_CONFIG_HOME` and a temp folder, nothing signed in (so no music service is touched): `backup` (the "No scheduled backup" line); `backup set --dir <temp>/b --keep 3`; `backup` and `--json backup`; `run-due` (prints `Backup: No music service is connected.`, exits as `run-due` did, and `upkeep-state.json` holds `failures: 1` with a `nextRunAt`); `run-due` again at once (the backup is not attempted: it is not due); `backup off` (section and state gone). Paste the outputs into the report.
- [ ] **Step 7: `npm test && npm run typecheck`; pass. Step 8: Commit** -- `git commit -m "feat(cli): back up on schedule, and the backup command"`

---

### Task 3: Routes, the page, and the docs

**Files:**
- Create: `src/server/backup-routes.ts` (+ test), `src/ui/backup-view.ts` (+ test), `src/web/views/backup.ts`, `docs/adr/0020-upkeep-and-scheduled-backup.md`
- Modify: `src/server/router.ts` (`ApiDeps.backup`, dispatch beside the notify routes, `FOR_ALL`), `src/server/router.test.ts`, `src/server/http.ts`, `src/cli.ts` (`startUi`), `src/web/index.html` (in Settings' *Your data*), `src/web/main.ts`, `README.md`, `CHANGELOG.md`, `CLAUDE.md` (a `src/backup/` bullet in its place in the layer order: above `src/jobs/`, below `src/cli/`; the config-directory sentence), the roadmap's Progress table (F4, B3)

**Interfaces:**
- Produces: `ApiDeps.backup?: { read(): { config?: BackupConfig; problems: string[] }; set(raw: unknown): BackupConfig; off(): void; state(): BackupState | undefined; run(): Promise<BackupOutcome> }`
  - `GET /api/backup` -> 200 `{ backup: BackupConfig | null, state: BackupState | null, problems: string[] }`
  - `PUT /api/backup` (a config as `backupConfig` takes it) -> 200 `{ backup }`; 400 `{ error }` for a `BackupError`
  - `POST /api/backup/off` -> 200 `{ backup: null }`
  - `POST /api/backup/run` -> 200 `{ outcome, state }` (400 `{ error: "Set up a scheduled backup first." }` without a config); it holds the same lock other writes take only if a backup would otherwise race a refresh for nothing it writes -- it reads the services and writes local files, so it takes NO jobs lock
  - without `deps.backup`: 404; an unusable `settings.json`: 409 `{ kind: "settings-file" }`
  - `src/ui/backup-view.ts` (tested): `scheduleWords(schedule): string` (`every day at 04:00`, `every Monday at 03:30`), `stateLines(state: BackupState | null, now: Date): string[]` (`Last run <date and time>`, then `describeOutcome`'s lines, then `Next run <date and time>`; `Not run yet.` without a last run), `configFrom(fields: { directory: string; keep: string; every: string; weekday: string; at: string }): unknown` (the body to PUT; throws with the message to show for a bad number)

The page: in Settings under *Your data*, a **Scheduled backup** part: the hint "crosstune can write a backup of your favourites and playlists on each service into a folder on this computer, on a schedule. It only reads your accounts. The files restore with Import."; the folder (a text field for an absolute path), how many to keep, every day / every week with the weekday and time; **Save**, **Turn off** (shown when one is set; asks first), **Back up now** (shown when one is set; disabled while it runs); the state's lines; errors and problems as the Never-list section shows them. Everything as text.

- [ ] **Step 1: Write the failing tests** (route tests with a stub `backup` dep: each route's success and refusal; nothing connected and `X-Music-Service: all` still answer; the nonce is required; `GET /api/settings` has no `backup`; the `src/ui` functions with the strings above).
- [ ] **Step 2: Run; fail. Step 3: Implement routes, view and section. Step 4: `npm test && npm run typecheck && npm run build`; pass.**
- [ ] **Step 5: Docs.** ADR-0020 in the form of ADR-0019 (Status accepted, 2026-11-27): upkeep is a setting with a schedule run by the scheduled pass, not a job kind, and why (a job is a playlist everywhere in `src/jobs`); the `backup` section and `upkeep-state.json`; whole files only; sameness ignoring the timestamp; own-pattern rotation; failures retried with the jobs' back-off and told as one standing notice; consequences (a backup is as old as the last pass that ran; it holds what a service's API gives, so a track a service has withdrawn is in it only by its id and names; it is not a snapshot history). README (in the import/export part of Commands and in Web UI; the "What crosstune keeps" table gains `upkeep-state.json` and says `settings.json` also holds the backup's settings), CHANGELOG (one Added item), CLAUDE.md, the roadmap rows.
- [ ] **Step 6: Check in the running page** (a throwaway stub server outside the repository over an in-memory fake service with a few playlists, a temp `XDG_CONFIG_HOME` and a temp folder; the headless driver of `.claude/skills/run-crosstune/SKILL.md`; no live calls; stop every process you start): set a folder, Save, reload: it is kept; **Back up now**: a file `crosstune-<service>-<date>.json` appears in the folder, mode 0600, and the page says where; again at once: "nothing changed since the last backup" and still one file; a relative folder is refused with the reason; **Turn off** removes the setting and leaves the file. One screenshot.
- [ ] **Step 7: Commit** -- `git commit -m "feat(web): scheduled backup in Settings; ADR-0020"`
