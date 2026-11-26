# Preferences and the Never-list Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `settings.json` crosstune reads and writes, holding a never-list (artists, song-title terms, album terms) that every tool which *chooses* music leaves out, that managed playlists follow only where the user says so, and an offer to add artists to it after Remove artists.

**Architecture:** The never-list is a second, flagged set of terms merged into the existing `TrackFilter` (`withStanding`), so previews, re-ticking and the CLI's leaving-out all work as they do for a tool's own exclusions. Settings are a pure model (`src/settings/model.ts`) over a locked, atomic file store (`src/cli/settings-store.ts`); the server, the CLI and the job runner each take the store as a dependency. Nothing here talks to a music service.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`, NodeNext: relative imports end in `.js`), Node >= 18 built-ins only, Vitest, vanilla-TS web page bundled by esbuild.

**Spec:** `docs/superpowers/specs/2026-11-26-roadmap-design.md`, items F1 and B1 (never-list part). Saved defaults (the other half of B1) are a separate plan.

## Global Constraints

- Zero runtime dependencies. No new packages of any kind.
- Branch `never-list`, made from `open-items`. No push, no merge into `main`.
- Commits are Conventional Commits (`feat(settings): ...`, scopes `settings`, `cli`, `server`, `web`, `jobs`, `docs`) with **no trailers and no attribution lines of any kind**.
- Tests are co-located `*.test.ts`, Vitest, stubbed clients or temp directories; no live service calls.
- Logic goes in tested pure modules; `src/cli.ts` and `src/web/**` stay thin glue.
- `settings.json` lives in `configDir()`, file mode 0600, directory 0700, written to a temp file and renamed, under `withLockSync(`${path}.lock`)`.
- With an empty never-list every tool's output and every request's response is byte-for-byte what it is today.
- Before a task is called done: `npm test` and `npm run typecheck` both pass.
- Wording: "never-list" (hyphenated, lower case) everywhere a user reads it.

## Decisions made for the user (stated, not asked)

- The never-list always applies to the tools run by hand, which show a preview: playlist from artists, playlist from albums and discographies, similar artists, word play, new releases. It never applies to copying between services, linked playlists, import, follow/archive, combine, deduplicate, upgrade or the playlist editor.
- **Managed playlists are opt-in (the user's request, 2026-11-26).** A setting, `neverInManaged`, off by default, says whether managed playlists follow the list; each managed playlist with a new-releases, smart or discovery source can override it either way (`source.never: "apply" | "ignore"`; absent means "as in Settings"). With everything at its default, the never-list changes no managed playlist.
- Where it does apply to a managed playlist, the playlist's **own** copies follow it like any change to the source: a copy crosstune added that the list now covers goes at the next pass (one History entry, undoable); a copy the user added stays. The Settings page says this beside the switch. A discovery playlist keeps its current picks until its next rotation.
- "Don't ask again" on the Remove-artists offer turns the offer off and adds nothing by itself; Settings turns it back on.
- An unreadable `settings.json` is never overwritten and stops what would have used it, with a message naming the file. A readable file with a bad value keeps everything else and reports the bad value.
- Not in this plan: saved defaults; a "never add this artist" action in the playlist editor; carrying the "ignore" tick through *Keep this updated...*.

## Review Focus

1. **A hand-edited `settings.json` with one invalid `/regex/` term.** Expected: the other terms still apply, and the bad one is reported in Settings and by `crosstune settings`. Pinned in Task 2.
2. **A `settings.json` that is not JSON.** Expected: no command or request overwrites it; tools, the server and a scheduled pass say which file to fix. Pinned in Tasks 2, 3 and 5.
3. **An artist whose name reads as a pattern** (`/weird/`, `Sunn O)))`, `AC/DC`) added from Remove artists. Expected: exactly that artist is left out, nothing else, and no error. Pinned in Task 1.
4. **Adding an artist to the never-list when a managed playlist already holds their songs.** Expected: with the defaults, nothing in any managed playlist changes. Where the playlist follows the list, copies the job added go at the next pass and copies the user added stay. Pinned in Task 5.
5. **Two writers at once** (Settings being saved in the page while the offer appends an artist; the CLI while `serve` runs). Expected: neither change is lost. Pinned in Tasks 2 and 3.

---

## File structure

| File | Responsibility |
| ---- | -------------- |
| `src/features/never-list.ts` (new) | The `NeverList` type and pure operations on it: as a filter spec, add, remove, an artist's name as a term |
| `src/features/track-filter.ts` | `withStanding`, and `standing: true` on the exclusions the never-list causes |
| `src/settings/model.ts` (new) | `Settings`, lenient reading of a file's content, strict application of a change, the `SettingsStore` interface, the two error classes |
| `src/cli/settings-store.ts` (new) | `fileSettings()`: the file, its lock, atomic writes |
| `src/server/settings-routes.ts` (new) | `GET`/`PUT /api/settings`, `POST /api/settings/never` |
| `src/server/router.ts` | `ApiDeps.settings`; the never-list merged in `parseFilterInput` |
| `src/cli/args.ts`, `src/cli.ts` | `settings` command; `--no-never-list`; `remove-artists --never` |
| `src/jobs/model.ts`, `refresh.ts`, `run-due.ts`, `format.ts`, `recipes/*` | `never` on three sources; the list and the setting handed to each pass |
| `src/ui/exclusion-label.ts`, `src/ui/never-offer.ts` (new) | Tested wording and the offer's decision |
| `src/web/never.ts`, `src/web/views/settings.ts` (new), `index.html`, five tool views, `views/managed.ts`, `views/playlists.ts` | The Settings section, the "ignore" tick-boxes, the offer |
| `docs/adr/0018-preferences-and-the-never-list.md` (new), `README.md`, `CHANGELOG.md`, `CLAUDE.md` | Documentation |

---

### Task 1: The never-list and standing exclusions

**Files:**
- Create: `src/features/never-list.ts`, `src/features/never-list.test.ts`
- Modify: `src/features/track-filter.ts`, `src/features/track-filter.test.ts`

**Interfaces:**
- Consumes: `compileTerm`, `compileArtistTerm`, `normaliseArtistName`, `TrackFilterSpec`, `TrackFilter` from `track-filter.ts`.
- Produces:
  - `interface NeverList { artists: string[]; tracks: string[]; albums: string[] }`, `type NeverKind = keyof NeverList`, `const EMPTY_NEVER: NeverList`
  - `neverCount(never: NeverList): number`
  - `neverSpec(never: NeverList): TrackFilterSpec` (artists -> `excludeArtists`, tracks -> `excludeTracks`, albums -> `excludeAlbums`; no discs)
  - `artistTerm(name: string): string`
  - `addToNever(never: NeverList, kind: NeverKind, terms: readonly string[]): { never: NeverList; added: string[] }` (throws the `compileTerm` / `compileArtistTerm` error on an invalid pattern)
  - `removeFromNever(never: NeverList, kind: NeverKind, terms: readonly string[]): { never: NeverList; removed: string[] }`
  - `artistsNotOnNever(never: NeverList, names: readonly string[]): string[]`
  - in `track-filter.ts`: `withStanding(filter: TrackFilter, standing: TrackFilterSpec): TrackFilter`; the `track`, `album` and `artist` members of `Exclusion` gain `standing?: true`

- [ ] **Step 1: Write the failing tests for `track-filter.ts`**

```ts
describe("withStanding", () => {
  const drake = { id: "qobuz:1", title: "Hotline Bling", artist: "Drake", album: "Views" } as Track;
  it("marks what only the standing terms exclude", () => {
    const filter = withStanding(NO_FILTER, { excludeArtists: ["Drake"] });
    expect(trackExclusion(drake, filter)).toEqual({ kind: "artist", term: "Drake", standing: true });
  });
  it("lets the tool's own term speak first", () => {
    const filter = withStanding(compileTrackFilter({ excludeArtists: ["drake"] }), { excludeArtists: ["Drake"] });
    expect(trackExclusion(drake, filter)).toEqual({ kind: "artist", term: "drake" });
  });
  it("marks standing title and album terms", () => {
    const filter = withStanding(NO_FILTER, { excludeTracks: ["bling"], excludeAlbums: ["views"] });
    expect(trackExclusion(drake, filter)).toEqual({ kind: "track", term: "bling", standing: true });
    expect(albumExclusion({ id: "qobuz:9", title: "Views" } as Album, filter))
      .toEqual({ kind: "album", term: "views", standing: true });
  });
  it("keeps the tool's discs and adds none", () => {
    const own = compileTrackFilter({ discs: [1] });
    expect([...withStanding(own, { excludeArtists: ["Drake"] }).discs]).toEqual([1]);
  });
  it("is active once it has a standing term, and unchanged without any", () => {
    expect(isFilterActive(withStanding(NO_FILTER, { excludeTracks: ["karaoke"] }))).toBe(true);
    expect(isFilterActive(withStanding(NO_FILTER, {}))).toBe(false);
  });
  it("still answers artistExclusion with the term", () => {
    expect(artistExclusion("Drake", withStanding(NO_FILTER, { excludeArtists: ["Drake"] }))).toBe("Drake");
  });
});
```

- [ ] **Step 2: Run them; they fail** -- `npx vitest run src/features/track-filter.test.ts` -> FAIL, `withStanding` is not exported.

- [ ] **Step 3: Implement in `track-filter.ts`.** Compiled terms carry an optional `standing: true`; `withStanding` appends the standing terms after the filter's own in each of the three lists; `trackExclusion` and `albumExclusion` add `standing: true` to the exclusion when the matching term has it (and omit the key otherwise, so today's objects are unchanged). `artistExclusion`'s signature and return stay as they are.

- [ ] **Step 4: Run them; they pass**, and the rest of `track-filter.test.ts` still does.

- [ ] **Step 5: Write the failing tests for `never-list.ts`**

```ts
describe("artistTerm", () => {
  it("is the name for an ordinary name", () => expect(artistTerm("  Drake ")).toBe("Drake"));
  it.each(["/weird/", "Sunn O)))", "AC/DC", "!!!", "/"])("matches only %s", (name) => {
    const matches = compileArtistTerm(artistTerm(name));
    expect(matches(name)).toBe(true);
    expect(matches(`${name}x`)).toBe(false);
    expect(matches("weird")).toBe(false);
  });
});

describe("addToNever", () => {
  it("adds trimmed terms, skips blanks and what is already there", () => {
    const start: NeverList = { artists: ["Björk"], tracks: ["Live"], albums: [] };
    const artists = addToNever(start, "artists", [" bjork ", "", "Drake", "DRAKE"]);
    expect(artists.added).toEqual(["Drake"]);
    expect(artists.never.artists).toEqual(["Björk", "Drake"]);
    expect(addToNever(start, "tracks", ["live", "karaoke"]).added).toEqual(["karaoke"]);
  });
  it("does not change the list it was given", () => {
    const start = { ...EMPTY_NEVER, artists: ["A"] };
    addToNever(start, "artists", ["B"]);
    expect(start.artists).toEqual(["A"]);
  });
  it("refuses an invalid pattern", () => {
    expect(() => addToNever(EMPTY_NEVER, "tracks", ["/(/"])).toThrow(/Invalid exclude pattern/);
  });
});

describe("removeFromNever", () => {
  it("removes by the same sameness as adding", () => {
    const out = removeFromNever({ artists: ["Björk", "Drake"], tracks: [], albums: [] }, "artists", ["BJORK", "Nobody"]);
    expect(out.removed).toEqual(["Björk"]);
    expect(out.never.artists).toEqual(["Drake"]);
  });
});

describe("artistsNotOnNever", () => {
  it("leaves out names a plain or pattern term already catches, once each", () => {
    const never = { artists: ["Drake", "/^the /"], tracks: [], albums: [] };
    expect(artistsNotOnNever(never, ["Drake", "Nick Drake", "The Cure", "nick drake"])).toEqual(["Nick Drake"]);
  });
});

it("neverSpec and neverCount", () => {
  const never = { artists: ["A"], tracks: ["b", "c"], albums: ["d"] };
  expect(neverSpec(never)).toEqual({ excludeArtists: ["A"], excludeTracks: ["b", "c"], excludeAlbums: ["d"] });
  expect(neverCount(never)).toBe(4);
});
```

- [ ] **Step 6: Run them; they fail** -- module not found.

- [ ] **Step 7: Implement `never-list.ts`.** Two terms are the same when: both are plain artist terms with equal `normaliseArtistName`; both are plain track or album terms equal after trimming and lower-casing; or they are the same `/pattern/` string. `artistTerm` returns the trimmed name unless it would be read as a pattern (two or more characters, starting and ending with `/`), in which case it returns `/^<name with regex characters escaped>$/`. `artistsNotOnNever` compiles `neverSpec(never)` once and uses `artistExclusion`.

- [ ] **Step 8: Run them; they pass.** `npx vitest run src/features/never-list.test.ts src/features/track-filter.test.ts`

- [ ] **Step 9: Commit** -- `git commit -m "feat(settings): a never-list, and exclusions that say they came from it"`

---

### Task 2: Settings model and file store

**Files:**
- Create: `src/settings/model.ts`, `src/settings/model.test.ts`, `src/cli/settings-store.ts`, `src/cli/settings-store.test.ts`

**Interfaces:**
- Consumes: Task 1's `NeverList`, `EMPTY_NEVER`, `addToNever`; `configDir()` from `src/cli/config-dir.ts`; `withLockSync`, `SyncLockOptions` from `src/cli/file-lock.ts`. Follow `src/cli/match-store.ts` for the read-inside-the-lock, temp-file-and-rename shape.
- Produces (in `src/settings/model.ts`):
  - `interface Settings { never: NeverList; offerNeverAfterRemove: boolean; neverInManaged: boolean }`
  - `const SETTINGS_VERSION = 1`, `const DEFAULT_SETTINGS: Settings` (`EMPTY_NEVER`, offer `true`, in managed `false`), `const MAX_NEVER_TERMS = 2000` (per kind), `const MAX_TERM_LENGTH = 200`
  - `class SettingsError extends Error` (a value that is not acceptable) and `class SettingsFileError extends Error` (the file cannot be used)
  - `interface SettingsRead { settings: Settings; problems: string[] }`
  - `readSettings(raw: unknown): SettingsRead` -- lenient, for a file's content
  - `changeSettings(current: Settings, change: unknown): Settings` -- strict, for a request or a command
  - `interface SettingsStore { read(): SettingsRead; update(change: (settings: Settings) => Settings): Settings }`
- Produces (in `src/cli/settings-store.ts`): `fileSettings(dir: string = configDir(), lockOptions: SyncLockOptions = {}): SettingsStore`

- [ ] **Step 1: Write the failing model tests**

```ts
describe("readSettings", () => {
  it("gives the defaults for an empty object", () => {
    expect(readSettings({ version: 1 })).toEqual({ settings: DEFAULT_SETTINGS, problems: [] });
  });
  it("keeps what is good and reports what is not", () => {
    const { settings, problems } = readSettings({
      version: 1,
      never: { artists: ["Drake", 7, "/(/", " drake "], tracks: ["karaoke"], albums: "no" },
      offerNeverAfterRemove: "yes",
      neverInManaged: 1,
    });
    expect(settings).toEqual({
      never: { artists: ["Drake"], tracks: ["karaoke"], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false,
    });
    expect(problems).toHaveLength(5); // 7, "/(/", albums, offerNeverAfterRemove, neverInManaged
    expect(problems.join("\n")).toMatch(/never\.artists/);
    expect(problems.join("\n")).toMatch(/offerNeverAfterRemove/);
    expect(problems.join("\n")).toMatch(/neverInManaged/);
  });
  it("drops a term longer than the limit, with a problem", () => {
    const { settings, problems } = readSettings({ version: 1, never: { artists: ["x".repeat(201)] } });
    expect(settings.never.artists).toEqual([]);
    expect(problems).toHaveLength(1);
  });
  it.each([null, [], "text", 3])("refuses %j as not a settings file", (raw) => {
    expect(() => readSettings(raw)).toThrow(SettingsFileError);
  });
  it("refuses a file from a newer version", () => {
    expect(() => readSettings({ version: 2 })).toThrow(/newer/);
  });
});

describe("changeSettings", () => {
  const current: Settings = {
    never: { artists: ["A"], tracks: ["t"], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false,
  };
  it("changes only the keys given", () => {
    expect(changeSettings(current, { offerNeverAfterRemove: false }))
      .toEqual({ ...current, offerNeverAfterRemove: false });
    expect(changeSettings(current, { neverInManaged: true })).toEqual({ ...current, neverInManaged: true });
    expect(changeSettings(current, { never: { artists: ["B", "b", " "] } }).never)
      .toEqual({ artists: ["B"], tracks: ["t"], albums: [] });
  });
  it.each([
    [{ nope: 1 }, /unknown setting: nope/],
    [{ never: { artists: "A" } }, /never\.artists must be a list of terms/],
    [{ never: { tracks: ["/(/"] } }, /Invalid exclude pattern/],
    [{ never: { labels: [] } }, /unknown setting: never\.labels/],
    [{ offerNeverAfterRemove: "no" }, /offerNeverAfterRemove must be true or false/],
    [{ neverInManaged: "on" }, /neverInManaged must be true or false/],
    [{ never: { artists: ["x".repeat(201)] } }, /at most 200 characters/],
    ["text", /settings must be an object/],
  ])("refuses %j", (change, message) => {
    expect(() => changeSettings(current, change)).toThrow(SettingsError);
    expect(() => changeSettings(current, change)).toThrow(message);
  });
  it("refuses more than 2000 terms of one kind", () => {
    const many = Array.from({ length: 2001 }, (_, i) => `artist ${i}`);
    expect(() => changeSettings(current, { never: { artists: many } })).toThrow(/at most 2000/);
  });
});
```

- [ ] **Step 2: Run; fail** (module not found). **Step 3: Implement `model.ts`.** `readSettings` reuses `addToNever` one term at a time so a bad term is caught and reported as `never.<kind>: "<term>" <reason>` while its neighbours are kept. **Step 4: Run; pass.**

- [ ] **Step 5: Write the failing store tests** (each in a fresh `mkdtempSync` directory)

```ts
it("reads the defaults when there is no file, and writes nothing", () => {
  expect(fileSettings(dir).read()).toEqual({ settings: DEFAULT_SETTINGS, problems: [] });
  expect(existsSync(join(dir, "settings.json"))).toBe(false);
});
it("writes a private, versioned file", () => {
  fileSettings(dir).update((s) => ({ ...s, offerNeverAfterRemove: false }));
  const path = join(dir, "settings.json");
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    version: 1, never: { artists: [], tracks: [], albums: [] }, offerNeverAfterRemove: false, neverInManaged: false,
  });
});
it("applies each change to what the file holds then, not to what was read earlier", () => {
  const one = fileSettings(dir);
  const two = fileSettings(dir);
  one.read();
  two.update((s) => ({ ...s, never: { ...s.never, artists: ["A"] } }));
  one.update((s) => ({ ...s, offerNeverAfterRemove: false }));
  expect(fileSettings(dir).read().settings).toEqual({
    never: { artists: ["A"], tracks: [], albums: [] }, offerNeverAfterRemove: false, neverInManaged: false,
  });
});
it("keeps top-level keys it does not know", () => {
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1, notify: { channels: [] } }));
  fileSettings(dir).update((s) => ({ ...s, offerNeverAfterRemove: false }));
  expect(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).notify).toEqual({ channels: [] });
});
it("never overwrites a file it cannot read", () => {
  writeFileSync(join(dir, "settings.json"), "{ not json");
  const store = fileSettings(dir);
  expect(() => store.read()).toThrow(SettingsFileError);
  expect(() => store.read()).toThrow(/settings\.json cannot be read; fix or remove it/);
  expect(() => store.update((s) => s)).toThrow(SettingsFileError);
  expect(readFileSync(join(dir, "settings.json"), "utf8")).toBe("{ not json");
});
it("reports a bad value and still writes the rest back", () => {
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ version: 1, never: { artists: ["A", "/(/"] } }));
  expect(fileSettings(dir).read().problems).toHaveLength(1);
});
```

- [ ] **Step 6: Run; fail. Step 7: Implement `settings-store.ts`.** The error message includes the full path. `update` reads and parses inside the lock, calls `change`, and writes `{ ...unknownTopLevelKeys, version: 1, never, offerNeverAfterRemove, neverInManaged }` with two-space indentation and a trailing newline. **Step 8: Run; pass.**

- [ ] **Step 9: Commit** -- `git commit -m "feat(settings): settings.json, read leniently and written under a lock"`

---

### Task 3: Server -- settings routes and the never-list in every chooser route

**Files:**
- Create: `src/server/settings-routes.ts`, `src/server/settings-routes.test.ts`
- Modify: `src/server/router.ts` (`ApiDeps` at ~234, `FOR_ALL` at ~366, `route()` at ~441, `parseFilterInput` at ~1065 and its nine callers, the error mapping at ~330), `src/server/router.test.ts`, `src/server/http.ts` (pass `settings` through `startServer`'s options as `matches` is), `src/cli.ts` `startUi` (~932: add `settings: fileSettings()`)

**Interfaces:**
- Consumes: `SettingsStore`, `SettingsError`, `SettingsFileError`, `changeSettings` (Task 2); `addToNever`, `artistTerm`, `artistsNotOnNever`, `neverSpec` (Task 1); `withStanding` (Task 1).
- Produces:
  - `ApiDeps.settings?: SettingsStore`
  - `GET /api/settings` -> 200 `{ settings: Settings, problems: string[] }`
  - `PUT /api/settings`, body any subset of `{ never: { artists?, tracks?, albums? }, offerNeverAfterRemove?, neverInManaged? }` -> 200 `{ settings, problems: [] }`; 400 `{ error }` for a `SettingsError`
  - `POST /api/settings/never`, body `{ artists: string[] }` (artist **names**, 1 to 500 of them) -> 200 `{ added: string[], settings }`
  - any of them with an unusable file -> 409 `{ error, kind: "settings-file" }`; without `deps.settings` -> 404
  - a request's `filter` may carry `ignoreNever: boolean`

- [ ] **Step 1: Write the failing route tests** against `settingsRoutes(req, store)` with an in-memory `SettingsStore`:

```ts
it("GET answers the settings and their problems", ...);            // 200, body equals store.read()
it("PUT changes only what it names", async () => {
  // store starts with never.artists ["A"]
  const res = await settingsRoutes(put({ offerNeverAfterRemove: false }), store);
  expect(res.status).toBe(200);
  expect(store.read().settings).toEqual({
    never: { artists: ["A"], tracks: [], albums: [] }, offerNeverAfterRemove: false, neverInManaged: false,
  });
});
it("PUT refuses a bad pattern and changes nothing", ...);          // 400, error matches /Invalid exclude pattern/
it("POST never adds names as terms that match only them", async () => {
  const res = await settingsRoutes(post("/api/settings/never", { artists: ["Drake", "/weird/", "drake"] }), store);
  expect(res.body).toMatchObject({ added: ["Drake", "/^\\/weird\\/$/"] });
});
it("POST never skips artists the list already catches", ...);      // start with ["/^the /"], add ["The Cure"] -> added []
it.each([[{}], [{ artists: [] }], [{ artists: [1] }], [{ artists: Array(501).fill("a") }]])
  ("POST never refuses %j", ...);                                  // 400 "artists must be a list of 1 to 500 names"
it("answers 409 naming the file when it cannot be read", ...);     // store.read throws SettingsFileError
it("answers 404 for another method or path", ...);
```

- [ ] **Step 2: Run; fail. Step 3: Implement `settings-routes.ts`** (`SETTINGS_PREFIX = "/api/settings"`). **Step 4: Run; pass.**

- [ ] **Step 5: Write the failing router tests** in `router.test.ts`, through `handleApi`, beside the existing tests of the from-artists resolve route (reuse their stub service and request helper):

```ts
// deps.settings holds never.artists ["<the stub's artist>"]
it("marks tracks the never-list leaves out, as it marks a filter's", ...);
//   every track of that artist comes back with exclusion { kind: "artist", term, standing: true }
it("ignores the never-list when the filter says so", ...);          // filter: { ignoreNever: true } -> no exclusion
it("applies the never-list when no filter is sent at all", ...);
it("refuses filter.ignoreNever that is not true or false", ...);    // 400 "filter.ignoreNever must be true or false"
it("answers as before without a settings store", ...);              // deps.settings undefined -> no exclusion
it("serves /api/settings with no service connected and with X-Music-Service: all", ...);
it("answers 409 on a chooser route when settings.json cannot be read", ...);
```

- [ ] **Step 6: Run; fail. Step 7: Implement in `router.ts`.** `parseFilterInput(raw: unknown, never: NeverList | undefined)`: after compiling the request's own filter, return `withStanding(own, neverSpec(never))` unless `never` is undefined or `raw.ignoreNever === true`. Its nine callers (`similarTracks`, `parseSimilarInput`, `parseResolveInput`, `parseResolveAlbumsInput`, `parseAlbumTracksInput`, `resolveDiscographyRoute`, `parseWordPlayInput`, `newReleases`, `commitNewReleasesRoute`) pass `deps.settings?.read().settings.never`; the four `parse*Input` functions gain that parameter from their own callers. `/api/settings` is dispatched in `route()` before anything that needs a service and is added to `FOR_ALL`. `SettingsFileError` maps to 409 with `kind: "settings-file"` where service errors are mapped.

- [ ] **Step 8: Run the whole server suite; pass.** `npx vitest run src/server`

- [ ] **Step 9: Commit** -- `git commit -m "feat(server): settings routes, and the never-list in every tool that chooses music"`

---

### Task 4: CLI -- `settings`, `--no-never-list`, `remove-artists --never`

(`jobs create` does not take `--no-never-list`; its own flag is Task 5's.)

**Files:**
- Modify: `src/cli/args.ts` (`FilterFlags` at ~145; the parsers that build one at ~459, ~546, ~975, ~1379, ~1564; `RemoveArtistsArgs` at ~1728), `src/cli/args.test.ts`, `src/features/playlist-manager.ts` (+ its test), `src/cli.ts` (dispatch beside `accounts` at ~547; the six `compileTrackFilter(parsed.filter)` sites at ~1513, ~1569, ~1617, ~1675, ~2462, ~2573; `runRemoveArtists` at ~1961; `printUsage` and the header comment)

**Interfaces:**
- Consumes: `fileSettings` (Task 2); `addToNever`, `removeFromNever`, `artistTerm`, `artistsNotOnNever`, `neverCount`, `neverSpec`, `EMPTY_NEVER` (Task 1); `withStanding`.
- Produces:
  - the five tool parsers that build a `FilterFlags` (not `jobs create`) return `ignoreNever: boolean` (`--no-never-list`)
  - `type SettingsArgs = { action: "show" } | { action: "never-add" | "never-remove"; kind: NeverKind; terms: string[] } | { action: "never-clear" } | { action: "offer-never" | "never-in-managed"; on: boolean }` and `parseSettingsArgs(argv: readonly string[]): SettingsArgs`
  - `RemoveArtistsArgs.never: boolean` (`--never`)
  - in `playlist-manager.ts`: `removedArtistNames(plan: RemoveArtistsPlan, removals: readonly PlaylistRemoval[]): string[]` -- the distinct `names` of the hits whose entry is in `removals`, in first-seen order

- [ ] **Step 1: Write the failing parser tests**

```ts
it.each([
  [[], { action: "show" }],
  [["never", "add", "Drake", "Nick Cave"], { action: "never-add", kind: "artists", terms: ["Drake", "Nick Cave"] }],
  [["never", "add", "--track", "karaoke"], { action: "never-add", kind: "tracks", terms: ["karaoke"] }],
  [["never", "remove", "--album", "Greatest Hits"], { action: "never-remove", kind: "albums", terms: ["Greatest Hits"] }],
  [["never", "clear"], { action: "never-clear" }],
  [["offer-never", "off"], { action: "offer-never", on: false }],
  [["never-in-managed", "on"], { action: "never-in-managed", on: true }],
])("parseSettingsArgs(%j)", (argv, expected) => expect(parseSettingsArgs(argv)).toEqual(expected));

it.each([
  [["never", "add"], /at least one term/],
  [["never", "add", "--track", "--album", "x"], /only one of --artist, --track and --album/],
  [["never", "add", "--track", "/(/"], /Invalid exclude pattern/],
  [["never", "frob"], /settings never add, remove or clear/],
  [["offer-never", "maybe"], /on or off/],
  [["never-in-managed"], /on or off/],
  [["colour", "blue"], /Unknown settings action: colour/],
])("parseSettingsArgs(%j) throws", (argv, message) => expect(() => parseSettingsArgs(argv)).toThrow(message));

it("takes --no-never-list without counting it as a filter", () => {
  const parsed = parsePlaylistFromArtistsArgs(["Air", "--no-never-list"]);   // use each parser's real name and minimum arguments
  expect(parsed.ignoreNever).toBe(true);
  expect(parsed.filter).toBeUndefined();
});
it("defaults ignoreNever to false", ...);                                    // one assertion per parser that has a FilterFlags
it("parses remove-artists --never", ...);                                    // never: true; default false
```

and in `playlist-manager.test.ts`:

```ts
it("names the artists whose songs are being removed, once each, in order", ...);
//   two playlists; hits naming ["B"], ["A","B"], ["C"]; removals cover the first two entries only -> ["B", "A"]
```

- [ ] **Step 2: Run; fail. Step 3: Implement the parsers and `removedArtistNames`. Step 4: Run; pass.**

- [ ] **Step 5: Wire `cli.ts`** (glue; kept thin):
  - `toolFilter(spec: TrackFilterSpec | undefined, ignoreNever: boolean): TrackFilter | undefined` -- reads `fileSettings().read().settings.never`; returns `undefined` when there is no spec and the list is empty or ignored (so an empty list changes nothing); otherwise `withStanding(compileTrackFilter(spec ?? {}), ...)`. When the list is applied it logs once, at info: `Your never-list is applied (N entries); --no-never-list ignores it.` The six sites call it.
  - `settings` runs beside `accounts`, before any sign-in. `show` prints the three lists, whether the offer is on, whether managed playlists follow the list, and any problems as warnings; with `--json` the output holds `settings` and `problems`. The other actions print what was added or removed (`Added 2 to your never-list: Drake, Nick Cave.` / `Nothing to add: already on your never-list.`) and set `added` or `removed` in the JSON output. A `SettingsFileError` ends the command with its message and exit code 1.
  - `remove-artists`: with `--apply --never`, after the removal, `addToNever(..., "artists", names.map(artistTerm))` for `artistsNotOnNever(never, removedArtistNames(plan, removals))` and log `Added N to your never-list: ...`; JSON `neverAdded`. With `--never` on a dry run: `(would also add to your never-list: ...)`. Without `--never`, when something was removed and some names are not on the list, end with `To keep them out of new playlists too: crosstune settings never add "A" "B"`.
  - `printUsage` and the header comment gain the `settings` lines, `--no-never-list` and `--never`.

- [ ] **Step 6: Check by hand with a temp config dir**

Run: `XDG_CONFIG_HOME=$(mktemp -d) sh -c 'npm run -s dev -- settings never add Drake "/weird/" && npm run -s dev -- settings never add --track karaoke && npm run -s dev -- --json settings'`
Expected: two "Added" lines, then JSON whose `settings.never` is `{"artists":["Drake","/weird/"],"tracks":["karaoke"],"albums":[]}` and `problems` is `[]`.

- [ ] **Step 7: `npm test && npm run typecheck`; pass. Step 8: Commit** -- `git commit -m "feat(cli): settings command, --no-never-list, and remove-artists --never"`

---

### Task 5: Managed playlists follow the never-list where asked to

**Files:**
- Modify: `src/jobs/model.ts` (source types at ~83-145, their validators, `source()` at ~773), `src/jobs/recipes/common.ts` (`RecipeContext`, `neverFor`), `recipes/index.ts` (`SourceContext`), `recipes/new-releases.ts` (~47), `recipes/discovery.ts` (~59), `recipes/smart.ts` (~140), `src/jobs/refresh.ts` (`PassOptions` ~99, `sourceStep` ~302), `src/jobs/run-due.ts` (`RunDueDeps` ~42, the pass at ~99 and ~197), `src/jobs/format.ts` (`describeSource`), `src/cli/args.ts` (jobs create, ~2110), `src/cli.ts` (`jobRunnerDeps` ~1070, `jobsApi.preview` ~1290), and each one's test file

**Interfaces:**
- Consumes: `NeverList`, `neverSpec` (Task 1); `withStanding`; `fileSettings` and `Settings.neverInManaged` (Task 2).
- Produces:
  - `never?: "apply" | "ignore"` on `NewReleasesSource`, `SmartSource`, `DiscoverySource` (absent: as in Settings); `const NEVER_CHOICES = ["apply", "ignore"] as const`
  - in `recipes/common.ts`: `interface ManagedNever { list: NeverList; byDefault: boolean }` and `neverFor(source: { never?: "apply" | "ignore" }, never: ManagedNever | undefined): NeverList | undefined` -- the list when this source follows it, else undefined
  - `PassOptions.never?: ManagedNever`, `SourceContext.never?: ManagedNever`; `RecipeContext.never?: NeverList` (already decided by `neverFor`)
  - `RunDueDeps.never?: () => ManagedNever`
  - `jobs create <new-releases|smart|discovery> ... --never-list apply|ignore`

- [ ] **Step 1: Write the failing tests**

```ts
// recipes/common.test.ts (or sources.test.ts, where the helpers are tested)
const list = { artists: ["X"], tracks: [], albums: [] };
it.each([
  [undefined, false, undefined],   // as in Settings, and Settings says no
  [undefined, true, list],         // as in Settings, and Settings says yes
  ["apply", false, list],
  ["ignore", true, undefined],
])("neverFor(never: %j, byDefault: %j)", (never, byDefault, expected) => {
  expect(neverFor(never === undefined ? {} : { never }, { list, byDefault })).toEqual(expected);
});
it("neverFor is undefined when no never-list was handed over", () => expect(neverFor({ never: "apply" }, undefined)).toBeUndefined());

// model.test.ts
it.each(["new-releases", "smart", "discovery"])("keeps never on a %s source", ...);   // "apply" and "ignore" both round-trip
it("leaves never out when it is not given", ...);                                     // key absent
it.each(["combined", "follow"])("refuses never on a %s source", ...);                 // /never does not apply to a (combined|follow) source/
it("refuses a never that is not apply or ignore", ...);                               // /source\.never must be one of: apply, ignore/

// recipes: beside the existing tests of each recipe, with their stubs; ctx.never is the list itself
it("new-releases leaves out a never-listed artist's release", ...);                   // none of its tracks desired
it("new-releases is as before without ctx.never", ...);
it("discovery neither suggests nor picks a never-listed artist", ...);
it("smart leaves out a never-listed artist, and a never-listed title term", ...);
it("combined is not touched by the never-list", ...);                                 // resolveSource with a ManagedNever that applies by default -> same desired tracks

// recipes/index (resolveSource)
it("applies the list to a source that says apply, though Settings says no", ...);
it("does not apply it to a source that says ignore, though Settings says yes", ...);
it("does not apply it by default", ...);                                              // { list, byDefault: false }, source without never -> the never-listed artist is desired

// refresh.test.ts -- Review Focus 4
it("changes nothing in a managed playlist while Settings says no", ...);
//   state.owned holds a copy by artist X; options.never = { list: { artists: ["X"], ... }, byDefault: false } -> result.removed === 0
it("takes out the job's own copy of a never-listed artist, and leaves the user's", ...);
//   the playlist holds an owned copy by X and a copy by X that is not owned;
//   options.never = { list: { artists: ["X"], ... }, byDefault: true } removes exactly the owned one

// run-due.test.ts
it("hands the never-list and the setting to each pass", ...);                         // deps.never returns M -> deps.refresh called with options.never equal to M
it("reads them once per run", ...);                                                   // two due jobs -> deps.never called once
it("runs nothing when settings.json cannot be read", ...);
//   deps.never throws SettingsFileError("... settings.json cannot be read; fix or remove it")
//   -> the same summary a jobs.json that cannot be read gives (status "jobs-file-error"), its message the error's; refresh never called

// format.test.ts
it.each([["apply", ", applying your never-list"], ["ignore", ", ignoring your never-list"]])
  ("says when a source is set to %s", ...);                                           // describeSource(...) ends with it; nothing added when never is absent

// args.test.ts
it("jobs create takes --never-list apply|ignore for new-releases, smart and discovery", ...);
it("jobs create refuses --never-list for combined and follow", ...);                  // /--never-list applies only to new-releases, smart and discovery/
it("jobs create refuses --never-list sometimes", ...);                                // /--never-list must be one of: apply, ignore/
```

- [ ] **Step 2: Run; fail.**

- [ ] **Step 3: Implement.** `resolveSource` computes `neverFor(source, ctx.never)` and passes the result as the recipe context's `never` to new-releases, smart and discovery, and to no other source. In new-releases and discovery the existing `filter` becomes `withStanding(<as now>, neverSpec(ctx.never))` when `ctx.never` is defined; it is the same object already handed to `similarSnapshot` and `findNewReleases`. In smart, a candidate that meets the rules is dropped when `trackExclusion(track, withStanding(NO_FILTER, neverSpec(ctx.never)))` is defined (compiled once per resolve). `runDue` calls `deps.never` once, before the first job, inside the same error handling that turns an unreadable `jobs.json` into a `jobs-file-error` summary.

- [ ] **Step 4: Wire `cli.ts`:** `jobRunnerDeps` adds `never: () => { const { settings } = fileSettings(dir).read(); return { list: settings.never, byDefault: settings.neverInManaged }; }`; `jobsApi.preview` passes the same in its `runPass` options, so a preview shows what a pass would do. `settings never-in-managed on|off` (parsed in Task 4) writes the setting and prints `Managed playlists now follow your never-list, unless one says otherwise.` / `Managed playlists no longer follow your never-list, unless one says otherwise.`

- [ ] **Step 5: `npm test && npm run typecheck`; pass. Step 6: Commit** -- `git commit -m "feat(jobs): managed playlists follow the never-list where asked to"`

---

### Task 6: Web -- Settings, the "ignore" tick-boxes, the offer

**Files:**
- Create: `src/ui/exclusion-label.ts` (+ test), `src/ui/never-offer.ts` (+ test), `src/web/never.ts`, `src/web/views/settings.ts`
- Modify: `src/web/api.ts` (`Exclusion`, `FilterInput`), `src/web/tracks.ts` (use the moved label), `src/web/index.html`, `src/web/main.ts` (init the new view), `src/web/views/playlist.ts` (~110), `albums.ts` (~182), `similar.ts` (~253), `word-play.ts` (~176), `new-releases.ts` (~132), `managed.ts` (~593, ~821), `playlists.ts` (`removeArtists`, ~464), the stylesheet the Settings page uses

**Interfaces:**
- Consumes: the routes of Task 3; `Settings`; `artistsNotOnNever`, `neverCount`; `removedArtistNames` (Task 4; a value import from `features/`, as `playlist-editor.ts` already does).
- Produces:
  - `src/ui/exclusion-label.ts`: `exclusionLabel(exclusion: Exclusion): string` -- today's strings, and for `standing: true`: `on your never-list: artist "X"`, `on your never-list: title matches "x"`, `on your never-list: album matches "x"`
  - `src/ui/never-offer.ts`: `neverOffer(settings: Settings | undefined, removed: readonly string[]): string[]` -- `[]` when settings are unknown or the offer is off, else `artistsNotOnNever(settings.never, removed)`; and `offerLines(names: readonly string[]): string[]` -- the names, at most 10, then `and N more`
  - `src/web/never.ts`: `loadSettings(): Promise<void>`, `settings(): Settings | undefined`, `saveSettings(change: object): Promise<Settings>`, `addArtistsToNever(names: readonly string[]): Promise<string[]>`, `ignoreNever(id: string): boolean`
  - element ids: `never-artists`, `never-tracks`, `never-albums` (textareas, one term per line), `never-managed` and `never-offer` (checkboxes), `never-save`, `never-error`, `never-result`, `never-problems`; tick-boxes `ignore-never`, `album-ignore-never`, `similar-ignore-never`, `wp-ignore-never`, `releases-ignore-never`, each inside a `<label class="checkbox never-ignore" hidden>`; and a `<select id="managed-never">` in the managed-playlist form with the values `""`, `apply`, `ignore`
  - `src/ui/never-offer.ts` also exports `managedNeverLabel(byDefault: boolean): string` -- the first option's text: `As in Settings (applied)` / `As in Settings (not applied)`

- [ ] **Step 1: Write the failing `src/ui` tests**

```ts
// exclusion-label.test.ts
it.each([
  [{ kind: "artist", term: "Drake" }, 'excluded: artist matches "Drake"'],
  [{ kind: "artist", term: "Drake", standing: true }, 'on your never-list: artist "Drake"'],
  [{ kind: "track", term: "karaoke", standing: true }, 'on your never-list: title matches "karaoke"'],
  [{ kind: "album", term: "hits", standing: true }, 'on your never-list: album matches "hits"'],
  [{ kind: "disc", disc: 2 }, "excluded: disc 2"],
  [{ kind: "favourite" }, "Already in your Favourites"],
  [{ kind: "repeat", of: "Song" }, "Same song as Song above"],
])("%j", (exclusion, label) => expect(exclusionLabel(exclusion as Exclusion)).toBe(label));

// never-offer.test.ts
const on: Settings = { never: { artists: ["Drake"], tracks: [], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false };
it("offers the removed artists that are not on the list yet", () =>
  expect(neverOffer(on, ["Drake", "Air", "air"])).toEqual(["Air"]));
it("offers nothing when the offer is off, or the settings are unknown", () => {
  expect(neverOffer({ ...on, offerNeverAfterRemove: false }, ["Air"])).toEqual([]);
  expect(neverOffer(undefined, ["Air"])).toEqual([]);
});
it("words the managed form's default choice from the setting", () => {
  expect(managedNeverLabel(true)).toBe("As in Settings (applied)");
  expect(managedNeverLabel(false)).toBe("As in Settings (not applied)");
});
it("lists at most ten names", () =>
  expect(offerLines(Array.from({ length: 13 }, (_, i) => `A${i}`))).toEqual([...Array.from({ length: 10 }, (_, i) => `A${i}`), "and 3 more"]));
```

- [ ] **Step 2: Run; fail. Step 3: Implement both modules; `web/tracks.ts` imports `exclusionLabel` instead of defining it. Step 4: Run; pass.**

- [ ] **Step 5: Build the page glue.**
  - `web/never.ts` keeps the last settings read; `loadSettings` is called once at start-up and after every save; after each load it un-hides every `.never-ignore` label when `neverCount > 0` (hides them otherwise) and unticks a hidden one. A failed load leaves them hidden and the settings unknown.
  - Each of the five tool views adds `ignoreNever: ignoreNever("<its id>")` to the `FilterInput` it already builds.
  - `managed.ts`: the form gets a field "My never-list" with the select `managed-never` (options: `managedNeverLabel(settings.neverInManaged)`, "Apply to this playlist", "Ignore for this playlist"), shown only for new-releases, smart and discovery sources; it reads and writes `source.never` (the empty value leaves the key out). Its hint: "Where it applies, songs crosstune added that your never-list covers leave this playlist at its next refresh. Songs you added stay."

  - Settings page, between *Artwork* and *Your data*: heading **Never-list**; the hint "Artists, and words in song or album titles, that crosstune never adds when it chooses music for you: new playlists from artists or albums, similar artists, new releases and word play. Copies, imports and linked playlists are not affected, and nothing is removed from playlists you made. One per line; `/pattern/` for a regular expression."; the three labelled textareas (*Artists*, *Song titles*, *Albums*); the checkbox `never-managed`, "Also apply it to managed playlists", with the hint "Off: managed playlists take no notice of this list. On: each one also drops the songs crosstune itself added that the list covers, at its next refresh; songs you added stay. Each managed playlist can be set differently."; the checkbox `never-offer`, "After removing artists, offer to add them to my never-list"; **Save**. Problems the server reports are listed in `never-problems`. Saving sends one `PUT` with `never`, `neverInManaged` and `offerNeverAfterRemove`, shows "Saved." or the server's error, and reloads the settings.
  - `playlists.ts` `removeArtists()`: before `ticked.clear()`, take `removedArtistNames(plan, removals)`; after a removal that removed something, and after the existing result message, `const names = neverOffer(settings(), removed)`; when non-empty, `openDialog` with title `Never add this artist again?` / `Never add these artists again?`, body: "crosstune will leave them out when it chooses music for you. Nothing more is removed from the playlists you made." (and, only when `settings().neverInManaged` is on, a second paragraph: "Managed playlists that follow your never-list will drop the songs crosstune added by them at their next refresh."), then `offerLines(names)` as a list, then a checkbox labelled "Don't ask again"; `confirm: "Add to never-list"`, `cancel: "Not now"`. Afterwards: if the box is ticked, `saveSettings({ offerNeverAfterRemove: false })`; if confirmed, `addArtistsToNever(names)` and say `Added N to your never-list.` A failure of either is shown in `pl-error` and does not undo the removal's own message.

- [ ] **Step 6: `npm run typecheck && npm run build`; both pass.**

- [ ] **Step 7: Check in the running page** with the `run-crosstune` skill's headless driver over its stub server and a temp `XDG_CONFIG_HOME`: (a) Settings: type an artist and a title term, Save, reload, both are still there and `settings.json` holds them; type `/(/`, Save, the error is shown and the file is unchanged. (b) Playlist from artists with that artist: their tracks are unticked with `on your never-list: artist "..."`; tick *Ignore my never-list*, preview again, they are ticked. (c) Remove artists on a scratch playlist: the dialog appears naming the artist; *Add to never-list* puts them in the file; repeat with another artist, tick *Don't ask again*, *Not now*: nothing is added, `offerNeverAfterRemove` is false, and a third removal shows no dialog. (d) Managed playlists: the form of a discovery playlist shows "My never-list: As in Settings (not applied)"; tick *Also apply it to managed playlists* in Settings, save, and the form says "(applied)"; a combined playlist's form has no such field. Take a screenshot of the Settings section and of the dialog.

- [ ] **Step 8: Commit** -- `git commit -m "feat(web): the never-list in Settings, in each tool, and offered after Remove artists"`

---

### Task 7: Documentation

**Files:**
- Create: `docs/adr/0018-preferences-and-the-never-list.md`
- Modify: `README.md` (Filters; `remove-artists`; a new "Settings and the never-list" subsection under Commands; "What crosstune keeps" table; Web UI), `CHANGELOG.md` (`[Unreleased]` / Added), `CLAUDE.md` (the layer list gains `src/settings/`; the config-dir sentence gains "settings")

- [ ] **Step 1: Write ADR-0018** in the form of ADR-0017 (Status: accepted, 2026-11-26). Decisions to record, each with its reason: one `settings.json` for every preference kept on the server, with unknown keys preserved so features can add theirs; a credential kept there later is never returned to the page; the never-list is merged into the tools' own filter rather than applied afterwards, so previews show and can override it; it applies to tools that choose and not to copies; managed playlists follow it only where the user says so (a setting, off by default, and a choice per playlist), because a pass has no preview and would otherwise take songs out unseen; where one follows it, its own copies go and the user's never do; an unreadable file is never overwritten; album covers remain a browser preference (ADR-0004). Consequences: discovery follows it from the next rotation; `forget <service>` leaves it alone (it holds names, not ids).

- [ ] **Step 2: README and CHANGELOG.** The README documents `settings`, `settings never add|remove|clear [--artist|--track|--album]`, `settings never-in-managed on|off`, `settings offer-never on|off`, `--no-never-list`, `jobs create ... --never-list apply|ignore`, `remove-artists --never`, the Settings section and the offer, in the manual's existing voice, and adds the `settings.json` row. The CHANGELOG entry is one **Added** item, "A never-list", saying what it does, where it applies and does not, the Remove-artists offer, and the commands.

- [ ] **Step 3: `npm test && npm run typecheck`; pass. Step 4: Commit** -- `git commit -m "docs: the never-list, settings.json and ADR-0018"`
