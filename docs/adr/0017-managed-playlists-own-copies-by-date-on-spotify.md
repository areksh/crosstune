# ADR-0017: Managed playlists know their copies on Spotify by song and added date

- Status: accepted
- Date: 2026-11-25

## Context

A managed playlist owns the copies it put in, and in *respect* mode takes out
only those (ADR-0007, ADR-0008). It kept them as entry ids across passes. On
Spotify an entry id is positional, `<track>#<n>` counted afresh at each read
(ADR-0010, ADR-0016), so a kept id can name another copy by the next pass. A
reviewer's probe showed the harm: the job owns `t#1`; the user adds a copy of
`t` and removes the job's; theirs now reads `t#1`, and when `t` leaves the
recipe the job removes the user's song. ADR-0016 left this open.

A count per track (the job owns one copy of `t`) cannot see it: after those two
edits the playlist holds one copy of `t`, as before. Nothing in its contents
tells the two cases apart, except when each copy was added.

## Decision

- **Where a playlist's service declares `entryIds: "positional"`, the job knows
  a copy by its song and its added date** (`src/jobs/ownership.ts`). Spotify
  dates every item; a move keeps the date, and a copy the user adds has its
  own. Each pass finds the kept dates in its read and names those copies as the
  read does, so the reconciler itself is unchanged; a date not found is a copy
  taken out, dismissed as on any service.
- **A date is the job's only while every copy holding it is.** Spotify adds the
  copies that stay of a song again, under one new date, when one copy is taken
  out (ADR-0016). After its own writes the job reads the playlist again and
  keeps such copies only if all of them were its own; otherwise it gives them
  up, without dismissing them. So fewer copies of a date than the job owned
  means the user took out some of the job's, and the job owns what is left; it
  never has to guess between its copy and the user's. Where a date still has
  more copies than the job owns, it takes the last ones, the end being where it
  adds.
- **Applying a tidy-up and accepting a suggestion** carry ownership the same
  way. A finding keeps its entry as `<song>#<copy>`: later that is still a copy
  of the same song, existing only while there are as many copies, which is all
  a tidy-up needs; whose copy it was is read afresh.
- **A duplicate the user put in makes the copy kept theirs, on every
  service.** When a dedupe takes out a copy the job did not own, the copy it
  keeps stands for the user's song, and the job gives it up (without
  dismissing it), whichever copy the keep rule chose. Otherwise the job would
  take it out once the recipe dropped the song.
- **Otherwise, Qobuz and TIDAL are unchanged**: their entry ids last, and stay
  the identity. Sharing the date path would make them depend on dates for
  nothing.
- **State format.** An owned entry gains an optional `addedAt`; the version
  stays 3. An entry without one (written before) is found by its id once more,
  and kept by its date from then on.

## Consequences

- A pass that writes to a Spotify playlist reads it once more.
- Undated items (Spotify gives none for some old ones) are never the job's.
- If the user takes out one copy of a song the job also has a copy of, through
  crosstune, Spotify re-dates the job's copy and the job takes its copy for
  removed and dismisses the song: it stays in the playlist, and is no longer
  removed when it leaves the recipe.
  Spotify's own app is believed to take out an item without re-dating the
  others; this was not probed live.
- State kept before this change carries the old risk for one more pass.
- Supersedes ADR-0007's "owned, by playlist-track id" on such services, and
  closes the item ADR-0016 left open.
