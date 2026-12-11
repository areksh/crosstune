# More Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose the agreed fixed values as settings — web UI start, tool defaults, schedules and notifications, what is kept, and an Advanced group — on the Settings page and the `settings` command.

**Architecture:** Tool defaults extend the existing `defaults` section (`Defaults` in `src/settings/model.ts`, read by `src/ui/defaults.ts`). Everything else is a new `preferences` section with a pure model (`src/settings/preferences.ts`) like `src/settings/cache.ts`, a file store with a throttled reader like `src/cli/cache-store.ts`, routes like `src/server/cache-routes.ts`, and a page area like `src/web/views/cache-settings.ts`. Features stay pure: each takes the value as a parameter or option whose default is today's constant; only glue reads the preferences.

**Tech Stack:** TypeScript (NodeNext, strict), Vitest, esbuild page.

**Spec:** `docs/superpowers/specs/2026-12-11-more-settings-design.md`

## Global Constraints

- Zero runtime dependencies; relative imports end in `.js`; `strict`, `noUncheckedIndexedAccess`.
- Every default equals today's behaviour, except `ui.port` (4567).
- A command-line flag always wins over a saved value; a saved value wins over the built-in default.
- An unusable stored value reads as its default; a change that cannot be taken is refused with a message naming the field, and nothing is written.
- Features never read settings from disk; glue passes values in.
- Existing jobs never change when a default changes.
- `npm test` and `npm run typecheck` (output redirected, exit code checked) before each commit; Conventional Commits, scope `settings` (or `web`), no attribution trailers.

## Review Focus

1. A `settings.json` with a `preferences` section of wrong types or out-of-range values: every run still works on the defaults (Task 1 test).
2. Shortening snapshot retention from the CLI without `--yes`, or from the page without confirming: nothing is deleted, the count is shown (Task 5 tests).
3. Port 4567 already in use when `ui` starts: it starts on a random port and says so; an explicit `--port` that is taken still fails (Task 3 test).
4. A saved tool default plus an explicit flag on the same CLI run: the flag wins (Task 2 test per parser).
5. "Reads at once" at 10 with Qobuz: tools still complete (existing 400-backoff); Last.fm/ListenBrainz/MusicBrainz paths keep their own pace (Task 6 test that `suggest-songs`' ask concurrency is unaffected).

---

### Task 1: The preferences model and store

**Files:** Create `src/settings/preferences.ts` (+test), `src/cli/preferences-store.ts` (+test).

**Interfaces — Produces:**
```ts
export interface Preferences {
  ui: { port: number; openBrowser: boolean };                     // 4567, true
  schedule: { jobAt: string; jobWeekday: number;                  // "06:00", 1 (Mon; 0=Sun)
              digestWeekday: number; digestHour: number;          // 1, 8
              remindDays: number; failuresBeforeNotice: number;   // 7, 3
              signInWarnDays: number };                           // 14
  kept: { snapshotAllDays: number; snapshotDailyDays: number; snapshotWeeklyDays: number; // 7, 60, 365
          runLogDays: number };                                   // 90
  advanced: { upgradeCeiling: "16/44.1" | "24/48" | "24/96" | "24/192"; // "24/192"
              lengthSlackSeconds: number; readsAtOnce: number };  // 5, 5
}
export const PREFERENCE_DEFAULTS: Preferences;
export const PREFERENCE_GROUPS = ["ui", "schedule", "kept", "advanced"] as const;
export type PreferenceGroup = (typeof PREFERENCE_GROUPS)[number];
export const PREFERENCE_LABELS: { [G in PreferenceGroup]: Record<keyof Preferences[G], string> };
export class PreferencesError extends Error {}
export function readPreferences(raw: unknown): Preferences;               // per-field fallback
export function applyPreferencesChange(current: Preferences, change: unknown): Preferences; // throws PreferencesError
export function resetPreferences(current: Preferences, group?: PreferenceGroup): Preferences;
export function toStoredPreferences(p: Preferences): Record<string, unknown> | undefined; // only differences
export function ceilingQuality(c: Preferences["advanced"]["upgradeCeiling"]): { bitDepth: number; samplingRate: number };
```
Ranges: port 1024-65535 except 53683, or 0; jobAt "HH:MM"; weekdays 0-6; digestHour 0-23; remindDays 1-30; failuresBeforeNotice 1-10; signInWarnDays 1-60; snapshot days whole 1-3650 with all <= daily <= weekly (refused otherwise: "Snapshot versions: every version <= one a day <= one a week"); runLogDays 7-365; lengthSlackSeconds 0-30; readsAtOnce 1-10. Error messages name the field by its label, e.g. "Port: 1024 to 65535 (not 53683), or 0 for random".

Store: `filePreferences(dir?) : { read(): Preferences; update(change: unknown): Preferences; reset(group?: PreferenceGroup): Preferences }` over `fileSettings(dir).section("preferences")`; `preferencesReader(dir?, now?)`: re-read at most every 5 s, defaults on a broken file.

- [ ] Tests first: defaults equal the table above; `readPreferences({ ui: { port: "x" }, kept: { runLogDays: 2 } })` gives defaults for both; a change round-trips through `toStoredPreferences`; `toStoredPreferences(defaults)` is undefined; each range refusal (one test per group); snapshot order refused; `resetPreferences(p, "kept")` resets only kept; store keeps only differences in settings.json; reader throttles and falls back (as `cacheSettingsReader`'s test).
- [ ] FAIL → implement → PASS; commit `feat(settings): preferences model and store`.

### Task 2: Saved tool defaults

**Files:** Modify `src/settings/model.ts` (`Defaults`, `NO_DEFAULTS`, validation in the defaults change/read), `src/cli/settings-store.ts` if it validates fields, `src/ui/defaults.ts` (form fill) + tests, `src/cli/args.ts` parsers for the tools below + tests, `src/cli.ts` glue, `src/server/router.ts` where a route falls back to `DEFAULT_TRACKS_PER_ARTIST`.

**Interfaces — Produces:** `Defaults` gains `tracksPerArtist: number | null` (1-100), `suggestCount: number | null` (1-100), `suggestSeeds: 50 | 100 | 250 | 500 | "all" | null`, `newReleasesDays: number | null` (1-365), `newReleasesInclude: readonly ReleaseKind[] | null` (the kinds `new-releases` accepts, non-empty), `discoveryArtists: number | null`, `discoveryTracksPerArtist: number | null` (the discovery parser's ranges). `null` = the built-in default. CLI: `settings default <name> <value|none>` for each (extend the existing `default` action; names `tracks-per-artist`, `suggest-count`, `suggest-seeds`, `new-releases-days`, `new-releases-include`, `discovery-artists`, `discovery-tracks`).
Parsers take the saved defaults as an argument (e.g. `parseSuggestSongsArgs(argv, defaults?: Defaults)`) and use them only when the flag is absent; `src/cli.ts` passes `fileSettings().read().settings.defaults` (a broken file → `NO_DEFAULTS`).

- [ ] Tests first: each field's validation; `src/ui/defaults.ts` fills the matching form fields (follow how `fitMinutes` is filled); each parser: saved value used without a flag, flag wins with one; a new discovery job takes the saved sizes, an existing job is unchanged.
- [ ] FAIL → implement → PASS; commit `feat(settings): saved tool defaults`.

### Task 3: Web UI start

**Files:** Modify `src/server/http.ts` (`startServer` fallback), `src/cli.ts` (`runServe`/`ui`: port and open from preferences unless flags), `src/cli/args.ts` (`parseServeArgs` reports whether `--port`/`--no-open` were given) + tests; a test for the fallback in `src/server/http.test.ts` (or a new test file using a real ephemeral listener).

**Interfaces — Produces:** `StartServerOptions.fallbackPort?: boolean` — when true and `listen(port)` fails with `EADDRINUSE`, listen on 0 and set `result.fellBack = true`. `ServeArgs { port?: number; open?: boolean }` (undefined = not given).

- [ ] Tests first: a port held by another listener + `fallbackPort: true` → server starts on another port, `fellBack` true; without it → rejects with EADDRINUSE; `parseServeArgs([])` gives `{}`; `["--port","5000","--no-open"]` gives both.
- [ ] Start-up line on fallback: "Port 4567 is in use, so the web UI is on <url> this time."
- [ ] FAIL → implement → PASS; commit `feat(settings): web UI port and browser opening`.

### Task 4: Schedules and notifications

**Files:** Modify `src/jobs/model.ts` (`DEFAULT_AT`/`DEFAULT_WEEKDAY` become defaults of a parameter where new jobs are made), `src/notify/digest.ts` (digest slot takes `{ weekday, hour }`), `src/notify/outbox.ts` (`REMIND_MS` from an option), `src/notify/notices.ts` (`FAILURES_BEFORE_TELLING`, `SIGN_IN_WARN_MS` from options), `src/accounts/accounts.ts` (`signInEnds` warning window option), `src/cli/doctor.ts` (`ENDS_SOON_DAYS` parameter), and the glue in `src/cli.ts`/`src/cli/pass-facts.ts`/`src/server` that calls them — each passing `preferencesReader()().schedule`.

- [ ] Tests first, one per constant, in the existing test files: with the option given, the new value is used (e.g. digest due on Wednesday 18:00 when set so; a standing problem repeated after 3 days; a failure notice after 1 failed pass; a sign-in warned 30 days ahead; a new job created at 21:00 Friday by default); without it, today's value.
- [ ] FAIL → implement → PASS; commit `feat(settings): schedules and notifications`.

### Task 5: What is kept, with confirmation when shortened

**Files:** Modify `src/snapshots/thin.ts` (`thin(history, now, keep = KEEP)`; export `countThinned(histories, now, keep): number`), its callers; `src/jobs/stores.ts`/`src/cli/job-store.ts` (run-log days from an option; `countLogDaysDropped(now, days)` or equivalent count of entries/days that would go); Create `src/settings/shortening.ts` (+test): `shortened(current: Preferences["kept"], next: Preferences["kept"]): boolean`.

**Interfaces — Produces:** `PUT /api/preferences` (Task 7) and the CLI use: if `shortened(...)` and no confirm → 409 `{ error, shortening: { versions: number, logDays: number } }` / CLI prints the count and exits 1 without writing.

- [ ] Tests first: `thin` with a shorter keep drops what the old one kept; `countThinned` counts exactly what `thin` would drop across histories; `shortened` true for any decrease (from defaults too), false for increases; the run-log count.
- [ ] FAIL → implement → PASS; commit `feat(settings): how long snapshots and the run log are kept`.

### Task 6: Advanced

**Files:** Modify `src/features/upgrade.ts` (`isBelowBestQuality(track, ceiling = BEST_QUALITY)`; resolve options take `ceiling?`), `src/features/match.ts` (`LENGTH_SLACK` from a `MatchOptions.lengthSlackSeconds?`), `src/features/concurrency.ts` (`setReadsAtOnce(n)` / `readsAtOnce()` — a process-wide value set once by glue at start and when preferences change; `DEFAULT_CONCURRENCY` uses become `readsAtOnce()` at call time; explicit concurrency parameters still win), glue in `src/cli.ts` and `src/server/router.ts` passing ceiling and slack.

- [ ] Tests first: a 24/96 track is not checked with ceiling 24/96 and is with 24/192; a 16-bit track may still be upgraded to 24/192 under ceiling 24/96; two recordings 8 s apart match with slack 10 and not with 5; `mapWithConcurrency` callers use `readsAtOnce()` (set 2 → at most 2 in flight in one tool, e.g. dedupe's reads); suggest-songs' ask concurrency is unaffected by `setReadsAtOnce`.
- [ ] Ruling allowed: `readsAtOnce` is process configuration, not a disk read in a feature.
- [ ] FAIL → implement → PASS; commit `feat(settings): advanced: upgrade ceiling, length tolerance, reads at once`.

### Task 7: Routes and the `settings` command

**Files:** Create `src/server/preferences-routes.ts` (+test), modify `src/server/router.ts` (`ApiDeps.preferences?`, dispatch, `FOR_ALL`), `src/server/http.ts` (option), `src/cli.ts` (deps; `runSettings` for the new actions; re-apply `setReadsAtOnce` after a change), `src/cli/args.ts` (+test).

**Interfaces — Produces:** `GET /api/preferences` → `{ values: Preferences, defaults: Preferences, labels }`; `PUT /api/preferences` body `{ change, confirm? }` → same, 400 `PreferencesError`, 409 shortening (Task 5); `POST /api/preferences/reset` `{ group? }`. CLI: `settings preferences` (show all), `settings <group> <field> <value> [--yes]`, `settings <group> reset`, `settings preferences reset`; field names are the `Preferences` keys in kebab-case (`settings ui port 4567`, `settings kept snapshot-daily-days 30 --yes`).

- [ ] Tests first: route shapes, 400 message, 409 with counts then 200 with `confirm`, reset per group, the router test with `X-Music-Service: all`; parser cases and errors ("Unknown setting: kept nope (one of ...)").
- [ ] FAIL → implement → PASS; commit `feat(settings): preferences in the API and the settings command`.

### Task 8: The Settings page

**Files:** Modify `src/web/index.html`, `src/web/styles.css`, Create `src/web/views/preferences-settings.ts`, modify the Defaults area module (`src/web/views/defaults-settings.ts`) for the Task 2 fields, `src/web/main.ts`.

- Areas: tool defaults inside the existing Defaults area; "Web UI" (port, open browser; note that a port change applies at the next start); "Schedules" under Notifications; "What is kept" under Your data (on 409, a dialog "This removes N snapshot versions and D days of the job log. They cannot be brought back." → resend with confirm); "Advanced" as a collapsed `<details>` last. Each area: Save, Reset.
- [ ] Build, serve (`run-crosstune`), drive: change each area's value, reload, see it kept; shorten snapshots → dialog with a count → Cancel writes nothing; reset; screenshot each area and look at it. Commit `feat(web): the new settings on the Settings page`.

### Task 9: Docs

`README.md` (a Settings section listing each with its default and command), `CHANGELOG.md` ([Unreleased] Added; Changed: the web UI's port is 4567 by default), `CLAUDE.md` (the preferences section and `readsAtOnce`), `docs/adr/0024-preferences.md`. Commit `docs(settings): README, CHANGELOG, CLAUDE.md, ADR-0024`.
