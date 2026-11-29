# ADR-0021: Last.fm is a source of facts, read with an API key

- Status: accepted
- Date: 2026-11-29

## Context

Qobuz and TIDAL give similar artists, Spotify no longer does, and none of
them gives similar songs. Last.fm does (`artist.getSimilar`,
`track.getSimilar`), from many listeners' habits. It is not a place to keep
music: nothing here plays, stores or copies a library there.

## Decision

- **A source of facts, not a `MusicService`.** Last.fm has no playlists, ids
  of ours or catalogue to resolve against, so it is not an adapter behind
  `MusicService` (ADR-0010) and has no account. It answers names (similar
  artists, similar songs); the songs and artists it names are then found on a
  real service through the usual matching (ADR-0012). It lives in
  `src/lastfm/`.
- **Read-only, with an API key.** The user registers a Last.fm API application
  and gives crosstune a username and the 32-character key (Settings, or
  `crosstune settings lastfm <username> <api-key>`). There is no web sign-in,
  no session and no write: nothing is scrobbled, loved or changed on Last.fm.
  The pair is checked (`user.getInfo`) before it is saved. It is kept in
  `settings.json` under `lastfm` (owner-only; ADR-0018's rules). The key never
  reaches the page (only its last four characters), and appears in no error,
  log line, notice or doctor message: a request's URL carries it, so no error
  repeats a URL, and a failed request is reported by our own fixed sentence.
- **Off unless turned on.** With no `lastfm` section nothing calls Last.fm.
  When it is on, what leaves the machine is the names of artists and songs
  looked up, and the username (in the check); no account of ours, no other
  playlist data.
- **Pacing.** At most 4 requests a second across the whole process (one
  limiter, shared by every caller). A rate-limit or server failure is retried
  after 1, 2 and 4 seconds, then reported (`rate-limited`, `unavailable`). A
  chosen source that fails never falls back to another.
- **A cache of answers, disposable.** Answers are kept in
  `$XDG_CACHE_HOME/crosstune/lastfm/` (default `~/.cache/crosstune/lastfm/`),
  in 64 shard files written by temporary file and rename, owner-only, so that
  looking up the same names again costs nothing. An answer is kept 30 days;
  "Last.fm does not know this" 7 days. It sits in the cache folder, not the
  config folder, because it can be fetched again: it is not in backups, and
  deleting it loses nothing. Turning Last.fm off, or `settings lastfm
  clear-cache`, removes it.

## Consequences

- The doctor has a Last.fm check (skipped when off or offline) that asks
  `user.getInfo` once.
- A new feature that wants Last.fm takes a minimal client interface
  (`LastfmSimilar`), as the other features do, and is handed one only when the
  settings turn it on.
- The key sits in `settings.json` in plain text, as the notification tokens
  do; the file is owner-only.
