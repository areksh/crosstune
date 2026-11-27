# ADR-0019: Notifications are one batched message per scheduled pass, sent from this computer

- Status: accepted
- Date: 2026-11-27

## Context

Managed playlists (ADR-0007) and linked playlists (ADR-0013) run with nobody
watching, under `run-due` or `serve`. What they did, and above all what went
wrong (a job failing every pass, a sign-in that ended, a linked playlist in
conflict, Qobuz changing its web player), was visible only in the run log and
on the Jobs page, so a problem could stand for days before anyone looked. The
page already works out some notices for itself, but only while it is open.

## Decision

- **One message per scheduled pass, built from notices with stable keys.**
  `noticesOf` (`src/notify/notices.ts`) turns what a pass did and what stands
  into notices, each with a key (`failing:<id>`, `paused:<id>`,
  `suggestions:<id>`, `sign-in:<service>`, `ends-soon:<service>`,
  `conflict:<id>`, `changes:<id>:<time>`) and an event group: changes,
  failures, sign-in, conflicts. `messageOf` batches the ones to send into one
  message (a title, then at most 30 lines and "and k more"), so a pass that
  touches ten playlists is one ping, not ten. A job or link counts as failing
  after 3 failures in a row, not after the first, since a refresh that fails
  once usually works at the next pass.
- **A standing problem is told once, then every 7 days while it lasts.** A
  notice for something that stays true (failing, a playlist paused because it
  was deleted, suggestions waiting, a sign-in needed, a conflict, Qobuz's web
  player, a sign-in about to end) is marked standing. What was
  announced, and when, is kept in `notify-state.json` (owner-only, written
  atomically), so the same problem is not repeated at each pass, which under
  `serve` is every minute. A notice that stops being current is forgotten; a
  job or link that was reported failing and then runs `ok` or `partial` is
  told as "working again". Only those two results count: a pass that did not
  run it, or failed it again, says nothing, so a failing playlist is not
  announced as fixed because it was not due. A failing job that was deleted
  is dropped from the state quietly, except in a pass that could not read
  every job (an unreadable or invalid `jobs.json`), which keeps what it was
  told of those it cannot see. A time in the state that cannot be read, or
  lies in the future, counts as due.
- **What lasts is read from what is kept, not from what the pass touched.**
  Whether a sign-in ends soon is read from the saved sign-in of every
  service (`Accounts.signInEnds`, no network call), not from the services
  this pass happened to connect: under `run-due` a service is connected only
  when something due needs it, and a notice missing from one pass is
  forgotten, so it was announced again at each connection. A sign-in that has
  ended is told as such, urgently, under the same key. In the same way,
  suggestions are told from the job's state (how many wait), as their own
  standing notice, not from what a run found: every suggestion still waiting
  is found again at each run of the tidy-up, so as a "changes" line it was
  news at every pass. A "changes" line no longer mentions suggestions.
- **A playlist that was deleted is told.** A managed playlist whose playlist
  was deleted or cannot be read is paused, and its failures start again at
  zero, so it would never count as failing; it is told as paused (an urgent,
  standing notice of the failures group) unless the job asked for nothing.
- **A message never quotes an error.** A failing playlist is told as "has
  failed n times in a row; see crosstune for why." An error's text can hold a
  user id, an API address with ids and a query string, or the path of a file
  under the home directory, and the message goes to another company's server
  (ntfy.sh, Discord); the reason is on the Jobs page and in the run log.
- **A blocked link is told for what blocked it.** A link that could not run
  because Qobuz changed its web player is told as that (`bundle:qobuz`, once
  with the global flag), and only one blocked for a sign-in as needing one.
- **Channels are kept in `settings.json`, under a key the settings routes
  never return.** The section `notify` holds the channels and the four event
  switches (all on by default) beside the never-list (ADR-0018), with the same
  rules: owner-only, written under the lock, a file that cannot be read never
  overwritten, bad entries dropped when read and reported without their
  values. `GET /api/settings` leaves the section out. Everything that shows a
  channel (the page, `notify`, `--json`, logs) shows its type, its id (8 hex
  characters) and the host name of its address, from the one function that
  masks them (`publicNotify`).
- **A channel is added or removed, never edited.** Its address is not shown
  again, so there would be nothing to edit; to change it, remove and add.
  At most 10 channels, and one desktop channel.
- **An address is a secret, like a token.** An ntfy topic or a webhook address
  is a capability: anyone holding it can post to that channel. So the whole
  address of every channel, every token and every webhook header value is kept
  out of every response, log line, `--json` output, error message, History entry and run-log entry. A
  failure is sorted into a few fixed phrases ("HTTP 404", "timed out", "could
  not be reached"); the error's own text, which Node may fill with the URL, is
  never copied. For the same reason an address may not contain a user name or
  password (`https://user:password@host/`): such a credential is part of the
  address, and an error from the runtime would print it. Use a token or a
  header.
- **Sending cannot fail a pass or hold one up.** Each channel has 10 seconds
  and all are tried in parallel; a failure is logged as a warning naming the
  channel as above. `notifyAfterPass` never throws, and a pass's own result
  and exit code are not changed by it. `settings.json` is read at each pass to
  find the channels; the facts for a message (job states, links, accounts)
  are gathered only when a channel exists, inside the part that cannot fail a
  pass, so with no channel nothing else is read, nothing is written and a
  pass's output is exactly what it was. An unreadable `settings.json` skips
  notifying with a warning, given once a process (the `serve` ticker would
  otherwise repeat it every minute).
- **If every channel fails, what lasts is tried again in an hour.** The
  standing notices of a message no channel took are kept as due again one
  hour later (`RETRY_MS`, fixed, not doubling), and a "working again" that was
  not told keeps its job's failing entry, so it is told at its next good run.
  Retrying at every pass instead meant, under `serve`, a warning a minute,
  each tick held up to 10 seconds by a channel that hangs, and, with a server
  that delivers but answers an error, the same message every minute.
- **Only scheduled passes notify.** `run-due` and the `serve` ticker do; `jobs
  run`, `sync`, previews, dry runs and anything else the user ran by hand do
  not, since the person is looking at the result already. Nor does a pass
  that found the jobs lock held by another process: that process tells.
- **Five kinds of channel.** ntfy, Gotify, a Discord webhook, a generic JSON
  webhook, and the desktop. The first four are one HTTP POST and need nothing
  installed; ntfy and Gotify reach a phone, Discord a chat, and the generic
  webhook anything else (Home Assistant, a script). ntfy is published as JSON
  to the server's root with the topic in the body, not as a request to the
  topic's address with the title in a header: a header cannot safely carry the
  non-ASCII names that playlists and artists often have. The desktop channel
  runs `notify-send` on Linux and `osascript` on macOS, with no shell and a
  10-second limit. Two decisions follow from the text coming from music
  services: on Linux `--` goes before the title and body, so a name that
  starts with a dash is not read as an option; on macOS line breaks are
  replaced before the text is quoted into the script, which cannot hold them.
  Windows has no command, so there the desktop channel is skipped.
- **A channel that cannot deliver is left out, and does not count.** A
  desktop channel on Windows is left out of a pass before anything is
  gathered, so a desktop channel alone there is the same as no channel:
  nothing is read or saved. `notify test` and the page's Test still report it
  as skipped. A skipped result never counts as having taken a message, so a
  problem is not marked as told that nobody was told of.
- **A managed playlist can ask for less.** `notify` on a job is `failures`
  (its failures, not its changes) or `off` (neither); absent means everything,
  and `jobs create --notify changes` is the same as leaving it out. Linked
  playlists have no such setting: a conflict or a failing link is always the
  user's business. `jobs.json` still reads as before and its version is
  unchanged.

## Consequences

- If every channel fails, that pass's "changes" lines are lost: they are not
  queued. Standing notices are tried again an hour later, so while a channel
  is down and a problem stands, the log has a warning an hour, not a minute.
  Remove or fix a channel that stays down.
- A message says that a playlist is failing, not why; the user opens
  crosstune to see the error.
- Desktop notifications need the user's session bus. A command run from cron,
  or a systemd user unit that lingers with nobody logged in, may not have one,
  and `notify-send` then fails; the channel reports it as a failure and the
  other channels are unaffected. On Windows the desktop channel is skipped.
- The page's own notices (the Jobs page and the library) are still computed
  in the page. They share their idea with `noticesOf` but not the code;
  moving them onto it is left for later, so a wording change has to be made in
  two places until then.
- `notify add ... --token <t>` puts the token in the shell's history and the
  process list. The page does not: its token field is a password input and the
  value goes straight to the server. Prefer the page for a token, or clear the
  history line.
- A message that ends up on someone else's server (ntfy.sh, Discord) names the
  user's playlists. That is the point of the feature, and why nothing is sent
  until a channel is added and the page says so where it is added.
- A job turned to `off` after it was reported failing still gets "working
  again" the next time it runs `ok`; the memory is what is told, not the
  switch.
