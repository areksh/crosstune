# Saved Defaults Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four choices a person makes again and again are remembered in Settings: which copy of a duplicate to keep, whether new playlists are public, the length playlists are fitted to, and the music service a tool opens on; every flag and form field still overrides them.

**Architecture:** `settings.json` gains a `defaults` object, validated and merged by the pure settings model. The command line applies defaults in ONE place: a pure `withDefaultFlags(command, argv, defaults)` that adds the flag a person left out, before the command's own parser runs, from a table that says which command takes which flag and when. The page applies them in one place too: a tested table of form fields per default, filled when the page loads. The service default replaces "the first connected service" wherever the page falls back to it.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext `.js` imports), Vitest, vanilla-TS web page.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, item B1 ("Defaults: the duplicate to keep, whether new playlists are public, the service new playlists go to, the length to fit; flags and form fields override them.") and ADR-0018 (`docs/adr/0018-*.md`) for how settings are kept.

## Global Constraints

- Zero runtime dependencies. Branch `saved-defaults` (from `library-health`). No push, no merge.
- Commits are Conventional Commits (scopes `settings`, `cli`, `server`, `web`, `docs`) with NO trailers and NO attribution lines.
- Tests co-located `*.test.ts`, Vitest, stubs and fakes; no live service calls; each test written first and seen to fail. `npm test` and `npm run typecheck` pass before a task is done (`npm run build` too when `src/web` changed).
- With no `defaults` in `settings.json` everything behaves exactly as it does today: new playlists private, the Deduplicator keeping the first added, no fitting, the first connected service. A `settings.json` written before this change reads without a problem.
- A default never overrides what a person typed or ticked: an explicit flag or form value always wins, and each default has an explicit way to say "not this time" (`--private`, `--no-fit`, any `--keep`).
- A default applies only where the person would have been able to give the flag or tick the box themselves. It never applies to a scheduled pass, to an existing managed playlist, to a copy between services, to a linked playlist, or to a restore (those carry their own stored values).
- An unreadable `settings.json` does not stop a command: defaults are then not applied, and one line on stderr says so.
- Settings are kept on the server (`settings.json`), never in the browser. Logic in tested pure modules; `src/cli.ts` and `src/web/**` stay thin glue. Every process a check starts is stopped.

## Decisions made for the user (stated, not asked)

- `defaults.keep`: the Deduplicator's keep chain (one or two of its existing strategies). It applies to `deduplicate` and the Deduplicator's form; not to Combine (a different choice) nor to a tidy-up job (it stores its own).
- `defaults.publicPlaylists`: on or off (off by default). It applies to every tool that CREATES a playlist and has a "public" flag or tick box. New flag `--private` on the same commands.
- `defaults.fitMinutes`: a whole number of minutes from 1 to 1440, or none. It applies wherever `--fit` or a "Fit to length" field exists. New flag `--no-fit`.
- `defaults.service`: one of the services, or none. It is used by the page wherever it would fall back to the first connected service (a tool that works on one service opened while the page shows all of them, or with nothing remembered). The command line's library commands work on Qobuz only today, so it has no effect there; the README says so.
- When the command line applies a default it says so once on stderr (`Using your saved defaults: --public, --fit 60`), not in `--json` output.
- `crosstune settings default <name> <value>` sets one; `crosstune settings` shows them. Settings page: a "Defaults" section.

## Review Focus

1. **A default the parser refuses.** A flag added for a command or a mode that does not take it would fail a command the person typed correctly. Expected: the table is tested against the real parsers for every command and mode it names. Pinned in Task 2.
2. **Both forms given.** `--public --private`, or `--fit 60 --no-fit`. Expected: refused with a clear message, default or not. Pinned in Task 2.
3. **A default that no longer fits.** `defaults.service` names a service that is no longer connected; `defaults.keep` holds a strategy name a later version drops. Expected: ignored (the first connected service; today's keep), never an error. Pinned in Tasks 1 and 3.
4. **Editing an existing thing.** Opening an existing managed playlist's form, or a tool hosted on a playlist with values handed over from the route. Expected: the stored or handed-over value shows, not the default. Pinned in Task 3.
5. **Two writers.** The Settings page saves defaults while a command adds to the never-list. Expected: neither loses the other's change (the store's existing read-modify-write under a lock, and `changeSettings` merging only the keys given). Pinned in Task 1.

---

### Task 1: The settings model, the route, and the `settings` command

**Files:**
- Modify: `src/settings/model.ts` (+ test), `src/server/settings-routes.ts` (+ test) if it lists keys, `src/cli/args.ts` (`parseSettingsArgs`) (+ test), `src/cli.ts` (the `settings` command's show and the new action; `printUsage`)

**Interfaces:**
- Produces, in `src/settings/model.ts`:
  ```ts
  export interface Defaults {
    keep: KeepStrategy[];            // [] = none saved; else 1 or 2 strategies of the Deduplicator
    publicPlaylists: boolean;
    fitMinutes: number | null;       // 1..1440
    service: ServiceName | null;
  }
  export const NO_DEFAULTS: Defaults = { keep: [], publicPlaylists: false, fitMinutes: null, service: null };
  export const MAX_FIT_MINUTES = 1440;
  // Settings gains: defaults: Defaults
  ```
  `readSettings` reads `defaults` leniently: a missing object or key is its `NO_DEFAULTS` value; an invalid value is dropped to its `NO_DEFAULTS` value with a problem line (`defaults.keep: ...`), the rest kept. `changeSettings(current, { defaults: {...partial} })` merges only the keys given, validating strictly (`SettingsError`: `defaults.fitMinutes must be a whole number from 1 to 1440, or null`; `defaults.keep must be one or two of: <strategies>`; `defaults.service must be one of: qobuz, tidal, spotify, or null`; `defaults.publicPlaylists must be true or false`; `unknown default: <key>`). `keep` refuses a repeated strategy.
- `parseSettingsArgs`: `default keep <strategy>[,<strategy>] | none`, `default public on|off`, `default fit <minutes> | none`, `default service <service> | none` -> `{ action: "default"; change: Partial<Defaults> }`.
- CLI: `crosstune settings` prints a `Defaults` block (`Keep of duplicates: first added, then highest quality` / `(not saved)`, `New playlists: public` / `private`, `Fit to length: 60 minutes` / `(not saved)`, `Service: TIDAL` / `(not saved)`), and `--json` holds `defaults`. `settings default ...` saves and prints the block.

- [ ] **Step 1: Write the failing tests** (model: an old file reads with `NO_DEFAULTS` and no problem; each invalid stored value is dropped with a problem and the others kept; `changeSettings` merges one key and leaves the never-list and the other defaults; each strict refusal with its message; a change of defaults and a change of the never-list applied in either order give the same result; the parser's forms and refusals; the route accepts and returns `defaults`).
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass. Step 5: `npm test && npm run typecheck`. Step 6: Commit** -- `git commit -m "feat(settings): saved defaults for keep, public, fit and service"`

---

### Task 2: The command line applies them

**Files:**
- Create: `src/cli/default-flags.ts`, `src/cli/default-flags.test.ts`
- Modify: `src/cli.ts` (apply before dispatch; the stderr line; `printUsage` for `--private` and `--no-fit`), `README.md` is Task 3's

**Interfaces:**
- Consumes: `Defaults` (Task 1); the real parsers in `src/cli/args.ts` (for the table's test).
- Produces:
  ```ts
  export interface DefaultedArgs { argv: string[]; used: string[] }   // used: e.g. ["--public", "--fit 60"]
  export function withDefaultFlags(command: string, argv: readonly string[], defaults: Defaults): DefaultedArgs;
  export function usedLine(used: readonly string[]): string | undefined;   // "Using your saved defaults: --public, --fit 60"
  ```

Rules:
- A table in `default-flags.ts` names, for each command, which of `--public`, `--fit`, `--keep` it takes and, where a flag is only valid in a mode, the condition on the arguments (for example `stats` takes `--public` only with `--decade-playlist`; `health` only with `--orphans-playlist`; a `jobs` subcommand only when it creates). Build the table by reading every parser that has `--public`, `--fit` or `--keep` in `src/cli/args.ts`; list the commands you covered in your report.
- `--private` and `--no-fit` are handled here and never reach a parser: each is removed from the arguments; `--private` with `--public`, and `--no-fit` with `--fit`, are refused (`Give --public or --private, not both.` / `Give --fit or --no-fit, not both.`); on a command or mode that takes no such flag they are refused as an unknown flag would be (`--private does not apply to <command>`).
- A default is added only when the command and mode take the flag, the person gave neither form, and the default is set: `--public` when `publicPlaylists`; `--fit <minutes>` when `fitMinutes`; `--keep <chain>` when `keep` is not empty and the command is the Deduplicator's.
- Arguments after a `--` separator are never touched, and a default is added before it.
- `src/cli.ts`: read the settings once (an unreadable file: no defaults, and `settings.json could not be read; saved defaults were not applied.` on stderr), apply, print `usedLine` on stderr unless `--json`, then dispatch as today.

- [ ] **Step 1: Write the failing tests**

```ts
it("adds nothing when no default is saved", ...);
it("adds --public to a command that creates a playlist, and not when --public or --private was given", ...);
it("removes --private and --no-fit before the parser sees them", ...);
it("refuses both forms together", ...);
it("refuses --private on a command that takes no --public", ...);
it("adds --fit only where --fit exists, and --keep only for the Deduplicator", ...);
it("respects a mode: stats gets --public only with --decade-playlist; health only with --orphans-playlist", ...);
it("leaves what follows -- alone", ...);
it("every command and mode in the table is accepted by its real parser with the defaults added", ...);   // table-driven over args.ts parsers with a representative argv each
it("usedLine joins what was used, and is undefined for none", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Wire `src/cli.ts`. Step 5: `npm test && npm run typecheck`; pass. Step 6: Commit** -- `git commit -m "feat(cli): apply saved defaults, with --private and --no-fit to say not this time"`

---

### Task 3: The page applies them, the Settings section, and the docs

**Files:**
- Create: `src/ui/defaults.ts`, `src/ui/defaults.test.ts`, `src/web/defaults.ts` (glue)
- Modify: `src/ui/working-service.ts`, `src/ui/hosting-decision.ts` (+ tests), `src/web/service.ts`, `src/web/main.ts`, the Settings view (`src/web/views/settings.ts` or where the Settings sections live) and `src/web/index.html` (a "Defaults" section), `src/web/views/managed.ts` (a NEW managed playlist's public tick), `README.md`, `CHANGELOG.md`, the roadmap's Progress table, `docs/adr/0018-*.md` is immutable: add nothing there

**Interfaces:**
- Produces, in `src/ui/defaults.ts` (tested, DOM-free):
  ```ts
  export const PUBLIC_FIELDS: readonly string[];     // ids of the "public" tick boxes of tools that create a playlist
  export const FIT_FIELDS: readonly string[];        // ids of the "Fit to length" selects
  export const KEEP_FIELDS: { first: string; then: string };   // the Deduplicator's two selects
  export function fieldValues(defaults: Defaults): { checked: Record<string, boolean>; values: Record<string, string> };
  export function fitOptions(existing: readonly string[], fitMinutes: number | null): { value: string; label: string } | undefined;  // an option to add when the saved length is not offered
  export function fallbackService(connected: readonly ServiceName[], preferred: ServiceName | null): ServiceName | undefined;      // preferred when connected, else the first
  ```
- `working-service.ts` and `hosting-decision.ts` take the preferred service and use `fallbackService` where they used `connected[0]`; their existing tests pass unchanged with no preferred service.

Rules:
- The page reads the settings once at load (the existing `/api/settings`), fills the fields in the tables (a tick box is ticked only when the default is on; a select is set only when the default is set), then lets each view go on as today. A view that resets its form after a save must come back to the default, not to the hard-coded value: find those and route them through the same filler. A tool opened with values handed over from a route, and an existing managed playlist's form, are not touched.
- `index.html` is checked by a test for the ids in the tables (each id exists exactly once; the existing test that reads `index.html`, if there is one, shows how).
- Settings gets a "Defaults" section: "Of duplicates, keep the" (two selects like the Deduplicator's, with "(not saved)"), "Make new playlists public" (a tick box), "Fit new playlists to" (the lengths the tools offer, and "Any length"), "Open tools on" (the connected services and "The first connected"). It saves through `PUT /api/settings` with only `defaults`, shows the result line the other sections use, and the page's fields follow without a reload.
- README: a "Defaults" part in the Settings section and in Commands (`settings default ...`, `--private`, `--no-fit`, the stderr line, what each default applies to and what it never applies to, that the service default is for the page). CHANGELOG under `[Unreleased]` / Added. Roadmap: the "B1 saved defaults" row marked built (branch `saved-defaults`, this plan). CLAUDE.md: the `src/settings/` line mentions the defaults.

- [ ] **Step 1: Write the failing `src/ui` tests** (the tables against `index.html`; `fieldValues` for none and for each default; `fitOptions`; `fallbackService` with a preferred service connected, not connected, and none; `workingNotice` and the hosting decision with a preferred service).
- [ ] **Step 2: Run; fail. Step 3: Implement. Step 4: Run; pass.**
- [ ] **Step 5: README, CHANGELOG, roadmap, CLAUDE.md.**
- [ ] **Step 6: `npm test && npm run typecheck && npm run build`; pass.**
- [ ] **Step 7: Check in the running page** (a throwaway stub server outside the repository over two in-memory fake services, a temp `XDG_CONFIG_HOME`, the headless driver of `.claude/skills/run-crosstune/SKILL.md`; no live calls; stop every process you start): save each default in Settings; the tools' fields follow without a reload and after one; a new playlist made with the public default on is public in the fake; an existing managed playlist's form shows its own value; with the page on all services a one-service tool opens on the default service; clearing the defaults restores today's behaviour. One screenshot of the Settings section.
- [ ] **Step 8: Commit** -- `git commit -m "feat(web): saved defaults in Settings, applied to the tools' forms"`
