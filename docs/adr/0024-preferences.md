# ADR-0024: Preferences

- Status: accepted
- Date: 2026-12-11

## Context

Many of crosstune's values were fixed in the code: the web UI's port (random
at every start, so the page could not be bookmarked), when scheduled things
run, how long snapshot versions and the run log are kept, how many reads run
at once, how far apart two lengths may be for the same song, the best quality
Upgrade looks for, and the sizes of several tools. A survey found about 60
fixed values; most protect the app (locks, timeouts, batch sizes, the services'
limits) and stay fixed. The user asked for the ones a person might reasonably
want to change to be settings, with today's behaviour as the default.

## Decision

- **Tool defaults stay in `defaults`; everything else is a new `preferences`
  section** of `settings.json`, in four groups: `ui`, `schedule`, `kept` and
  `advanced`. The forms already read `defaults`, so the new tool defaults
  (tracks per artist, Suggest songs, New releases, discovery jobs) arrive where
  the old ones do.
- **A pure model** (`src/settings/preferences.ts`) like the cache's: reading
  falls back to the default per field, so a bad value never breaks a run; a
  change is refused with a message naming the field; only what differs from the
  defaults is stored. Snapshot times must keep all <= daily <= weekly; a change
  that breaks it is refused rather than adjusted. Reset is per group or all.
- **A flag always wins** over a preference, for that run.
- **Shortening is confirmed by the server.** A change that shortens a snapshot
  or run-log time answers 409 with the counts that would go (`shortening`),
  unless the body carries `confirm: true`; the page shows the counts in its
  dialog and resends, and the command sends `confirm` only with `--yes`.
  "Shorter" is judged against the values in effect, defaults included. The data
  goes as each list's snapshots next change and as the log is next written, not
  at once.
- **Features stay pure.** Values are parameters with today's value as the
  default, passed by glue. The two that run deep in fan-out code, reads at once
  and the length tolerance, are process configuration (`readsAtOnce()`,
  `lengthSlack()`) that glue sets at start, on each scheduled tick and after a
  change.
- **The port** defaults to 4567 (1024-65535, never the sign-in port 53683, or 0
  for random). When the saved or default port is taken a random one is used and
  the start-up line says so; an explicit `--port` that is taken fails. `ui` now
  takes `--port` and `--no-open`.
- **Upgrade's ceiling** means songs at or above it are not checked; a song
  below it may still be upgraded to a copy above it.

## Consequences

- Behaviour is unchanged for anyone who touches nothing, except that the web UI
  now starts on 4567, which can differ from a bookmarked or scripted random
  port.
- A new fixed value becomes a setting by adding a field to the model with its
  rule and label, and threading it from glue; the page, the API and the
  command follow the model.
- Because features take values as parameters and the two process values are
  set by glue, a long-running `serve` picks up a change at its next tick, and a
  one-off command reads the saved values once.
- Shortening needs a count across every list's history, so the server reads
  that history to answer; the confirmation can be bypassed only on purpose.

## Alternatives considered

- **One flat section for everything.** The forms would read two places for
  what the user sees as defaults. Rejected.
- **A section per area.** More files and plumbing for the same effect.
  Rejected.
