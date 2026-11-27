# Roadmap: eighteen additions in five phases, two more deferred

- Date: 2026-11-26
- Status: order and sketches agreed with the user 2026-11-26 (see Decisions);
  no builder check was run on this document
- Scope: an order of work and a design sketch per item. Each item gets its own
  design (short for S/M, full spec for L/XL) and plan when it is started; this
  document does not replace them.

## Why

crosstune's tools are complete for "do one thing to one playlist now". What is
thin is everything around that: being told when something needs attention,
knowing what changed when crosstune was not the one changing it, moving or
mirroring a whole library rather than one playlist, standing preferences, and
facts no streaming service gives (what was actually played, when a recording
first came out). The user asked for all of the ideas from the 2026-11-26
brainstorm to be planned.

## Goals, non-goals, anti-goals

- **Goals.** Every item below shipped as a resolve/commit feature with a CLI
  command and a web view, tested without live calls, in an order where each
  phase stands on what the one before it built.
- **Non-goals.** Playback, audio analysis (BPM, key: no service gives it to
  apps like this one), a hosted or multi-user version, a mobile app.
- **Anti-goals.** A runtime dependency (ADR needed; none of these items needs
  one). A token or third-party credential reaching the page. Anything that
  treats a stored Spotify entry id as identifying a copy (ADR-0016, ADR-0017).
  Data sent to a third party (MusicBrainz, Last.fm, setlist.fm, a notification
  service) without the user having turned that on.

## What the code says today (verified 2026-11-26, branch `open-items`)

Facts the sketches rest on. Line numbers are as of commit 32d41b5.

- **No preferences store.** There is no settings file and no settings route.
  The only stored preference, album covers, is browser `localStorage`
  (`src/web/artwork.ts`). `configDir()` holds sign-ins, accounts, jobs, links,
  matches and History only.
- **Exclusions are per call or per job.** `TrackFilterSpec`
  (`src/features/track-filter.ts:27`) comes from CLI flags, web form fields, or
  a job's own `exclude`. There is no standing list.
- **A job is always a playlist job.** `Job.kind` is only `"playlist"`
  (`src/jobs/model.ts:227`); `validateJob`, `refresh` and `jobServices` assume a
  target. Sources are a `switch` in `src/jobs/recipes/index.ts:23`, not a
  registry.
- **Nothing is notified.** `runDue` returns a `RunSummary`; link runs return a
  separate `LinksSummary`; sign-in flags are in `jobs-global.json`; "sign-in
  ends soon" is computed only for the web (`AccountView.endsSoon`). Nothing
  gathers these in one place. `runDue` + `runLinksNow` are paired in two places
  (`src/cli.ts:1117`, `:1323`). The phase-2 design exists (jobs spec of
  2026-11-02, sections 7 and 8F) but none of it is built, and its `backup` job
  kind predates the v2 model.
- **History holds deltas of crosstune's own writes** (200 entries, 90 days).
  Nothing records a playlist crosstune did not change.
- **Transfer takes a flat list of tracks.** `resolveTransfer(client, tracks,
  matches)` (`src/features/transfer.ts:18`); the route caps it at 5,000 songs.
  Albums and artists are matched across services only inside
  `src/services/gap-filler.ts` (barcode, else exact title and artist; artist by
  exact normalised name), with no memory. `MatchMemory` remembers tracks only.
  Qobuz albums carry no `upc` in the model today.
- **All three adapters read, add and remove favourite tracks, albums and
  artists.**
- **Links are playlists.** `LinkCopies = Partial<Record<ServiceName,
  PlaylistId>>` (`src/sync/model.ts:99`). The merge's ordering and entry-id
  logic (`align`, `mergeOrder`, the `reordered` conflict, the positional
  questions) is what a set of favourites would not need; gaps, the
  `many-removed` guard and pending/crash safety it would.
- **Orderings**: `PlaylistOrder` by-artist | take-turns | shuffle;
  `CombineOrder` sequential | interleave | shuffle; smart adds newest-favourited
  and newest-release; the editor's shuffle is `shuffleIds`
  (`src/features/playlist-draft.ts:353`). None keeps an artist apart.
- **Smart rules** are six leaf types, all of which must hold
  (`src/jobs/model.ts:110`). Genre is filled by Qobuz only, so a genre rule
  never matches a TIDAL or Spotify track. `Track.releaseDate` is whatever the
  service reports; there is no original-year field, and no label or explicit
  flag in the model.
- **Sign-in is OAuth-shaped.** `Connector` (`src/accounts/accounts.ts:34`) is
  `startUrl` / `finish({code, verifier})`; there is nowhere to keep a base URL
  or a password. Adding a service name is otherwise cheap: almost everything
  derives from `SERVICES`.
- **The server binds 127.0.0.1** and `authorise` allows only `localhost` and
  `127.0.0.1` as Host (`src/server/security.ts`). `schedule print` already
  prints cron, systemd, launchd and Windows snippets. The package is version
  0.0.0 and has not been released.
- **No adapter reads listening history**, and Spotify's sign-in does not ask
  for the scopes.

## Approaches to the order

1. **By value** (notifications, snapshots, migration first). Rejected: the
   never-list, notifications, backup, MusicBrainz, Last.fm and setlist.fm each
   need somewhere to keep settings, so the first of them would invent a store
   the rest then have to move to.
2. **One feature at a time, each fully finished, in the order of the
   brainstorm.** Rejected for the same reason, and because it puts the smallest
   wins behind the largest items.
3. **Shared pieces first, then by dependency, quick wins alongside**
   (chosen). Three small foundations are built once; phases A and B have no
   dependency on each other and can run in parallel worktrees; later phases use
   what they built.

## Foundations

**F1. Preferences** -- `settings.json` in the config dir (0600, written under
the file lock). A pure model and validator in `src/settings/`, the store in
`src/cli/settings-store.ts`, `GET`/`PUT /api/settings`, and `crosstune settings
[show|set|unset]`. It holds the never-list, defaults, notification channels,
upkeep schedules and keys for outside sources. A credential kept here (an ntfy
token, a webhook address, an API key) is never returned to the page: reads say
only that one is set. Album covers stay a browser preference (ADR-0004); not
moved.

**F2. Attention** -- one pure function, `src/jobs/attention.ts`, that turns a
`RunSummary`, a `LinksSummary`, the global flags, each account's `endsSoon`,
waiting suggestions and (later) snapshot drift into a list of `Notice`s, each
with a stable key. The two `runDue` + `runLinksNow` pairs in `cli.ts` become one
`runPass` that returns both summaries. Notifications, the digest, `doctor` and
the web's notices all read this list; `web/notices.ts` moves onto it.

**F3. Outside sources** -- a place for HTTP clients that are not music services
(`src/outside/`: MusicBrainz and setlist.fm; a listening-history client later), each off
until turned on in Settings, each tested with a fake `fetch`, sharing a polite
rate limiter and an on-disk cache. Needs an ADR: what is sent to whom, where the
cache lives, what `forget` removes.

**F4. Upkeep** -- scheduled work that is not a playlist (backup, snapshots,
enrichment, the weekly digest). *My call:* not new job kinds. They are
singletons, so each is a setting with a schedule in `settings.json`, run by a
new upkeep step in `runPass` with its state in `upkeep-state.json`. This leaves
`Job` a playlist job, which everything in `src/jobs` assumes. The 2026-11-02
spec's `backup` job kind is superseded by this.

## Phase A -- more from the tools that exist

No new architecture; each is independent.

**A1. Artist-spread shuffle (S).** A pure `spreadShuffle(tracks, keyOf,
random)` in `playlist-shape.ts`: shuffled, with each artist's songs spaced as
evenly as their number allows. Offered as `spread` in `PlaylistOrder`,
`CombineOrder`, `SMART_ORDERS` (seeded by job id, like the existing stable
shuffle) and the editor's shuffle menu. Tested by property: the smallest gap
between two songs of one artist is never below what an optimal spacing gives,
minus one.

**A2. Split a playlist (S-M).** `src/features/split.ts`. Resolve groups a
playlist or the favourites by decade, genre, artist (the top N, then "the
rest"), added year, quality, or into parts of at most N minutes or N songs, and
returns a plan of new playlists named from a template (`{name} · 1990s`).
Commit creates them as one History entry. The original is left as it is. A plan
of more than 20 playlists asks first. Reuses stats' buckets and `fitToLength`.

**A3. Library health (M).** `src/features/health.ts`, pure over one read of
favourites (tracks, albums, artists) and every playlist. Findings: favourite
tracks in no playlist; albums with several favourited tracks that are not
favourite albums, and how complete each is (album reads only for albums with
three or more saved tracks); favourite artists with no saved track; artists
with many saved tracks who are not favourites; one album favourited in two
editions (`normalise` from `deduplicate.ts` on title and artist); playlists that
are empty, identical or over 90% the same. Each finding hands over to an
existing tool (make a playlist of them, favourite the album, open Combine).
`crosstune health`, and a view reached from the library.

**A4. Richer smart rules (M).** `SmartRule` gains two group types, `any` (one
of these) and `not`, nestable, and leaf rules `released-within` (days),
`added-within`, `in` / `not-in` (playlists or favourites) and `title` / `album`
terms (the `track-filter` term syntax). Flat rules keep their CLI flags; nested
ones are given as `--rules <file.json>`; the web form gets "any of" and "none
of" groups. An `explicit` rule is included (the user asked for it): `Track` gains an
`explicit` flag, read by each of the three adapters and their fakes, and the
rule takes `only` or `none`; a track whose service does not say is neither.
D1 later adds `original-decade`; a `plays` rule waits for listening history
(deferred).

**A5. More import formats (S each).** Parsers in `import-export.ts`, each
recognised from its content like Exportify's: Apple Music / iTunes library XML
(a small plist reader, no dependency) and Apple's exported playlist text
(UTF-16, tab-separated), Shazam's CSV, TuneMyMusic and Soundiiz CSVs. The web's
format list is built from `IMPORT_FORMATS` rather than written into
`index.html`.

## Phase B -- preferences, and being told

**B1. The never-list and defaults (M; needs F1).** `settings.never` is a
`TrackFilterSpec`. One pure `withStanding(spec, settings)` merges it into the
filter of every tool that *chooses* music: playlist from artists and albums,
similar artists, new releases and word play. **Managed playlists are opt-in**
(the user's request): a setting, off by default, says whether the new-releases,
smart and discovery sources follow the list, and each managed playlist can say
apply or ignore for itself. A pass has no preview, so without this a term added
to the list would take a job's own copies out of managed playlists unseen.
*My calls:* it does not apply to faithful copies (transfer, linked playlists,
import, follow, combine of your own playlists); it never removes what is
already in a playlist; what it leaves out is shown in the preview with the
reason "on your never-list"; each run can ignore it (`--no-never-list`, a
tick-box). "Never add this artist" on a song's menu adds to it, and offers to
open Remove artists across every playlist.

*Asked for by the user:* **Remove artists offers the never-list.** After
removing artists from one playlist or several, the web UI asks whether to add
those artists to the never-list as well (Add / Not now), naming them. The
question has a "Don't ask again" tick-box, and Settings has the same switch
("After removing artists, offer to add them to my never-list"), so it can be
turned back on. *My reading, to confirm in B1's design:* "don't ask again"
means the offer stops and nothing is added; the artists can still be added by
hand in Settings. The setting is `settings.offerNeverAfterRemove` (on by
default), kept on the server, not in the browser, so it holds on every device.
An artist already on the list is not asked about. The CLI does not ask:
`remove-artists --never` adds them, and without it the report ends with one
line saying how.

Defaults: the duplicate to keep,
whether new playlists are public, the service new playlists go to, the length
to fit; flags and form fields override them.

**B2. Notifications (M; needs F1, F2).** The 2026-11-02 design, section 7, with
three changes: the configuration lives in `settings.json`; messages are built
from F2's notices, which adds sync conflicts, a sign-in ending within 14 days
and new suggestions to the designed events (changes, a third failure in a row
and the recovery, sign-in needed, the Qobuz bundle broken, a playlist deleted);
and a `notify-state.json` remembers which notice keys were sent, so a conflict
is announced once and then weekly, not every 15 minutes. `src/notify/` holds
the pure payload builders (ntfy, Gotify, Discord, a plain webhook, desktop);
`src/cli/notify-send.ts` is the glue (`fetch` with a 10 s limit; `notify-send`,
`osascript` or PowerShell for desktop). One batched message per pass, none when
there is nothing to say. `crosstune notify test`, `POST /api/notify/test`, a
Settings section.

**B3. Scheduled backup (S; needs F1, F4).** An upkeep item: a directory, how
many to keep (14) and a schedule. One file per service,
`crosstune-<service>-YYYY-MM-DD.json`, from `buildBackup`; a pass whose content
hash (without `exportedAt`) matches the newest file writes nothing. `buildBackup`
also starts filling the description and visibility `ExportPlaylist` already
allows. A failure is a notice.

**B4. Run digest (S; needs B2).** A pure `src/jobs/digest.ts` over
`jobs-runs.jsonl` for a period: per managed and linked playlist, passes, songs
added, removed and replaced, failures, suggestions waiting; then F2's open
notices. Shown as "This week" on the Jobs page, printed by `jobs digest
[--days N]`, and sent weekly when its notification event is on.

**B5. `doctor` (S-M; needs F2).** Checks with injected probes, pure and tested,
in `src/cli/doctor.ts`: Node's version; the config dir's permissions; the Qobuz
bundle scrape and the cache's age; each service connected, its token
refreshable, when its sign-in ends; `jobs.json`, `links.json` and each state
file readable; a stale lock; when a pass last ran (`runPass` records a
heartbeat, since a pass with nothing due writes no run record); port 53683
free; the built web files present. One line each, `--json`, exit 1 when any
fails. `check` stays the quick sign-in test. Settings gets "Check everything".

## Phase C -- the library over time and across services

**C1. Snapshots and drift (L; needs F4; ADR).** `src/snapshots/`. An upkeep pass
(daily by default) reads every playlist and the favourites of each connected
service and keeps, per playlist, a new version only when its name or its list
of track ids changed: the ordered ids, plus what is needed to name a track that
later vanishes (title, artist, album, ISRC). Versions thin out with age (all
for a week, then one a day, then one a week; a year at most). A pure
`diffSnapshots` says what was added, removed, moved and renamed, which songs
stopped being playable, and which were swapped by the service for another id
with the same ISRC. Changes with no History entry between the two versions are
"made outside crosstune", and become a notice. **Restore** is a resolve/commit
tool: the plan of adds, removes and moves that returns a playlist to a version
(or recreates a deleted one), reviewed, written through the journal, undoable.
It works from song lists, never stored entry ids, so Spotify is safe. A
playlist's page gets "Versions"; Home lists what changed elsewhere;
`crosstune snapshots [list|diff|restore]`.
To settle by live probe before the design is final: whether each service gives
a cheap, trustworthy "unchanged since" (Spotify's `snapshot_id` on a playlist
read is known to be stale; the one in the playlist list is untested); without
one, every pass reads everything.

**C2. Move a whole library, and the coverage report (L).**
`src/features/migrate.ts`. Resolve takes a selection on one service (favourite
tracks, albums, artists; all or some playlists) and a destination. Every
distinct track is matched once through `matchTracks`, however many playlists
hold it. Album and artist matching moves out of `gap-filler.ts` into a matcher
of its own, with choices remembered (`matches.json` gains album and artist
sections; Qobuz albums start carrying their barcode). The plan gives, per
collection, how much was found exactly, likely or not at all, and what would
change in quality (hi-res to CD, lossless to lossy). **The report is this plan,
unwritten**, saved as CSV or JSON: "what would I lose by moving". Commit writes
one collection at a time, one History entry each, favourites oldest first so
their order survives, and keeps a progress file so a run stopped by a rate
limit continues where it was instead of making second copies. A destination
playlist of the same name is skipped and reported unless told to merge. Web: a
"Move library" flow under Settings; CLI: `copy --everything --from --to`.

**C3. Linked favourites (M-L; needs C2's matchers; ADR extending 0013).** A
link gains a kind: playlist or favourite tracks. For favourites the merge is a
three-way merge of sets over the same `SyncSong` base: no order, no entry ids,
so none of the positional questions. It keeps gaps (a song the other service
does not have), the `many-removed` guard (a service answering with an empty
list must never empty the other) and the first-link rule (the first run only
adds: the union). Favourite albums and artists follow once tracks have run
live for a while.

## Phase D -- facts from outside (needs F1, F3)

**D1. MusicBrainz: original year and genre (M).** Off by default; turning it on
says that ISRCs are sent to musicbrainz.org. By ISRC it reads a recording's
first release date and genres, at MusicBrainz's limit of one request a second,
into a cache keyed by ISRC. A library of 5,000 songs takes about an hour and a
half, so enrichment is an upkeep item that does a slice each pass, plus
`crosstune enrich` with a progress line. The cache is applied where it is used,
not in the adapters: stats' decades, smart rules (`original-decade`, and genre
for TIDAL and Spotify tracks), split, health. Where nothing is cached the
service's own data is used, as now.

**D2. Setlist to playlist (M).** A setlist.fm link is a new `MusicLink` kind;
the ask box offers "Make a playlist of this concert". With the user's own free
API key (kept in settings), resolve reads the setlist, finds each song by the
performing artist, falls back to the original for a cover, reports what it
could not find, and proposes a playlist named for the artist, venue and date.
An option prefers live recordings. A second mode builds "what they are playing
on this tour" from an artist's last N setlists. Without a key, pasted
"Artist - Title" lines already work through import.

## Phase E -- reach

**E1. Releasing (S).** A first numbered version with the changelog cut, the
package published to npm as `crosstune` so `npx crosstune ui` works, and the
README's quick start rewritten around it. The repository is public. First
step: check the name is free on npm (not checked yet); if it is taken, the
choice of another name goes back to the user.

**E2. Shell completions (M).** `crosstune completions bash|zsh|fish`. This
needs one table of commands and flags, which `args.ts` does not have (each
command parses its own); the table then also prints the usage text.

**E3. Reaching it from another device (L; ADR).** `serve --listen <address>`,
refused without a password (set once, kept as an scrypt hash). A sign-in page
gives a session cookie (HttpOnly, SameSite=Strict); the nonce is issued after
it; sign-in attempts are slowed. `--allowed-host` names the addresses the Host
check accepts. TLS is left to what the user already has (Tailscale, a reverse
proxy) and the README says so plainly; crosstune serves no certificates (agreed
with the user). Service sign-in from the other device uses the paste flow
that exists. Followed by a narrow-screen layout (M) and a Docker image (S),
which cannot work before this: a container's published port cannot reach a
server bound to its own loopback.

## Order and dependencies

| Phase | Items | Stands on |
| ----- | ----- | --------- |
| A | A1 shuffle, A2 split, A3 health, A4 smart rules, A5 imports | nothing |
| B | F1, F2, F4, then B1 never-list, B2 notifications, B3 backup, B4 digest, B5 doctor | nothing |
| C | C1 snapshots, C2 move library, C3 linked favourites | F1, F4, B2; C3 on C2 |
| D | F3, then D1 MusicBrainz, D2 setlists | F1, F4; rules on A4 |
| E | E1 release, E2 completions, E3 remote access (then layout, Docker) | nothing |

A and B can be built at the same time in separate worktrees. Within B, F1 comes
first. `open-items` (17 commits ahead of `main`, waiting on the manual Qobuz
sign-in test) should be merged before either starts, or both branch from it.

New ADRs: preferences and the never-list (F1, B1); notifications and upkeep
(F2, F4, B2, superseding the job-kind part of the 2026-11-02 spec); snapshots
(C1); linked favourites (C3); outside sources (F3); remote access (E3).

## Deferred

The user has neither a Last.fm or ListenBrainz account nor a Subsonic server,
so these two wait until there is something to try them against. Nothing above
depends on them.

**Listening history (L; needs F1, F3).** A `ListeningHistory` interface with
one client first (Last.fm or ListenBrainz, whichever the user takes up). Plays
are fetched incrementally into a local store and counted per song signature
(`trackSignature`; these sources give no ISRC). Uses: smart rules
`played-within`, `not-played-within` and `plays` at least / at most; a
`most-played` order; stats and health gain "most played" and "favourites never
played"; a source of songs played often and not saved, matched to a service by
name; importing loved tracks. Spotify's own recently-played is not used: it
reaches back only 50 plays.

**A Subsonic server as a fourth service (XL; ADR).**
Navidrome and others. Three parts. (1) A second kind of connector: fields
(address, user, password or API key) instead of a redirect, an Accounts form,
and storing the salted token rather than the password. (2) The adapter: starred
items are favourites, with dates; playlists are edited by position, so
`entryIds` is `"positional"` and ADR-0016/0017's rules apply as for Spotify;
reordering rewrites the playlist; there is no search by ISRC, so `findByIsrc`
answers from an index built by reading the library. (3) The contract tests over
a fake, then a live probe against a real server. What it gives: which
streaming favourites are already owned and the reverse, and copying or linking
playlists with the server.

It gains from C2 and C3 (the album and artist matchers, linked favourites).

## Decisions (the user's, 2026-11-26)

1. Listening history and Subsonic wait (see Deferred).
2. Remote access: a password, with TLS left to Tailscale or a reverse proxy.
3. The never-list applies only to tools that choose music, never to copies,
   and never removes anything from a playlist the user made. Managed playlists
   follow it only when a setting (off by default) or the playlist itself says
   so; then a copy crosstune added goes at the next pass and the user's stay.
   Remove artists offers to add the artists it removed, with "Don't ask again"
   and the same switch in Settings.
4. Publish to npm as `crosstune`; the repository is public.
5. Smart rules include `explicit`.

## Progress

| Item | State |
| ---- | ----- |
| F1 preferences (`settings.json`) | built on branch `never-list` (2026-11-26); ADR-0018 |
| B1 never-list, with the Remove-artists offer | built on branch `never-list`; plan `docs/superpowers/plans/2026-11-26-never-list.md` |
| B1 saved defaults | built on branch `saved-defaults`; plan `docs/superpowers/plans/2026-11-27-saved-defaults.md` |
| A1 artist-spread shuffle | built on branch `spread-shuffle`; plan `docs/superpowers/plans/2026-11-27-artists-apart-order.md` |
| A2 split a playlist | built on branch `split-playlist`; plan `docs/superpowers/plans/2026-11-27-split-playlist.md` |
| F2 attention | the notices are built as `noticesOf` in `src/notify/` (branch `notifications`); the page's own notices are not yet moved onto it |
| B2 notifications | built on branch `notifications`; plan `docs/superpowers/plans/2026-11-27-notifications.md`; ADR-0019 |
| F4 upkeep | built on branch `scheduled-backup` (`runUpkeep`, `upkeep-state.json`); ADR-0020 |
| B3 scheduled backup | built on branch `scheduled-backup`; ADR-0020 |
| A3 library health | built on branch `library-health`; plan `docs/superpowers/plans/2026-11-27-library-health.md` |
| A4 richer smart rules | built on branch `smart-rules`; plan `docs/superpowers/plans/2026-11-27-smart-rules.md` |
| B4 run digest | built on branch `run-digest`; plan `docs/superpowers/plans/2026-11-27-run-digest.md` |
| B5 doctor | built on branch `doctor`; plan `docs/superpowers/plans/2026-11-27-doctor.md` |
| A5 more import formats | built on branch `import-formats`; plan `docs/superpowers/plans/2026-11-27-import-formats.md` |
| everything else | not started |

A guard that holds back a managed-playlist pass which would remove a large share of a playlist (as linked playlists have for many removals) is a follow-up.

A1 reuses the editor's "no artist twice in a row" arrangement after a shuffle
rather than an even spacing. In a managed playlist where one artist has much of
the playlist, its order can move a good deal when a track comes or goes; an
order that is stable by construction is a possible follow-up.

What building the never-list settled beyond this document (ADR-0018 has the
reasons): a `/pattern/` typed into Remove artists goes onto the list as that
pattern; saving the Settings page merges its edits into the file rather than
replacing the lists; an unreadable `settings.json` stops only what would have
used it (a managed playlist that may follow the list fails that pass, the
others run); every write is held to the limits (2000 terms of a kind, 200
characters a term).

## Left to each item's own design

Route and flag names, file formats and their versions, the wording of every
message and notice, the web layout of each new view (mockups where the look is
the user's to decide: Versions, Move library, Library health), retention
numbers, and the live probes each item names.
