# ListenBrainz and MusicBrainz sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add ListenBrainz (optional token) and MusicBrainz as fact sources beside Last.fm, behind one shared source layer, so the user chooses the source of similar artists and similar songs.

**Architecture:** A new `src/sources/` holds what every fact source shares (capability interfaces, `SourceError`, limiter with rate-header observer, sharded cache, HTTP helper, names/capability table). `src/lastfm/`, `src/listenbrainz/`, `src/musicbrainz/` each hold a client, a parser and a settings section over it. A registry (`src/cli/source-store.ts`) hands out each source's client (one limiter and one cache per source per process; MusicBrainz's limiter shared with ListenBrainz's lookups). Features take capability interfaces, never a source by name.

**Tech Stack:** TypeScript (NodeNext, strict, `noUncheckedIndexedAccess`), Node >=18 built-in `fetch`, Vitest. Zero runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-12-11-listenbrainz-musicbrainz-design.md` (read it first; it carries the API facts checked live).

## Global Constraints

- Zero runtime dependencies; relative imports end in `.js`.
- Nothing is sent to ListenBrainz or MusicBrainz unless its settings section exists (off by default). Turning ListenBrainz on also permits its MusicBrainz lookups.
- The ListenBrainz token never reaches the page, an error, a log, a notice or the doctor; public views show only its last 4 characters (`tokenEnds`).
- No error message repeats a URL or a service's own text: fixed sentences naming the source.
- User-Agent on every request to all three: `crosstune/<package.json version> ( https://github.com/areksh/crosstune )`. No user detail.
- MusicBrainz: at most 1 request a second from the whole process (one limiter, shared with ListenBrainz's lookups).
- ListenBrainz: base 1 request a second without a token, 2 with one, and in both cases held back when `X-RateLimit-Remaining` reaches 0 until `X-RateLimit-Reset-In` seconds pass.
- Retries after 1, 2 and 4 s on 429, 5xx (MusicBrainz 503 "busy" included) and timeouts; a `Retry-After` header (seconds) replaces the wait when longer. Then `rate-limited` / `unavailable`.
- Caches: `$XDG_CACHE_HOME/crosstune/<source>/`, answers 30 days, "not known" 7 days, removed when the source is turned off or on `clear-cache`. ListenBrainz's resolved MBIDs live in ListenBrainz's cache.
- A chosen source that is off or failing is the error; never fall back to another source.
- ListenBrainz algorithms (constants): artists `session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30`, recordings `session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30`. Cache keys include the algorithm.
- Existing `settings.json` files keep working: `defaults.suggestFrom` defaults to `"lastfm"`, `similarFrom` values unchanged.
- Run `npm test` and `npm run typecheck` before each commit. Commits: Conventional Commits, scopes `sources`, `lastfm`, `listenbrainz`, `musicbrainz`, `suggest`, `similar`, `settings`, `server`, `cli`, `web`, `docs`. No attribution trailers.

## Review Focus

1. **Names with Lucene specials** ("AC/DC", "Guns N' Roses", `Sigur Rós`, `"Weird Al"`) in MusicBrainz searches: escaped, and the exact-name rule compares case- and accent-insensitively ("sigur ros" matches "Sigur Rós"). Test in Task 4.
2. **A ListenBrainz token that is later revoked**: every request answers 401 → `bad-credentials` stops the run (not a per-song failure), doctor says paste a new token. Test in Task 5 and Task 2 (`stopsEverySong`).
3. **MusicBrainz busy (503) mid-run**: retried, and a run of many seeds does not exceed 1/s even with ListenBrainz and a MusicBrainz feature calling at once (shared limiter). Test in Task 7.
4. **Seeds posted back without `isrc`** (an old page open across an upgrade): accepted, and resolution falls through to names. Test in Task 9.
5. **ListenBrainz labs answers an empty list or a reference not found**: "not known" (`undefined`), cached 7 days, not an error. Test in Task 5.

---

### Task 1: The shared source core, with Last.fm moved onto it

Pure move and rename; Last.fm behaviour unchanged except the error class name and the kind `bad-key` → `bad-credentials`.

**Files:**
- Create: `src/sources/capabilities.ts`, `src/sources/errors.ts`, `src/sources/names.ts`
- Move: `src/lastfm/limiter.ts` → `src/sources/limiter.ts` (+ test), `src/lastfm/cache.ts` → `src/sources/cache.ts` (+ test)
- Modify: `src/lastfm/parse.ts`, `src/lastfm/client.ts`, `src/cli/lastfm-store.ts`, `src/features/match.ts`, `src/features/suggest-songs.ts`, `src/services/similar-source.ts`, `src/server/lastfm-routes.ts`, `src/server/suggest-songs-routes.ts`, `src/server/router.ts`, `src/cli/doctor.ts`, `src/cli/doctor-probes.ts`, `src/cli.ts`, and every test importing these (grep `src/` for `LastfmError`, `LastfmSimilar`, `lastfm/limiter`, `lastfm/cache`, `"bad-key"`).
- Test: `src/sources/errors.test.ts`, `src/sources/names.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // capabilities.ts
  export interface SimilarTrack { artist: string; title: string; match: number; mbid?: string }   // match 0..1
  export interface SimilarArtistName { name: string; match: number; mbid?: string }
  export interface SongHint { isrc?: string }
  export interface SimilarSongs {
    similarTracks(artist: string, title: string, limit: number, hint?: SongHint): Promise<SimilarTrack[] | undefined>;
    hasTracks(artist: string, title: string): boolean;
  }
  export interface SimilarArtists { similarArtists(name: string, limit: number): Promise<SimilarArtistName[] | undefined> }
  export interface RecordingIds {
    recordingIds(q: { artist: string; title: string; isrc?: string }): Promise<string[] | undefined>;
    artistIds(name: string): Promise<string[] | undefined>;
  }
  // errors.ts
  export type SourceErrorKind = "bad-credentials" | "pro-required" | "no-user" | "not-found" | "rate-limited" | "unavailable";
  export class SourceError extends Error { readonly source: FactSourceName; readonly kind: SourceErrorKind }
  export function sourceError(source: FactSourceName, kind: SourceErrorKind): SourceError   // fixed message per (source, kind)
  export const STOPS_EVERY_QUESTION: ReadonlySet<SourceErrorKind>  // all kinds but "not-found"
  // names.ts
  export const FACT_SOURCES = ["lastfm", "listenbrainz", "musicbrainz"] as const;
  export type FactSourceName = (typeof FACT_SOURCES)[number];
  export const SOURCE_LABELS: Record<FactSourceName, string>;  // "Last.fm", "ListenBrainz", "MusicBrainz"
  export type Capability = "similarSongs" | "similarArtists" | "recordingIds";
  export const SOURCE_CAPABILITIES: Record<FactSourceName, readonly Capability[]>;
  export function sourcesOffering(capability: Capability): FactSourceName[];
  ```
  `src/lastfm/client.ts` keeps `LastfmClient` (= `SimilarSongs & SimilarArtists & { check(): Promise<LastfmUser> }`); `LastfmSimilar` and `LastfmError` are removed; every importer switches to the above. `createLastfmCache` becomes `createSourceCache` (same signature), `LastfmCache` → `SourceCache`.

- [ ] **Step 1: Write failing tests**
  - `errors.test.ts`: `sourceError("listenbrainz", "bad-credentials").message` is `"ListenBrainz refused the token."`; `sourceError("lastfm", "bad-credentials").message` is `"Last.fm refused the API key."` (today's text); `sourceError("musicbrainz", "unavailable").message` is `"MusicBrainz is not answering just now."`; `STOPS_EVERY_QUESTION.has("not-found")` is false and all five others true.
  - `names.test.ts`: `sourcesOffering("similarSongs")` equals `["lastfm", "listenbrainz"]`; `sourcesOffering("recordingIds")` equals `["musicbrainz"]`.
- [ ] **Step 2: Run** `npx vitest run src/sources` — FAIL (modules missing).
- [ ] **Step 3: Implement** the three new files; `git mv` limiter and cache (and their tests) into `src/sources/`, renaming as above; Last.fm's parse throws `sourceError("lastfm", …)` (error 10/26 → `bad-credentials`); messages for Last.fm keep today's sentences exactly. Update every importer and test (grep `LastfmError`, `LastfmSimilar`, `lastfm/limiter`, `lastfm/cache`, `"bad-key"`). `stopsEverySong` uses `error instanceof SourceError && STOPS_EVERY_QUESTION.has(error.kind)`. `failed()` in `lastfm-routes.ts` maps `SourceError` (`bad-credentials` → 400) — move `failed` and its status table to `src/server/source-routes.ts` now (Task 8 grows that file) so `suggest-songs-routes.ts` imports it from there. The doctor's `LastfmAnswer.error` becomes `SourceErrorKind`.
- [ ] **Step 4: Run** `npm test && npm run typecheck` — PASS, no Last.fm test changed beyond names/kinds.
- [ ] **Step 5: Commit** `refactor(sources): move the limiter, cache, error and similar-answer types out of Last.fm into a shared source layer`

### Task 2: The shared HTTP helper and a header-aware limiter

**Files:**
- Create: `src/sources/http.ts`, `src/sources/http.test.ts`, `src/sources/version.ts`, `src/sources/version.test.ts`
- Modify: `src/sources/limiter.ts` (+ test), `src/lastfm/client.ts` (+ test)

**Interfaces:**
- Produces:
  ```ts
  // version.ts
  export const USER_AGENT: string; // "crosstune/0.0.0 ( https://github.com/areksh/crosstune )"
  // limiter.ts (added)
  export interface Limiter { take(): Promise<void>; observe?(headers: Headers): void }
  export function createLimiter(perSecond: number, clock?: LimiterClock): Limiter  // now with observe
  // http.ts
  export interface SourceRequest { url: string; method?: "GET" | "POST"; headers?: Record<string, string>; body?: string }
  export interface SourceReply { status: number; headers: Headers; body: unknown }  // body: parsed JSON or undefined
  export interface SourceHttp { fetch: typeof fetch; limiter: Limiter; source: FactSourceName; sleep?: (ms: number) => Promise<void>; timeoutMs?: number }
  /** One request with pacing, timeout, User-Agent and retries; `judge` turns a reply into a value or throws SourceError. */
  export function sourceRequest<T>(http: SourceHttp, request: SourceRequest, judge: (reply: SourceReply) => T): Promise<T>
  export const RETRY_WAITS_MS: readonly number[]; // [1000, 2000, 4000]
  export const REQUEST_TIMEOUT_MS = 10_000;
  ```
  Retry rule: retry when `judge` throws `rate-limited`/`unavailable`, or fetch throws/times out (→ `unavailable`). The wait is `max(RETRY_WAITS_MS[attempt], Retry-After seconds × 1000)`. Every reply goes to `limiter.observe?.(headers)` before `judge`.

- [ ] **Step 1: Write failing tests**
  - `version.test.ts`: `USER_AGENT` equals `` `crosstune/${pkg.version} ( https://github.com/areksh/crosstune )` `` with `pkg` read from `package.json`.
  - `limiter.test.ts` (added): `observe(new Headers({"x-ratelimit-remaining": "0", "x-ratelimit-reset-in": "6"}))` makes the next `take()` wait 6000 ms on the fake clock; remaining `"5"` or missing headers change nothing.
  - `http.test.ts`: sends `User-Agent: USER_AGENT`; a 503 then 200 resolves after one 1000 ms sleep; a 429 with `Retry-After: 3` sleeps 3000; four failures reject with `sourceError(source, "unavailable")` whose message holds no URL; a fetch rejection whose message contains the URL rejects with the fixed sentence.
- [ ] **Step 2: Run** `npx vitest run src/sources` — FAIL.
- [ ] **Step 3: Implement**; move Last.fm's `requestOnce`/`request` onto `sourceRequest` (judge = `checkReply`). Update `client.test.ts`'s User-Agent assertion to `USER_AGENT`.
- [ ] **Step 4: Run** `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(sources): one request helper with retries, Retry-After and pacing by rate-limit headers`

### Task 3: MusicBrainz and ListenBrainz settings sections

**Files:**
- Create: `src/musicbrainz/settings.ts` (+ test), `src/listenbrainz/settings.ts` (+ test)

**Interfaces:**
- Produces:
  ```ts
  // musicbrainz/settings.ts
  export interface MusicbrainzConfig {}               // stored as {}
  export interface PublicMusicbrainz { on: boolean }
  export function readMusicbrainz(raw: unknown): { config: MusicbrainzConfig | undefined; problems: string[] }
  export function publicMusicbrainz(config: MusicbrainzConfig | undefined): PublicMusicbrainz
  // listenbrainz/settings.ts
  export interface ListenbrainzConfig { token?: string; user?: string }   // user: the name validate-token returned
  export interface PublicListenbrainz { on: boolean; user?: string; tokenEnds?: string }
  export function checkListenbrainz(input: unknown): ListenbrainzConfig   // throws SettingsError, never quoting the token
  export function readListenbrainz(raw: unknown): { config: ListenbrainzConfig | undefined; problems: string[] }
  export function publicListenbrainz(config: ListenbrainzConfig | undefined): PublicListenbrainz
  ```
  Token rule: trimmed, `/^[0-9a-fA-F-]{36}$/` (ListenBrainz tokens are UUIDs). Error: `"The ListenBrainz token is the 36-character User Token from listenbrainz.org/settings"`.

- [ ] **Step 1: Write failing tests** — `readMusicbrainz(undefined).config` undefined; `readMusicbrainz({}).config` defined; `readMusicbrainz("x")` off with problem `"The musicbrainz settings are ignored: …"`; `checkListenbrainz({})` → `{}`; a bad token throws and the message excludes the input; `publicListenbrainz({token:"…abcd", user:"u"})` → `{on:true, user:"u", tokenEnds:"abcd"}`, and `JSON.stringify` of it excludes the token.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** in the style of `src/lastfm/settings.ts`. **Step 4: Run** `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(sources): settings sections for MusicBrainz and ListenBrainz`

### Task 4: MusicBrainz client

**Files:**
- Create: `src/musicbrainz/parse.ts` (+ test), `src/musicbrainz/client.ts` (+ test), `src/sources/names-match.ts` (+ test)

**Interfaces:**
- Consumes: `sourceRequest`, `SourceCache`, `Limiter`, `RecordingIds`.
- Produces:
  ```ts
  // sources/names-match.ts
  export function sameName(a: string, b: string): boolean   // NFKD, strip marks, lower-case, collapse spaces, trim
  // musicbrainz/client.ts
  export interface MusicbrainzClient extends RecordingIds { check(): Promise<void> }   // check: one known /isrc/ lookup
  export function createMusicbrainzClient(o: { fetch: typeof fetch; limiter: Limiter; cache?: SourceCache; sleep?: …; timeoutMs?: number }): MusicbrainzClient
  export function luceneEscape(text: string): string
  ```
  Endpoints (`https://musicbrainz.org/ws/2/`, `fmt=json`): `isrc/<ISRC>?inc=artist-credits` → `recordings[]`; `recording?query=recording:"<t>" AND artist:"<a>"&limit=10`; `artist?query=artist:"<n>"&limit=10`.
  - `recordingIds({isrc})`: ISRC recordings filtered to `sameName(title)` and `sameName(artist-credit phrase)`; if the filter leaves none, `undefined` (the caller goes on to names); else all filtered ids, first first.
  - `recordingIds({artist, title})` without ISRC: search; keep results whose title and credit are `sameName`; ids in result order; none → `undefined`.
  - `artistIds(name)`: search; exactly the artists whose `name` is `sameName`; more than one → `undefined` (ADR-0012's caution); none → `undefined`.
  - 404 → not known (`undefined`, cached 7 days); 503/429 → retried by the helper; other 4xx → `unavailable`.
  - Cache keys: `cacheKey("mb.isrc", isrc)`, `cacheKey("mb.recording", artist, title)`, `cacheKey("mb.artist", name)`.

- [ ] **Step 1: Write failing tests** (fake `fetch` returning fixture JSON; the parse tests take recorded shapes):
  - `luceneEscape('AC/DC')` is `'AC\\/DC'`; quotes, `+ - && || ! ( ) { } [ ] ^ ~ * ? : \\ /` escaped.
  - `sameName("sigur ros", "Sigur Rós")` true; `sameName("The Beatles", "Beatles")` false.
  - `artistIds("Sigur Rós")` with one exact and two near results → the one id; with two exact → `undefined`.
  - `recordingIds({artist, title, isrc})` with an ISRC answering two recordings, one titled differently → only the matching id.
  - A 503 then 200 answers after one retry; the request carries `User-Agent: USER_AGENT`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** Pick a fixed, widely known ISRC for `check()` and verify it once live with curl before hard-coding (`const CHECK_ISRC`). **Step 4: Run** `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(musicbrainz): read recording and artist ids, by ISRC or exact name`

### Task 5: ListenBrainz client

**Files:**
- Create: `src/listenbrainz/parse.ts` (+ test), `src/listenbrainz/client.ts` (+ test)

**Interfaces:**
- Consumes: `sourceRequest`, `SourceCache`, `Limiter`, `RecordingIds` (the MusicBrainz client), `sameName`.
- Produces:
  ```ts
  export interface ListenbrainzClient extends SimilarSongs, SimilarArtists {
    /** With a token: validate-token's user name; without: one labs call. */
    check(): Promise<{ user?: string }>;
  }
  export function createListenbrainzClient(o: {
    token?: string; fetch: typeof fetch; limiter: Limiter; cache?: SourceCache;
    musicbrainz: RecordingIds; sleep?: …; timeoutMs?: number;
  }): ListenbrainzClient
  export const ARTIST_ALGORITHM: string; export const RECORDING_ALGORITHM: string;  // the Global Constraints values
  ```
  - `similarTracks(artist, title, limit, hint)`: resolve a recording MBID — (1) `hint.isrc` → `musicbrainz.recordingIds({artist,title,isrc})`, first id; (2) with token, `GET https://api.listenbrainz.org/1/metadata/lookup/?artist_name=&recording_name=` → `recording_mbid`, accepted only if `sameName` on both names; (3) `musicbrainz.recordingIds({artist,title})`, first id. None → `undefined`. Then `GET https://labs.api.listenbrainz.org/similar-recordings/json?recording_mbids=<id>&algorithm=RECORDING_ALGORITHM` → `SimilarTrack { artist: artist_credit_name, title: recording_name, mbid: recording_mbid, match: score / maxScore }`, dropping the reference itself.
  - `similarArtists(name, limit)`: `musicbrainz.artistIds(name)` (one id required) → `similar-artists/json?artist_mbids=&algorithm=ARTIST_ALGORITHM` → `{ name, mbid: artist_mbid, match: score / maxScore }`.
  - Every request sends `Authorization: Token <token>` when there is a token (labs included).
  - Errors: 401/403 with a token → `bad-credentials`; 400/404 from labs or an empty list → not known.
  - Cache: the resolved id `cacheKey("lb.recording-id", artist, title)` / `cacheKey("lb.artist-id", name)` (null for not known) and the answer `cacheKey("lb.similar-recordings", RECORDING_ALGORITHM, artist, title)` / `cacheKey("lb.similar-artists", ARTIST_ALGORITHM, name)`; full lists stored, sliced to `limit`. `hasTracks(artist, title)` is true when the answer key is cached (hit or null).
  - `check()`: with a token, `GET /1/validate-token` → `valid:false` → `bad-credentials`; `valid:true` → `{ user: user_name }`. Without, one similar-artists labs call for a fixed MBID (Radiohead `a74b1b7f-71a5-4011-9441-d0b5e4122711`).

- [ ] **Step 1: Write failing tests** (fake fetch, stub `RecordingIds` via `vi.fn`):
  - With `hint.isrc`, MusicBrainz' `recordingIds` is called with the ISRC and no metadata lookup is made.
  - With a token and no ISRC: the metadata lookup carries `Authorization: Token t`; a lookup naming a different artist is ignored and MusicBrainz' search is asked.
  - Without a token and no ISRC: no request to `/1/metadata/lookup`.
  - Scores 200, 100 → matches 1, 0.5; the reference MBID is not in the result.
  - Labs `[]` → `undefined`, and a second call makes no request (cached null). Labs 400 → `undefined`.
  - Revoked token: 401 rejects with `SourceError` kind `bad-credentials`, message without the token.
  - `check()` with `valid:false` → `bad-credentials`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(listenbrainz): similar songs and artists from ListenBrainz, ids found by ISRC, token lookup or MusicBrainz`

### Task 6: Settings defaults: ListenBrainz as a similar-artists source, and suggestFrom

**Files:**
- Modify: `src/settings/model.ts` (+ test), `src/cli/args.ts` (+ test, `parseDefaultChange` and its error strings), `src/cli.ts` (settings show line), `src/web/index.html` (defaults form), `src/web/views/defaults-settings.ts`

**Interfaces:**
- Produces: `SIMILAR_SOURCES = ["service", "qobuz", "tidal", "lastfm", "listenbrainz"]`, `SIMILAR_LABELS.listenbrainz = "ListenBrainz"`; `SUGGEST_SOURCES = ["lastfm", "listenbrainz"] as const`, `type SuggestFrom`, `isSuggestFrom(value): value is SuggestFrom`; `Defaults.suggestFrom: SuggestFrom` (`NO_DEFAULTS.suggestFrom = "lastfm"`). CLI: `settings default suggest-from lastfm|listenbrainz`.

- [ ] **Step 1: Write failing tests** — `readSettings` of a file without `suggestFrom` gives `"lastfm"`; a bad value is dropped with problem `defaults.suggestFrom: "x" is not one of: lastfm, listenbrainz`; `changeDefaults(…, {suggestFrom: "nope"})` throws `defaults.suggestFrom must be one of: lastfm, listenbrainz`; `parseSettingsArgs(["default","suggest-from","listenbrainz"])` → `{action:"default", change:{suggestFrom:"listenbrainz"}}`; `similarFrom: "listenbrainz"` round-trips.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**, including the show line `Similar songs from: <label>` and a `<select id="defaults-suggest-from">` beside `#defaults-similar-from`. **Step 4: Run** `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(settings): ListenBrainz as a source of similar artists, and a saved source of similar songs`

### Task 7: The source registry and stores

**Files:**
- Create: `src/cli/source-store.ts` (+ test) — replaces `src/cli/lastfm-store.ts` (fold it in; keep `fileLastfm` etc. exported from the new file, update importers)
- Modify: `src/cli/settings-store.ts` only if a section name needs registering (it does not today; check)

**Interfaces:**
- Produces:
  ```ts
  export interface SectionStore<C> { read(): C | undefined; write(config: C | undefined): void }
  export function fileLastfm(dir?: string): SectionStore<LastfmConfig>;
  export function fileListenbrainz(dir?: string): SectionStore<ListenbrainzConfig>;
  export function fileMusicbrainz(dir?: string): SectionStore<MusicbrainzConfig>;
  export function fileCacheFiles(source: FactSourceName, root?: string): CacheFiles;  // <root>/<source>/
  export interface SourceRegistry {
    lastfm(): LastfmClient | undefined;
    listenbrainz(): ListenbrainzClient | undefined;
    musicbrainz(): MusicbrainzClient | undefined;
    similarSongs(name: SuggestFrom): SimilarSongs | undefined;
    similarArtists(name: "lastfm" | "listenbrainz"): SimilarArtists | undefined;
    lastfmFor(config: LastfmConfig): LastfmClient;              // for checking before saving
    listenbrainzFor(config: ListenbrainzConfig): ListenbrainzClient;
    clearCache(name: FactSourceName): void;
  }
  export function sourceRegistry(o?: { dir?: string; cacheRoot?: string; fetch?: typeof fetch }): SourceRegistry
  export function processSources(): SourceRegistry   // one per process, lazily built
  ```
  One limiter and one cache per source, created once per registry. Limiters: Last.fm `createLimiter(4)`; MusicBrainz `createLimiter(1)`; ListenBrainz `createLimiter(token ? 2 : 1)`, rebuilt only when the token's presence changes. The MusicBrainz client handed to ListenBrainz is built over the MusicBrainz limiter and the **ListenBrainz** cache, whether or not MusicBrainz is on. Each getter re-reads its section and rebuilds the client only when the config changed (as `lastfmClientFrom` does today).

- [ ] **Step 1: Write failing tests** (temp dir, fake fetch):
  - With no sections, all three getters return `undefined` and the fake fetch is never called.
  - With `listenbrainz: {}` only, `listenbrainz()` is defined and `musicbrainz()` undefined; a similar-songs call without an ISRC hits musicbrainz.org through the shared 1/s limiter: two lookups started together on a fake clock are ≥1000 ms apart, also when one comes from `musicbrainz()` (both sections on).
  - `clearCache("listenbrainz")` empties `<cacheRoot>/listenbrainz/` and leaves `lastfm/`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**; switch `src/cli.ts` (`lastfmOfProcess`, `startUi`, suggest-songs and similar-artists commands) and `doctor-probes.ts` to `processSources()` / `sourceRegistry`. **Step 4: Run** `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `refactor(sources): one registry hands out each source's client, with one limiter and cache per source`

### Task 8: Similar artists from ListenBrainz, and the source routes

**Files:**
- Modify: `src/services/similar-source.ts` (+ test), `src/server/source-routes.ts` (+ test, from Task 1), `src/server/lastfm-routes.ts` (+ test), `src/server/router.ts` (+ test), `src/server/http.ts`, `src/cli.ts`
- Create: `src/server/listenbrainz-routes.ts`, `src/server/musicbrainz-routes.ts` (+ tests)

**Interfaces:**
- Consumes: `SourceRegistry`, `SimilarArtists`.
- Produces:
  - `SimilarSources` becomes `{ donors(): readonly MusicService[]; factSource(name: "lastfm" | "listenbrainz"): SimilarArtists | undefined }`; `similarLayers` takes `factSource` instead of `lastfm`. In `withSimilarSource`, `"lastfm"` and `"listenbrainz"` share one branch; the off-reason is `` `${SOURCE_LABELS[name]} is off. Turn it on in Settings to take similar artists from it.` `` (Last.fm's text unchanged).
  - `ApiDeps.sources?: SourceDeps` replacing `lastfm?: LastfmDeps`, where `SourceDeps = { registry: SourceRegistry; stores: { lastfm: SectionStore<LastfmConfig>; listenbrainz: SectionStore<ListenbrainzConfig>; musicbrainz: SectionStore<MusicbrainzConfig> } }`.
  - Routes, same shape as Last.fm's today:
    - `/api/listenbrainz`: GET → `publicListenbrainz`; PUT `{token?}` → `checkListenbrainz`, then with a token `listenbrainzFor(config).check()` and store `{token, user}`; without, store `{}` (no request) → public view; POST `/check` → 409 `{error:"ListenBrainz is not turned on.", kind:"not-on"}` or `{user?}`; POST `/off` → remove section + clear cache; POST `/clear-cache`.
    - `/api/musicbrainz`: GET, PUT `{}` (store `{}`, no request), POST `/check` (`check()`), `/off`, `/clear-cache`.
    - Both prefixes added to router `FOR_ALL`; router's top-level catch maps any `SourceError` through `failed`.
  - CLI `similar-artists --similar-from listenbrainz` (src/cli.ts ~L2815-2820): the off error names the chosen source (`ListenBrainz is off. Turn it on with: crosstune settings listenbrainz on`) and `withSimilarSource` gets `factSource` from `processSources()`.

- [ ] **Step 1: Write failing tests**
  - `similar-source.test.ts`: from `"listenbrainz"` with the source off → `ServiceError` `not-connected` with `"ListenBrainz is off. Turn it on in Settings to take similar artists from it."`; on → names found back by exact name; capability `similarArtists.ok` follows on/off.
  - `listenbrainz-routes.test.ts`: PUT with a token whose check gives `valid:false` answers 400 `kind:"bad-credentials"` and writes nothing; PUT `{}` writes `{}` without calling the client; no response body ever contains the token (assert over every route's JSON).
  - `musicbrainz-routes.test.ts`: PUT then GET → `{on:true}`; `/off` clears the cache (`clearCache` called with `"musicbrainz"`).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**, moving the route plumbing into a shared helper in `source-routes.ts` where the three files would repeat it. **Step 4: Run** `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(similar): take similar artists from ListenBrainz; settings routes for ListenBrainz and MusicBrainz`

### Task 9: Suggest songs from a chosen source

**Files:**
- Modify: `src/features/suggest-songs.ts` (+ test), `src/server/suggest-songs-routes.ts` (+ test), `src/ui/suggest-songs.ts` (+ test), `src/cli/args.ts` (+ test), `src/cli.ts`

**Interfaces:**
- Consumes: `SimilarSongs`, `SourceRegistry.similarSongs`, `isSuggestFrom`, `Defaults.suggestFrom`.
- Produces:
  - `SeedSong = { artist: string; title: string; isrc?: string }`; `chooseSeeds` copies `track.isrc`; `askSeeds(client: Pick<SimilarSongs, "similarTracks">, …)` passes `{ isrc: seed.isrc }`; `suggestSongs(similar: Pick<SimilarSongs, "similarTracks">, …)`.
  - Routes: every body takes optional `from: SuggestFrom` (default: saved `suggestFrom`); `parseSeeds` accepts optional `isrc` (string ≤ 20 chars, else 400). Off → 409 `{error: "<Label> is off. Turn it on in Settings.", code: "source-off", source}`. `/seeds` returns `{seeds, uncached, perSecond}` where `perSecond` is 4 for Last.fm, 2 for ListenBrainz with a token, and 1/3 without (one MusicBrainz lookup plus labs call per seed, paced by MusicBrainz).
  - `firstRunEstimate(uncached: number, count: number, perSecond: number): string` (drops `ASKS_PER_SECOND`); `isSourceOff(error): boolean` (`code === "source-off"`) replaces `isLastfmOff`; `canGoOn`'s `lastfmOff` input renamed `sourceOff`.
  - CLI: `SuggestSongsArgs.from?: SuggestFrom` from `--from lastfm|listenbrainz`; default the saved `suggestFrom`; off → `"<Label> is off. Turn it on with: crosstune settings <lastfm <username> <api-key> | listenbrainz on>"` (the one for the chosen source).

- [ ] **Step 1: Write failing tests**
  - `askSeeds` passes `{isrc:"GBAYE9700120"}` for a seed carrying it, `{isrc: undefined}` otherwise.
  - `/ask` with seeds lacking `isrc` answers 200; with `isrc: 42` answers 400.
  - `/seeds` with `from:"listenbrainz"` and ListenBrainz off → 409 `code:"source-off"`, `source:"listenbrainz"`; with saved `suggestFrom:"listenbrainz"` and no `from`, the ListenBrainz client is the one asked.
  - `firstRunEstimate(120, 0, 1/3)` is `"about 6 minutes"`; `firstRunEstimate(120, 0, 4)` is `"a few seconds"`.
  - `parseSuggestSongsArgs(["p", "--from", "listenbrainz"]).from` is `"listenbrainz"`; `--from spotify` throws `--from needs one of: lastfm, listenbrainz`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(suggest): suggest songs from Last.fm or ListenBrainz, ISRCs carried with each seed`

### Task 10: CLI settings commands and the doctor

**Files:**
- Modify: `src/cli/args.ts` (+ test), `src/cli.ts` (`runSettings`, help texts), `src/cli/doctor.ts` (+ test), `src/cli/doctor-probes.ts`

**Interfaces:**
- Produces:
  - `SettingsArgs` adds `{action:"listenbrainz-show"} | {action:"listenbrainz-on"; token?: string} | {action:"listenbrainz-check"|"listenbrainz-off"|"listenbrainz-clear-cache"} | {action:"musicbrainz-show"|"musicbrainz-on"|"musicbrainz-off"|"musicbrainz-clear-cache"}`. Parsing: `settings listenbrainz` → show; `on` → on; a 36-char token → on with token; `check|off|clear-cache`; else `Use settings listenbrainz [on | <token> | check | off | clear-cache]`. `settings musicbrainz [on | off | clear-cache]` likewise (`Use settings musicbrainz [on | off | clear-cache]`).
  - Doctor: `DoctorProbes.listenbrainz(): Promise<ListenbrainzAnswer>`, `musicbrainz(): Promise<MusicbrainzAnswer>`, with answers shaped like `LastfmAnswer` (`{on:false} | {on:true; offline:true} | {on:true; user?: string} | {on:true; error: SourceErrorKind}`); `checkListenbrainzConnection`, `checkMusicbrainzConnection` (ids `listenbrainz`, `musicbrainz`). `bad-credentials` → fail with fix `"Paste a new token from listenbrainz.org/settings: crosstune settings listenbrainz <token>"`; rate-limited/unavailable → warn; off/offline → skip.
  - Show lines never print the token: `ListenBrainz: on, signed in as <user> (token …abcd)` / `ListenBrainz: on, no token` / `ListenBrainz: off`.

- [ ] **Step 1: Write failing tests** — the parser cases above (including an unknown word → usage error); `checkListenbrainzConnection({on:true, error:"bad-credentials"})` is `fail` with that fix; `{on:false}` is `skip`; `checkMusicbrainzConnection({on:true, error:"unavailable"})` is `warn`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement** (CLI handlers mirror `runLastfmSettings`; `listenbrainz-on` with a token checks before saving). **Step 4: Run** `npm test && npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(cli): settings and doctor checks for ListenBrainz and MusicBrainz`

### Task 11: The web page

**Files:**
- Modify: `src/web/index.html`, `src/web/views/lastfm-settings.ts`, `src/web/views/similar-from.ts`, `src/web/views/suggest-songs.ts`, `src/web/main.ts`
- Create: `src/web/views/source-settings.ts` (shared on/off cache plumbing, `SOURCES_CHANGED`, `sourceOn(name)`), `src/web/views/listenbrainz-settings.ts`, `src/web/views/musicbrainz-settings.ts`, `src/web/views/suggest-from.ts`

**Interfaces:**
- Consumes: the routes of Task 8/9, `SOURCE_LABELS`, `SUGGEST_SOURCES`, `isSourceOff`, `firstRunEstimate(…, perSecond)`.
- Produces: `export const SOURCES_CHANGED = "crosstune:sources-changed"` (replaces `LASTFM_CHANGED`); `export async function sourceOn(name: FactSourceName): Promise<boolean>`; `fillSuggestFrom(select, chosen: SuggestFrom)` / `chosenSuggestFrom(select)`.
- Settings page: a "Sources" heading over three sections — Last.fm (as today), ListenBrainz (Turn on; optional token `type="password"`; hint "Without a token, songs and artists are looked up on MusicBrainz, one a second. A token from listenbrainz.org/settings makes song lookups faster."; Check, Clear ListenBrainz cache, Turn off; state "On, signed in as <user>" / "On, no token"), MusicBrainz (Turn on; hint "Read by features that need catalogue facts. ListenBrainz looks names up here whether or not this is on."; Clear MusicBrainz cache, Turn off).
- Similar artists select marks ListenBrainz "(off)" like Last.fm. Suggest songs gets a "Similar songs from" select (`#suggest-from`), filled from the saved default, sending `from` on every call; the off hint shows only when the chosen source is off, naming it; the estimate uses `perSecond` from `/seeds`.

- [ ] **Step 1: Run** `npm run build`, then drive the page with the `run-crosstune` skill (headless Chromium): turn ListenBrainz on with no token, see "On, no token"; pick ListenBrainz in Suggest songs; with it off, see the hint naming ListenBrainz. Screenshot each.
- [ ] **Step 2: Implement** until those checks pass; keep logic in `src/ui/` where it can be tested.
- [ ] **Step 3: Run** `npm test && npm run typecheck && npm run build` — PASS.
- [ ] **Step 4: Commit** `feat(web): ListenBrainz and MusicBrainz in Settings, and a source choice for Suggest songs`

### Task 12: ADR-0022, README, CHANGELOG, CLAUDE.md, and a live check

**Files:**
- Create: `docs/adr/0022-fact-sources.md`
- Modify: `README.md`, `CHANGELOG.md` (`[Unreleased]`), `CLAUDE.md` (architecture: `src/sources/`, `src/listenbrainz/`, `src/musicbrainz/`; "0021-0022 before touching Last.fm, ListenBrainz or MusicBrainz")

- [ ] **Step 1: Write ADR-0022** "Fact sources: Last.fm, ListenBrainz and MusicBrainz behind one layer", per the spec's ADR section (generalises ADR-0021; ListenBrainz's implied MusicBrainz use; signed-in-is-faster through rate headers; MusicBrainz 1/s process-wide; no fallback; per-source disposable caches).
- [ ] **Step 2: Update README** (Settings → Sources; CLI `settings listenbrainz|musicbrainz`, `settings default suggest-from`, `suggest-songs --from`, `similar-artists --similar-from listenbrainz`), **CHANGELOG** (Added: ListenBrainz and MusicBrainz sources; Changed: Suggest songs takes a source) and **CLAUDE.md**.
- [ ] **Step 3: Live check** with the `run-crosstune` live-API harness, read-only: ListenBrainz without a token — `similarArtists("Radiohead", 10)` and `similarTracks("Radiohead", "Karma Police", 10)` return names; with an ISRC hint too; `npm run dev -- doctor` shows the two new checks. Note the observed `X-RateLimit-*` values in the ADR's consequences if they differ from the spec.
- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run build` — PASS.
- [ ] **Step 5: Commit** `docs(sources): ADR-0022, README and CHANGELOG for ListenBrainz and MusicBrainz`
