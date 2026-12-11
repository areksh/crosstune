# More settings -- design

Status: draft for the user's approval, 2026-12-11.

## Why

The user asked for more of crosstune's fixed values to be settable where a
user might want to change them. With nothing specific in mind, they accepted
the designer's proposal (groups 1-4, with group 5 under Advanced). A survey of
the code (2026-12-11) found about 60 fixed values; most protect the app
(locks, timeouts, batch sizes, service limits) and stay fixed.

## Goals

Each setting below gets a default equal to today's behaviour (except the
port, see 1), is shown and changed on the Settings page and with the
`settings` command, and can be reset.

1. **Web UI start**
   - `ui.port`: the port `ui`/`serve` listen on. Default **4567** (today:
     random each start, so the page cannot be bookmarked); when it is taken,
     a random port as today, said in the start-up line.
   - `ui.openBrowser`: whether `ui`/`serve` open the browser. Default on.
   - `--port` and `--no-open` still win for one run.
2. **Tool defaults** (saved; fill the forms and the CLI where no flag is given)
   - Songs per artist in playlists from artists: 10 (1-100).
   - Suggest songs: how many, 25 (1-100); songs it starts from, 100 (50, 100,
     250, 500, all).
   - New releases: how far back, 30 days (1-365); release types, albums and
     EPs/singles (any of album, ep-single, compilation, live as the tool
     offers them).
   - Discovery jobs: artists per rotation 50, songs per artist 10 (the tool's
     own ranges); used when a new job is made, never changing existing jobs.
3. **Schedules and notifications**
   - New jobs' time and weekday: 06:00, Monday (existing jobs keep theirs).
   - Weekly summary: Monday, 08:00.
   - A standing problem is repeated every 7 days (1-30).
   - Failed passes before a failure notice: 3 (1-10).
   - Sign-in expiry warned 14 days ahead (1-60); `doctor`'s "ends soon"
     follows the same value.
4. **What is kept**
   - Snapshot versions: every version for 7 days, one a day to 60 days, one a
     week to 365 days (each changeable; days, with all <= daily <= weekly).
   - Job run log: 90 days (7-365).
5. **Advanced** (collapsed on the page)
   - Upgrade stops at: 24-bit/192 kHz (choices 16/44.1, 24/48, 24/96,
     24/192).
   - Same recording if lengths differ by at most: 5 s (0-30).
   - Reads at once: 5 (1-10), for every tool's fan-out.

## Non-goals

- Locks, timeouts, retries, batch and upload sizes, the services' limits,
  the sign-in port 53683, the serve tick: not exposed.
- Per-job overrides beyond what jobs already have.
- Changing existing jobs when a default changes.

## Anti-goals

- **Losing history by surprise.** Shortening snapshot or run-log retention
  removes data at the next thinning: the page confirms with how many versions
  or days of log would go; the CLI needs `--yes` to shorten.
- A broken or out-of-range value breaking a run: read as the default, as the
  cache settings are; a write is refused with a message naming the field.
- A setting that silently disagrees with an explicit flag: a flag always wins.

## Approaches (the designer's call; the user handed over the how)

1. **Tool defaults in the existing `defaults` section; the rest in one new
   `preferences` section with a pure model like the cache's.** Chosen: the
   forms already read `defaults` (src/ui/defaults.ts), so the new tool
   defaults arrive where the old ones do.
2. One flat section for everything: forms would read two places. Rejected.
3. A section per area: more files and plumbing for the same effect. Rejected.

## Shape of the build

- `src/settings/model.ts` `Defaults` gains the tool defaults (checked like
  `fitMinutes`); `src/ui/defaults.ts` fills the forms; CLI parsers take the
  saved value when the flag is absent (flags still win).
- `src/settings/preferences.ts`: groups ui, schedule, kept, advanced; read
  (falling back per field), apply change (errors naming the field), stored
  as only what differs from defaults, defaults table and labels. Store in
  `src/cli/preferences-store.ts` with a throttled reader as the cache's.
- Each constant listed becomes a read of the preference where it is used,
  passed in by the caller (features stay pure: a parameter or option with
  today's value as its default), never read from disk inside a feature.
- Routes `GET/PUT /api/preferences`, `POST /api/preferences/reset`; the
  `settings` command gains `settings ui|schedule|kept|advanced ...` (shape
  left to the builder, following `settings cache`).
- Settings page: the tool defaults in the existing Defaults area; new areas
  "Web UI", "Schedules" (under Notifications), "What is kept" (under Your
  data), and "Advanced" (collapsed, last).
- Docs: README, CHANGELOG, CLAUDE.md; an ADR for the preferences section.

## Constraints

- Zero runtime dependencies; NodeNext `.js` imports; strict typing.
- Pure features take values as parameters; only glue reads settings.
- Tests with fakes; `npm test` and `npm run typecheck` before calling work
  done.

## Settled after the builder check (the designer's calls)

1. **"Upgrade stops at" means tracks at or above it are not checked**
   (today's `isBelowBestQuality`, now with the ceiling as a parameter whose
   default is `BEST_QUALITY`). A song below it may still be upgraded to a
   copy above it: someone content with 24/96 is spared the churn of
   re-checking those songs, not offered a worse copy.
2. **"Reads at once" covers the tools' fan-out against the music services**:
   the call sites that use `DEFAULT_CONCURRENCY` today, given the value by
   their callers. Paths paced for a source (Suggest's asks, Last.fm,
   ListenBrainz, MusicBrainz limiters) keep their own values. 1-10; Qobuz's
   existing 400-backoff covers a high value.
3. **Shortening retention is confirmed by the server.** `PUT
   /api/preferences` that shortens a snapshot or run-log time answers 409
   with what would go (`{ shortening: { versions, logDays } }`, counted
   across every list's history with `thin`'s own rules and against the run
   log), unless the body says `confirm: true`; the page shows that count in
   its dialog and resends; the CLI sends `confirm` only with `--yes`, and
   otherwise prints the count and stops. "Shorter" is judged against the
   values in effect, defaults included.
4. **Snapshot times must keep all <= daily <= weekly**; a change that breaks
   it is refused, naming the rule (no adjusting of other fields). Reset is
   per area on the page and per group in the CLI, or everything.
5. **`ui.port`**: 1024-65535, never 53683 (the sign-in listener), or 0 for
   "random each start". Only the saved or default port falls back to a
   random one when taken; an explicit `--port` that is taken fails as today.

## Left to the builder

- Exact key names, the CLI's sub-command shape, the page layout within the
  existing look, how each constant is threaded to its use.
