# ADR-0022: Fact sources: Last.fm, ListenBrainz and MusicBrainz behind one layer

- Status: accepted
- Date: 2026-12-11

## Context

ADR-0021 made Last.fm a source of facts. Since 1 December 2026 Last.fm answers
almost every read only for an API key whose owner has Last.fm Pro, so many
users cannot use it. ListenBrainz offers similar artists and similar songs
without an account, and MusicBrainz is the catalogue that turns names and ISRCs
into the MusicBrainz ids (MBIDs) ListenBrainz asks for. More features that
depend on these sources will follow, so a feature should ask for a capability
and be handed the source the user chose, rather than know sources by name.

## Decision

This generalises ADR-0021 to every fact source; its rules stand for each.

- **One layer, `src/sources/`, and a registry in `src/cli/source-store.ts`.** Neutral capability interfaces (similar songs,
  similar artists, recording and artist ids), a table of what each source
  offers, one error type (`SourceError`, replacing `LastfmError`), the request
  helper, the limiter and the cache. The registry that hands out the client for
  a source, or nothing when it is off, is `src/cli/source-store.ts`. Each source keeps its own folder
  (`src/lastfm/`, `src/listenbrainz/`, `src/musicbrainz/`). None is a
  `MusicService` (ADR-0010).
- **Off unless turned on, read-only.** A source with no section in
  `settings.json` is never called. Nothing is written to any of them: no
  listens, feedback or playlists, and no MusicBrainz sign-in (it does not raise
  its rate limit).
- **Credentials masked.** ListenBrainz's optional user token is checked
  (`/validate-token`) before it is saved, kept in `settings.json` (owner-only),
  and shown only as its last four characters. It reaches no page, error, log,
  notice or doctor message; errors are our own fixed sentences naming the source
  and never repeat a URL. Every request carries the User-Agent
  `crosstune/<version> ( https://github.com/areksh/crosstune )` and no user
  detail.
- **ListenBrainz uses MusicBrainz, and says so.** ListenBrainz's labs answers
  take the *canonical* recording's MBID (MusicBrainz's search and ISRC lookups
  return arbitrary recordings, such as a live take, for which labs knows
  nothing). It is found, in order, by the song's ISRC through MusicBrainz, then
  (with a token) by ListenBrainz's metadata lookup, then by labs' own
  `acr-lookup` on the names (no token needed), then by a case- and accent-insensitive exact name match
  in MusicBrainz's search (for a recording, the first of the exact matches; for
  an artist, only when exactly one name is exact); ids from MusicBrainz are
  turned canonical with labs' `recording-mbid-lookup`. A MusicBrainz or lookup
  failure other than a refused token only skips that step, and an answer that
  came after such a blip is neither remembered as an id nor as "not known".
  Otherwise the answer is "not known" (ADR-0012's caution). Turning ListenBrainz
  on is the user's say for those MusicBrainz requests, whether or not
  MusicBrainz is turned on as a source; Settings says so. Artists always use the
  MusicBrainz name search: a token only speeds things up. The resolved
  ids are cached with ListenBrainz's cache, so turning it off removes them.
- **Signed in is faster, through the headers.** Without a token ListenBrainz is
  paced at 1 request a second, with one at 2, and in both cases a source's
  `X-RateLimit-Remaining` reaching 0 holds further requests until
  `X-RateLimit-Reset-In` seconds pass (a wait the server asks for is capped at
  60 s). The token's number is not assumed.
- **MusicBrainz at 1 a second for the whole process.** One limiter, shared by
  MusicBrainz's own calls and ListenBrainz's lookups, so the process never
  exceeds MusicBrainz's rule whoever is asking. A 429, a 5xx (MusicBrainz's 503
  "busy" included) or a timeout is retried after 1, 2 and 4 seconds, a
  `Retry-After` replacing the wait when longer; then `rate-limited` or
  `unavailable`.
- **A chosen source never falls back.** If the source chosen for similar
  artists or similar songs is off or fails, that is the error. A revoked token
  (401) is `bad-credentials` and stops the run; the doctor says to paste a new
  one.
- **One disposable cache per source** under
  `$XDG_CACHE_HOME/crosstune/<source>/`, with ADR-0021's shape: answers 30 days,
  "not known" 7, not in backups, removed when the source is turned off or on
  `clear-cache`. ListenBrainz's keys include the algorithm, so changing it
  misses cleanly. The two ListenBrainz algorithms are fixed constants, not a
  choice in the UI.
- **Choosing.** `defaults.similarFrom` gains `listenbrainz`; a new
  `defaults.suggestFrom` (`lastfm` by default, so existing settings behave as
  before) and a per-run choice pick the source of similar songs.

## Consequences

- The doctor has a ListenBrainz and a MusicBrainz check, each skipped when off
  or offline.
- A new feature takes the minimal capability interface it needs and is handed a
  source only when its settings turn it on; a new source is a folder, a row in
  the sources table and a registry entry.
- The API's error kind `bad-key` is now `bad-credentials`.
- A seed song's ISRC travels with it through Suggest songs, so ListenBrainz can
  skip the name search; a seed without one resolves by name.
- Observed live on 2026-12-11 with no token: ListenBrainz's labs endpoints sent
  no `X-RateLimit-*` headers at all, so the header pacing does nothing for them
  until a token is used (the 1 a second base applies). MusicBrainz sent
  `X-RateLimit-Limit` and `-Remaining` (values in the hundreds to low
  thousands, a shared pool) and no `-Reset-In`; a reading without a usable
  reset is ignored. MusicBrainz answered 503 on the first request of several
  bursts and 200 on the retry, as the spec expected.
