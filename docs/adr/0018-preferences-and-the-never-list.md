# ADR-0018: Preferences live in settings.json, and the never-list is a standing filter

- Status: accepted
- Date: 2026-11-26

## Context

The tools that choose music (playlists from artists or albums, similar
artists, word play, new releases) all take exclusion terms (`--exclude-track`,
`--exclude-album`, `--exclude-artist`), but only for one run. Someone who never wants an artist, or songs
called "karaoke", had to type the same terms every time, and a managed
playlist (ADR-0007) chose music with nobody there to type them. The only
preference kept so far, album covers, lives in the browser (ADR-0004), so the
server, the CLI and a scheduled run cannot see it.

## Decision

- **One `settings.json` in the config directory holds every preference kept on
  the server.** Owner-only like the other files, written to a temporary file
  and renamed under a lock, and read at each use, since the web server, a
  scheduled run and a command may each use or change it. Keys it does not know
  are preserved when it is written, so a later feature can add its own without
  this one deleting them. A credential kept there later is never returned to
  the page, as for sign-ins (ADR-0011). The pure model is `src/settings/`; the
  store is `src/cli/settings-store.ts`.
- **The file is read leniently, written strictly.** A bad value is dropped and
  reported while everything else is kept; a change the user makes is refused
  whole if anything in it is wrong. A file that cannot be read at all (not
  JSON, not an object, from a newer version) is never overwritten: what would
  have used it stops with a message naming the file, so a hand edit is not
  lost to a default.
- **The never-list is merged into each tool's own filter, not applied
  afterwards.** `withStanding` adds its terms to the filter the tool already
  builds and marks them, so an exclusion says it came from the never-list. A
  tool then treats them as it treats its own: similar artists does not walk to
  an excluded artist, the next most popular song takes a place, and a preview
  lists the song unticked with the reason, where the user can tick it back.
  Filtering the result afterwards would leave gaps, and could not be overridden
  in the preview. `--no-never-list` (CLI) and "Ignore my never-list this time"
  (web) leave it out of one run. With an empty list nothing changes.
- **It applies to tools that choose music, and not to copies.** Copying
  between services, linked playlists, import, follow and archive, combine,
  deduplicate, upgrade and the playlist editor move or keep what the user
  already has or asked for by name; leaving songs out of those would be a
  surprise, and in a linked playlist a divergence.
- **Managed playlists follow it only where the user says so.** The setting
  `neverInManaged` is off by default, and a playlist with a new-releases,
  smart or discovery source may say `apply` or `ignore` for itself. A pass has
  no preview: if the list applied by default, adding an artist to it would
  take songs out of playlists unseen. With everything at its default the
  never-list changes no managed playlist. Where one follows it, the effect
  depends on its edit mode (ADR-0008). In a playlist that respects the user's
  edits, the copies crosstune itself added go at the next pass and the user's
  stay. A strict mirror equals its source, as it always has, so there a
  hand-added copy goes too, never-list or not.
- **A removal can offer to add the artists.** After Remove artists, the web UI
  (and `--never` on the command) puts the artists whose songs went on the list;
  the offer is a setting, `offerNeverAfterRemove`, on by default.
- **Album covers stay a browser preference** (ADR-0004). The page asks about
  them before it has talked to the server, and they are per browser.

## Consequences

- A discovery playlist keeps its current picks until its next rotation (a
  week, or a day); the never-list is read when it rotates, so a new entry
  affects it then.
- A new-releases or discovery playlist keeps its similar-artists snapshot
  until that snapshot is next refreshed (30 days by default, `refreshDays`),
  so an artist taken off the list, or the setting turned off, can take that
  long to come back among the similar artists.
- `forget <service>` leaves the never-list alone: it holds names and terms, not
  ids of one service.
- A bad term in a hand-edited file is reported on every read until fixed, and
  the rest of the file still works.
- The lists are capped (2000 terms of each kind, 200 characters a term).
