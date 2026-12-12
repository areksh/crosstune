# Qobuz playback, previews and song comparison Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Play Qobuz songs in crosstune (a player bar with queue, shuffle,
artist shuffle, repeat), preview any song, and compare several songs in a
popup with spectrograms, measurements, a difference test and ABX.

**Architecture:** The local server fetches the audio from Qobuz by the newer
encrypted-segment path (ported from qbz) or the older `track/getFileUrl` path,
keeps it in a bounded memory cache, and serves each song as a plain FLAC/MP3
file with byte ranges at `/audio/<ticket>`, a ticket issued by a nonce-checked
API call. The page plays it in one `<audio>` element; all decisions (queue,
shuffle, ranges, step-down, measurements) live in tested DOM-free modules.
Compare decodes songs in the browser and measures them in a worker.

**Tech Stack:** TypeScript (NodeNext ESM, strict), `node:crypto`, built-in
`fetch`, `node:http`; Web Audio, `<audio>`, Media Session, Web Workers,
canvas; Vitest; esbuild.

**Spec:** `docs/superpowers/specs/2026-12-12-qobuz-playback-design.md`
(read it first; this plan does not repeat its reasons).

## Global Constraints

- Zero runtime dependencies: `node:crypto`, `node:http`, built-in `fetch`; nothing added to `dependencies`.
- No decrypted audio is ever written to disk; no download button; audio only in the memory cache, capped by `player.memoryCacheMb` (default 1024).
- The page never talks to Qobuz and never sees a token, a Qobuz URL or a key: every byte goes through `/audio/<ticket>`.
- Relative imports use `.js`; `strict` and `noUncheckedIndexedAccess` hold.
- Logic in tested pure modules (`src/ui/**`, `src/services/qobuz/**`, `src/server/*` except `http.ts`); `src/web/**` and `src/server/http.ts` stay thin glue.
- qbz (`/home/arek/Code/qbz/crates`, MIT, (c) 2024 blitzkriegfc) is credited in a header comment of every ported file and in the ADR.
- Only Qobuz songs (`serviceOf(id) === "qobuz"`) with `streamable !== false` get Play/Preview/+Compare.
- Format ids: mp3 = 5, 16/44.1 = 6, 24/96 = 7, 24/192 = 27; step-down order 27, 7, 6, 5 from the highest allowed.
- Preferences `player`: `highestQuality` `"mp3" | "16/44.1" | "24/96" | "24/192"` default `"24/192"`; `previewStartSeconds` default 30 (0-600); `previewLengthSeconds` default 10 (3-60); `memoryCacheMb` default 1024 (128-8192).
- Compare: 2 to 6 songs; always fetched best-first (ignores `highestQuality`).
- Preview fade 0.3 s in and out; a song shorter than start + length previews from 0.
- Commits: Conventional Commits with scopes (`qobuz`, `server`, `web`, `player`, `compare`, `settings`, `docs`); no Co-Authored-By or other trailers.
- Before a task is done: `npx vitest run <its tests>`; at each task end `npm test` and `npm run typecheck` both clean.

## Review Focus

1. **A song Qobuz only offers as a 30-second sample** (account without the rights, `sample: true` in the answer): must not play as if whole; the ticket call answers 422 "Qobuz only offers a sample of this song" -- test in Task 4.
2. **Seeking past what has been fetched, and a range reaching the last byte** (`bytes=N-`, `bytes=-500`, a range starting at `size`): 206 with the right `Content-Range`, 416 for unsatisfiable -- tests in Task 5.
3. **The queue's current song is removed, or the queue cleared, while it plays**: playing moves to the next song (or stops) without an exception -- test in Task 8.
4. **A Qobuz session or CDN URL that expires mid-song** (CMAF session older than its `expires_at`, legacy URL answering 403): renewed once and the read continues -- test in Task 4.
5. **Compare songs of different sample rates or lengths** (44.1 vs 96 kHz, a radio edit vs the album cut): alignment and difference compare at a common rate and over the overlap only, never index past an array -- test in Task 14.

---

## File Structure

Server, Qobuz audio (`src/services/qobuz/audio/`):
- `cmaf-crypto.ts` -- request signatures, HKDF session key, content-key unwrap, frame decryption.
- `cmaf-parser.ts` -- init segment (FLAC header, segment table) and segment crypto boxes; `decryptSegment`.
- `formats.ts` -- format ids, step-down, labels.
- `segment-map.ts` -- which segments and offsets a byte range needs.
- `byte-cache.ts` -- LRU by bytes.
- `qobuz-audio.ts` -- `QobuzAudio`: open a song (CMAF first, legacy fallback, step-down), read byte ranges.
- Changes: `bundle.ts` (seed), `client.ts` (four new calls), `endpoints.ts`, `service.ts` (expose the client to glue).

Server, routes (`src/server/`):
- `byte-range.ts`, `audio-tickets.ts`, `audio-route.ts`, `player-routes.ts`; glue in `http.ts`, `router.ts`, `src/cli.ts`.

Settings: `src/settings/preferences.ts`, `src/ui/preferences-form.ts`, `src/web/views/preferences-settings.ts`, `src/web/index.html`.

Page logic (`src/ui/player/`): `playable.ts`, `queue.ts`, `saved.ts`, `preview.ts`, `compare-tray.ts`.

Page glue (`src/web/player/`): `engine.ts`, `bar.ts`, `buttons.ts`, `tray.ts`; `src/web/views/compare-songs.ts`; `src/web/analysis-worker.ts`.

Measurements (`src/ui/audio-analysis/`): `flac-info.ts`, `fft.ts`, `spectrum.ts`, `levels.ts`, `loudness.ts`, `dr.ts`, `align.ts`, `abx.ts`, `analyse.ts`, `verdicts.ts`.

Docs: `docs/adr/0025-playback.md`, `README.md`, `CHANGELOG.md`, `CLAUDE.md`.

---

### Task 1: CMAF crypto and parser

**Files:**
- Create: `src/services/qobuz/audio/cmaf-crypto.ts`, `src/services/qobuz/audio/cmaf-parser.ts`
- Test: `src/services/qobuz/audio/cmaf-crypto.test.ts`, `src/services/qobuz/audio/cmaf-parser.test.ts`
- Port from: `qbz-cmaf/src/crypto.rs`, `qbz-cmaf/src/parser.rs` (byte layouts, UUID constants, flag meanings exactly as there).

**Interfaces:**
- Produces:
  - `CMAF_FALLBACK_SEED = "abb21364945c0583309667d13ca3d93a"`
  - `cmafRequestSig(method: string, args: Readonly<Record<string, string>>, timestamp: number, seed: string): string` -- MD5 hex of method + keys sorted + key+value each + timestamp + seed.
  - `deriveSessionKey(seedHex: string, infos: string): Buffer` -- 16 bytes; throws `QobuzError("api-response", ...)` on malformed `infos`.
  - `unwrapContentKey(sessionKey: Buffer, wrapped: string): Buffer` -- `"qbz-1.<b64url wrapped>.<b64url iv>"`, AES-128-CBC PKCS7; throws on another shape.
  - `decryptFrame(key: Buffer, iv8: Uint8Array, data: Uint8Array): Uint8Array` -- AES-128-CTR, counter block = iv8 followed by 8 zero bytes.
  - `interface InitInfo { flacHeader: Uint8Array; segments: SegmentEntry[]; sampleRate: number; bitsPerSample: number; channels: number; totalSamples: number }`, `interface SegmentEntry { byteLength: number; sampleCount: number }`
  - `parseInitSegment(data: Uint8Array): InitInfo`
  - `decryptSegment(data: Uint8Array, key: Buffer): Uint8Array` -- parses the segment's crypto box, decrypts flagged frames, appends unencrypted trailing bytes up to `mdat` end; output length must equal the segment's `byteLength`.

- [ ] **Step 1: Write failing tests**
  - `cmafRequestSig`: reproduce qbz's `test_compute_request_sig` (`crypto.rs:121`) vector exactly.
  - `decryptFrame` round trip: encrypt with `createCipheriv("aes-128-ctr")` key 1..16, iv 1..8 + 8 zeros, decrypt equals plaintext.
  - `deriveSessionKey(seed, "no_dot_here")` throws; `unwrapContentKey(key0, "only.two")` throws.
  - `unwrapContentKey` round trip: wrap a known 16-byte key with AES-128-CBC under a derived session key, build `"qbz-1.<wrapped>.<iv>"`, get the key back.
  - `parseInitSegment` on a synthetic init segment built in the test per `parser.rs:120-160` layout (a `uuid` box with `QBZ_INIT_UUID`, FLAC header bytes beginning `fLaC`, 3 segment entries): returns the header bytes, `segments` `[{byteLength:100,sampleCount:4096},...]`, rate, bits, channels.
  - `parseInitSegment` with no init uuid box throws.
  - `decryptSegment` on a synthetic segment (uuid box with two frame entries, one encrypted one not per its flags, plus 5 trailing plain bytes in `mdat`): output equals the plaintext frames + trailing bytes.
- [ ] **Step 2:** `npx vitest run src/services/qobuz/audio/` -- FAIL (modules missing).
- [ ] **Step 3: Implement** both modules with `node:crypto` (`createHash`, `hkdfSync("sha256", ikm, salt, info, 16)`, `createDecipheriv`). Salt and info from `infos` as qbz `crypto.rs:22-40` splits them.
- [ ] **Step 4:** same command -- PASS.
- [ ] **Step 5: Commit** `feat(qobuz): CMAF crypto and segment parsing, ported from qbz`

### Task 2: Seed from the bundle, and the client's audio calls

**Files:**
- Modify: `src/services/qobuz/bundle.ts` (`BundleTokens.cmafSeed?: string`, `extractCmafSeed`), `src/services/qobuz/client.ts` (`ResolvedCredentials.cmafSeed?`, `initFromCache`, `credentials`, new methods), `src/services/qobuz/endpoints.ts` (`sessionStart: "/session/start"`, `fileUrl: "/file/url"`)
- Test: `bundle.test.ts`, `client.test.ts` (existing files; add cases)

**Interfaces:**
- Consumes: `cmafRequestSig`, `CMAF_FALLBACK_SEED` (Task 1); existing `signGetFileUrl`, `#request`, `#headers`, `#requireSession`.
- Produces (on `QobuzClient`):
  - `get cmafSeed(): string` -- the bundle's, else `CMAF_FALLBACK_SEED`.
  - `getFileUrl(trackId: number, formatId: number): Promise<LegacyFile>`; `interface LegacyFile { url: string; formatId: number; mimeType: string; bitDepth?: number; samplingRate?: number; sample: boolean; restrictions: string[] }` (`restrictions` = the answer's `restrictions[].code`).
  - `startCmafSession(): Promise<CmafSession>`; `interface CmafSession { sessionId: string; expiresAt: number; infos: string }` -- POST form body `profile=qbz-1&request_ts=..&request_sig=..` (method `"sessionstart"`), user token required.
  - `cmafFileUrl(trackId: number, formatId: number, sessionId: string): Promise<CmafFile>`; `interface CmafFile { urlTemplate: string; key: string; segmentCount: number; formatId: number; mimeType: string; bitDepth?: number; samplingRate?: number; sample: boolean; restrictions: string[] }` -- method `"fileurl"`, header `X-Session-Id`.
  - `fetchCdn(url: string, range?: { start: number; end: number }): Promise<Response>` -- plain GET with the User-Agent only (no app id, no token), `Range: bytes=start-end` when given; logs only the host, never the URL.
  - Errors: 404 -> `QobuzError("not-found", ...)` if that kind exists, else `"api-response"`; 401 as today; 429 -> `"rate-limited"`.

- [ ] **Step 1: Write failing tests**
  - `extractCmafSeed` finds a 32-hex seed in a bundle fixture string shaped like the bundle (write the regex to accept the variable-assignment shape you find live; until checked, the test fixture uses `cmafSeed:"<32 hex>"`), returns undefined on a bundle without one.
  - `cmafSeed` is the fallback when the bundle has none; cached credentials round-trip `cmafSeed`.
  - `getFileUrl(123, 27)` sends `format_id=27`, `intent=stream`, signed with `signGetFileUrl`, user token header; parses `{url, format_id, mime_type, bit_depth, sampling_rate, sample, restrictions:[{code}]}`.
  - `startCmafSession` POSTs to `/session/start` with `profile=qbz-1` and the `"sessionstart"` signature over `{profile}` with the seed; parses `session_id`, `expires_at`, `infos`.
  - `cmafFileUrl` sends `X-Session-Id` and the `"fileurl"` signature; parses `url_template`, `key`, `n_segments`.
  - `fetchCdn` sends no `X-App-Id`/`X-User-Auth-Token`, sends `Range: bytes=0-99`.
- [ ] **Step 2:** `npx vitest run src/services/qobuz/` -- FAIL.
- [ ] **Step 3: Implement.** Find the seed's shape in the live bundle during Task 16's live check; keep the extractor tolerant (undefined, never throw).
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(qobuz): stream URL, CMAF session and file calls`

### Task 3: Formats, segment map and byte cache

**Files:**
- Create: `src/services/qobuz/audio/formats.ts`, `segment-map.ts`, `byte-cache.ts` (+ `.test.ts` each)

**Interfaces:**
- Produces:
  - `type PlayerQuality = "mp3" | "16/44.1" | "24/96" | "24/192"`; `FORMAT_ID: Record<PlayerQuality, number>` (5, 6, 7, 27); `stepDown(highest: PlayerQuality): number[]` (e.g. `"24/96"` -> `[7, 6, 5]`); `deliveredLabel(f: { mimeType: string; bitDepth?: number; samplingRate?: number }): string` (`"FLAC 24/96"`, `"FLAC 16/44.1"`, `"MP3 320"`).
  - `interface SegmentSlice { segment: number /* 1-based */; skip: number; take: number }`; `slicesFor(start: number, endInclusive: number, headerLength: number, segments: readonly SegmentEntry[]): { header?: { skip: number; take: number }; slices: SegmentSlice[] }`.
  - `class ByteCache { constructor(capBytes: () => number); get(key: string): Uint8Array | undefined; set(key: string, bytes: Uint8Array): void; get size(): number }` -- LRU by total bytes; an entry larger than the cap is not kept; `get` refreshes recency.

- [ ] **Step 1: Write failing tests:** `stepDown` for each quality; `deliveredLabel` the three shapes; `slicesFor` for (a) a range inside the header, (b) header plus the first segment's start, (c) a range spanning segments 2-3 with partial skip/take, (d) the last byte; `ByteCache` evicts least-recently-used when over cap, refuses an over-cap entry, re-reads the cap each `set`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(qobuz): playback formats, segment map and memory cache`

### Task 4: QobuzAudio -- opening a song and reading ranges

**Files:**
- Create: `src/services/qobuz/audio/qobuz-audio.ts`, `qobuz-audio.test.ts`
- Modify: `src/services/qobuz/service.ts` (add `audioClient(): QobuzClient` returning its client, documented as for the player glue only)

**Interfaces:**
- Consumes: Tasks 1-3; client methods from Task 2 (through a structural `AudioClient` interface: `Pick<QobuzClient, "getFileUrl" | "startCmafSession" | "cmafFileUrl" | "fetchCdn" | "cmafSeed">`).
- Produces:
  - `class QobuzAudio { constructor(options: { client: AudioClient; cache: ByteCache; now?: () => number; segmentsAtOnce?: number /* 3 */ }); open(trackId: number, highest: PlayerQuality): Promise<OpenedAudio>; read(opened: OpenedAudio, start: number, endInclusive: number): AsyncIterable<Uint8Array> }`
  - `interface OpenedAudio { key: string /* "<trackId>:<formatId>" */; trackId: number; formatId: number; path: "cmaf" | "legacy"; contentType: "audio/flac" | "audio/mpeg"; size: number; label: string; bitDepth?: number; samplingRate?: number }`
  - `class PlaybackError extends Error { kind: "sample-only" | "unavailable" | "failed" }`
- Behaviour: for each format of `stepDown(highest)`: try CMAF (session reused until < 60 s before `expiresAt`, renewal shared by concurrent callers; `cmafFileUrl`; skip on `sample` or a restriction marking the format unavailable; fetch segment 0 with `fetchCdn(urlTemplate with $SEGMENT$=0)`, parse, size = header + sum of byteLength; key from `deriveSessionKey`+`unwrapContentKey`); on any CMAF failure try legacy `getFileUrl` for that format (size from a `fetchCdn(url, {0,0})` `Content-Range` total; content type from `mimeType`). If every format answers `sample: true` -> `PlaybackError("sample-only")`; none playable -> `"unavailable"`. Open results are remembered per `key` for 10 minutes (sizes, segment table, content key, legacy URL). `read` yields the requested bytes in order: CMAF via `slicesFor`, fetching up to `segmentsAtOnce` decrypted segments concurrently, each decrypted segment cached under `"<key>#<n>"`; legacy by `fetchCdn` with the range, re-getting the URL once on 403/410, caching 1 MiB-aligned chunks under `"<key>@<chunk>"`.

- [ ] **Step 1: Write failing tests** with a fake `AudioClient` serving synthetic encrypted segments (build them with the Task 1 test helpers -- move those helpers to `cmaf.test-support.ts`):
  - opens via CMAF at 27; `size` = header + segments; `label` "FLAC 24/192".
  - CMAF `cmafFileUrl` throws -> legacy used, `path: "legacy"`.
  - 27 restricted -> opens at 7.
  - every format `sample: true` -> rejects with kind `"sample-only"` (Review Focus 1).
  - `read(0, size-1)` concatenated equals header + all plaintext segments; `read` of a middle range equals the same slice.
  - a second `read` of the same range makes no new `fetchCdn` calls (cache).
  - a session whose `expiresAt` is 30 s ahead is renewed before the next `cmafFileUrl`; two concurrent opens cause one `startCmafSession` (Review Focus 4).
  - legacy read answered 403 once -> `getFileUrl` called again and the read completes (Review Focus 4).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(qobuz): open a song by CMAF or the stream URL and read byte ranges`

### Task 5: Byte ranges, tickets and the /audio route

**Files:**
- Create: `src/server/byte-range.ts`, `src/server/audio-tickets.ts`, `src/server/audio-route.ts` (+ tests)
- Modify: `src/server/http.ts` (route `/audio/` before static; write the plan's stream; CSP)

**Interfaces:**
- Consumes: `QobuzAudio`, `OpenedAudio`, `PlaybackError` (Task 4); `hostAllowed` (security.ts).
- Produces:
  - `parseRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | undefined` -- single ranges only (`bytes=a-b`, `bytes=a-`, `bytes=-n`); multi-range -> undefined (whole file).
  - `class AudioTickets { constructor(now?: () => number); issue(entry: TicketEntry): string; redeem(ticket: string): TicketEntry | undefined }`; `interface TicketEntry { trackId: number; highest: PlayerQuality }`; tickets are 32 random bytes hex, valid 12 h, at most 1000 kept (oldest dropped).
  - `AUDIO_PREFIX = "/audio/"`; `audioResponse(input: { path: string; method: string; host?: string; range?: string; port: number }, deps: { tickets: AudioTickets; audio: () => QobuzAudio | undefined }): Promise<AudioResponse>`; `type AudioResponse = { status: number; headers: Record<string, string>; body?: AsyncIterable<Uint8Array> }` -- 403 bad host, 404 unknown ticket, 405 not GET/HEAD, 503 Qobuz not connected, 416 with `Content-Range: bytes */size`, 200 whole / 206 partial with `Accept-Ranges: bytes`, `Content-Length`, `Content-Type`, `Cache-Control: no-store`, `X-Audio-Format: <label>`; HEAD has no body.
  - CSP in `SECURITY_HEADERS`: add `media-src 'self' blob:; worker-src 'self'`.
- [ ] **Step 1: Write failing tests:** `parseRange` for `bytes=0-99`, `bytes=100-`, `bytes=-500`, `bytes=0-0`, start == size -> unsatisfiable, end past size clipped, garbage -> undefined, `bytes=0-1,5-6` -> undefined (Review Focus 2). `AudioTickets` issue/redeem, expiry at 12 h with injected clock, cap of 1000. `audioResponse`: each status above; 206 `Content-Range: bytes 100-199/1000` and body bytes equal `read(100,199)`; HEAD no body; ticket redeemed many times.
- [ ] **Step 2:** FAIL. **Step 3:** implement; in `http.ts` call `audioResponse` for paths under `/audio/`, `writeHead` with `SECURITY_HEADERS` + its headers, pipe the iterable with backpressure (`res.write` false -> await `drain`), stop iterating when the client closes (`res.on("close")`). **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(server): serve a song's audio by ticket with byte ranges`

### Task 6: Player API routes, preferences and wiring

**Files:**
- Create: `src/server/player-routes.ts` (+ test)
- Modify: `src/server/router.ts` (`ApiDeps.player?: PlayerDeps`, a `route()` branch, `PLAYER_PREFIX` in `FOR_ALL`), `src/server/http.ts` (`StartServerOptions.player`, forwarding), `src/settings/preferences.ts` (+ test), `src/ui/preferences-form.ts` (+ test: kind `"quality"` with `PLAYER_QUALITIES`), `src/web/views/preferences-settings.ts`, `src/web/index.html` (a "Player" area beside Advanced), `src/cli.ts` (wiring)

**Interfaces:**
- Consumes: Tasks 4-5.
- Produces:
  - `Preferences.player: { highestQuality: PlayerQuality; previewStartSeconds: number; previewLengthSeconds: number; memoryCacheMb: number }`, defaults and ranges per Global Constraints, labels "Highest quality", "Preview starts at (seconds)", "Preview length (seconds)", "Memory for audio (MB)"; `"player"` appended to `PREFERENCE_GROUPS`.
  - `PLAYER_PREFIX = "/api/player"`; `interface PlayerDeps { audio(): QobuzAudio | undefined; tickets: AudioTickets }`; `playerRoutes(req: ApiRequest, deps: PlayerDeps, preferences: Preferences): Promise<ApiResponse | undefined>`:
    - `GET /api/player/config` -> `{ available: boolean, previewStartSeconds, previewLengthSeconds }`.
    - `POST /api/player/ticket` body `{ trackId: string, best?: boolean }` -> 200 `{ url: "/audio/<ticket>", format: { label, contentType, bitDepth?, samplingRate?, path } }`; 400 for a non-Qobuz or malformed id; 503 Qobuz not connected; 422 `{ error: "Qobuz only offers a sample of this song" }` / `"Qobuz cannot play this song"` from `PlaybackError`; `best: true` uses `"24/192"` regardless of the preference (Compare).
  - Glue in `src/cli.ts`: in `openConnections`' `wrap`, when the raw service is a `QobuzService`, remember `service.audioClient()`; `audio()` returns one `QobuzAudio` per client while `hub.connected()` includes `"qobuz"`, else undefined; one `ByteCache` for the process with cap `livePreferences().player.memoryCacheMb * 2**20`.
- [ ] **Step 1: Write failing tests:** preferences read/apply/reset/stored for `player` (a bad `highestQuality` refused naming "Highest quality"); `changeFromForm("player", ...)`; `playerRoutes` each answer above with a fake `QobuzAudio` (opened once, ticket redeemable by `AudioTickets`).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(server): player routes and preferences`

### Task 7: Which songs play, and the web Track type

**Files:**
- Create: `src/ui/player/playable.ts` (+ test)
- Modify: `src/web/api.ts` (`Track` gains `artistId?: ArtistId; streamable?: boolean`)

**Interfaces:**
- Produces: `playable(track: { id: string; streamable?: boolean }): boolean`.
- [ ] **Step 1:** tests: Qobuz id plays; `streamable: false` does not; TIDAL/Spotify ids do not. **Step 2** FAIL **Step 3** implement **Step 4** PASS.
- [ ] **Step 5: Commit** `feat(player): which songs can play`

### Task 8: Queue, shuffle, artist shuffle, repeat, saved state

**Files:**
- Create: `src/ui/player/queue.ts`, `src/ui/player/saved.ts` (+ tests)

**Interfaces:**
- Produces:
  - `interface QueueItem { id: TrackId; title: string; artist?: string; artistKey: string /* artistId, else "name:" + lowercased artist, else "id:" + id */; album?: string; image?: string; duration?: number }`
  - `queueItemOf(track: Track): QueueItem` (the web `Track` type; `artistKey` as above).
  - `type ShuffleMode = "off" | "songs" | "artists"`; `type RepeatMode = "off" | "queue" | "one"`
  - `interface QueueState { items: QueueItem[]; order: number[] /* play order, indexes into items */; at: number /* index into order, -1 when empty */; shuffle: ShuffleMode; repeat: RepeatMode }`
  - `startQueue(items: QueueItem[], startIndex: number, shuffle: ShuffleMode, repeat: RepeatMode, random: () => number): QueueState` -- the started song plays first; with shuffle the rest follow shuffled.
  - `current(s): QueueItem | undefined`; `upcoming(s): QueueItem[]`
  - `next(s, random): QueueState | undefined` -- repeat one: same; at end with repeat queue: a new round (reshuffled when shuffling); at end otherwise undefined.
  - `previous(s): QueueState` -- previous in order, or stays on the first.
  - `setShuffle(s, mode, random): QueueState` -- current stays current, the rest reordered (off restores list order after current).
  - `setRepeat(s, mode): QueueState`
  - `moveUpcoming(s, from: number, to: number): QueueState` (indexes into `upcoming`), `removeUpcoming(s, index)`, `clearUpcoming(s)`, `removeCurrent(s, random): QueueState` (moves to next, or empty).
  - `artistShuffleOrder(indexes: number[], items: QueueItem[], random): number[]` -- groups by `artistKey`, artists in random order, each artist's songs in random order, contiguous.
  - `saved.ts`: `interface SavedPlayer { version: 1; state: QueueState; position: number; playing: boolean; savedAt: number }`; `toSaved(state, position, playing, now): SavedPlayer`; `fromSaved(raw: unknown, now: number): SavedPlayer | undefined` -- undefined for another version, malformed, or older than 12 h; validates indexes.
- [ ] **Step 1: Write failing tests** (seeded `random`, e.g. a mulberry32 helper in the test):
  - `startQueue` off: order is list order from the start index; songs: started song first, others a permutation.
  - artist shuffle: for items of artists A×3, B×2, C×1 the order has each artist's songs contiguous, all 6 present, and differs across seeds; the started song's artist plays first with it first.
  - `next` at end: repeat off -> undefined; repeat queue -> `at` 0 of a new order (artist shuffle reshuffled: contiguity holds again); repeat one -> same `at`.
  - `previous` at first stays.
  - `setShuffle` keeps `current` unchanged.
  - `removeCurrent` on the last song with repeat off -> empty state (`at` -1), no throw; `clearUpcoming` keeps current (Review Focus 3).
  - `fromSaved` round trip; rejects version 2, `at` out of range, 13 h old.
- [ ] **Step 2** FAIL **Step 3** implement **Step 4** PASS.
- [ ] **Step 5: Commit** `feat(player): queue, shuffle, artist shuffle and repeat`

### Task 9: Player engine and bar

**Files:**
- Create: `src/web/player/engine.ts`, `src/web/player/bar.ts`
- Modify: `src/web/index.html` (a `<footer id="player-bar" hidden>` after `.layout`, a queue panel), `src/web/styles.css` (bar fixed bottom; `body` padding-bottom equal to the bar's height while shown so sticky commit bars and `#lib-group` sit above it), `src/web/main.ts` (start the engine), `src/web/api.ts` (`playerConfig()`, `playerTicket(trackId, best?)`)

**Interfaces:**
- Consumes: Tasks 6-8.
- Produces (`engine.ts`): `playList(tracks: Track[], startIndex: number): void`; `pauseForInterruption(): () => void` (returns resume); `onChange(listener: (view: PlayerView) => void): void`; `PlayerView { state: QueueState; playing: boolean; position: number; duration: number; format?: string; error?: string }`; `toggle()`, `skip(+1|-1)`, `seek(seconds)`, `setVolume(0..1)`, `setShuffle`, `setRepeat`, queue edits mirroring Task 8.
- Behaviour: one `<audio>` element; each song: `playerTicket` -> `audio.src = url`; `ended` -> `next`; a 422/503 shows the error in the bar and skips to the next after 2 s; the bar shows `format.label`. Media Session metadata and handlers (play, pause, previoustrack, nexttrack, seekto). State saved to `localStorage["crosstune.player"]` via `toSaved` on every change, every 5 s while playing, and on `pagehide`; at start `fromSaved` restores, seeks to `position`, calls `play()` when it was playing and, if the promise rejects (autoplay), stays paused at the position. Volume in `localStorage["crosstune.volume"]`. Space toggles play when focus is not in a text field.
- [ ] **Step 1:** `npm run build` and `npm run typecheck` clean.
- [ ] **Step 2: Drive it** with the `run-crosstune` skill: open a Qobuz playlist, Play the second song (after Task 10 adds buttons; until then call `playList` from the console driver), confirm the bar, the format badge, next, seek, shuffle modes, repeat; switch the service tab (reload) and confirm it resumes at the position (Chromium); screenshot.
- [ ] **Step 3: Commit** `feat(web): player bar, queue panel and resuming after a reload`

### Task 10: Song buttons on every list, Preview and the compare tray

**Files:**
- Create: `src/ui/player/preview.ts`, `src/ui/player/compare-tray.ts` (+ tests), `src/web/player/buttons.ts`, `src/web/player/tray.ts`
- Modify: `src/web/tracks.ts` (`trackRow` gains `list?: () => Track[]`, appending the buttons), and the rows of `playlist-editor.ts` (`createRow`), `deduplicate.ts` (`renderSong`, `renderGroupTrack`), `upgrade.ts` (`upgradeRow`, `brokenRow`), `compare.ts` (`column`, `renderVersions`), `suggest-songs.ts` (`append`), `word-play.ts` (`renderCard`), `playlists.ts` (`renderHit`), `playlist-page.ts` (`favouriteRow`), and the `trackRow` callers (`playlist.ts`, `similar.ts`, `albums.ts`, `combine.ts`) passing their list; the playlist editor's action row gains "Compare selected" (enabled with 2-6 Qobuz songs selected).

**Interfaces:**
- Produces:
  - `previewWindow(duration: number | undefined, start: number, length: number): { from: number; to: number }`; `PREVIEW_FADE_SECONDS = 0.3`; `previewGain(t: number, w: {from:number;to:number}): number` (0 at `from`, 1 after the fade, 0 at `to`).
  - `compare-tray.ts`: `MAX_COMPARE = 6`; `addToTray(tray: Track[], track: Track): { tray: Track[]; refused?: "full" | "already" }` (same `id` = already); `removeFromTray(tray, id)`.
  - `songButtons(track: Track, list: () => Track[]): HTMLElement | undefined` -- Play (calls `playList(list(), index of track)`), Preview, + Compare; undefined when not `playable`. The playlist editor's "Compare selected" calls `openCompare` with its selected Qobuz songs directly. Clicks do not toggle the row's checkbox (`preventDefault` + `stopPropagation`).
  - Preview glue: a second `<audio>` element, `playerTicket` then `currentTime = from`, gain by `volume` steps from `previewGain` every 50 ms, stops at `to`; calls `pauseForInterruption()` first and its resume after; a new preview replaces a running one.
  - Tray glue: a "Compare (n)" chip in the player bar opening `openCompare(tray)` (Task 15), held in `sessionStorage` (survives the reloads).
- [ ] **Step 1: Write failing tests:** `previewWindow(240, 30, 10)` -> 30..40; `(35, 30, 10)` -> 0..10; `(undefined, 30, 10)` -> 30..40; `previewGain` at from, from+0.15 (0.5), middle (1), to (0); tray refuses a 7th and a duplicate.
- [ ] **Step 2** FAIL **Step 3** implement **Step 4** PASS; build; drive with `run-crosstune`: buttons appear on Qobuz rows in the playlist page, Dedupe and Upgrade lists, absent on Spotify rows; Preview interrupts and resumes the player.
- [ ] **Step 5: Commit** `feat(web): play, preview and compare buttons on song rows`

### Task 11: FLAC info, FFT and spectra

**Files:**
- Create: `src/ui/audio-analysis/flac-info.ts`, `fft.ts`, `spectrum.ts` (+ tests)

**Interfaces:**
- Produces:
  - `readFlacInfo(bytes: Uint8Array): { sampleRate: number; bitsPerSample: number; channels: number; totalSamples: number; md5: string /* hex, "" when all zero */ } | undefined`
  - `fftMagnitudes(frame: Float32Array): Float32Array` -- real FFT, power of two length, Hann window applied by caller via `hann(n)`.
  - `spectrogram(mono: Float32Array, sampleRate: number, options?: { size?: 4096; columns?: 1200 }): { columns: number; bins: number; db: Float32Array /* column-major, clamped -140..0 dBFS */; binHz: number; secondsPerColumn: number }`
  - `averageSpectrum(channels: Float32Array[], sampleRate: number, size = 8192): { binHz: number; db: Float32Array }`
  - `findCutoff(avg: { binHz: number; db: Float32Array }): { hz: number; cliff: boolean }` -- highest frequency whose level is within 30 dB of the 1-4 kHz median after smoothing; `cliff` when the level falls > 40 dB within 500 Hz above it.
- [ ] **Step 1: Write failing tests:** a hand-built FLAC STREAMINFO block (rate 96000, 24 bits, 2 ch, a known MD5) parses; non-FLAC bytes -> undefined. FFT of a 1 kHz sine at 48 kHz peaks at bin 1000/binHz. A multitone 100 Hz-16 kHz at 44.1 kHz: `findCutoff` 16 kHz ±300 Hz, `cliff` true; a multitone up to 20 kHz -> ≈20 kHz.
- [ ] **Step 2** FAIL **Step 3** implement **Step 4** PASS.
- [ ] **Step 5: Commit** `feat(compare): FLAC info, spectra and frequency cutoff`

### Task 12: Levels -- bit depth, peaks, clipping, stereo, DC, waveform

**Files:** Create `src/ui/audio-analysis/levels.ts` (+ test)

**Interfaces:**
- Produces: `realBitDepth(channels: Float32Array[], claimed: number): number` (claimed minus trailing zero bits common to every sample, scaled at `2^(claimed-1)`); `samplePeakDb(channels): number`; `clipping(channels, minRun = 3): { runs: number; samples: number }` (runs of ≥ `minRun` consecutive samples with |x| ≥ 0.9999); `dcOffsetDb(channels): number[]`; `balanceDb(channels): number` (L RMS − R RMS); `correlation(channels): number` (−1..1, 1 for mono, NaN-safe for silence -> 1); `waveform(channels, points = 1000): { min: Float32Array; max: Float32Array }`.
- [ ] **Step 1: Tests:** 16-bit values in a 24-bit claim -> 16; true 24-bit noise -> 24; a full-scale square wave of 10 samples per half period -> clipping runs counted; DC 0.01 -> −40 dB; identical channels correlation 1, inverted −1; a waveform of 1000 points from 10^5 samples.
- [ ] **Step 2** FAIL **Step 3** implement **Step 4** PASS. **Step 5: Commit** `feat(compare): bit depth, peaks, clipping and stereo measurements`

### Task 13: Loudness and DR

**Files:** Create `src/ui/audio-analysis/loudness.ts`, `dr.ts` (+ tests)

**Interfaces:**
- Produces: `loudness(channels: Float32Array[], sampleRate: number): { integratedLufs: number; rangeLu: number; truePeakDb: number }` -- BS.1770-4 K-weighting (filter coefficients computed for any rate from the standard's analogue prototypes, not the 48 kHz table), 400 ms blocks 75 % overlap, absolute −70 and relative −10 gating; LRA per EBU Tech 3342 (3 s blocks, −20 relative gate, 10th-95th percentile); true peak by 4× oversampling (a 48-tap windowed-sinc interpolator per BS.1770-4 Annex 2); `drScore(channels, sampleRate): number` -- DR meter: 3 s blocks, per channel block RMS×√2 and block peak, RMS of the loudest 20 % of blocks, second-highest peak, DR = 20·log10(peak2 / rms20) averaged over channels and rounded.
- [ ] **Step 1: Tests:** stereo 1 kHz sine at −23 dBFS peak, 20 s, at 48 kHz and at 44.1 kHz -> −23.0 ±0.1 LUFS (EBU Tech 3341 case 1); the same at −33 -> −33 ±0.1; a sine at fs/4 with 45° phase -> true peak ≈ sample peak + 3.01 dB ±0.2; a 20 s stereo signal alternating 10 s at −20 dBFS and 10 s at −30 dBFS pink-free sine -> LRA ≈ 10 ±1; a constant-level sine -> DR 0; a sine whose loud 20 % blocks are 10 dB above the rest with sparse peaks of +12 dB -> DR as computed by hand in the test.
- [ ] **Step 2** FAIL **Step 3** implement **Step 4** PASS. **Step 5: Commit** `feat(compare): loudness, loudness range, true peak and DR`

### Task 14: Alignment, difference, level matching and ABX

**Files:** Create `src/ui/audio-analysis/align.ts`, `abx.ts` (+ tests)

**Interfaces:**
- Produces: `findOffset(a: Float32Array, b: Float32Array, sampleRate: number, maxSeconds = 5): number` (samples to shift b to line up with a, by FFT cross-correlation over the first 30 s of each); `difference(a: Float32Array[], b: Float32Array[], offset: number, gainB: number): Float32Array[]` (over the overlap only); `residualDb(a, diff): number` (diff RMS relative to a's RMS); `matchGains(lufs: number[]): number[]` (linear gains bringing each to the quietest); `resampleLinear(x: Float32Array, from: number, to: number): Float32Array` only for alignment/difference at a common rate (the page decodes playback copies at one rate already); `abxTrials(n: number, random: () => number): ("A" | "B")[]`; `abxPValue(correct: number, trials: number): number` (one-sided binomial, p = 0.5).
- [ ] **Step 1: Tests:** b = a delayed by 480 samples -> offset 480; identical signals -> difference RMS −∞ (or ≤ −140 dB) and `residualDb` ≤ −140; a + a tone at −60 dBFS -> residual ≈ −60 relative ±1; a 44.1 kHz copy and a 96 kHz copy of a sine aligned after resampling, and a 60 s vs 75 s pair compared over the overlap without throwing (Review Focus 5); `matchGains([-10,-14])` -> `[10^(-4/20), 1]`; `abxPValue(12, 16)` ≈ 0.0384, `(8,16)` ≈ 0.598.
- [ ] **Step 2** FAIL **Step 3** implement **Step 4** PASS. **Step 5: Commit** `feat(compare): alignment, difference test, level matching and ABX`

### Task 15: Compare popup, worker and listening

**Files:**
- Create: `src/ui/audio-analysis/analyse.ts`, `verdicts.ts` (+ tests), `src/web/analysis-worker.ts`, `src/web/views/compare-songs.ts`
- Modify: `scripts/build-web.mjs` (second entry `src/web/analysis-worker.ts` -> `dist/web/analysis-worker.js`), `src/server/http.ts` (`STATIC_FILES["/analysis-worker.js"]`), `src/web/index.html` (the popup's `<dialog>`), `src/web/styles.css`

**Interfaces:**
- Consumes: Tasks 10-14; `playerTicket(id, true)`.
- Produces:
  - `analyse(channels: Float32Array[], sampleRate: number, claimedBits: number): SongAnalysis` running every measurement (spectrogram on the mid channel); `SongAnalysis` holds each result field-for-field.
  - `verdicts(a: SongAnalysis, info: { claimedRate: number; claimedBits: number }): string[]` -- "Content stops at 22.0 kHz: likely a CD master" (cutoff < 0.5 × claimed Nyquist and claimed rate > 48 kHz), "Cliff at 16.0 kHz: a lossy source" (cliff below 20 kHz), "Only 16 of 24 bits carry sound", "Clipped in N places", "Near mono" (correlation > 0.98); none when nothing applies.
  - `bitIdenticalGroups(md5s: string[]): number[][]` (indexes sharing a non-empty MD5, groups of 2+).
  - `openCompare(tracks: Track[]): void` -- the popup: pauses the player (`pauseForInterruption`), per song: fetch whole file with the nonce header (progress), `readFlacInfo`, decode with `OfflineAudioContext` at the file's rate, post channels to the worker (transfer), receive `SongAnalysis`, drop the full-rate buffers; decode a playback copy at the shared `AudioContext` rate. Shows per song: what Qobuz says (album, release date, ISRC, claimed bit depth and rate; the model has no label, so none is shown), delivered format, verdicts, spectrogram (canvas, zoom by drag, linear/log axis), waveform, numbers; one average-spectrum chart overlaid; bit-identical marks. Listening: Play/Preview per song through Web Audio, level match switch (on), keys 1-6 switch at the same position (with each song's `findOffset` to the first), Difference (choose two: residual figure, its spectrogram, play it), ABX (choose two: 16 trials, A/B/X buttons, answer X is A / X is B, score and p-value at the end).
- [ ] **Step 1: Write failing tests** for `analyse` (shape and that it calls through: a 1 kHz stereo sine yields cutoff ≈ 1 kHz region, LUFS finite, DR number), `verdicts` (each sentence from a constructed `SongAnalysis`; none for a clean 24/96 with content to 40 kHz), `bitIdenticalGroups`.
- [ ] **Step 2** FAIL **Step 3** implement **Step 4** PASS; `npm run build`.
- [ ] **Step 5: Drive it** with `run-crosstune`: add 3 Qobuz versions of one song to the tray, open Compare, wait for analysis, screenshot; switch with keys, run a difference, run 2 ABX trials; confirm the page stays responsive during analysis.
- [ ] **Step 6: Commit** `feat(compare): compare songs popup with analysis, difference and ABX`

### Task 16: ADR, docs and live checks

**Files:**
- Create: `docs/adr/0025-playback.md`
- Modify: `README.md` (a Playback section: player, preview, compare, the preferences, what is not stored), `CHANGELOG.md` (`[Unreleased]` Added), `CLAUDE.md` (the new modules under Architecture: `src/services/qobuz/audio/`, `/audio/` route and tickets, `src/ui/player/`, `src/ui/audio-analysis/`, `src/web/player/`)

- [ ] **Step 1: Live checks** with the `run-crosstune` skill against the real Qobuz account: the seed's shape in the live bundle (adjust `extractCmafSeed` and its fixture to it); open one song at each format on each path (force legacy by making CMAF fail in a debug run); a range at 0:30 on each; a sample-only answer if one can be found; resume after a reload in Chromium (and note Firefox behaviour if available). Record results at the top of `qobuz-audio.ts` as the services do (`Probed live on <date>`).
- [ ] **Step 2: Write the ADR** (context, decision, the two paths and their fragilities -- scraped seed, `profile=qbz-1` -- memory-only audio, tickets, CSP, the qbz credit, consequences).
- [ ] **Step 3: Docs** as listed.
- [ ] **Step 4:** `npm test`, `npm run typecheck`, `npm run build` clean.
- [ ] **Step 5: Commit** `docs(player): ADR-0025, README, CHANGELOG and CLAUDE.md for playback`
