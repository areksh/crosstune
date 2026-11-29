# Last.fm, a choice of where similar artists come from, and suggested songs for a playlist

Status: draft for review, 2026-11-29. Builds on the roadmap
(`2026-11-26-roadmap-design.md`), whose deferred "Listening history" item this
unblocks but does not include.

## Why

The user has had a Last.fm account all along, with years of listening behind
it, and wants crosstune to make use of it. Separately, some of their playlists
feel stale, and they want a way to add songs similar to what a playlist
already holds. They also want to choose where "similar artists" come from,
Last.fm included, wherever crosstune uses them.

Three pieces, in this order (the user agreed the order implicitly; the first
is what the other two need):

1. **Connect Last.fm** (read-only).
2. **Choose the source of similar artists**: the service itself, another
   connected service, or Last.fm.
3. **Suggest songs for a playlist** from Last.fm's similar songs, to review and
   add.

Listening history (play counts, `played-within` rules, most-played order,
"favourites never played", loved-track import) is the next design, not this
one. Nothing here should make it harder: the Last.fm client is where it will
read plays from.

## Goals

- A user with a Last.fm username and API key can turn Last.fm on in Settings,
  and see at once whether it works.
- Every place that walks similar artists (the Similar artists tool, the
  new-releases and discovery managed playlists) takes them from the chosen
  source.
- On a playlist's page, a **Suggest songs** tool lists songs similar to the
  playlist's own, ranked, each saying which of the playlist's songs led to it;
  the user ticks some and adds them. Undoable in History like every other add.
- The same from the CLI.

## Non-goals

- **No filtering of suggestions by listening history.** The user's decision:
  suggestions only offer songs to add. Nothing is left out for being played a
  lot, recently, or never. (A later "freshen up" may swap songs out; not here.)
- **Suggestions never remove or reorder** anything in the playlist.
- No scrobbling (crosstune plays nothing), no loving tracks, no writing to
  Last.fm at all: so no Last.fm sign-in and no session key.
- No similar-*artists* fallback for suggestions when Last.fm is off (approach C
  below, left for later). Without Last.fm the tool says how to turn it on.
- Suggestions on Favourites or "all playlists": a playlist only, for now.
- Scheduled suggestions (a weekly card on a managed playlist): later; the
  `Suggestion` machinery in `src/jobs/model.ts` is the obvious home.

## Anti-goals (a failure even if it works)

- Anything sent to Last.fm before the user has turned it on. (The roadmap's
  rule: no data to a third party without the user's say.)
- The API key reaching the page. It is shown masked, as notification channels
  are (`publicNotify`).
- A suggested song written to a playlist that is not the song Last.fm named:
  a guess must wait for the user, as transfers' *Likely* matches do.
- Suggesting a song the playlist already holds, or one on the never-list.

## Constraints from the code

- Zero runtime dependencies; `fetch` only. `NodeNext`, `.js` imports.
- Features are pure functions over a minimal client interface, split into
  resolve (plan, reviewable) and commit (write).
- The never-list applies to tools that choose music (ADR-0018); suggestions
  choose music, so it applies.
- Settings live in `settings.json` (the file is `src/cli/settings-store.ts`);
  `notify` is already a key of that file read outside the `Settings` model
  (`src/notify/`, `settings/model.ts`), with a masked public view
  (`publicNotify`). Last.fm follows the same pattern as `notify`.
- Similar artists today come from `MusicService.getSimilarArtists`; Spotify
  cannot give them, and `gap-filler.ts` takes them from Qobuz or TIDAL and finds
  each again by exact name (none when several share the name). Callers:
  `features/similar-artists.ts` (`walkSimilarArtists`), `jobs/recipes/common.ts`,
  `jobs/recipes/new-releases.ts`, and the router's similar-artists route
  (`src/server/router.ts`); `hub.ts` passes it through. `fillGaps` is applied
  in one place, the connector in `cli.ts` (~line 1069), which the CLI, the
  server and the scheduled pass all go through.
- "Suggestion" is already a name in the jobs layer (`Suggestion` in
  `src/jobs/model.ts`, `src/jobs/suggestions.ts`: a tidy-up's findings
  waiting for accept/ignore). The new tool is named **suggest songs**
  throughout (`suggest-songs.ts`, `SongSuggestion`, route `suggest-songs`, tool
  id `suggest-songs`) so the two never share a type or a route.
- Last.fm gives names (artist, title), sometimes a MusicBrainz id, never an
  ISRC. Every song it names is found on the service by search.
- Last.fm's terms ask for no more than about 5 requests a second averaged over
  five minutes, and an identifiable User-Agent (generic: `crosstune`, never the
  user's details).

## Approaches considered (for how suggestions are found)

- **A. Similar songs from Last.fm (chosen by the user).** `track.getSimilar` for
  each song of the playlist; candidates ranked by how many of the playlist's
  songs point to each and how strongly; found on the playlist's service by
  name. Follows the feel of the actual songs. Needs Last.fm.
- **B. Similar artists' top songs.** The playlist's artists, their similar
  artists from the chosen source, those artists' top tracks: close to the
  existing Similar artists tool. Works without Last.fm but is coarse: a quiet
  playlist by a loud band gets the band's loud hits. Rejected as the engine.
- **C. A with B as fallback.** Covers users without Last.fm; two paths to build
  and test. Deferred: worth adding if anyone without Last.fm wants it.

For the Last.fm connection: **read-only with username and API key** (chosen)
over a Last.fm web sign-in, which is only needed to write (love, scrobble).

## Design

### 1. The Last.fm connection

- **Not a `MusicService`.** Last.fm holds no library to edit; it is a source of
  facts about music. It lives in `src/lastfm/`: a client (`client.ts`) that
  builds `https://ws.audioscrobbler.com/2.0/?method=...&format=json` requests,
  and pure parsers of the replies (Last.fm's JSON has quirks worth isolating: a
  one-item list comes back as an object, not an array; numbers come as
  strings; errors are `{ error, message }` with a 200 or 4xx).
- **Methods now:** `similarArtists(name, limit)` (`artist.getSimilar`,
  `autocorrect=1`), `similarTracks(artist, title, limit)` (`track.getSimilar`,
  `autocorrect=1`), and `check()` (`user.getInfo` for the username: proves the
  key and the user in one call). Each similar item carries its `match` (0..1).
  Listening history adds its methods later.
- **Pacing:** one client-wide limiter, at most 4 requests a second, shared by
  every caller in the process. A 429 or Last.fm error 29 (rate limit) waits and
  retries a few times; error 10/26 (bad or suspended key) and 6 (not found)
  are not retried. Errors map to a `LastfmError` with a kind (`bad-key`,
  `no-user`, `not-found`, `rate-limited`, `unavailable`), which the router maps
  like `ServiceError` (4xx for the user's to fix, 502 for Last.fm's).
- **Cache** (the user's decision: answers are remembered). Similar songs and
  similar artists change slowly, so the client keeps each `track.getSimilar` and
  `artist.getSimilar` answer for **30 days**, and a "Last.fm does not know this"
  answer for 7 days. A cached answer is read before the limiter, so it costs no
  request and no wait. Keyed by method and the normalised request (artist and
  title lower-cased and trimmed; the request, not Last.fm's autocorrected
  answer). Where it lives (my call): `$XDG_CACHE_HOME/crosstune/lastfm/`
  (default `~/.cache/crosstune/lastfm/`), not the config folder: it is
  disposable and should not be in backups. Split into a fixed number of files
  by a hash of the key, so one write never rewrites everything; each file is
  written atomically (write then rename), expired entries are dropped when a
  file is written, and a file that cannot be read is treated as empty and
  replaced. The server and a scheduled pass may write at once: the worst case
  is a lost entry, never a broken file. The cache is pure data in a small
  store module with the file glue injected, so it is tested without a disk.
  **Clear Last.fm cache** in Settings and `settings lastfm --clear-cache`
  empty it; **Turn off** empties it too.
- **Settings:** a `lastfm` key in `settings.json`:
  `{ username: string, apiKey: string } | absent`. Absent means off, and
  nothing calls Last.fm. Its public view masks the key (last four characters).
  Settings page: a Last.fm section with the two fields, a link to Last.fm's
  page for creating an API account, a **Check** button (`check()`), and
  **Turn off** (removes the key). CLI: `settings lastfm --user U --key K`,
  `settings lastfm --off`.
- **`doctor`:** a Last.fm check when it is on (key and user good), using the
  injected-probe pattern of `doctor.ts`.
- **ADR-0021** records: Last.fm as a non-service source; read-only with an API
  key rather than a sign-in; what is sent (artist and song names, the
  username) and only when on; the pacing; the on-disk cache and why it is
  under the cache folder rather than the config folder.

### 2. Where similar artists come from

- **A saved default** `defaults.similarFrom`: `"service"` (the service the tool
  runs on, with today's gap-filling for Spotify), `"qobuz"`, `"tidal"` or
  `"lastfm"`. Default `"service"`, so nothing changes for anyone until they
  choose. Shown on the Settings page with the other defaults; a choice that is
  not available (Last.fm off, that service not connected) is shown but
  disabled, with why.
- **Per run:** the Similar artists tool's form gets a "Similar artists from"
  select, filled from the default; the CLI takes `--similar-from
  service|qobuz|tidal|lastfm`. Managed playlists use the saved default when
  their similar snapshot is next refreshed (a per-playlist choice is left for
  later; the snapshot already records what it found, so changing the default
  does not disturb a playlist until its refresh).
- **How** (my call on the plumbing): a wrapper in the same spirit as
  `gap-filler.ts`, applied *over* the gap-filled service, so `"service"` is
  literally today's object and `"qobuz"`/`"tidal"` on any service is
  gap-filling with that one donor forced (and allowed even where the service
  could answer itself). It is built at the connector in `cli.ts`, beside
  `fillGaps`, and reads `defaults.similarFrom` from the settings each time it is
  asked (so the scheduled pass and a long-running server see a change without a
  restart). A per-run choice (the tool's select, `--similar-from`, the router's
  similar-artists route taking a `similarFrom` field) is passed explicitly and
  overrides the saved default for that call. The wrapper: the service, with
  `getSimilarArtists` answered from the chosen source and each artist found
  back on the service by exact name, none when several share it (the rule
  gap-filler already follows, because managed playlists write without
  review). For `lastfm` the seed is looked up by the artist's name on the
  service. The features and jobs are not changed: they still call
  `getSimilarArtists`. `"service"` is today's behaviour exactly.
- If the chosen source fails (Last.fm down, bad key), the run says so; it does
  not quietly fall back to another source.
- **In a scheduled pass** (my call): a managed playlist whose similar snapshot
  is due but cannot be refreshed keeps its old snapshot, runs on it, and
  retries at the next pass; the failure becomes a notice through `noticesOf`
  (ADR-0019) with a stable key per source and kind, so a standing Last.fm
  problem is told once and then weekly, like any other standing problem. A
  playlist with no snapshot yet fails that pass as it would today when similar
  artists cannot be had.

### 3. Suggest songs for a playlist

**Resolve** (`src/features/suggest-songs.ts`), given the playlist's tracks, a
Last.fm client, the playlist's service (as a `MatchClient`-like search client),
the never-list and a count. The service is the playlist's own, taken from the
tag of its id (`serviceOf`), never from the page's `X-Music-Service` header:

1. **Seeds:** the playlist's songs, one per song signature (`trackSignature`),
   up to a cap **the user sets** (the user's decision): 50, 100, 250, 500 or
   **all songs**, default 100 (my call: about 25 seconds the first time at
   Last.fm's pace, near-instant once cached). Under a cap, a longer playlist
   gives that many spread evenly across it, so a suggestion reflects the whole
   playlist, not its first part. The form says roughly how long a first run
   takes for the choice made ("about 4 minutes the first time" for 1,000
   uncached songs), counting cached seeds as free.
2. **Ask:** `similarTracks(artist, title, 30)` per seed, through
   `mapWithConcurrency` (the limiter sets the real pace; the cache answers
   most of a repeat run). A seed Last.fm does not know is counted, not an
   error.
3. **Rank:** pool the candidates by a normalised artist + title key. A
   candidate's score is the sum of its `match` over the seeds that named it;
   ties go to the one more seeds named, then to the stronger single match.
   Each keeps the seeds that named it ("because of"), strongest first.
4. **Leave out:** a candidate whose key equals a seed's or any playlist song's;
   one the never-list's artist or title terms exclude (album terms cannot apply
   to a name). Nothing else (see Non-goals).
5. **Find on the service:** walk the ranking from the top until `count`
   suggestions are found (or the ranking runs out), searching the service by
   "artist title". Length is not used (Last.fm's is unreliable). The grade
   (my call; any studio version of the song is a fine suggestion, so a
   remaster against an original is not a reason to doubt):
   - **exact**: a result with the same base title (`baseTitle`, which drops
     "Remastered 2011" and the like) and the same artist (`sameArtist`). When
     several qualify, the service's highest-ranked one is taken and the others
     are its options; one whose title marks a different take (live, remix,
     acoustic, demo, karaoke, instrumental, edit -- the version words
     `song-text.ts` already knows, where it does) is passed over for one that
     does not, and is never exact when Last.fm's title lacks that word.
   - **likely**: only a different take matches, or the title matches and the
     artist only overlaps (featured artists, "&" versus "and"), or the title
     is near but not the same.
   - **missing**: nothing fits; not suggested, only counted.
   After finding, drop any whose found track is already in the playlist (by id
   or signature), since names can differ between Last.fm and the service, and
   apply the never-list again to the found `Track`, with album terms this
   time.
6. **Plan:** the suggestions in rank order, each with grade, the found track
   and its other options (as transfers offer), and "because of"; plus counts:
   seeds asked, seeds unknown to Last.fm, candidates, not found on the service.

Default count 25; 1 to 100.

**Commit:** the ticked suggestions appended to the playlist through the
existing feature function `addTracksToExistingPlaylist`
(`features/playlist-from-artists.ts`; it is not a `MusicService` method), and
journalled for History exactly as the other tools' adds are. An append needs
nothing new from ADR-0016/0017: undo goes through the same path as every other
add, which already copes with Spotify's positional entry ids.

**Web:** a playlist source tool `suggest-songs` ("Suggest songs") in `src/ui/tools.ts`,
offered for a playlist only, a view `views/suggest-songs.ts` with its
`<section id="view-suggest-songs">`. The list: cover, title, artist, a "because of"
line naming one to three of the playlist's songs, the grade (likely ones show
their options to pick from, as transfer's review does), and a tick. Exact
matches ticked by default; likely ones unticked. **Add ticked songs**. When
Last.fm is off, the view says so and links to Settings, and asks nothing.
The form has the count and the "use up to N of the playlist's songs" choice.

**Progress** (the user's decision: a progress bar). The router stays a pure
request -> response function, with no streaming and no work held on the
server between requests: the page drives the work in batches, as the Similar
artists view already does (`fetchTracksInBatches`, `src/web/views/similar.ts`),
and shows a `<progress>` bar with a line saying what it is on: "Asking Last.fm
about your songs: 140 / 500", then "Finding them on TIDAL: 12 / 25". Each
request is kept short (about 25 Last.fm requests, or about 10 searches), so a
batch never runs into a time-out and the bar moves steadily. A **Stop** button
ends the asking early and goes on to rank and find from what has come back
(my call: with no cap a run can be long, and a partial answer is still
useful). The batching protocol is the builder's (one way: a first request
returns the chosen seeds; "ask" requests warm the cache batch by batch; "find"
requests re-rank from the cache, which is then all hits, and find the next
few). The pure feature exposes the steps separately (choose seeds, ask, rank,
find) so both the page's batches and the CLI's single run compose them.

Routes under `/api/playlists/:id/suggest-songs/...` for those steps, and the
existing add route for the commit, or a `suggest-songs/apply` route if the add
needs the journal entry labelled differently (builder's call).

**CLI:** `suggest-songs <playlist> [--count N] [--from-songs N|all] [--apply]`:
progress on stderr as other commands log it ("Asking Last.fm 140/500"); prints
the ranked list with grades and "because of"; `--apply` adds the exact ones
(likely ones are listed and not written, as the CLI does elsewhere without
review).

### Tests

The Last.fm parsers against recorded-shape replies (one-item objects, string
numbers, error bodies); the client with a fake `fetch` (pacing, retries, error
kinds, the key never in a thrown message); the cache store (hits skip the
limiter, the 30- and 7-day expiries, a broken file read as empty, clearing);
the similar-source wrapper with
stubbed services and a stubbed Last.fm (exact-name rule, `"service"` being
today's behaviour, failures not falling back); `suggest-songs` with stubs
(seeding, spreading and the cap including all songs, a stopped ask ranked
from what came back, ranking and ties, leaving out playlist songs and the
never-list, grading, dropping post-find duplicates); settings reading and the
masked view; `args.ts` for the new flags; router validation. No live calls in
the suite; a live check with the `run-crosstune` skill against a scratch
playlist "... (delete me)".

## Left to the builder

- Whether the limiter lives in the client or a shared helper.
- The number of cache files and the hash; the batch sizes; the batching
  protocol between page and server (within the constraints above).
- The exact wording, layout and the commit route (see above).
- README and CHANGELOG entries; the CLAUDE.md architecture line for
  `src/lastfm/`.
