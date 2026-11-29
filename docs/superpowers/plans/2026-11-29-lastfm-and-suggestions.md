# Last.fm, the source of similar artists, and Suggest songs -- Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Connect Last.fm read-only, let the user choose where similar artists come from (Last.fm included), and add a "Suggest songs" playlist tool that offers songs similar to a playlist's own, from Last.fm, to review and add.

**Architecture:** Last.fm is not a `MusicService`: a client in `src/lastfm/` (parsers, a process-wide limiter, a 30-day on-disk cache) configured from a `lastfm` section of `settings.json`. A wrapper over the gap-filled service answers `getSimilarArtists` from the chosen source, so features and jobs do not change. Suggest songs is a pure feature split into steps (choose seeds, ask, rank, find) that the page drives in batches behind a progress bar and the CLI composes in one run.

**Tech Stack:** TypeScript (NodeNext, strict, `noUncheckedIndexedAccess`), Node >= 18 built-in `fetch`/`node:crypto`/`node:fs`, Vitest, esbuild for the page. No runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-11-29-lastfm-and-suggestions-design.md` (read it first; this plan argues from it).

## Global Constraints

- Zero runtime dependencies; relative imports end in `.js`.
- Nothing calls Last.fm unless `settings.json` has a `lastfm` section (username and API key). No data to a third party without the user turning it on.
- The API key never reaches the page (masked view shows only the last four characters) and never appears in an error message, a log line or a notice. Request URLs carry the key, so no error may include the URL.
- Requests to Last.fm: `https://ws.audioscrobbler.com/2.0/`, `format=json`, `autocorrect=1` on similar lookups, `User-Agent: crosstune`. At most 4 requests a second across the whole process.
- Cache: `$XDG_CACHE_HOME/crosstune/lastfm/` (default `~/.cache/crosstune/lastfm/`); answers kept 30 days, "Last.fm does not know this" kept 7 days.
- Suggestions only add. Left out: songs already in the playlist, and the never-list. Nothing is filtered by listening history.
- Suggest songs: count default 25, 1..100; seeds cap 50 | 100 | 250 | 500 | all, default 100; `track.getSimilar` limit 30 per seed.
- Similar-artist sources: `"service" | "qobuz" | "tidal" | "lastfm"`, saved default `"service"` (today's behaviour exactly). A failing chosen source never falls back to another.
- The never-list applies (ADR-0018) unless a tool's own `ignoreNever` says otherwise.
- Features are pure over minimal client interfaces; glue (`src/cli.ts`, `src/web/**`, `src/server/http.ts`) stays thin.
- Run `npm test` and `npm run typecheck` before calling any task done. Conventional Commits, scopes `lastfm`, `similar`, `suggest-songs`, `jobs`, `web`, `cli`, `server`. No co-author or attribution trailers in commits.
- User-facing changes go in `CHANGELOG.md` under `[Unreleased]`; user-facing commands and pages in `README.md`.

## Review Focus

1. **Last.fm's JSON shapes.** A one-item list comes back as an object; an empty list as `""` or a missing key; numbers as strings; `#text` keys; an error as `{ error, message }` with HTTP 200. Expected: parsed to the same typed result, never a crash. (Task 1 tests.)
2. **The key leaking through a failed `fetch`.** Node's fetch errors and our own messages can carry the URL with `api_key=`. Expected: every `LastfmError` message and every log line is free of the key. (Task 3 test `never puts the key in an error`.)
3. **Names that differ only in case, accents, "feat." or "Remastered"** between the playlist, Last.fm and the service. Expected: a playlist song is never suggested back to it, and a remaster of the named song is still *exact*. (Task 9 and 10 tests.)
4. **Seeds that are not songs**: local files, episodes, videos (`track.other`), and tracks without an artist. Expected: skipped as seeds, never sent to Last.fm. (Task 9 test.)
5. **A run cut short**: Stop pressed, or one batch fails with a 502 mid-way. Expected: the page keeps what has come back and ranks from it; finding with no answered seeds gives an empty result with a sentence saying why, not an error. (Task 9 and 13 tests.)

---

## File map

Create:
- `src/lastfm/parse.ts` (+ test): reply parsers, `LastfmError`.
- `src/lastfm/limiter.ts` (+ test): the pacing.
- `src/lastfm/cache.ts` (+ test): the cache over injected files.
- `src/lastfm/client.ts` (+ test): `createLastfmClient`.
- `src/lastfm/settings.ts` (+ test): `LastfmConfig`, `readLastfm`, `publicLastfm`.
- `src/cli/lastfm-store.ts`: the `lastfm` section of `settings.json`, the cache files.
- `src/server/lastfm-routes.ts` (+ test).
- `src/services/similar-source.ts` (+ test): `withSimilarSource`.
- `src/features/suggest-songs.ts` (+ test).
- `src/server/suggest-songs-routes.ts` (+ test).
- `src/web/views/lastfm-settings.ts`, `src/web/views/suggest-songs.ts`.
- `src/ui/suggest-songs.ts` (+ test): DOM-free page logic (batches, time estimate, ticks).
- `docs/adr/0021-lastfm.md`.

Modify: `src/cli/config-dir.ts`, `src/settings/model.ts`, `src/cli/settings-store.ts` (only if a known key is needed; see Task 4), `src/cli/args.ts`, `src/cli.ts`, `src/cli/doctor.ts`, `src/cli/doctor-probes.ts`, `src/server/router.ts`, `src/features/song-text.ts`, `src/features/track-filter.ts`, `src/features/history.ts`, `src/services/gap-filler.ts` (export `onlyNamed`), `src/jobs/recipes/common.ts`, `src/jobs/recipes/new-releases.ts`, `src/jobs/recipes/discovery.ts`, `src/jobs/refresh.ts`, `src/jobs/model.ts`, `src/notify/notices.ts`, `src/ui/tools.ts`, `src/ui/ask.ts`, `src/web/main.ts`, `src/web/index.html`, `src/web/views/similar.ts`, `src/web/views/defaults-settings.ts`, `README.md`, `CHANGELOG.md`, `CLAUDE.md`.

---

### Task 1: Last.fm reply parsers and errors

**Files:**
- Create: `src/lastfm/parse.ts`, `src/lastfm/parse.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface SimilarTrack { artist: string; title: string; match: number; mbid?: string }
  export interface SimilarArtistName { name: string; match: number; mbid?: string }
  export interface LastfmUser { username: string; playcount: number }
  export type LastfmErrorKind = "bad-key" | "no-user" | "not-found" | "rate-limited" | "unavailable";
  export class LastfmError extends Error { readonly kind: LastfmErrorKind; constructor(kind: LastfmErrorKind, message: string) }
  /** Throws LastfmError for a Last.fm error body; otherwise returns the body. */
  export function checkReply(status: number, body: unknown): Record<string, unknown>;
  export function parseSimilarTracks(body: Record<string, unknown>): SimilarTrack[];
  export function parseSimilarArtists(body: Record<string, unknown>): SimilarArtistName[];
  export function parseUser(body: Record<string, unknown>): LastfmUser;
  ```

Error code mapping in `checkReply`: `error` 10, 26 -> `bad-key`; 6 with method `user.getInfo` is the client's to map to `no-user` (the parser maps 6 -> `not-found`); 29 or HTTP 429 -> `rate-limited`; 11, 16, HTTP 5xx, a body that is not an object -> `unavailable`. Messages are fixed sentences of ours ("Last.fm refused the API key.", "Last.fm is not answering just now."), never Last.fm's text with request details, and never a URL.

- [ ] **Step 1: Write the failing tests** (`describe("parseSimilarTracks")`, etc.)

```ts
it("reads a list", () => {
  expect(parseSimilarTracks({ similartracks: { track: [
    { name: "Teardrop", match: "0.83", mbid: "", artist: { name: "Massive Attack", mbid: "x" } },
  ] } })).toEqual([{ artist: "Massive Attack", title: "Teardrop", match: 0.83 }]);
});
it("reads a single item given as an object", () => {
  expect(parseSimilarTracks({ similartracks: { track: { name: "A", match: 1, artist: { name: "B" } } } }))
    .toEqual([{ artist: "B", title: "A", match: 1 }]);
});
it.each([{ similartracks: { track: "" } }, { similartracks: {} }, { similartracks: { "#text": "\n" } }])(
  "reads an empty answer %j as no songs", (body) => expect(parseSimilarTracks(body)).toEqual([]));
it("drops items without a name or artist and clamps match to 0..1", () => { /* match "1.7" -> 1, "x" -> 0 */ });
it("keeps a non-empty mbid", () => { /* mbid "abc" kept, "" dropped */ });
// parseSimilarArtists: same four cases with { similarartists: { artist: [...] } }
// parseUser: { user: { name: "rj", playcount: "1234" } } -> { username: "rj", playcount: 1234 }
it.each([[10, "bad-key"], [26, "bad-key"], [6, "not-found"], [29, "rate-limited"], [11, "unavailable"], [16, "unavailable"]])(
  "maps Last.fm error %i to %s", (code, kind) => {
    expect(() => checkReply(200, { error: code, message: "Invalid API key - You must be granted a valid key by last.fm" }))
      .toThrow(expect.objectContaining({ kind }));
  });
it("maps HTTP 429 and 503 without a body", () => { /* 429 -> rate-limited, 503 -> unavailable */ });
it("never carries Last.fm's own message", () => {
  try { checkReply(200, { error: 10, message: "api_key=SECRET" }); } catch (e) { expect(String(e)).not.toContain("SECRET"); }
});
```

- [ ] **Step 2: Run and see them fail.** Run: `npx vitest run src/lastfm/parse.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `src/lastfm/parse.ts`** with the signatures above. A small private `listOf(value): unknown[]` turns object / array / `""` / missing into an array.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(lastfm): read Last.fm's replies and errors`

---

### Task 2: Pacing and the cache

**Files:**
- Create: `src/lastfm/limiter.ts`, `src/lastfm/limiter.test.ts`, `src/lastfm/cache.ts`, `src/lastfm/cache.test.ts`
- Modify: `src/cli/config-dir.ts` (+ its test if one exists)

**Interfaces:**
- Produces:
  ```ts
  // limiter.ts
  export interface Limiter { take(): Promise<void> }
  export function createLimiter(perSecond: number, clock?: { now(): number; sleep(ms: number): Promise<void> }): Limiter;
  export const LASTFM_PER_SECOND = 4;

  // cache.ts
  export interface CacheFiles { read(shard: string): string | undefined; write(shard: string, text: string): void; removeAll(): void }
  /** null: Last.fm said it does not know this. */
  export type Cached<T> = { value: T | null };
  export interface LastfmCache {
    get<T>(key: string): Cached<T> | undefined;
    set<T>(key: string, value: T | null): void;
    clear(): void;
  }
  export function createLastfmCache(files: CacheFiles, now?: () => number): LastfmCache;
  export const KEPT_MS = 30 * 86_400_000;
  export const UNKNOWN_KEPT_MS = 7 * 86_400_000;
  export const SHARDS = 64;
  export function cacheKey(method: string, ...parts: string[]): string; // lower-cased, trimmed, joined by "\u0000"

  // config-dir.ts
  export function cacheDir(env?: NodeJS.ProcessEnv): string; // <XDG_CACHE_HOME or ~/.cache>/crosstune
  ```

Cache behaviour: the shard of a key is the first byte of `sha1(key)` mod `SHARDS`, as two hex digits. A shard file is JSON `{ version: 1, entries: { [key]: { at: number, value: T | null } } }`. `set` reads the shard, drops expired entries, adds, writes (the file glue makes the write atomic). An unreadable or malformed shard reads as empty and is replaced on the next `set`. No in-memory copy across calls beyond one call (the server and a scheduled pass share the files).

- [ ] **Step 1: Write the failing tests.**

```ts
// limiter.test.ts, with a fake clock whose sleep advances now
it("lets 4 through at once and spaces the rest to 4 a second", async () => {
  const clock = fakeClock(); const limiter = createLimiter(4, clock);
  await Promise.all(Array.from({ length: 8 }, () => limiter.take()));
  expect(clock.now()).toBeGreaterThanOrEqual(1000);
  expect(clock.now()).toBeLessThan(1300);
});
it("takes in the order asked", async () => { /* resolution order equals call order */ });

// cache.test.ts, with in-memory CacheFiles
it("gives back what was set, until 30 days", () => { /* set at t0, get at t0+KEPT_MS-1 -> hit, at t0+KEPT_MS+1 -> undefined */ });
it("keeps a not-known answer for 7 days", () => { /* set(key, null): hit {value:null} at +6d, miss at +8d */ });
it("drops expired entries from a shard when it is written", () => { /* old key's entry gone from the written text */ });
it("reads a broken shard as empty and replaces it", () => { /* files.read returns "{" */ });
it("spreads keys over at most 64 files", () => { /* 1000 keys -> <= 64 distinct shard names */ });
it("clear removes everything", () => { /* removeAll called; get misses */ });
it("normalises keys", () => expect(cacheKey("track.getsimilar", " Massive Attack ", "TEARDROP")).toBe(cacheKey("track.getsimilar", "massive attack", "teardrop")));
// config-dir: cacheDir({ XDG_CACHE_HOME: "/c" }) === "/c/crosstune"; with HOME only -> "<HOME>/.cache/crosstune"
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/lastfm/limiter.test.ts src/lastfm/cache.test.ts`
- [ ] **Step 3: Implement** the limiter (a queue of next-free times; default clock `Date.now` and `setTimeout`), the cache, and `cacheDir` (mirror `configDir`'s handling of `HOME`).
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(lastfm): pace requests to 4 a second and remember answers for 30 days`

---

### Task 3: The Last.fm client

**Files:**
- Create: `src/lastfm/client.ts`, `src/lastfm/client.test.ts`

**Interfaces:**
- Consumes: Task 1 parsers and `LastfmError`; Task 2 `Limiter`, `LastfmCache`, `cacheKey`.
- Produces:
  ```ts
  export interface LastfmSimilar {
    /** undefined: Last.fm does not know the song. */
    similarTracks(artist: string, title: string, limit: number): Promise<SimilarTrack[] | undefined>;
    similarArtists(name: string, limit: number): Promise<SimilarArtistName[] | undefined>;
    /** Whether an answer is cached (no request made). */
    hasTracks(artist: string, title: string): boolean;
  }
  export interface LastfmClient extends LastfmSimilar { check(): Promise<LastfmUser> }
  export interface LastfmClientOptions {
    apiKey: string; username: string; fetch: typeof fetch; limiter: Limiter; cache?: LastfmCache;
    sleep?: (ms: number) => Promise<void>;
  }
  export function createLastfmClient(options: LastfmClientOptions): LastfmClient;
  ```

Behaviour: a cache hit returns without `limiter.take()`. A `not-found` error returns `undefined` and caches `null`. `rate-limited` and `unavailable` retry up to 3 times, waiting 1 s, 2 s, 4 s (`sleep`); others are thrown at once. A thrown `fetch` (network) becomes `LastfmError("unavailable", ...)` with our own message. `check()` maps `not-found` to `no-user` and is never cached. The cache is keyed on the request (`cacheKey("track.getsimilar", artist, title)`), with the limit not in the key: a stored answer is the full 30 (callers ask 30; a smaller limit slices).

- [ ] **Step 1: Write the failing tests** with a fake `fetch` recording URLs.

```ts
it("asks track.getSimilar with autocorrect and the key", async () => {
  await client.similarTracks("Massive Attack", "Teardrop", 30);
  const url = new URL(calls[0]!.url);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ method: "track.getsimilar", artist: "Massive Attack", track: "Teardrop", limit: "30", autocorrect: "1", format: "json", api_key: "KEY" });
  expect(calls[0]!.headers["user-agent"]).toBe("crosstune");
});
it("answers a second time from the cache, without a request or a wait", async () => { /* 1 call, limiter.take called once */ });
it("returns undefined for a song Last.fm does not know, and remembers that", async () => { /* error 6 -> undefined; second call: no request */ });
it("retries a rate limit three times, then fails", async () => { /* 4 calls, sleeps [1000,2000,4000], throws kind rate-limited */ });
it("does not retry a bad key", async () => { /* error 10: 1 call, kind bad-key */ });
it("never puts the key in an error", async () => {
  const failing = createLastfmClient({ ...options, fetch: async (u) => { throw new TypeError(`fetch failed ${String(u)}`); } });
  await expect(failing.similarTracks("a", "b", 30)).rejects.toSatisfy((e: Error) => !e.message.includes("KEY") && !e.message.includes("api_key"));
});
it("check reads the user, and a missing user is no-user", async () => { /* user.getinfo&user=rj */ });
it("hasTracks says whether an answer is cached", async () => { /* false, then true after similarTracks */ });
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/lastfm/client.test.ts`
- [ ] **Step 3: Implement `src/lastfm/client.ts`.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(lastfm): a read-only Last.fm client`

---

### Task 4: Turning Last.fm on: settings, routes, CLI, doctor, ADR

**Files:**
- Create: `src/lastfm/settings.ts` (+ test), `src/cli/lastfm-store.ts`, `src/server/lastfm-routes.ts` (+ test), `docs/adr/0021-lastfm.md`
- Modify: `src/server/router.ts` (deps and dispatch), `src/cli/args.ts` (+ test), `src/cli.ts`, `src/cli/doctor.ts` (+ test), `src/cli/doctor-probes.ts`

**Interfaces:**
- Consumes: Task 3 `createLastfmClient`, `LastfmClient`; Task 2 `createLimiter`, `createLastfmCache`, `cacheDir`; `SettingsStore.section` (`src/settings/model.ts:395`).
- Produces:
  ```ts
  // src/lastfm/settings.ts
  export interface LastfmConfig { username: string; apiKey: string }
  export function readLastfm(raw: unknown): { config: LastfmConfig | undefined; problems: string[] };
  /** Throws SettingsError (src/settings/model.ts) for a bad username or key. */
  export function checkLastfm(input: unknown): LastfmConfig;
  export interface PublicLastfm { on: boolean; username?: string; keyEnds?: string }
  export function publicLastfm(config: LastfmConfig | undefined): PublicLastfm;

  // src/cli/lastfm-store.ts
  export interface LastfmStore { read(): LastfmConfig | undefined; write(config: LastfmConfig | undefined): void }
  export function fileLastfm(dir?: string): LastfmStore;           // fileSettings(dir).section("lastfm")
  export function fileCacheFiles(dir?: string): CacheFiles;        // join(cacheDir(), "lastfm"); write = tmp then rename, mode 0o600; dir 0o700
  /** One per process: the limiter and cache are shared by every caller. */
  export function lastfmClientFrom(store: LastfmStore, fetchImpl?: typeof fetch): () => LastfmClient | undefined;

  // src/server/lastfm-routes.ts
  export const LASTFM_PREFIX = "/api/lastfm";
  export interface LastfmDeps { store: LastfmStore; client(): LastfmClient | undefined; clearCache(): void }
  export function lastfmRoutes(req: ApiRequest, deps: LastfmDeps): Promise<ApiResponse | undefined>;
  ```

Rules: username 2..15 characters of `[A-Za-z0-9_-]` starting with a letter; API key exactly 32 hex characters. `publicLastfm` gives `keyEnds` = the last four characters. `lastfmClientFrom` re-reads the store on each call and builds a client only when the config changed, reusing one limiter and one cache.

Routes: `GET /api/lastfm` -> `PublicLastfm`; `PUT /api/lastfm` `{ username, apiKey }` -> checks the pair with `check()` **before** saving (400 `bad-key`/`no-user` with our message; 502 `unavailable`), then saves and answers `PublicLastfm` plus `{ playcount }`; `POST /api/lastfm/check` -> `{ username, playcount }` or the mapped error (409 when off); `POST /api/lastfm/off` -> removes the section and clears the cache; `POST /api/lastfm/clear-cache`. Add `"/api/lastfm"` to the routes that work with the "all" service (`FOR_ALL`, router.ts ~420), and `lastfm?: LastfmDeps` to `ApiDeps`. Map `LastfmError` kinds to status: `bad-key`/`no-user` 400, `not-found` 404, `rate-limited` 429, `unavailable` 502.

CLI (extend `SettingsArgs`, `parseSettingsArgs`, `runSettings`): `settings lastfm` (shows the public view), `settings lastfm <username> <api-key>` (checks, then saves), `settings lastfm check`, `settings lastfm off`, `settings lastfm clear-cache`. New `SettingsArgs` members: `{ action: "lastfm-show" } | { action: "lastfm-set"; username: string; apiKey: string } | { action: "lastfm-check" | "lastfm-off" | "lastfm-clear-cache" }`.

Doctor: probe `lastfm(): Promise<{ on: false } | { on: true; username: string; playcount: number } | { on: true; error: LastfmErrorKind }>` in `DoctorProbes`; `checkLastfmConnection(answer): CheckResult` with id `lastfm`, label `Last.fm`: off -> `skip` "Not turned on."; ok -> `ok` "Signed in as <user>, <n> plays."; `bad-key`/`no-user` -> `fail` with fix "Check the username and API key in Settings."; `rate-limited`/`unavailable` -> `warn`. Offline mode -> `skip`.

ADR-0021 (Accepted, 2026-11-29): Last.fm as a source of facts, not a `MusicService`; read-only with an API key (no web sign-in, nothing written); what is sent (artist and song names, the username) and only when on; the pacing (4/s, retries); the cache in the cache folder (disposable, not in backups) and its lifetimes.

- [ ] **Step 1: Write the failing tests.**

```ts
// settings.test.ts
it("reads a good section", () => expect(readLastfm({ username: "rj", apiKey: "a".repeat(32) }).config).toEqual({ username: "rj", apiKey: "a".repeat(32) }));
it("reads a missing section as off", () => expect(readLastfm(undefined)).toEqual({ config: undefined, problems: [] }));
it("reports a bad key and reads it as off", () => { /* apiKey "short" -> config undefined, 1 problem without the key's value in it */ });
it("shows only the last four of the key", () => expect(publicLastfm({ username: "rj", apiKey: "0123456789abcdef0123456789abcdef" })).toEqual({ on: true, username: "rj", keyEnds: "cdef" }));
// lastfm-routes.test.ts with a stub store and client
it("checks a new key before saving it", async () => { /* check rejects bad-key -> 400, store.write not called */ });
it("saves a key that works and never answers with it", async () => { /* body JSON has no apiKey and no 32-hex string */ });
it("turning off removes the section and clears the cache", async () => {});
it("check when off is 409", async () => {});
// args.test.ts
it.each([
  [["lastfm"], { action: "lastfm-show" }],
  [["lastfm", "rj", "a".repeat(32)], { action: "lastfm-set", username: "rj", apiKey: "a".repeat(32) }],
  [["lastfm", "off"], { action: "lastfm-off" }],
  [["lastfm", "check"], { action: "lastfm-check" }],
  [["lastfm", "clear-cache"], { action: "lastfm-clear-cache" }],
])("parses settings %j", (argv, expected) => expect(parseSettingsArgs(argv)).toEqual(expected));
// doctor.test.ts: the four outcomes of checkLastfmConnection
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/lastfm src/server/lastfm-routes.test.ts src/cli/args.test.ts src/cli/doctor.test.ts`
- [ ] **Step 3: Implement** the settings module, the store glue, the routes and their dispatch in `route()` (router.ts ~503, beside settings/notify), the CLI, the doctor probe and check, and wire `lastfm` deps in `startUi` (cli.ts ~1168) from one `lastfmClientFrom(fileLastfm())`. Write ADR-0021.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(lastfm): turn Last.fm on with a username and API key`

---

### Task 5: The Last.fm section of the Settings page

**Files:**
- Create: `src/web/views/lastfm-settings.ts`
- Modify: `src/web/index.html` (Settings view), `src/web/main.ts` (init call)

**Interfaces:**
- Consumes: Task 4 routes and `PublicLastfm`; `api<T>(method, path, body?)` (`src/web/api.ts:113`).
- Produces: `export function initLastfmSettings(): void`, and `export function lastfmOn(): Promise<boolean>` (cached per page load, reset by save/off) for other views (Tasks 7 and 13).

The section: heading "Last.fm"; a lede "crosstune reads your Last.fm listening and Last.fm's similar songs and artists. It writes nothing there. Song and artist names are sent to Last.fm only while this is on."; when off, fields Username and API key (`type="password"`, `autocomplete="off"`), a link "Get an API key" to `https://www.last.fm/api/account/create` (`rel="noreferrer" target="_blank"`), button **Turn on** (PUT); when on, "On as <user> (key ...cdef)", buttons **Check**, **Clear Last.fm cache**, **Turn off**. Errors in the view's `.error` paragraph. The key field is emptied after a save and never filled from the server.

- [ ] **Step 1: Implement** the section and view module (glue: no unit tests; logic stays in the routes).
- [ ] **Step 2: Build and check in the browser** with the `run-crosstune` skill: `npm run build`, serve, open Settings, turn on with a bad key (expect the error sentence), then check that the page source and network replies contain no 32-hex string. Stop every process you start.
- [ ] **Step 3: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 4: Commit** `feat(web): a Last.fm section in Settings`

---

### Task 6: The saved default `similarFrom`

**Files:**
- Modify: `src/settings/model.ts` (+ test), `src/cli/args.ts` (+ test), `src/cli.ts` (`showDefaults`), `src/web/views/defaults-settings.ts`, `src/web/index.html`, `src/ui/defaults.ts` (+ test) if the select's options are built there

**Interfaces:**
- Produces (in `src/settings/model.ts`):
  ```ts
  export const SIMILAR_SOURCES = ["service", "qobuz", "tidal", "lastfm"] as const;
  export type SimilarFrom = (typeof SIMILAR_SOURCES)[number];
  export function isSimilarFrom(value: unknown): value is SimilarFrom;
  // Defaults gains: similarFrom: SimilarFrom   (NO_DEFAULTS.similarFrom = "service")
  ```

`readSettings` reads a missing or bad `defaults.similarFrom` as `"service"` (bad -> a problem); `changeDefaults` throws `SettingsError("defaults.similarFrom must be one of: service, qobuz, tidal, lastfm")`. CLI: `settings default similar-from service|qobuz|tidal|lastfm`. Settings page: a select "Similar artists from" with "The service the tool runs on", "Qobuz", "TIDAL", "Last.fm"; an option is disabled with a reason in its label when that service is not connected or Last.fm is off (`lastfmOn()` from Task 5; connected services from the page's accounts read).

- [ ] **Step 1: Write the failing tests.**

```ts
it("reads a missing similarFrom as service", () => expect(readSettings({}).settings.defaults.similarFrom).toBe("service"));
it("reports a bad similarFrom", () => { const r = readSettings({ defaults: { similarFrom: "deezer" } }); expect(r.settings.defaults.similarFrom).toBe("service"); expect(r.problems.join()).toMatch(/similarFrom/); });
it("changes similarFrom", () => expect(changeSettings(current, { defaults: { similarFrom: "lastfm" } }).defaults.similarFrom).toBe("lastfm"));
it("refuses an unknown source", () => expect(() => changeSettings(current, { defaults: { similarFrom: "x" } })).toThrow(SettingsError));
it("parses settings default similar-from", () => expect(parseSettingsArgs(["default", "similar-from", "lastfm"])).toEqual({ action: "default", change: { similarFrom: "lastfm" } }));
```
Existing tests that compare whole `Defaults` objects need `similarFrom: "service"` added.

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/settings src/cli/args.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(settings): a saved default for where similar artists come from`

---

### Task 7: Answer similar artists from the chosen source

**Files:**
- Create: `src/services/similar-source.ts`, `src/services/similar-source.test.ts`
- Modify: `src/services/gap-filler.ts` (export `onlyNamed`), `src/cli.ts` (`openConnections` ~1058: wrap; `startUi`: `similarVia` dep), `src/server/router.ts` (`ApiDeps.similarVia`, `walkSimilar` ~800, `parseSimilarInput`), `src/cli/args.ts` (`SimilarArgs.similarFrom?`, `--similar-from`) (+ test), `src/web/views/similar.ts` (`settingsBody`), `src/web/index.html` (the select)

**Interfaces:**
- Consumes: `fillGaps`, `onlyNamed(found: readonly Artist[], name: string): Artist | undefined`; Task 3 `LastfmSimilar`; Task 6 `SimilarFrom`.
- Produces:
  ```ts
  export interface SimilarSources {
    donors(): readonly MusicService[];               // the connected, gap-filled services
    lastfm(): LastfmSimilar | undefined;              // undefined: Last.fm is off
  }
  /** `service` with getSimilarArtists answered from `from()`; "service" leaves it as it is. */
  export function withSimilarSource(service: MusicService, from: () => SimilarFrom, sources: SimilarSources): MusicService;
  // ApiDeps gains: similarVia?: (service: MusicService, from: SimilarFrom) => MusicService
  ```

Behaviour of the wrapped `getSimilarArtists(artistId, limit)`:
- `"service"`: `service.getSimilarArtists(artistId, limit)` unchanged.
- `"qobuz"`/`"tidal"` when that is the service itself: the service's own answer. Otherwise the donor of that name (error `ServiceError(service.name, "not-connected", "Connect <Label> to take similar artists from it.")` when absent): the seed's name via `service.getArtist`, the donor's artist by `onlyNamed(donor.searchArtists(name, 10), name)` (none: `[]`), the donor's similar artists, each found back here by `onlyNamed`.
- `"lastfm"`: `sources.lastfm()` (undefined: `ServiceError(service.name, "unsupported", "Last.fm is off. Turn it on in Settings to take similar artists from it.")`); `similarArtists(name, limit)`; `undefined` -> `[]`; each name found back here by `onlyNamed`. A `LastfmError` propagates (no fallback).
- `capabilities.similarArtists`: `"lastfm"` and on -> `{ ok: true }`; a donor connected -> `{ ok: true, from: donor }`; otherwise `{ ok: false, reason }` with the sentence above.
- `from()` is read on each call.

Wiring: in `openConnections`, `wrap: (service) => recordingClient(withSimilarSource(fillGaps(...), () => fileSettings().read().settings.defaults.similarFrom, sources), journal)`, where `sources.donors` is the same donor list `fillGaps` gets and `sources.lastfm` is the process's `lastfmClientFrom(fileLastfm())` (Task 4). `startUi` passes `similarVia: (s, from) => withSimilarSource(s, () => from, sources)`. Router: `parseSimilarInput` accepts an optional `similarFrom` (400 when not a `SimilarFrom`); `walkSimilar` uses `deps.similarVia(deps.service, similarFrom)` when given. CLI `similar-artists --similar-from X` likewise. The web form's select "Similar artists from" is filled from `defaults.similarFrom` and sent as `similarFrom`.

- [ ] **Step 1: Write the failing tests** (stub services built like the gap-filler's tests; a stub `LastfmSimilar`).

```ts
it("service leaves the service's own answer", async () => { /* same array, no donor or Last.fm call */ });
it("lastfm finds each similar name here by exact name, and drops names shared by several", async () => {
  lastfm.similarArtists.mockResolvedValue([{ name: "Portishead", match: 1 }, { name: "Tricky", match: 0.9 }, { name: "Nobody", match: 0.5 }]);
  // here: Portishead -> one artist; Tricky -> two artists named Tricky; Nobody -> none
  expect((await wrapped.getSimilarArtists(seedId, 20)).map((a) => a.name)).toEqual(["Portishead"]);
});
it("lastfm when off says how to turn it on", async () => { await expect(...).rejects.toThrow(/Turn it on in Settings/); });
it("a Last.fm failure is not answered from elsewhere", async () => { /* LastfmError unavailable propagates; donor not asked */ });
it("tidal on Qobuz takes TIDAL's similar artists", async () => {});
it("qobuz on Qobuz is the service's own answer", async () => {});
it("a source not connected is an error, not a fallback", async () => {});
it("reads the choice on every call", async () => { /* from() changes between two calls */ });
it("says what it can in capabilities", () => {});
// router test: walkSimilar with similarFrom "lastfm" uses deps.similarVia; a bad similarFrom -> 400
// args test: --similar-from lastfm -> similarFrom: "lastfm"; --similar-from x -> throws
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/services/similar-source.test.ts`
- [ ] **Step 3: Implement** the wrapper, then the wiring.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(similar): take similar artists from the chosen service or Last.fm`

---

### Task 8: A managed playlist's stale similar artists becomes a notice

**Files:**
- Modify: `src/jobs/recipes/common.ts` (`RecipeResult`, `SourceResult`, `similarSnapshot` ~92), `src/jobs/recipes/new-releases.ts` (~53), `src/jobs/recipes/discovery.ts` (~58), `src/jobs/refresh.ts` (~332, ~523, the result built ~257), `src/jobs/model.ts` (`RunResultSummary` ~312 and its reader ~1224), `src/notify/notices.ts` (+ test), recipe tests

**Interfaces:**
- Produces: `RecipeResult.similarStale?: true`, `SourceResult.similarStale?: true`, `RunResultSummary.similarStale?: true` (read back from the file only when `true`); `NoticeKind` gains `"similar"`.

Today `similarSnapshot` already keeps the previous snapshot and returns `failure`; recipes push it into `notes` and mark the run partial. Add: when `snap.failure !== undefined && snap.similar !== undefined` (an old list was kept), set `similarStale: true` and carry it to the run's result. `noticesOf`: for each job report with `result.similarStale`, a notice `{ key: \`similar:${jobId}\`, kind: "similar", event: "failures", standing: true, urgent: false, text: \`${name}: similar artists could not be refreshed, so it is using the list it had.\`, subject }`, skipped when that job's `notify === "off"`. The error text is left out of the notice (as `failing` does). A playlist with no snapshot yet keeps today's behaviour.

- [ ] **Step 1: Write the failing tests.**

```ts
// common.test.ts or new-releases.test.ts
it("marks the result stale when the refresh fails and an old list is kept", async () => { /* getSimilarArtists rejects; previous snapshot 40 days old -> similarStale true, similar === previous */ });
it("is not stale with no old list", async () => { /* previous undefined -> similarStale undefined */ });
// notices.test.ts
it("tells of stale similar artists as a standing notice", () => {
  expect(noticesOf(factsWith({ jobId: "j1", name: "Discover", result: { ...ok, similarStale: true } })))
    .toContainEqual(expect.objectContaining({ key: "similar:j1", kind: "similar", standing: true, urgent: false }));
});
it("leaves the notice out for a job with notify off", () => {});
// model.test.ts: a RunResultSummary with similarStale true reads back; one without stays without
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/jobs src/notify/notices.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(jobs): tell when a managed playlist runs on old similar artists`

---

### Task 9: Suggest songs: seeds, asking and ranking

**Files:**
- Create: `src/features/suggest-songs.ts`, `src/features/suggest-songs.test.ts`
- Modify: `src/features/track-filter.ts` (+ test)

**Interfaces:**
- Consumes: `LastfmSimilar` (Task 3), `trackSignature` (`deduplicate.ts:203`, needs `artist: string`), `normalise` (`deduplicate.ts:143`), `withoutFeaturing`, `baseTitle` (`song-text.ts`), `mapWithConcurrency`, `TrackFilter`.
- Produces:
  ```ts
  // track-filter.ts
  /** The never-list's (or any filter's) artist and title terms, on names alone; album terms cannot apply. */
  export function nameExclusion(artist: string, title: string, filter: TrackFilter): Exclusion | undefined;

  // suggest-songs.ts
  export const SEED_CAPS = [50, 100, 250, 500, "all"] as const;
  export type SeedCap = (typeof SEED_CAPS)[number];
  export const DEFAULT_SEED_CAP: SeedCap = 100;
  export const SUGGEST_COUNT = { min: 1, max: 100, fallback: 25 } as const;
  export const SIMILAR_PER_SEED = 30;
  export interface SeedSong { artist: string; title: string }
  export function chooseSeeds(tracks: readonly Track[], cap: SeedCap): SeedSong[];
  /** The key two names share when they are the same song. */
  export function songKey(artist: string, title: string): string;
  export interface SeedAnswer { seed: SeedSong; similar: SimilarTrack[] | undefined }
  export function askSeeds(client: Pick<LastfmSimilar, "similarTracks">, seeds: readonly SeedSong[], onEach?: () => void): Promise<SeedAnswer[]>;
  export interface Candidate { artist: string; title: string; score: number; votes: number; best: number; because: SeedSong[] }
  export function rankCandidates(answers: readonly SeedAnswer[], playlist: readonly Track[], filter: TrackFilter): Candidate[];
  ```

Rules:
- `chooseSeeds`: skip tracks with `other` set or no `artist`; one per `trackSignature` (first kept); with a numeric cap and more songs, take `cap` spread evenly (index `Math.floor(i * n / cap)`), in playlist order.
- `songKey`: `normalise(artist)` + `"\u0000"` + `baseTitle(withoutFeaturing(title))`.
- `askSeeds`: `mapWithConcurrency(seeds, 4, ...)` calling `similarTracks(artist, title, SIMILAR_PER_SEED)`; an `undefined` answer is kept as unknown; a thrown `LastfmError` stops the run (it propagates).
- `rankCandidates`: pool by `songKey`; `score` = sum of `match` over distinct seeds naming it; `votes` = that count; `best` = highest single `match`; `because` = the seeds by their `match`, strongest first. Leave out keys equal to any playlist song's `songKey` (all playlist tracks, not only seeds) and those `nameExclusion` excludes. Sort by score, then votes, then best, then the candidate's first appearance.

- [ ] **Step 1: Write the failing tests.**

```ts
it("skips local files, episodes and songs without an artist as seeds", () => {});
it("takes one seed per song", () => { /* two copies of the same song -> one seed */ });
it("spreads a capped choice over the whole playlist", () => {
  const tracks = Array.from({ length: 1000 }, (_, i) => track(`a${i}`, `t${i}`));
  const seeds = chooseSeeds(tracks, 100);
  expect(seeds).toHaveLength(100); expect(seeds[0]!.title).toBe("t0"); expect(seeds[99]!.title).toBe("t990");
});
it("takes every song with all", () => expect(chooseSeeds(thousand, "all")).toHaveLength(1000));
it("keeps a seed Last.fm does not know as unknown", async () => {});
it("ranks a song more of the playlist points to above a stronger single match", () => {
  // X named by seeds s1 (0.4) and s2 (0.4) -> score 0.8, votes 2; Y named by s3 (0.7) -> 0.7
  expect(rankCandidates(answers, playlist, NO_FILTER).map((c) => c.title)).toEqual(["X", "Y"]);
});
it("breaks a tie on score by votes, then by the strongest match", () => {});
it("lists because-of strongest first", () => {});
it("never suggests a song the playlist holds, despite case, accents, feat. and remaster tags", () => {
  // playlist: "Beyoncé" / "Halo"; Last.fm: "beyonce" / "Halo (feat. X) - Remastered 2011" -> left out
});
it("leaves out what the never-list names, by artist or title", () => {});
// track-filter.test.ts: nameExclusion matches artist terms and title terms, ignores album terms
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/features/suggest-songs.test.ts src/features/track-filter.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(suggest-songs): choose seeds, ask Last.fm and rank what it suggests`

---

### Task 10: Suggest songs: finding them on the service

**Files:**
- Modify: `src/features/suggest-songs.ts` (+ test), `src/features/song-text.ts` (+ test)

**Interfaces:**
- Consumes: Task 9 `Candidate`, `songKey`, `chooseSeeds`, `askSeeds`, `rankCandidates`; `sameArtist` (`match.ts:226`); `trackExclusion`.
- Produces:
  ```ts
  // song-text.ts
  /** The words of a title that mark a different take: live, remix, mix, acoustic, demo, karaoke, instrumental, edit. */
  export function takeWords(title: string): string[];

  // suggest-songs.ts
  export interface SuggestSearchClient { readonly name: ServiceName; searchTracks(query: string, limit?: number): Promise<Track[]> }
  export type SuggestGrade = "exact" | "likely";
  export interface SongSuggestion { candidate: Candidate; grade: SuggestGrade; track: Track; options: Track[] }
  export function gradeResults(candidate: Pick<Candidate, "artist" | "title">, results: readonly Track[]): Omit<SongSuggestion, "candidate"> | undefined;
  export interface FindOptions { playlist: readonly Track[]; filter: TrackFilter; exclude: readonly TrackId[]; want: number }
  export interface FoundBatch { suggestions: SongSuggestion[]; missing: number; searched: number }
  export function findSuggestions(client: SuggestSearchClient, candidates: readonly Candidate[], options: FindOptions): Promise<FoundBatch>;
  export interface SuggestPlan { suggestions: SongSuggestion[]; seeds: number; unknown: number; candidates: number; missing: number }
  export interface SuggestProgress { asked(done: number, total: number): void; found(done: number, want: number): void }
  export function suggestSongs(lastfm: Pick<LastfmSimilar, "similarTracks">, client: SuggestSearchClient, playlist: readonly Track[],
    options: { cap: SeedCap; count: number; filter: TrackFilter }, progress?: SuggestProgress): Promise<SuggestPlan>;
  ```

`gradeResults` (the spec's grading rule; search with `"<artist> <title>"`, limit 10; results with `other` or `streamable === false` are ignored):
- A result *fits* when `baseTitle(withoutFeaturing(result.title))` equals that of the candidate's title, and `sameArtist` holds against a track-shaped `{ artist: candidate.artist }`.
- Among fits, prefer those whose `takeWords` are a subset of the candidate title's `takeWords`; the first of them in the service's order is `track`, **exact** when its normalised artist equals the candidate's normalised artist, else **likely** (artist only overlaps).
- When every fit has a take word the candidate lacks: **likely**, `track` = the first fit.
- No fit, but a result whose `baseTitle` contains or is contained in the candidate's and whose artist overlaps: **likely**.
- Otherwise `undefined` (missing).
- `options` = all fits (then near ones), `track` first, at most 8.

`findSuggestions`: walk `candidates` in order, searching one at a time with `mapWithConcurrency(…, 4)` in windows, until `want` suggestions are collected or candidates run out; drop a suggestion whose `track.id` is in `exclude`, already in this batch, in the playlist, or whose `trackSignature` matches a playlist song's; drop one `trackExclusion(track, filter)` excludes (album terms now apply). `searched` = candidates looked at (the page passes `candidates.slice(searched)` next time). A search that throws `ServiceError` stops the batch and propagates.

`suggestSongs` composes: `chooseSeeds` -> `askSeeds` (progress.asked) -> `rankCandidates` -> `findSuggestions` until `count` (progress.found).

- [ ] **Step 1: Write the failing tests.**

```ts
it("takes a remaster of the named song as exact", () => {
  expect(gradeResults({ artist: "Massive Attack", title: "Teardrop" }, [t("Massive Attack", "Teardrop - 2006 Remaster")])?.grade).toBe("exact");
});
it("passes over a live take for the studio one", () => {
  const r = gradeResults({ artist: "A", title: "Song" }, [t("A", "Song (Live at Wembley)"), t("A", "Song")]);
  expect(r?.track.title).toBe("Song"); expect(r?.grade).toBe("exact");
});
it("is likely when only a different take is there", () => expect(gradeResults({ artist: "A", title: "Song" }, [t("A", "Song - Acoustic")])?.grade).toBe("likely"));
it("is exact for a remix Last.fm named as a remix", () => expect(gradeResults({ artist: "A", title: "Song (Remix)" }, [t("A", "Song - Remix")])?.grade).toBe("exact"));
it("is likely when the artist only overlaps", () => expect(gradeResults({ artist: "A & B", title: "Song" }, [t("A", "Song")])?.grade).toBe("likely"));
it("is missing when nothing fits", () => expect(gradeResults({ artist: "A", title: "Song" }, [t("Z", "Other")])).toBeUndefined());
it("finds until it has enough, and says how many it looked at", async () => { /* want 2 of 5 candidates, 1 missing -> searched 3 */ });
it("drops what is already in the playlist after finding, by id and by signature", async () => {});
it("drops two names that are the same song on the service", async () => {});
it("applies album terms of the never-list to the found song", async () => {});
it("suggestSongs reports progress and stops at count", async () => {});
it("suggestSongs with no answered seeds gives an empty plan", async () => { /* every seed unknown -> suggestions [], unknown === seeds */ });
// song-text.test.ts
it("finds take words", () => expect(takeWords("Song (Live) - Radio Edit")).toEqual(["live", "edit"]));
it("does not see a take in an ordinary word", () => expect(takeWords("Live Forever")).toEqual([])); // a leading title word is not a label: only bracketed or after " - "
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/features/suggest-songs.test.ts src/features/song-text.test.ts`
- [ ] **Step 3: Implement.** `takeWords` looks only inside brackets and after a " - " (as `baseTitle` strips them).
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(suggest-songs): find suggested songs on the service and grade them`

---

### Task 11: Suggest songs: server routes and History

**Files:**
- Create: `src/server/suggest-songs-routes.ts`, `src/server/suggest-songs-routes.test.ts`
- Modify: `src/server/router.ts` (dispatch, `ApiDeps`), `src/features/history.ts` (`TOOL_NAMES`)

**Interfaces:**
- Consumes: Task 9/10 functions; `LastfmDeps.client` (Task 4); `deps.service`; `neverOf(deps)` / `parseFilterInput` (router.ts ~1166, ~1184); `checkAllOn` (`src/services/ids.ts:107`).
- Produces (all `POST`, JSON; the playlist id in the body, as every route in this router does; the page sends the request on the playlist's own service with `api(..., on)`):
  ```ts
  export const SUGGEST_PREFIX = "/api/suggest-songs/";
  // /api/suggest-songs/seeds  { playlistId, cap }                -> { seeds: SeedSong[]; uncached: number }
  // /api/suggest-songs/ask    { seeds: SeedSong[] (1..25) }       -> { answered: number; unknown: number }
  // /api/suggest-songs/find   { playlistId, seeds: SeedSong[] (1..all), skip: number, want: number (1..10), exclude: TrackId[], ignoreNever?: boolean }
  //                                                             -> { suggestions: SongSuggestion[]; missing: number; next: number | null; candidates: number }
  export function suggestSongsRoutes(req: ApiRequest, deps: ApiDeps): Promise<ApiResponse | undefined>;
  ```
- `TOOL_NAMES` gains `"suggest-songs": "Suggest songs"`.

Behaviour: every route answers 409 `{ error: "Last.fm is off. Turn it on in Settings.", code: "lastfm-off" }` when `deps.lastfm?.client()` is undefined. `seeds`: reads the playlist (`checkAllOn(deps.service, [playlistId])` first), `chooseSeeds`, `uncached` = seeds whose `hasTracks` is false. `ask`: `askSeeds` (warms the cache). `find`: `askSeeds` again (all cache hits now), `rankCandidates`, then `findSuggestions(client, candidates.slice(skip), { want, ... })`; `next` = `skip + searched` or `null` when the ranking is used up. Validation: `cap` in `SEED_CAPS`; seeds are `{artist, title}` strings of at most 300 characters, at most 5000 of them; numbers as listed; 400 otherwise. Errors map as elsewhere (`ServiceError` via the existing mapping, `LastfmError` as in Task 4). Commit is the existing `POST /api/commit` with `target: { type: "existing", playlistId }` and `tool: "suggest-songs"` in the body (the dispatcher already reads `tool` against `HISTORY_TOOLS`).

- [ ] **Step 1: Write the failing tests** (stub service and stub Last.fm).

```ts
it("is 409 when Last.fm is off", async () => {});
it("chooses seeds and counts the uncached", async () => {});
it("refuses a playlist of another service", async () => { /* checkAllOn -> 400 */ });
it("refuses more than 25 seeds to ask", async () => {});
it("finds the next few and says where to go on", async () => { /* skip 0, want 2 -> next === searched */ });
it("says next is null when the ranking is used up", async () => {});
it("commit with tool suggest-songs is journalled under Suggest songs", async () => { /* HISTORY_TOOLS includes it */ });
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/server/suggest-songs-routes.test.ts`
- [ ] **Step 3: Implement** and dispatch from `route()`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): routes for suggesting songs in batches`

---

### Task 12: Suggest songs on the command line

**Files:**
- Modify: `src/cli/args.ts` (+ test), `src/cli.ts`

**Interfaces:**
- Consumes: Task 10 `suggestSongs`, `SuggestPlan`; `addTracksToExistingPlaylist`; `parsePlaylistId`; the never filter as other commands build it (`cli.ts` ~2378).
- Produces:
  ```ts
  export interface SuggestSongsArgs { playlistId: PlaylistId; count: number; cap: SeedCap; apply: boolean; ignoreNever: boolean }
  export function parseSuggestSongsArgs(argv: readonly string[]): SuggestSongsArgs;
  ```

Usage: `suggest-songs <playlist> [--count N] [--from-songs 50|100|250|500|all] [--ignore-never] [--apply]`. Without Last.fm on: error "Last.fm is off. Turn it on with: crosstune settings lastfm <username> <api-key>". Progress on stderr through `logger` at info level in text mode (`Asking Last.fm 140/500`, `Finding on TIDAL 12/25`, at most one line per 5% to keep logs short). Output: a numbered list `title -- artist  [exact|likely]  because of: <song>, <song>`, then counts; `output.assign({ plan, applied })`. `--apply` adds the exact ones with `addTracksToExistingPlaylist` inside a journal entry with tool `suggest-songs`; likely ones are listed as "not added (check them in the web page)". Without `--apply`: `(dry run -- pass --apply to add the exact ones)`.

- [ ] **Step 1: Write the failing tests** in `args.test.ts`.

```ts
it("parses the defaults", () => expect(parseSuggestSongsArgs(["123"])).toMatchObject({ count: 25, cap: 100, apply: false, ignoreNever: false }));
it("parses all the flags", () => expect(parseSuggestSongsArgs(["123", "--count", "40", "--from-songs", "all", "--apply"])).toMatchObject({ count: 40, cap: "all", apply: true }));
it.each([["--count", "0"], ["--count", "101"], ["--from-songs", "75"]])("refuses %s %s", (flag, value) => expect(() => parseSuggestSongsArgs(["123", flag, value])).toThrow());
it("needs a playlist", () => expect(() => parseSuggestSongsArgs([])).toThrow(/playlist/));
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/cli/args.test.ts -t suggest`
- [ ] **Step 3: Implement** the parser and the command (`case "suggest-songs"`, a `planSuggestSongs(argv)` like `planSplitCommand`), and its help text.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): suggest-songs`

---

### Task 13: Suggest songs in the web page

**Files:**
- Create: `src/ui/suggest-songs.ts`, `src/ui/suggest-songs.test.ts`, `src/web/views/suggest-songs.ts`
- Modify: `src/ui/tools.ts` (+ `tools.test.ts`), `src/ui/ask.ts` (+ test), `src/ui/routes.test.ts`, `src/web/main.ts`, `src/web/index.html`

**Interfaces:**
- Consumes: Task 11 routes; `lastfmOn()` (Task 5); `choiceList` (`src/web/song-choice.ts:37`) for likely rows; `api(method, path, body, on)` with `on` = the playlist's service.
- Produces:
  ```ts
  // src/ui/suggest-songs.ts (DOM-free, tested)
  export const ASK_BATCH = 25;
  export const FIND_BATCH = 10;
  export function batches<T>(items: readonly T[], size: number): T[][];
  /** "about 4 minutes" for the first run: uncached seeds at 4 a second, plus finding. */
  export function firstRunEstimate(uncached: number, count: number): string;
  export function progressLine(phase: "ask" | "find", done: number, total: number, service: string): string;
  export function initialTicks(suggestions: readonly { grade: "exact" | "likely" }[]): boolean[];
  ```
- `SOURCE_TOOLS` gains `"suggest-songs"` (label "Suggest songs", view `suggest-songs`); offered for a playlist only (`toolsFor("playlist")` includes it; favourites and all do not); `playlistFill` case returns `{}` (the view reads the playlist from the route, as split does).

The view (`<section id="view-suggest-songs">`): header "Suggest songs", lede "Songs like the ones in this playlist, from Last.fm. Nothing is added until you choose."; when Last.fm is off, only a paragraph "Turn on Last.fm in Settings to get suggestions." with a link to Settings. Form: "How many" (number 1..100, default 25), "Use up to" select (50, 100 songs default, 250, 500, all songs), the estimate line from `firstRunEstimate` after a `seeds` call. **Suggest** runs: `seeds` -> `ask` per batch -> `find` per batch with a `<progress>` element and the `progressLine` text, and **Stop** (during asking: stops asking, goes on to find from the seeds answered; during finding: keeps what was found). A failed batch keeps what has come back and shows the error. The list: cover, title, artist, "Because of: <song>, <song>, <song>", a tick (`initialTicks`: exact ticked, likely not); likely rows offer their options through `choiceList`. **Add ticked songs** posts `/api/commit` with `{ trackIds, target: { type: "existing", playlistId }, tool: "suggest-songs" }`, then says how many were added, and the list drops them. Counts line: "Asked about N songs; Last.fm knew M; K not found on <Service>."

- [ ] **Step 1: Write the failing tests.**

```ts
it("offers Suggest songs on a playlist only", () => {
  expect(toolsFor("playlist")).toEqual(["repeats", "upgrade", "stats", "export", "similar", "combine", "split", "suggest-songs"]);
  expect(toolsFor("favourites")).not.toContain("suggest-songs"); expect(toolsFor("all")).not.toContain("suggest-songs");
});
it("routes #/p/<id>/suggest-songs to its view", () => { /* parseRoute + viewOf -> "suggest-songs" */ });
it("cuts into batches", () => expect(batches([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]));
it("estimates a first run", () => { expect(firstRunEstimate(1000, 25)).toBe("about 4 minutes"); expect(firstRunEstimate(0, 25)).toBe("a few seconds"); });
it("words the progress", () => expect(progressLine("ask", 140, 500, "TIDAL")).toBe("Asking Last.fm about your songs: 140 / 500"));
it("ticks exact suggestions and not likely ones", () => expect(initialTicks([{ grade: "exact" }, { grade: "likely" }])).toEqual([true, false]));
// ask.test.ts: "suggest" / "similar songs" words lead to the tool on a playlist
```

- [ ] **Step 2: Run, see them fail.** `npx vitest run src/ui`
- [ ] **Step 3: Implement** the DOM-free module, the tool entries, the view, its section and its `VIEWS` entry and init call in `main.ts`.
- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run build`. Expected: PASS.
- [ ] **Step 5: Check in the browser** with the `run-crosstune` skill: open a playlist, open Suggest songs with Last.fm off (the Settings hint shows), then (Task 14 does the live run). Stop every process you start.
- [ ] **Step 6: Commit** `feat(web): Suggest songs on a playlist's page, with a progress bar`

---

### Task 14: Documentation and a live check

**Files:**
- Modify: `README.md`, `CHANGELOG.md`, `CLAUDE.md`

- [ ] **Step 1: README**: a "Last.fm" section (what it reads and sends, getting an API key, `settings lastfm ...`, the cache folder and clearing it); "Similar artists from" under Similar artists and managed playlists; a "Suggest songs" section with the CLI usage.
- [ ] **Step 2: CHANGELOG** `[Unreleased]` / Added: Last.fm connection; choice of similar-artist source; Suggest songs; a notice when a managed playlist runs on old similar artists.
- [ ] **Step 3: CLAUDE.md**: an architecture bullet for `src/lastfm/` (not a `MusicService`; settings section `lastfm`; cache under `$XDG_CACHE_HOME/crosstune/lastfm/`; ADR-0021), `similar-source.ts` beside `gap-filler.ts` under services, and "read 0021 before touching Last.fm".
- [ ] **Step 4: Live check** with the `run-crosstune` skill and the user's Last.fm key (ask the user to enter it in Settings themselves; never put it in a command line you run or in a file in the repository): on a scratch playlist "Suggest test (delete me)" copied from a real one, run Suggest songs with "Use up to: 50", add two suggestions, undo them in History, run again and see it finish from the cache in seconds; run Similar artists with "Similar artists from: Last.fm". Delete the scratch playlist. Stop every process started.
- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `docs(lastfm): Last.fm, similar-artist sources and Suggest songs`
