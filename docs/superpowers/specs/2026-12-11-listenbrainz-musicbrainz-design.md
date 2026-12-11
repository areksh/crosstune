# ListenBrainz and MusicBrainz beside Last.fm, behind one layer of fact sources

Status: draft for review, 2026-12-11. Builds on ADR-0021 (Last.fm) and the
Last.fm design (`2026-11-29-lastfm-and-suggestions-design.md`). Needs a new
ADR, 0022, which this design proposes.

## Why

Last.fm became the source of similar artists and songs (Suggest songs, the
"Similar artists from" choice). Since 2026-12-01 Last.fm answers almost every
read only when the account that owns the API key has Last.fm Pro, so many
users cannot use it. The user wants **ListenBrainz and MusicBrainz alongside
Last.fm**, with the user choosing which to use. When a source gives more to a
signed-in user (higher rate limits), crosstune should use that if the user
chooses to sign in. More features will follow that depend on Last.fm,
MusicBrainz and/or ListenBrainz, so the way sources plug in has to make the
next feature and the next source cheap.

## What the services offer (checked live 2026-12-11)

- **ListenBrainz labs API** (`https://labs.api.listenbrainz.org`), no token:
  - `GET /similar-artists/json?artist_mbids=<mbid>&algorithm=<name>` returns
    `[{artist_mbid, name, comment, type, gender, score, reference_mbid}]`, best
    first. (Radiohead -> Nirvana, Red Hot Chili Peppers, Muse...)
  - `GET /similar-recordings/json?recording_mbids=<mbid>&algorithm=<name>`
    returns `[{recording_mbid, recording_name, artist_credit_name,
    artist_credit_mbids, release_name, release_mbid, caa_id, caa_release_mbid,
    score, reference_mbid}]`.
  - The algorithm names are long fixed strings listed on the labs pages, for
    example `session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30`
    (artists) and `session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30`
    (recordings).
  - Both take **MusicBrainz ids (MBIDs), not names**.
- **ListenBrainz main API** (`https://api.listenbrainz.org/1/`):
  - `GET /metadata/lookup/?artist_name=&recording_name=` maps names to a
    recording MBID and artist MBIDs. It **needs a user token**: it answered
    401 without one. There is a POST variant for many recordings at once.
  - `GET /validate-token` (header `Authorization: Token <token>`) returns
    `{valid, user_name}`.
  - Rate limits arrive in `X-RateLimit-Limit/-Remaining/-Reset-In` headers.
    Anonymous use got 30 per window. With a token the limits are "relaxed" (no
    number is documented). Going over returns 429.
- **MusicBrainz** (`https://musicbrainz.org/ws/2/`, `fmt=json`):
  - About **1 request a second per IP, signed in or not**. Its OAuth exists
    for editing and user data and does not raise the limit.
  - It requires a User-Agent naming the application and a contact URL. It
    answers 503 "busy" under load (seen during the check), which must be
    retried.
  - Useful now: `GET /isrc/<isrc>` -> recordings (an exact id from the ISRC
    our tracks often carry), and search (`/recording?query=`,
    `/artist?query=`) -> MBIDs by name.
  - Later: tags and genres, release dates, relationships.
- **MusicBrainz has no "similar" data.** It is a catalogue. It cannot be a
  choice of similar artists or songs by itself. Its role today is turning
  names (or ISRCs) into the MBIDs ListenBrainz needs; later it answers
  catalogue questions.

## Goals

- The user can turn **ListenBrainz** on in Settings with no account, and can
  optionally give a **ListenBrainz user token** (from listenbrainz.org/settings)
  for higher limits and the faster name lookup. Whether it works shows at once
  (token validated before it is saved).
- The user can turn **MusicBrainz** on in Settings (no account; nothing to
  enter).
- **"Similar artists from"** (`defaults.similarFrom`, the Similar artists tool,
  managed playlists' discovery) gains **ListenBrainz** next to the service,
  Qobuz, TIDAL and Last.fm.
- **Suggest songs** can use **Last.fm or ListenBrainz** for similar songs, with
  a saved default (`defaults.suggestFrom`) and a per-run choice on the tool,
  as Similar artists already has.
- The same from the CLI (`settings listenbrainz ...`, `settings musicbrainz
  ...`, `--from` on suggest-songs).
- A doctor check per source.
- **One layer for fact sources** that the next features build on: a feature
  asks for a capability (similar artists, similar songs, recording ids, later
  tags, listening history), not for a source by name, and is handed the
  source the user chose.

## Non-goals

- No MusicBrainz sign-in (it buys no rate limit; nothing here writes).
- No ListenBrainz writes: no submitting listens, no feedback, no playlists
  there.
- No listening-history features yet (ListenBrainz listens, Last.fm plays).
  The layer must leave room for them, but none is built.
- No tags/genres features yet. MusicBrainz's capability list starts with
  recording and artist ids only.
- No fallback between sources: a chosen source that is off or failing is the
  error (ADR-0021's rule, kept). No "try ListenBrainz if Last.fm fails".
- No choice of ListenBrainz algorithm in the UI. One fixed algorithm per
  question, as constants, so a change of algorithm is one line.

## Anti-goals

- Anything sent to ListenBrainz or MusicBrainz before the user has turned it
  on.
- The ListenBrainz token reaching the page, an error, a log line, a notice or
  the doctor. It is masked like Last.fm's key (last four characters).
- The user's email or any personal detail in the User-Agent. It names
  crosstune, its version and the project URL only.
- Breaking today's Last.fm behaviour or settings: a `settings.json` written
  before this keeps working unchanged.
- Hammering MusicBrainz: going past 1 request a second from this process gets
  the user's IP blocked.

## Approaches considered

1. **A shared source layer (picked by the user).** Neutral capability
   interfaces. Each source in its own folder declares what it can do, and the
   limiter and cache become shared, configurable parts. Features ask for a
   capability. More refactoring of the Last.fm code now; each later feature or
   source is cheap.
2. **Copy the Last.fm folder per source.** Fastest start, but three copies of
   pacing and cache code, and `if (source === ...)` branches in every feature.
3. **ListenBrainz only, in Last.fm's slots.** Smallest, but ignores the
   future features the user named.

## Design

### The layer: `src/sources/`

A new folder for what is shared by the fact sources (not `MusicService`s,
ADR-0021):

- `capabilities.ts`: the neutral interfaces, one per capability. The minimal
  shapes features already use, renamed out of Last.fm:
  ```ts
  interface SimilarSongs  { similarTracks(artist, title, limit, hint?: { isrc?: string }): Promise<SimilarTrack[] | undefined>; hasTracks(artist, title): boolean }
  interface SimilarArtists { similarArtists(name, limit): Promise<SimilarArtistName[] | undefined> }
  interface RecordingIds  { recordingIds(q: { artist, title, isrc? }): Promise<string[] | undefined>; artistIds(name): Promise<string[] | undefined> }
  ```
  `SimilarTrack`/`SimilarArtistName` move here from `src/lastfm/parse.ts`
  (`match` becomes a 0..1 score; ListenBrainz's `score` is normalised by the
  list's best). `undefined` keeps meaning "this source does not know it".
- `FactSourceName = "lastfm" | "listenbrainz" | "musicbrainz"`, labels, and a
  table of which capabilities each offers:
  - Last.fm: similar songs, similar artists.
  - ListenBrainz: similar songs, similar artists.
  - MusicBrainz: recording ids, artist ids.
  The Settings page and the selects read this table, so adding a source or a
  capability is a table row.
- `SourceError` with kinds `bad-credentials`, `pro-required`, `no-user`,
  `not-found`, `rate-limited`, `unavailable`, plus the `source` it came from.
  It replaces `LastfmError`. Messages stay our own fixed sentences naming the
  source. `stopsEverySong` (match.ts) and the routes' `failed` work on
  `SourceError`.
- `limiter.ts` (moved from `src/lastfm/`): `createLimiter(perSecond)` as
  today, plus an `observe(headers)` hook. A source whose replies carry
  `X-RateLimit-Remaining`/`-Reset-In` holds further turns until the reset when
  Remaining reaches 0. That is how a ListenBrainz token's higher limit is used
  without knowing its number.
- `cache.ts` (moved): the sharded cache, unchanged in behaviour, created per
  source over its own folder (`$XDG_CACHE_HOME/crosstune/<source>/`). The key
  includes the algorithm for ListenBrainz so a change of algorithm misses
  cleanly.
- `http.ts`: one request helper shared by the three clients: timeout, retries
  after 1, 2 and 4 s on rate-limited/unavailable (503 included, and 429 with
  Retry-After honoured), the User-Agent `crosstune/<version> (
  https://github.com/areksh/crosstune )`, and no URL or body in any error.
- `registry.ts`: given the settings, hands out the client for a source, or
  `undefined` when it is off. One limiter and one cache per source per process
  (today `lastfm-store.ts` keeps one for Last.fm).

`src/lastfm/` stays Last.fm's own (client, parse, settings) over these parts.
`LastfmSimilar` becomes the `SimilarSongs & SimilarArtists` pair.

### ListenBrainz: `src/listenbrainz/`

- Settings section `listenbrainz` in `settings.json`: `{}` (on, no token) or
  `{ token }`. Absent means off. `publicListenbrainz` is the only view:
  `{ on, user?, tokenEnds? }`. A token is checked with `/validate-token`
  before it is saved; `user` is the name it returns.
- Pacing: the limiter at 1 request a second (the API's stated rule) plus the
  header observer. With a token, the `Authorization: Token` header is sent on
  every request, labs included, and the observer lets it go faster when the
  headers say so. The limiter's base rate with a token is 2 a second, held back
  by the headers. (This is the builder's to tune after a live check.)
- **Finding the MBIDs** (`similarTracks(artist, title, …, {isrc})`,
  `similarArtists(name)`), in this order:
  1. the ISRC, when the seed has one, through MusicBrainz `/isrc/` (exact);
  2. with a token: ListenBrainz `/metadata/lookup` (names -> recording MBID
     and artist MBIDs);
  3. without a token: MusicBrainz search by artist and title (artist search
     for `similarArtists`), taking only an exact, single, case- and
     accent-insensitive match of the name. Otherwise "not known", in line
     with ADR-0012's caution.
  **Artists always take step 3** (MusicBrainz exact-name artist search),
  token or not: `/metadata/lookup` needs a recording name, so a token speeds
  up song questions only. *(My call.)*
  **An ISRC that names several recordings**: keep those whose title and
  artist credit match the seed (case- and accent-insensitive); of what is
  left, take the first. Several MusicBrainz recordings under one ISRC are
  nearly always duplicate entries of one recording, and merging labs answers
  for each would multiply 1-per-second calls. No match after the filter means
  going on to step 2/3. *(My call.)*
  **A song credited to several artists**: only the recording MBID matters for
  `similar-recordings`; artist MBIDs are not used for song questions.
  Steps 1 and 3 call MusicBrainz. **ListenBrainz uses MusicBrainz this way
  whether or not MusicBrainz is "on" as a source.** Settings says so beside
  the ListenBrainz switch ("names and ISRCs are looked up on MusicBrainz").
  Turning ListenBrainz on is the user's say for those requests. Resolved ids
  (and "not known") are cached in **ListenBrainz's** cache folder, whoever
  answered them, so turning ListenBrainz off removes them. *(My call.)*
- Then the labs call, cached 30 days ("unknown" 7 days, as Last.fm).
- Errors: 401 on a token -> `bad-credentials` (and the doctor says to paste a
  new token); 429 -> `rate-limited` after retries; 5xx/timeout ->
  `unavailable`; an empty list -> `undefined`.

### MusicBrainz: `src/musicbrainz/`

- Settings section `musicbrainz`: `{}` means on. Absent means off. Nothing to
  enter; `publicMusicbrainz` is `{ on }`.
- One process-wide limiter at **1 request a second**, shared with
  ListenBrainz's use of MusicBrainz (the registry hands out the same limiter
  either way), so the process never exceeds MusicBrainz's limit.
- Client: `recordingIds({artist, title, isrc})`, `artistIds(name)`, with
  parsing for `/isrc/`, `/recording?query=`, `/artist?query=`. Lucene special
  characters in names are escaped.
- As a user-facing source today it offers only the id capabilities, which no
  feature asks for directly yet. Turning it on matters for the features to
  come; Settings says "used by features that need catalogue facts; none yet
  besides ListenBrainz's lookups". (Open to the user: see the end.)

### Choosing a source

- `SIMILAR_SOURCES` gains `"listenbrainz"`. `similar-source.ts` replaces the
  `lastfm()` getter with `factSource(name)`, and the Last.fm branch of
  `withSimilarSource` becomes "a fact source that offers similar artists",
  with its off-reason naming that source. Found back on the service by exact
  name, as today.
- New `defaults.suggestFrom: "lastfm" | "listenbrainz"` (default `"lastfm"`
  so existing settings behave as before). Settings model, CLI `settings
  defaults suggest-from <source>` (in the style of the existing similar-from),
  and the Settings form.
- Suggest songs: the view gets a "Similar songs from" select (filled like
  `similar-from.ts`, marking an off source "(off)"); the request body takes
  `from`; the route picks the client from the registry and returns 409
  `<source>-off` (`code: "source-off"`, `source`) when it is off. `askSeeds`
  passes the seed's ISRC as the hint, so `SeedSong` gains an optional `isrc`,
  carried through the whole round trip: `/seeds` returns it, the page's seed
  type keeps it, and `parseSeeds` accepts it back on `/ask` and `/find`.
  The CLI's suggest-songs takes `--from lastfm|listenbrainz`.
- History, jobs, notices: unchanged except that the source name in notices
  and notes comes from the `SourceError`.

### Settings page, CLI, doctor, routes

- Settings: a **Sources** area with one section per source, Last.fm's as
  today. ListenBrainz: Turn on, optional token field (password input), Check,
  Clear cache, Turn off. MusicBrainz: Turn on, Clear cache, Turn off.
- CLI: `settings listenbrainz [on | <token> | check | off | clear-cache]`,
  `settings musicbrainz [on | off | clear-cache]`, both showing state with no
  argument.
- Routes: `/api/listenbrainz` and `/api/musicbrainz` beside `/api/lastfm`,
  same shape (GET state, PUT turn on/save, POST check, DELETE off,
  POST clear-cache), via a shared route helper.
- Doctor: one check per source, skipped when off or offline. ListenBrainz
  validates the token if there is one, else makes one labs call. MusicBrainz
  makes one `/isrc/` call.
- Turning a source off removes its cache, as Last.fm does.

### ADR-0022 (to write)

"Fact sources: Last.fm, ListenBrainz and MusicBrainz behind one layer". It
generalises ADR-0021 to every source: off unless turned on, read-only,
credentials masked and never in errors, one limiter per source process-wide
(and MusicBrainz's 1/s shared by everyone calling it), a disposable cache per
source, and a chosen source never falls back. It also records ListenBrainz's
implied use of MusicBrainz and the signed-in-is-faster rule.

### Testing

- Each client against a fake `fetch` (no live calls), as `src/lastfm/` does,
  including 503/429 retries, Retry-After, header-driven pacing, 401 token,
  ISRC-first resolution and the exact-name rule.
- The limiter's `observe` with a fake clock.
- The existing Last.fm tests keep passing after the move (they are the guard
  that the refactor changed no behaviour).
- `similar-source`, suggest-songs route and settings model tests extended for
  the new choices.
- A live check with the `run-crosstune` harness afterwards (no writes involved).

## Left to the builder

- Exact file split inside `src/sources/` and whether the routes share a
  factory or are three small files.
- Normalising ListenBrainz scores to 0..1 (by the list's best is proposed).
- The concurrency of Suggest songs' asks per source (MusicBrainz at 1/s makes
  a 5000-seed run slow without a token). The estimate must count the
  MusicBrainz calls an uncached seed may cost (up to 2, plus the labs call),
  paced by the slowest of them.
- The fixed known ISRC the MusicBrainz doctor check asks about.
- Tuning the token rate after a live look at the headers.

## Calls made without the user (check these)

- No MusicBrainz sign-in, since it does not raise the limit.
- ListenBrainz uses MusicBrainz for id lookups even when MusicBrainz is not
  turned on as a source, said in Settings.
- `suggestFrom` defaults to Last.fm, so nothing changes for current users.
- MusicBrainz is a source you can turn on, but today only ListenBrainz uses
  it, through its lookups.
- A ListenBrainz token speeds up similar songs only. Similar artists always
  find the artist through MusicBrainz at 1 a second (cached afterwards).
- An ISRC naming several recordings: the one matching the seed's title and
  artist, else the first; no merging.
- Resolved ids live in ListenBrainz's cache.
