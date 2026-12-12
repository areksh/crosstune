# Preview runs: snippets, Preview all and selected, the preview bar; Play and Shuffle

## Intent

The user previews songs to get a feel for a playlist and to decide which songs
to keep. Today a preview is one stretch of one song (10 s from 0:30), started
by the ♪ button on a row. This change lets a preview be several short
snippets spread through a song, lets a whole playlist or a selection be
previewed song after song, and adds a small bar for that run with Keep and
Remove, so the loop is "hear it, keep or drop it, next".

## Goals

- **Snippets.** A preview is N snippets of L seconds, the first at S, each
  next one E seconds after the previous one's start (3 × 10 s every 30 s;
  10 × 2 s every 10 s). One snippet (the default) is today's preview.
- **Preview all.** A button in the playlist page's action row previews every
  song shown, in the order shown.
- **Preview selected.** A button in the selection bar previews the selected
  songs, in playlist order.
- **The preview bar.** A small strip above the now-playing bar, shown only
  while a preview runs (a single ♪ preview included): what is playing
  (song, "song 3 of 40", "snippet 2 of 3"), and ⏮ ⏯ ⏹ ⏭, **Keep** and
  **Remove**.
  - ⏮ / ⏭: previous / next song (from its first snippet).
  - ⏯: pause and resume the run, mid-snippet.
  - ⏹: end the run; the main player comes back as it does after a preview.
  - **Keep**: go to the next song.
  - **Remove**: take the song out of the playlist's unsaved draft (the same
    `takeOut` as the selection's Remove, so it shows in the draft bar and can
    be undone) and go to the next song. Nothing is written until Save.
- **Play and Shuffle** on the playlist page: ordinary playback of the
  playlist in the main player, in order or shuffled.
- The song being previewed is highlighted in the list and scrolled into view
  when it is off screen.

## Non-goals

- No preview of TIDAL or Spotify songs (they cannot play); they are skipped.
- No Preview all on the Favourites and All-playlists pages, or from other
  tools' result lists, in this change.
- No preview runs from the CLI.
- No change to the main player, its queue or its saved state.

## Anti-goals

- The preview must never replace or lose what the main player was playing.
- Remove must never write to the service by itself: only the draft changes.
- Snippets must not stutter badly: a gap of a second or more between
  snippets on a warm connection would defeat 2-second snippets.

## Constraints

- Zero runtime dependencies; vanilla TypeScript page; logic in tested,
  DOM-free modules under `src/ui/player/`, glue in `src/web/` kept thin.
- Audio comes only from `/audio/<ticket>`; one ticket per song
  (`POST /api/player/ticket`).
- A seek fetches and decrypts the Qobuz segment it lands in (about
  0.2-0.5 s cold), so the next snippet must be loaded ahead.
- Preferences follow ADR-0024 (per-field fallback, stored only when
  different from the defaults).

## Approaches

1. **A separate preview player (chosen).** Extend today's preview: a pure
   run model says which songs and which snippets; the page plays it on its
   own audio, holding the main player paused (`pauseForInterruption`) for
   the whole run, and a second hidden audio element loads the next snippet
   while the current one plays. Costs a second small player; never touches
   the queue.
2. **Previews through the main player.** A "preview mode" of the main queue.
   Less playback code, but it replaces the user's queue (what was playing is
   lost) and puts preview controls into the main bar. Rejected for that.
3. **Server-stitched previews.** The server joins the snippets into one
   stream: seamless, but heavy audio splicing on the server for little gain
   over loading ahead. Rejected.

The user picked 1.

## Decided

- Approach 1.
- Remove from the bar (A), not a mark or a listen-only bar.
- Keep and Remove both go to the next song.
- The preview bar appears only while previewing, above the now-playing bar.

## Design

### Preferences (`player` group)

| Field | Default | Valid | Label |
|---|---|---|---|
| `previewStartSeconds` | 30 | 0-600 (unchanged) | Preview starts at (seconds) |
| `previewLengthSeconds` | 10 | **1**-60 (was 3-60) | Preview snippet length (seconds) |
| `previewCount` (new) | 1 | 1-20 | Preview snippets per song |
| `previewEverySeconds` (new) | 30 | 1-600 | Preview snippets every (seconds) |

`previewEverySeconds` is start to start. *(Builder's call.)* There is no cross-field refusal: when it is below the
length, the snippets play back to back (the spacing used is
`max(every, length)`), so raising the length alone is never refused and no
stored pair can make snippets overlap. The Settings form and the CLI keys
(`preview-count`, `preview-every-seconds`) follow from the preference
tables. `GET /api/player/config` returns the two new values.

### Where the snippets fall (pure, `src/ui/player/preview.ts`)

`previewWindows(duration, start, length, count, every): PreviewWindow[]`:
snippet i is `[start + i·every, +length)`. Snippets that would end past the
song's end are dropped. If none fits, one snippet from 0 (today's rule),
cut to the song's length. Unknown duration: all `count` snippets as asked
(the end check happens while playing). `previewWindow` stays for Compare's
listen mode, or becomes the `count = 1` case. The bar's "snippet 2 of 3"
counts the snippets that fit, not the number asked for.

### The run (pure, `src/ui/player/preview-run.ts`)

A small state model, tested without a DOM: the list of songs, the current
song and snippet, playing or paused; operations next song, previous song,
next snippet (which moves to the next song after the last snippet, and ends
the run after the last song), pause, resume, stop. It also says what to
load ahead: the next snippet of this song, or the first of the next song.
A song that fails to open is skipped with a short note in the bar.

Edges *(builder's calls)*:
- ⏭, Keep or Remove on the last song ends the run; the bar disappears
  (the draft bar already shows what was removed). No end summary.
- ⏮ always goes to the previous song's first snippet; on the first song it
  restarts that song.
- Ending the run (⏹, the end of the list, or a takeover) releases the hold
  exactly as a preview does today: the main player resumes only if it was
  playing when the run began (`interruptions.ts`), at its place.
- The next song's ticket is requested while the current song plays; if
  that fails, the song is skipped with a note when it is reached.

Each run item carries the song and, when the run came from the playlist
editor, the **entry id** of the row it came from (not the song id: a
playlist can hold a song twice). Entry ids are stable while the editor's
draft is open; they are never stored, so ADR-0016/17's warning about
positional Spotify entry ids does not apply. When the run reaches an item
whose entry is no longer in the live draft (removed mid-run), it is skipped.

### The page (`src/web/player/`)

- The preview player (from `buttons.ts`, moved to its own module): two
  audio elements in turn; the fade and volume as today (`previewGain`,
  the main volume). A run holds the main player from start to end; the
  bar's or a row's Play, media keys and Space take the player back and drop
  the run, as today.
- The ♪ button starts a run of one song.
- The preview bar: static HTML above `#player-bar` in `index.html`, hidden
  unless a run is on; it keeps `--player-h` (or its own height variable)
  right so the page's bottom padding covers both bars.
- Keep and Remove are shown only when the run came from an owned
  playlist that is still the one open in the editor (and the item's entry
  is still in its draft); otherwise the bar has ⏮ ⏯ ⏹ ⏭ only. The editor
  registers a remove callback with the run, which applies `takeOut` to the
  item's entry id and says so in the draft bar. *(Builder's calls:)*
  - Going to another page or playlist mid-run keeps the run playing; Keep,
    Remove and the highlight come back if the user returns to that
    playlist. If the editor reopens the playlist (after a Save), the run
    keeps playing but Keep and Remove go, since the entry ids are new.
  - A page reload ends the run (previews are not saved, as today).
  - Opening Compare ends the run, as it ends a preview today; Compare's
    listen mode is not a run and has no preview bar.
  - ♪ on a row of a playlist the user does not own: the bar without Keep
    and Remove.
- Highlight: the editor marks the row of the song being previewed with a
  class (and scrolls it into view when off screen) when the run belongs to
  the open playlist.

### The playlist page

- `renderActions()` gains **Preview all**: the draft's playable songs that
  the search leaves shown, in the draft's order (songs already removed in
  the draft are not shown, so not played); disabled with a reason when none
  can play or the player is off. The list is a snapshot taken at the click.
- `renderActions()` also gains **Play** and **Shuffle** (added by the user
  after the design was approved), first in the row. These are the main player,
  not previews: they hand the same list as Preview all to `playList`, which
  replaces the queue as a row's Play does today. *(Builder's calls:)* Play
  turns shuffle off and starts at the first song. Shuffle turns shuffle on
  (artist shuffle, if that is what the player has, stays) and starts at a
  random song. Both end a running preview, as any Play does. Both are
  disabled with a reason when no song can play or the player is off.
- `renderMenus()` gains **Preview selected**: the selected playable songs,
  in the draft's order (the same order as shown). Also a snapshot.

### Docs

README Playback section and the preference list; CHANGELOG under
[Unreleased].

## Left to the builder

- Module boundaries inside `src/web/player/` and the bar's exact markup
  and styling (match the now-playing bar's look, smaller).
- How far ahead to load (one snippet is the minimum).
- Keyboard access for the bar's buttons (plain buttons, labelled).
