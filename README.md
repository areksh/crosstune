# crosstune

Local-first tools for your music on [Qobuz](https://www.qobuz.com/), TIDAL and
Spotify: build and tidy playlists, copy them between services, and keep linked
playlists the same on all of them.

`crosstune` runs entirely on your own machine. You sign in to each service,
use the tools, and nothing about you is stored on any server -- the sign-ins
are saved locally and never leave your machine.

## Why this exists

Qobuz has no official public API, so these tools talk to the same private JSON
API that the Qobuz web player uses. That makes the integration inherently
unofficial and subject to breakage when Qobuz changes their web bundle. See
[docs/adr/](docs/adr/) for the architectural decisions behind the project.

## Several services

crosstune also works with **TIDAL** and **Spotify**, through their official
APIs. Connect each in **Settings** in the web UI, or with
`crosstune login tidal` / `login spotify`:

- TIDAL and Spotify each ask you to register a free app of your own and paste
  its **client id**; Settings shows the steps and the redirect address
  to register (`http://127.0.0.1:53683/callback/<service>`). The client secret
  is not needed.
- Spotify's app must be owned by an account with **Premium**, and Spotify ends
  the sign-in six months after you authorise it (the UI warns you in time).
  Spotify gives no top tracks or similar artists to such apps; with Qobuz or
  TIDAL connected, they are taken from there and matched back.
- The library shows your playlists from **all services** at once, each marked
  with its service; tabs at the top narrow it to one. A tool opened on a
  playlist works on that playlist's service. Combine compares playlists across
  services (tick them in the library, or choose *All*): *Only in
  the first* lists what a Qobuz playlist has that a Spotify one lacks (matched
  by ISRC, then artist and title), and *Add these to ...* copies them over.
- **Copy to another service** (a playlist's menu, or "On" when making a new
  playlist) matches songs by ISRC, then by name. Uncertain matches are shown for
  you to choose; your choices are remembered (`matches.json`).
- **Linked playlists** (under *Jobs*) keep one playlist the same on several
  services, both ways. On a conflict nothing is written, and every page says so
  until you settle it. `crosstune sync` syncs them now; `run-due` exits with
  3 while any is in conflict.
- **Disconnect and forget** (or `forget <service>`) deletes what crosstune
  keeps about a service, its History entries included.

Spotify's and TIDAL's terms limit combining their content with other services';
showing them side by side and comparing them is done here for your own use,
each item labelled with its service.

## Tools

- **Playlist from artists** -- build a playlist from just a list of artists,
  using each artist's top tracks. Available on the CLI and in the web UI.
- **Playlist from albums** -- build a playlist from a list of albums given as
  "Artist - Album", or from an artist's whole discography (studio albums, and
  optionally EPs and singles, live albums and compilations, oldest first),
  using every track of each. When an album has several versions, choose which
  to use (newest, oldest, or highest quality). Available on the CLI and in the
  web UI.
- **Similar artists** -- discover music through similar artists. Start
  from a list of artists (a new playlist with their tracks and those of artists
  like them) or from one of your playlists (expand it with artists it does not
  have yet), walking one to three levels deep. Similar artists come from the
  service itself, Qobuz, TIDAL, Last.fm or ListenBrainz (the saved default in
  Settings, or `--similar-from` on the CLI, or the form's own select); the
  chosen source answers alone. The command line runs on Qobuz alone, so there it
  can take them from Qobuz, Last.fm or ListenBrainz; TIDAL is for the web page. Available on the CLI
  and in the web UI.
- **Suggest songs** -- songs that fit one of your playlists, from Last.fm's or
  ListenBrainz's similar songs: ranked, found on the playlist's own service, and
  added only when you choose. Needs [Last.fm](#lastfm) or
  [ListenBrainz](#listenbrainz) turned on. Available on the CLI and
  in the web UI.
- **Word play** -- make a playlist out of song titles: songs whose title
  contains or is a word, titles that read as a sentence in order ("a quick
  brown fox / jumped / over / ..."), or titles from your favourites or a
  playlist whose first letters spell a word or run from A to Z. Available on
  the CLI and in the web UI.
- **Playback and Compare songs** -- play Qobuz songs in the web UI (a player bar
  with a queue, shuffle, repeat and an artist shuffle), preview any song for a
  few seconds, and put two to six songs side by side to see what each really
  contains and hear them level-matched. Qobuz songs only. In the web UI (see
  [Playback](#playback)).
- **Playlists** -- open any of your playlists to select many songs at once and
  remove, move, copy, reorder or favourite them, drag them into order, sort or
  shuffle, and remove every song by a list of artists -- in one playlist or
  several. Edits are a draft until you save, and every save can be undone. In
  the web UI; removing artists is on the CLI too.
- **Deduplicator** -- report and remove duplicate tracks in a playlist or your
  favourites, including remasters and the same song on different albums, or
  scan all your playlists to also find songs saved in more than one of them.
  Available on the CLI and in the web UI.
- **Combine playlists** -- merge two or more playlists (or a playlist and your
  favourites) into one, each song once; or keep only what the first has and
  the others lack, or only what they all share. Shows how they overlap before
  saving. Available on the CLI and in the web UI.
- **Compare playlists** -- put two playlists (on any services, or a playlist
  and your favourites) side by side: the songs, artists and albums only in
  each and in both, how much they overlap, artists whose share of songs is out
  of step with the rest (one cut to a single song in a "3 each" playlist), and
  songs both hold in another version or quality. Then act on the differences:
  remove the extra artists or songs from the playlist that has them, add them
  to the other, or make one like the other. Every change is reviewed first and
  can be undone. Available on the CLI and in the web UI.
- **Library stats** -- what your favourites, a playlist or your whole library
  is made of: tracks, artists and hours of music, the hi-res / CD-quality
  split, tracks by decade, and your most-saved artists and albums. Any decade
  (or top artist, in the web UI) becomes a playlist in one step. Available on
  the CLI and in the web UI.
- **Library health** -- what your library has that wants tidying, found in
  one read: favourite songs that are in none of your playlists, albums with 3
  or more of your favourite songs but not favourited, artists you follow with
  nothing saved, artists you save a lot but do not follow, albums favourited in two editions,
  empty playlists and playlists that are nearly the same. Three findings have a
  fix (a playlist of the loose songs, the albums added to your favourites, the
  artists followed); nothing is deleted from here. Available on the CLI and in
  the web UI.
- **Split** -- turn one playlist, or your favourites, into several new
  playlists: by decade, by genre (Qobuz only), by the artists with the most
  songs, by the year a song was added, by quality, or into parts of a length or
  a number of songs. The source is left as it is. Available on the CLI and in
  the web UI.
- **New releases** -- what your favourite artists (or a playlist's artists)
  have released lately: albums, EPs and singles, and optionally live albums
  and compilations, without what you already have or reissues of older
  albums. Put the ones you pick in a new playlist or your favourite albums.
  Available on the CLI and in the web UI.
- **Upgrade & repair** -- swap tracks in your favourites or playlists for a
  better-quality (hi-res) release of the same recording, and replace or remove
  tracks Qobuz no longer plays. Available on the CLI and in the web UI.
- **Import & export** -- export favourites, a playlist, or every playlist
  (a file each) as JSON, CSV, plain text or M3U; back up your whole account
  (favourites and playlists) to a lossless JSON file; and import a list back in
  -- including a Spotify playlist exported with Exportify -- matching each entry
  to Qobuz by its id, its ISRC, or by search. Available on the CLI and in the
  web UI.
- **History & undo** -- every change crosstune makes to your account is
  recorded on your machine, one entry per action, and any entry can be undone:
  what it added is taken out, what it removed is put back in its old place, and
  a playlist it created is deleted. Available on the CLI and in the web UI (see
  [History and undo](#history-and-undo)).
- **Managed playlists** -- playlists crosstune looks after on a schedule.
  A *source* keeps one filled: the new releases of artists you choose (with
  their similar artists if you like), a live **combination** of other
  playlists, a copy that **follows or archives** another playlist, a **smart**
  playlist of tracks meeting rules (hi-res, decades, genres, recently
  favourited...), or a weekly **discovery radio**. **Tidy-ups** keep it clean:
  remove duplicates, upgrade to better-quality copies, repair tracks that stopped
  playing -- on managed playlists, on your own playlists and on your favourites,
  either applied or left as suggestions. Tracks you take out stay out. Runs from
  your system's scheduler or an always-on `serve` (see
  [Managed playlists](#managed-playlists)).

The playlist tools can **exclude** tracks whose title, album's title or artist
matches a term (see [Filters](#filters)), and the album tool can keep only
chosen discs. Similar artists also never suggests an excluded artist.

There is also a **local web UI** (`crosstune ui`): your playlists from every
service in one library, each tool opened on the playlist it acts on, with a
preview-and-edit step before anything is changed (see [Web UI](#web-ui)).

## Requirements

- Node.js `>=18`
- A subscription on at least one of Qobuz, TIDAL or Spotify: Qobuz's streaming
  API rejects accounts without one, and Spotify's app must be owned by a
  Premium account (see [Several services](#several-services)). Qobuz is not
  required if you use only TIDAL or Spotify.

## Quick start (development)

```sh
npm install
npm test          # run the test suite
npm run dev       # run the CLI entry point
```

Sign-in uses Qobuz's browser OAuth flow -- the same one the official web player
uses. Running the CLI opens your browser on Qobuz's own sign-in page; after you
authenticate there, Qobuz redirects back to a temporary local address and the
session is established. Your password is entered only on Qobuz's site and is
never handled by this program (email/password sign-in against the API is no
longer supported by Qobuz).

The session is then saved locally and resumed automatically on later runs, so
you only sign in through the browser once (until the session expires). Manage it
with:

```sh
npm run dev -- login    # sign in (or resume) and save the session
npm run dev -- logout   # discard the saved session
```

The token is stored at `$XDG_CONFIG_HOME/crosstune/session.json` (falling back
to `~/.config`), written owner-only. It stays on your machine -- nothing is sent
to any server other than Qobuz itself.

To start up quickly, the API credentials scraped from the Qobuz web player (the
app id and app secret) are also cached next to the session, at
`$XDG_CONFIG_HOME/crosstune/bundle.json`. This lets later runs skip
re-downloading and re-validating the web bundle. The cache expires after a week,
and is discarded automatically if Qobuz rotates its credentials and a run fails
because of it, so it heals on the next run.

### Commands

```sh
# Vertical-slice smoke test (sign in and make one API call)
npm run dev -- check

# Build a playlist from a list of artists' top tracks
npm run dev -- playlist-from-artists --name "Road Trip" --tracks 5 \
  "Portishead" "Massive Attack" "Tricky"

# Artist names can also be piped in, one per line
cat artists.txt | npm run dev -- playlist-from-artists --name "Road Trip"
```

Options for `playlist-from-artists`: `--name` (required), `--tracks N` (top
tracks per artist, default 10), `--public` (make the playlist public),
`--exclude-track <term>`, `--exclude-album <term>` and `--exclude-artist <name>`
(see [Filters](#filters)). An excluded track is replaced by the artist's next most popular one; Qobuz
lists at most 30 top tracks per artist, so a strict filter can still leave an
artist short. A name counts only when an artist of that name exists (ignoring
case, accents and spacing: "Beyonce" finds "Beyoncé"); one that does not match
is listed as not found, never replaced by the search's first result, and when
no artist gives any song nothing is created. Anything starting with `--` that
the command does not know is an error rather than an artist's name; to give a
name that starts with `--`, put a bare `--` before the names. The same holds
for `playlist-from-albums` and `import`.

```sh
# Build a playlist from whole albums, given as "Artist - Album"
npm run dev -- playlist-from-albums --name "Classics" --prefer highest-quality \
  "Radiohead - OK Computer" "Daft Punk - Discovery"

# Album lines can also be piped in, one per line
cat albums.txt | npm run dev -- playlist-from-albums --name "Classics"
```

Options for `playlist-from-albums`: `--name` (required), `--prefer
<preference>` (which version to use when an album has several: `highest-quality`
(default), `newest`, or `oldest`), `--public` (make the playlist public),
`--discs <list>` (keep only these discs of each album, e.g. `1` or `1,3-4`), and
`--exclude-track <term>`, `--exclude-album <term>` and `--exclude-artist <name>`
(see [Filters](#filters)). Tracks performed by an excluded artist (say, on a
compilation) are left out. A release whose title or version matches `--exclude-album` is never picked; if
every release of an album matches, the album is skipped and reported. Each
entry is one line in `Artist - Album` form, split on the first ` - ` so album
titles keep any hyphens.
An album whose title does not match the line (a live or instrumental release
does not stand in for "Foo"; only edition labels such as "Deluxe" or
"Remastered" are ignored) is listed as not found rather than replaced by the
search's first result, and when no album gives any song nothing is created.

```sh
# Every Portishead studio album, oldest first, one version of each
npm run dev -- playlist-from-albums --name "All of Portishead" --discography "Portishead"

# Studio albums plus EPs, singles and live albums, every edition
npm run dev -- playlist-from-albums --name "Portishead, all of it" \
  --discography "Portishead" --include albums,eps,live --all-versions
```

`--discography <artist>` takes the artist's releases instead of album lines
(the name resolves as in `playlist-from-artists`). `--include` picks the kinds
of release, comma-separated: `albums` (studio albums; the default), `eps` (EPs
and singles), `live` and `compilations`; releases credited to another main
artist (e.g. various-artists compilations) are left out. By default the
editions of an album -- remasters, deluxe and anniversary editions, hi-res
releases -- count as one album, grouped by their title without the edition
label, and `--prefer` picks one; `--all-versions` keeps every release instead.
The filters apply as with album lines. The artist's releases come from
`artist/getReleasesList`, the undocumented endpoint the Qobuz web player uses;
at most 500 releases are read per artist. Qobuz labels live albums as plain
albums, so a title or version saying "Live" makes a release a live album (and
a greatest-hits title a compilation).

#### Links

Wherever a list is typed, a link works too: an artist link in place of an
artist's name (looked up by its id, so no name search can pick the wrong
artist), an album link in place of an "Artist - Album" line (that exact
release, as the only version), and a playlist link wherever `--playlist` (or
word-play's `--add-to`) takes an id. Recognised, with or without `https://`,
query strings or a trailing slash:

- Qobuz: the player links (`https://play.qobuz.com/artist/41259`,
  `https://open.qobuz.com/album/<id>`, `.../playlist/<id>`, `.../track/<id>`)
  and the store's (`https://www.qobuz.com/gb-en/album/<slug>/<id>`,
  `https://www.qobuz.com/us-en/interpreter/<slug>/<id>`);
- Spotify: `https://open.spotify.com/artist/<id>` (also album, playlist and
  track, with or without `intl-xx/`) and `spotify:artist:<id>`;
- TIDAL: `https://tidal.com/browse/artist/<id>`, `https://tidal.com/album/<id>`,
  `https://listen.tidal.com/playlist/<id>` and the like.

A link to another service than the one a tool runs on is read there (so that
service must be connected) and found again: an artist by its exact name (if
several artists there share it, none is picked and the line says so), an album
by its barcode, else by its exact title and artist (when several editions share
those and the barcode cannot tell them apart, none is picked and the line says
so). What is not found is reported with the reason, as is a link of the wrong
kind -- an album link among artists.

```sh
# Artists by link and by name, mixed
npm run dev -- playlist-from-artists --name "Mix" \
  "https://play.qobuz.com/artist/41259" "Massive Attack"

# An exact release by link, alongside an "Artist - Album" line
npm run dev -- playlist-from-albums --name "Albums" \
  "https://www.qobuz.com/gb-en/album/mezzanine-massive-attack/pvsb64n704d0b" \
  "Portishead - Dummy"

# Expand any playlist (yours or not) by its link (dry run)
npm run dev -- similar-artists --playlist "https://play.qobuz.com/playlist/12345678"
```

#### Filters

```sh
# Top tracks, but no live recordings and nothing from compilations
npm run dev -- playlist-from-artists --name "Studio Only" \
  --exclude-track live --exclude-album live --exclude-album "greatest hits" \
  "Nirvana" "Pixies"

# Only the first disc of each album, without demos or instrumental versions
npm run dev -- playlist-from-albums --name "Disc One" --discs 1 \
  --exclude-track demo --exclude-track "/instrumental|karaoke/" \
  "Pink Floyd - The Wall"

# A compilation without one of its artists
npm run dev -- playlist-from-albums --name "Trip Hop" \
  --exclude-artist "Bjork" "Various Artists - Trip Hop Classics"
```

A plain term matches as a whole word or phrase, ignoring case: `live` excludes
"Live at Leeds" and "Karma Police (Live)" but not "Alive". Track terms are
checked against the title and its version label ("Remastered 2011", "Demo"),
album terms against the album's title (and version, for album releases). A term
wrapped in slashes, such as `/remix|edit$/`, is a regular expression, also
case-insensitive. Repeat a flag to add more terms.

Artist terms (`--exclude-artist`) are matched against each track's performer
and differ in one way: a plain artist term matches the **whole** name, ignoring
case, accents and extra spaces, so `Drake` excludes Drake but not Nick Drake,
and `bjork` excludes Björk. A slashed artist term is a regular expression tested
against the name as Qobuz spells it (`/^the /` catches every "The ..." band).
In `similar-artists`, a similar artist matching an artist term is left out
entirely: it takes no place, is not walked from, and the next most similar
artist takes its place; the left-out artists are listed at the end. The seeds
themselves -- artists you typed, or a source playlist's artists -- are always
walked from, though their own tracks are still filtered.

Your **never-list** (see [Settings and the never-list](#settings-and-the-never-list))
is added to these terms in the tools that choose music for you: playlist from
artists, from albums, similar artists, word play and new releases. A song it
excludes is left out as one of your own terms would leave it out, and the
web UI lists it unticked with the reason. `--no-never-list` leaves it out of
that run.

#### Order, favourites, repeats and length

The playlist builders share four plan options:

```sh
# Take turns between the artists, skip songs you already have in your
# favourites, one copy of each song, and stop at about an hour
npm run dev -- playlist-from-artists --name "Trip Hop Hour" --order take-turns \
  --skip-favourites --one-copy --fit 60 "Portishead" "Massive Attack" "Tricky"

# Albums shuffled together, trimmed to about 80 minutes
npm run dev -- playlist-from-albums --name "Shuffled" --order shuffle --fit 80 \
  "Portishead - Dummy" "Massive Attack - Mezzanine"
```

| Option | Artists | Similar artists | Albums |
| --- | --- | --- | --- |
| `--order` | `by-artist` (default), `take-turns` (round-robin between the artists), `shuffle`, `spread` (a shuffle with no artist twice in a row where the songs allow it) | the same, artists in plan order (each seed, then its similar artists) | `as-listed` (default) or `shuffle` |
| `--skip-favourites` | a track already in your favourite tracks is left out and the next most popular takes its place | the same | the track is left out of its album |
| `--one-copy` | a later copy of a song already in the playlist (same ISRC, or the same artist and title, remasters included; live takes and remixes stay apart) is left out and replaced | the same, across seeds and similar artists | a song an earlier album already has is left out |
| `--fit <minutes>` | trims to at most about that length, dropping from the end of each artist's tracks in turn so each keeps its most popular | the same | trims from the end of the list, keeping whole albums from the top |

Favourites are fetched once per run and matched the way the deduplicator
matches songs, so a remaster of a favourite counts too. A track of unknown
length counts as the average. `similar-artists` also takes
`--skip-favourite-artists`, which treats your favourite artists like a source
playlist's own: never suggested.

```sh
# Metallica's top tracks, plus 3 tracks from each of 3 similar artists, plus
# 3 similar to each of those (depth 2), in a new playlist
npm run dev -- similar-artists --name "Metal Family" --depth 2 "Metallica"

# Only the similar artists, 5 per artist, no live recordings, never Massive Attack
npm run dev -- similar-artists --name "Like Portishead" --seed-tracks 0 \
  --similar 5 --exclude-track live --exclude-artist "Massive Attack" "Portishead"

# A big, deep walk: 10 per artist, 3 levels, stopping after 500 artists
# (refused as very large unless --yes is given)
npm run dev -- similar-artists --name "Deep Metal" --similar 10 --depth 3 \
  --max-artists 500 --yes "Metallica"

# Expand a playlist from its 10 most frequent artists (dry run, then --apply)
npm run dev -- similar-artists --playlist 12345678
npm run dev -- similar-artists --playlist 12345678 --apply
```

Options for `similar-artists`: either `--name <name>` with artist names (or
piped names, one per line), which creates a new playlist, or `--playlist <id>`,
which adds to that playlist and only reports unless `--apply` is given. Both
take `--similar N` (similar artists per artist, default 3; Qobuz lists about 70
for a well-known artist), `--depth D` (default 1: depth 2 also takes artists
similar to the similar artists), `--max-artists A` (stop after A similar
artists, default 100), `--tracks M` (top tracks per similar artist, 1-30,
default 3), `--yes`, `--skip-favourite-artists`, the
[plan options](#order-favourites-repeats-and-length) and the [filters](#filters)
`--exclude-track`/`--exclude-album`/`--exclude-artist`. With `--name`: `--seed-tracks K` (the given
artists' own top tracks, 0-100, default 5; 0 for none) and `--public`. With
`--playlist`: `--seeds S` (start from its S most frequent artists, 1-50,
default 10). `--similar`, `--depth` and `--max-artists` have no upper limit.
Each artist keeps to its own top `N`: a similar artist that already came up --
one of yours, one already in a source playlist, or one found from another artist
-- uses up a place and is listed again, but added once. `--replace-repeats`
takes the next most similar artist instead, giving more artists but less
similar ones (with many seeds, the later ones would otherwise mostly get
substitutes).
Before signing in, the command prints an estimate of the largest outcome, and
refuses a very large run (over about 1000 tracks or 1500 Qobuz requests) unless
`--yes` is given. Each similar artist is fetched and added once, artists already in a
source playlist are never added, and the command says when the walk stopped at
`--max-artists`.

`--similar-from service|qobuz|tidal|lastfm|listenbrainz` takes the similar artists from that
source for this run; without it the saved
[default](#defaults) applies. The chosen source answers alone: if it is off, not
connected or fails, the run stops with an error rather than turning to another.
What a source other than the service names is looked up again on the service by
its exact name (a name that several artists share is left out). `lastfm` needs
[Last.fm](#lastfm) on and `listenbrainz` [ListenBrainz](#listenbrainz). `tidal` is refused on the command line, which runs on
Qobuz alone: use the web page.

```sh
# A sentence told in song titles (report only; add --apply to create it)
npm run dev -- word-play --sentence "a quick brown fox jumped over the lazy dog"

# One word per song, letting "jumped" match "Jump"
npm run dev -- word-play --sentence "a quick brown fox jumped over the lazy dog" \
  --split words --close-forms --apply

# 25 songs with "night" in the title, or 10 called exactly "Home"
npm run dev -- word-play --contains night --apply
npm run dev -- word-play --exact home --count 10 --name "Home x10" --apply

# Spell QOBUZ, or run A to Z, from your favourites or a playlist
npm run dev -- word-play --acrostic QOBUZ --favourites --apply
npm run dev -- word-play --a-to-z --playlist 12345678 --add-to 87654321 --apply
```

`word-play` makes a playlist out of song titles. Pick one mode:
`--contains <word>` (titles containing the word or phrase as whole words) or
`--exact <word>` (titles that *are* it), each taking up to `--count N` songs
(1-100, default 25) from a catalogue search; `--sentence "<text>"`, which splits
the sentence into consecutive phrases that are each a song title, in order; or
`--acrostic <word>` / `--a-to-z`, whose titles' first letters spell the word or
run through the alphabet, picked from `--favourites` or `--playlist <id>`.
Matching ignores punctuation, case and accents ("Dog." counts as "dog") and
version labels ("(Live)", "[Remastered 2011]", "- 2011 Remaster") unless
`--keep-punctuation` / `--keep-versions` is given; `--close-forms` lets a light
English stemmer match "jumped" with "Jump" or "dogs" with "Dog". Each song comes
from a different artist where another one could fill its place
(`--allow-repeat-artists` turns this off), `--prefer-hires` breaks ties towards
hi-res, and the [filters](#filters) leave tracks out of the candidates.

`--split` chooses how a sentence is split: `fewest` (default; the fewest songs,
i.e. the longest phrases), `words` (one word per song) or `any` (any mix,
preferring exact matches over close forms, then fewer songs). All three first
leave as few words unmatched as they can; words no title matches are reported
and left out. The command also lists up to three other ways to split it. Each
run of up to `--max-span K` words (1-8, default 6) is searched once, shorter
runs first, with at most 120 searches per sentence (of up to 30 words). Qobuz
ranks an exact one-word title deep in its results (a search for "brown" lists
the song "Brown" around position 300), so a word that found no exact title is
searched further, up to about 550 results, within 40 extra searches per
sentence. Very common words such as "a" and "the" find nothing on their own
(Qobuz's search seems to ignore them); a longer phrase containing them can
still match.

The playlist is named after the text (title-cased) unless `--name` is given;
`--public` makes it public, or `--add-to <id>` appends to an existing playlist
instead. Without `--apply` the command only reports what it would add.

```sh
# Report duplicate tracks in a playlist, or across your favourites
npm run dev -- deduplicate --playlist 12345678
npm run dev -- deduplicate --favourites

# Choose which copy to keep, then actually remove the rest
npm run dev -- deduplicate --playlist 12345678 --keep highest-quality --apply

# Highest quality, and of equally good copies the oldest release
npm run dev -- deduplicate --favourites --keep highest-quality,oldest

# Every playlist: its own duplicates, plus songs saved in several playlists
npm run dev -- deduplicate --all-playlists
```

The deduplicator matches tracks by ISRC or by a normalised artist+title
signature: it treats remasters and the same song on different albums as
duplicates, while keeping genuinely different versions (live, acoustic, remix)
separate. Songs you have in several versions are listed after the duplicates
and kept; `--include-versions` counts them as duplicates instead. For each
duplicate group it marks one copy to keep and the rest to remove:

```
1. Black Sabbath - Paranoid
   keep  id 8816871    Paranoid  [Greatest Hits]
   drop  id 386614187  Paranoid  [Paranoid]
```

Which copy is kept is chosen by `--keep <strategy>`:

| Strategy          | Keeps                                             |
| ----------------- | ------------------------------------------------- |
| `first-added`     | the copy added first (default)                    |
| `last-added`      | the copy added last                               |
| `highest-quality` | the highest bit-depth / sample-rate copy          |
| `oldest`          | the earliest release (looks up album dates)       |
| `newest`          | the latest release (looks up album dates)         |

Give several strategies separated by commas to break ties: each later one only
decides between the copies the earlier ones rank equal
(`--keep highest-quality,oldest` keeps the oldest of the highest-quality
copies). Remaining ties keep the first-added copy, as before.
"Added" goes by the date the service records for each copy, and by position in
the playlist where a date is missing or two are equal. This also holds for two
copies of the very same track: `last-added` keeps the later one.

`--all-playlists` deduplicates each of your playlists on its own, as
`--playlist` would, and also lists the songs (matched the same way) saved in
more than one playlist, with the playlists each is in. Those are only reported
-- nothing is removed from other playlists; choose where each song stays in the
web UI.

By default the command only **reports** the plan. Add `--apply` to actually
remove the tracks marked `drop` (from the playlist, or from your favourites).

```sh
# What removing these artists from a playlist would remove, then do it
npm run dev -- remove-artists --playlist 12345678 "Portishead" "Massive Attack"
npm run dev -- remove-artists --playlist 12345678 "Portishead" "Massive Attack" --apply

# From all your playlists, a list of artists from a file, guest spots too
cat artists.txt | npm run dev -- remove-artists --all-playlists --include-guests
```

`remove-artists` takes names (the whole name, ignoring case and accents), Qobuz
artist links and `/patterns/`, as arguments or on stdin, and `--playlist` (an id
or link, repeatable) or `--all-playlists` (your own playlists). A song is an
artist's when they are its main artist or a joint one; songs where they are only
a guest are listed and kept unless `--include-guests` is given. An artist found
nowhere is reported, with a suggestion when one is spelled like it. Without
`--apply` it only reports. With `--never` (and `--apply`) the artists whose
songs were removed also go on your [never-list](#settings-and-the-never-list),
each name as a term matching only that name and a `/pattern/` line as that
pattern; a dry run says which would be added. Without `--never`, a run that
removed songs ends by showing the `settings never add` command for the
artists not already on the list.

```sh
# Two playlists side by side (reports only)
npm run dev -- compare 12345678 87654321

# Remove from the first the artists the second does not have (dry run, then --apply)
npm run dev -- compare 12345678 87654321 --remove-extra-artists a
npm run dev -- compare 12345678 87654321 --remove-extra-artists a --apply

# Add to the second the songs it lacks
npm run dev -- compare 12345678 87654321 --copy-missing-to b --apply
```

`compare <a> <b>` takes two playlist ids or links (on any services), or a
playlist and `favourites` (on that playlist's service). It reports the songs,
artists and albums only in each and in both, the artists out of step (in both,
with a share of songs at least twice as far from the usual share as the rest:
in a "10 each" and a "3 each" playlist, an artist with 10 and 1), and songs
held in another version or quality. Songs match as in `combine` (the same id,
else ISRC, else artist and title). Artists are main artists, matched by the
service's artist id within one service and by name across services;
`--include-credits` counts joint and featured artists too (services also list
producers and publishers there). With `--apply`, `--remove-extra-artists a|b`
removes from that side every song by the artists the other side lacks, and
`--copy-missing-to a|b` adds to that side the songs it lacks (those on another
service are left to the web page or `copy`). Each is its own History entry.
Favourites and playlists that are not yours are compared, never changed. In the
web UI, tick two playlists in the sidebar and choose *Compare*, or open
*Compare with...* on a playlist.

```sh
# Merge two playlists into a new one, each song once (dry run, then --apply)
npm run dev -- combine --playlist 12345678 --playlist 87654321
npm run dev -- combine --playlist 12345678 --playlist 87654321 --name "Road Trip + Late Night" --apply

# What a playlist has that your favourites do not
npm run dev -- combine --playlist 12345678 --favourites --mode only-first

# The songs three playlists share, taking turns between them
npm run dev -- combine --playlist 1 --playlist 2 --playlist 3 --mode common --order interleave
```

`combine` takes two or more inputs, in order: `--playlist <id>` (repeatable)
and `--favourites`. It reports how they overlap and lists the result; with
`--apply` it saves the result as a new playlist, named after the inputs ("A +
B") unless `--name` is given (`--public` makes it public).

| Option                 | Values                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `--mode`               | `merge` (every song once, default), `only-first` (in the first input but none of the others), `common` (in all of them) |
| `--order`              | `sequential` (input 1, then 2, ...; default), `interleave` (take turns), `shuffle`, `spread` (a shuffle with no artist twice in a row where the songs allow it) |
| `--keep`               | which copy of a song in several inputs: `highest-quality` (default) or `first`      |
| `--exact-ids-only`     | count tracks as the same song only when their Qobuz ids match                       |

By default "the same song" uses the deduplicator's matching (a shared ISRC, or
the same normalised artist and title), so a remaster in one playlist and the
original in another count once; live, acoustic and remixed versions stay
separate.

```sh
# Stats for your favourites, a playlist, or everything (favourites + playlists)
npm run dev -- stats --favourites
npm run dev -- stats --playlist 12345678
npm run dev -- stats --everything --json > stats.json

# Make a playlist of your favourites from the 1990s (dry run, then --apply)
npm run dev -- stats --favourites --decade-playlist 1990s
npm run dev -- stats --favourites --decade-playlist 1990s --name "Nineties" --apply
```

`stats` takes one source: `--favourites`, `--playlist <id>`, or `--everything`
(your favourites and all of your playlists, each track counted once). It
prints a headline ("1,240 favourite tracks by 312 artists. 86 hours of
music."), the quality split (hi-res above 16 bits or 48 kHz, CD quality, or
unknown), tracks by release decade, and the ten artists and albums with the most
tracks; `--json` prints the same as JSON instead (see [Output](#output)).
`--decade-playlist <decade>`
(e.g. `1990s`, or `unknown` for tracks without a release date) makes a playlist
of that decade's tracks, named like "Favourites: 1990s" unless `--name` is
given; as elsewhere, it is only created with `--apply` (`--public` makes it
public).

```sh
# Split a playlist into one playlist per decade (dry run, then --apply)
npm run dev -- split --playlist 12345678 --by decade
npm run dev -- split --playlist 12345678 --by decade --apply

# Your favourites by their ten most-saved artists, the others left out
npm run dev -- split --favourites --by artist --top 10 --no-rest --apply

# A long playlist into parts of at most 90 minutes, named "Road Trip 1", ...
npm run dev -- split --playlist 12345678 --by length --minutes 90 --name-template "Road Trip {n}" --apply
```

`split` takes one source, `--favourites` or `--playlist <id or link>`, and
`--by` one of `decade`, `genre`, `artist`, `year-added`, `quality`, `length` or
`count`. It lists the playlists it would make, each with its number of songs
and its length (hours:minutes), and only makes them with `--apply`; the source
is only read, and every new playlist is private unless you pass `--public`.
Within a playlist the songs keep the order they have in the source, repeats
included.

- `--by artist` makes a playlist for each of the `--top N` artists with the
  most songs (10 by default, up to 50), then one called "Other artists" for all
  the rest; `--no-rest` leaves those songs (and any with no artist) out, and
  says how many.
- `--by year-added` uses the year a song was added to the playlist, or
  favourited.
- `--by quality` makes up to three: hi-res, CD quality and other quality. A
  song's quality comes from its bit depth and sampling rate where the service
  gives them (Qobuz), else from the service's quality tier (TIDAL: hi-res,
  lossless counted as CD quality, lossy as other). Spotify tells nothing of
  quality: there a quality split makes nothing and says so.
- `--by length --minutes N` and `--by count --tracks N` cut the playlist, in
  order, into parts of at most N minutes (1 to 1440) or N songs (1 to 10000).
- Songs that cannot be placed (no release date, genre, date added or quality)
  go into a last playlist of their own, "Unknown decade", "Unknown genre",
  "Unknown year" or "Unknown quality", and the report says how many. Only Qobuz gives a genre: on TIDAL and
  Spotify a genre split makes nothing and says so.
- Local files (on Spotify) are left out of every split, and the report says
  how many: a service cannot add them to a playlist.
- Each playlist is named "<source name>: <part>" (as "Favourites: 1990s");
  `--name-template` sets another, with `{name}` for the source's name, `{part}`
  for the part's and `{n}` for its number from 1. It needs `{part}` or `{n}`,
  and no two playlists may end up with the same name.
- A split makes at most 50 playlists (choose fewer artists or longer parts),
  and more than 20 need `--yes` as well as `--apply`. With `--apply` it lists
  each playlist it made, with its id and number of songs. If one fails, the
  ones already made stay, the report names what failed, and the command exits
  with status 1; running it again would make every playlist again, so to start
  over undo the split first (`crosstune undo --apply`). The whole split is one
  entry in [History](#history-and-undo), and one undo deletes every playlist
  it made.

```sh
# Report better-quality releases and unplayable tracks in your favourites
npm run dev -- upgrade --favourites

# Check one playlist, or every playlist, and make the changes
npm run dev -- upgrade --playlist 12345678 --apply
npm run dev -- upgrade --all-playlists --remove-unplayable --apply
```

`upgrade` looks at each track below the best quality Qobuz streams (24-bit /
192 kHz) and searches Qobuz by its ISRC for another release of the *same
recording* that is streamable and of strictly higher quality (bit depth, then
sampling rate), proposing the best. Search results count only if their ISRC
really matches; tracks without an ISRC, or of unknown quality, are skipped and
counted. `--allow-signature-match` also accepts a release with the same
normalised artist and title (as the deduplicator matches), flagged as "same
song, maybe a different recording".

Tracks Qobuz marks as no longer streamable get a streamable replacement too:
the same recording first, else the same song (flagged). With no replacement
they are left alone, or removed with `--remove-unplayable`.

Like `deduplicate`, `upgrade` only **reports** unless `--apply` is given. In
favourites the replacement is added and the old track removed; in a playlist the
replacement is added, and only once it is confirmed in the playlist is the old
entry deleted and the replacement moved into its place. The move uses an
undocumented Qobuz call; if it is refused, the replacement stays at the end of
the playlist and the command says so. A run makes at most 600 searches
(unplayable tracks are checked first); tracks beyond that are reported as not
checked.

```sh
# Export favourite tracks as CSV to a file
npm run dev -- export --favourites --out favourites.csv

# Export a playlist as M3U
npm run dev -- export --playlist 12345678 --out mix.m3u

# Back up your whole account (favourites and playlists) to a JSON file
npm run dev -- export --account --out qobuz-backup.json

# Every playlist to its own CSV file in ./playlists
npm run dev -- export --all-playlists --out-dir playlists --format csv

# Without --out the content goes to stdout; pair it with --loglevel warn so
# sign-in progress does not end up in the piped file
npm run dev -- --loglevel warn export --playlist 12345678 --format m3u > mix.m3u
```

`export` sources are `--favourites`, `--favourite-albums`, `--favourite-artists`,
`--playlist <id>`, `--all-playlists`, or `--account` (a full backup). `--format`
is one of `json`, `csv`, `text` or `m3u` (inferred from `--out`'s extension when
omitted, else `json`); a backup is always JSON. CSV and plain text carry a single
collection; M3U carries tracks only; JSON is lossless and the only format for a
whole-account backup. In CSV, a field that starts with `=`, `+`, `-` or `@`
(or a tab or carriage return) is written with a leading apostrophe so a
spreadsheet does not run it as a formula; crosstune's own `import` strips it
again. In M3U and text, line breaks in a title become spaces.
`--all-playlists` needs `--out-dir <dir>` (created if
missing) and writes one file per playlist, named after it: characters that are
not allowed in file names become `_`, and playlists with the same name get
" (2)", " (3)", ...

```sh
# Preview importing a hand-written track list into favourites (dry run)
npm run dev -- import --favourites tracks.txt

# Actually add them, matching each "Artist - Title" line to Qobuz
npm run dev -- import --favourites tracks.txt --apply

# Import a CSV into a new playlist
npm run dev -- import --new-playlist "From CSV" songs.csv --apply

# Import a Spotify playlist exported with Exportify (recognised from its header)
npm run dev -- import --new-playlist "From Spotify" "My Spotify Playlist.csv"

# A list of titles only: take the first song of each title too, unseen
npm run dev -- import --new-playlist "Titles" titles.txt --apply --accept-likely

# Restore a whole-account backup
npm run dev -- import --account qobuz-backup.json --apply
```

`import` targets are `--favourites`, `--favourite-albums`, `--favourite-artists`,
`--playlist <id>` (an existing playlist), `--new-playlist <name>`, or `--account`
(restore a backup). The format is recognised from what is in the file (see
[Files from other tools](#files-from-other-tools)), else inferred from the
filename, unless `--format` is given (`json`, `csv`, `text`, `m3u`, `spotify`,
`apple-xml`, `apple-text`, `shazam`, `tunemymusic` or `soundiiz`). Each entry is resolved to a
Qobuz item by its id when the file carries one (JSON always does; CSV and M3U
can); else, for a track with an ISRC, by searching Qobuz for that ISRC (the same
recording); otherwise by searching for the artist and title and best-matching.
A track line with a title but no artist is never guessed from its title: it is
matched by its ISRC, otherwise it is a line **to check**, offered the songs
with that title (up to five, those on the line's album first; another version,
such as a live one, is a different song unless the line names it). The report
lists each with a `?` and its first song; it is left out unless
`--accept-likely` (as for `copy`) takes that first song, unseen -- the web UI
lets you choose among them instead. A title nothing has is listed as unmatched
("no artist given"). An
artist line is taken only when a search result has that name (ignoring case,
accents and spacing, then punctuation). The report says how many matched each
way; entries that match nothing are listed, and so is one whose search failed
("(could not be looked up)"), while the rest carry on. Like `deduplicate`, `import` only resolves and **reports** unless
`--apply` is given. Restoring a backup adds each playlist's songs in order
(repeats included), reads the playlist back, and reports how many arrived and
which songs did not (a song the service no longer offers, say). A backup holds
the songs of the playlists you own or share in; one you only follow is listed
by name, not restored, and counted in the report.

**A scheduled backup.** crosstune can write that backup for you, for every
service you are signed in to, into a folder on this computer:

```sh
npm run dev -- backup                      # what is set, and what the last run did
npm run dev -- backup set --dir ~/crosstune-backups --keep 14 --every day --at 04:00
npm run dev -- backup set --every week --weekday 1 --at 03:30
npm run dev -- backup now                  # back up at once, whatever the schedule
npm run dev -- backup off                  # stop; the files stay where they are
```

It runs after the jobs and links of a scheduled pass (`run-due`, or the ticker
in `serve`), once a day at 04:00 unless you say otherwise, and at the next pass
if the computer was off at the time. Changing the schedule moves the next run to
it (after a failure, a retry that comes sooner is kept). There is one file per
service per day, `crosstune-<service>-YYYY-MM-DD.json` (by the UTC date), the
same file `export --account` writes and `import --account` restores.

A backup holds your favourite tracks, albums and artists, and the playlists you
own or share in (collaborative ones), each with its songs in order, its
description and, where the service says, whether it is public. Playlists you
only follow are listed by name, and a restore leaves them out and says how many.
It does not hold when each favourite was added (so a restore cannot put back
the order you added them in), covers, or whether a playlist is collaborative;
nor Spotify's visibility, which its reads do not tell, so Spotify playlists
restore private. The files are plain JSON, not encrypted: they hold your private
playlists' names and descriptions and your account's id, so a folder that a
sync service copies sends them off this computer.

A backup that is the same as the newest file of its service (apart from its
timestamp) is not written. The newest 14 of each service are kept (1 to 365);
older ones are removed only when a new one is written, only files named like
these, and never the one just written (one dated after today, from a clock that
ran ahead, goes first). A file is written whole or not at all, owner-only
(0600). The folder is made, private (0700), if it is not there, but its parent
must exist: a folder on a disk that is not connected is an error, not a new
folder where the disk would be. Each file names its account, and a folder holds
the backups of one account per service: after you sign in to another account,
that service's backup fails with "This folder holds another TIDAL account's
backups; choose another folder for this account." It only reads your accounts.
A service that could not be reached is told in the result and does not stop the
others: a backup in which only some services failed counts as done for
scheduling, and only one in which all failed is tried again, with the back-off
managed playlists use. A failure is told once it has happened twice in a row, as
one standing notice of the *failures* group (see
[Notifications](#notifications)): for the whole backup, or naming the services
whose backup failed while the others worked. What it last did and when it is
next due is kept in `upkeep-state.json`.

#### Files from other tools

*How to get it* is how each tool describes its own export; it was not checked
here against a fresh export from each tool (only Soundiiz's sample file was
read).

| Format (`--format`) | What the file is | How to get it | Carries |
| ------------------- | ---------------- | ------------- | ------- |
| `spotify` | An Exportify CSV | [Exportify](https://exportify.net), below | ISRC; one list |
| `apple-xml` | Apple Music / iTunes library or playlist, as XML | Music: File > Library > Export Library... (or File > Library > Export Playlist..., choosing XML) | No ISRC; every playlist of a library |
| `apple-text` | An Apple Music playlist as text (or that file re-saved as a CSV) | Music: File > Library > Export Playlist..., choosing Text Files | No ISRC; one list |
| `shazam` | Your Shazam library as CSV | The CSV from the library page at shazam.com | No ISRC; one list |
| `tunemymusic` | A TuneMyMusic export | TuneMyMusic's export to a file | ISRC; every playlist in the file |
| `soundiiz` | A Soundiiz export | Soundiiz's export to a file | ISRC; one list |

Without `--format` (and on the page, with the format on *Detect from file*)
a file is recognised from its content (its first 64 KB), whatever it is called:
a `.txt` or `.csv` that is a Soundiiz export is read as one, and so is an Apple
Music text export that a spreadsheet re-saved as a comma or semicolon CSV. Only
when the content tells nothing is the extension used (`.json`, `.csv`, `.txt`,
`.m3u`, `.xml`). `--format` wins, except that a file given as `csv` or `text`
that is in a tool's own shape is read as that tool's (as Exportify files always
were); the printed plan's `Read as: ...` line, and the line under the page's
format choice, say so.

A file that holds several lists (a library XML, a TuneMyMusic file) is read
whole, every song once in the file's order, unless you name one:
`import --favourites Library.xml --list "Road trip"`. A library XML is read as
every song in the library (a file exported from one playlist, as that playlist,
in its order). On the page a *Which list* choice appears whenever there is a
choice -- two lists or more, or a library with one playlist -- starting with
*The whole library (N songs)* for a library (*All of them (N songs)* for another
file), N being what reading everything gives; the printed plan says the same:
`It holds 2 lists (Morning, Evening); everything in it was read: 4 songs.`. A
list with no name is called by its TuneMyMusic *Type* (`Favorite`), else
`(unnamed)`, and lists of the same name become `Road trip (2)`, `Road trip (3)`;
`--list` and the page take those names. `--list` is refused for `json`, `csv`,
`text`, `m3u` and `spotify`, for a file of one list, and with `--account`.
Songs are matched by ISRC where the file has one, else by artist and title, as
above. Shazam lists each time a song was recognised: one recognised twice is
read once. These formats hold tracks, so they go to favourite tracks or a
playlist; the page refuses them for favourite albums or artists before sending
anything.

Left out of a library XML: podcasts, films, TV programmes, music videos, voice
memos and books (they are not songs). A large library XML is reduced in the page
to its songs before it is sent; a request the server would refuse (about 31 MB,
as sent) is not sent, and the page says so (for a whole library, asking you to
choose one list).

Text is read as UTF-8 or UTF-16 (with or without a byte-order mark). A file that
is mostly UTF-8 with a stray invalid byte stays UTF-8, the byte shown as `�`.
Anything else is read as the Windows or the old Mac encoding, whichever reads
more like names (fewer symbols where letters belong, rare letters, capitals
straight after small letters); that is a guess, and it can be wrong for a file
whose only letter beyond ASCII is a single capital (`Œuvre`, `Ólafur`), or
whose only such character is a dash between two letters (`Jay–Z`). A
TuneMyMusic file without its `Playlist name` and `Type` columns is taken for an
Exportify one. The readers go by column *names*, not positions, so a tool adding
or reordering columns does not break them; they were built from the tools'
published file shapes (Soundiiz's sample file was read; the others were not
checked against a fresh export from each tool).

**From Spotify:** export the playlist with [Exportify](https://exportify.net)
and import the CSV into favourite tracks or a playlist. Its header ("Track
Name", "Artist Name(s)", "Album Name", "ISRC", ...) is recognised whatever the
column order, so `--format spotify` is only needed when the file does not end in
`.csv`. Each track is matched by its ISRC first -- preferring a release Qobuz
can stream, then the album named in the file, then the highest quality -- and,
when the ISRC is missing or not on Qobuz, by its first artist and title (a
"feat." credit in the title is ignored, and "Song - Live" matches Qobuz's
"Song" in its Live version).

```sh
# What your favourite artists released in the last 30 days (report only)
npm run dev -- new-releases

# Since a date, from a playlist's artists, live albums too
npm run dev -- new-releases --since 2026-10-01 --playlist 123456 --include albums,eps,live

# Put the last two weeks' releases in a new playlist, or in your favourite albums
npm run dev -- new-releases --days 14 --name "Fresh" --apply
npm run dev -- new-releases --days 14 --favourite-albums --apply
```

Options for `new-releases`: `--since <YYYY-MM-DD>` or `--days N` (the window,
up to today; default the last 30 days), `--playlist <id>` (that playlist's
artists, most frequent first, instead of your favourite artists), `--include`
(comma-separated `albums`, `eps`, `live`, `compilations`; default
`albums,eps`), `--exclude-artist <name>` (that artist is not checked),
`--exclude-album <term>` (matching releases are not listed) and
`--exclude-track <term>` (left out of a new playlist), and a destination:
`--name <name>` (a new playlist, with `--public` to make it public) or
`--favourite-albums`. It lists the releases newest first and, like `import`,
only **reports** unless `--apply` is given with a destination. A new playlist
takes each release's tracks in album order, release after release as listed.
Hidden from the list: releases already among your favourite albums (any
edition), and reissues of older albums -- a release whose version or title
says "Remastered", "Anniversary", "Expanded", "Reissue" or "Legacy Edition", or
an album the artist first released before the window. Editions of one new album
(standard and deluxe, CD and hi-res) are listed once, the best quality. At most
200 artists are checked per run (the rest are reported as skipped). The
releases come from `artist/getReleasesList`, the undocumented endpoint the Qobuz
web player uses.

#### Library health

```sh
# What wants tidying (reads only)
npm run dev -- health
npm run dev -- health --json > health.json

# Make a playlist of the favourite songs that are in no playlist (dry run, then --apply)
npm run dev -- health --orphans-playlist
npm run dev -- health --orphans-playlist --name "Loose songs" --public --apply

# Add the albums to your favourites (not the compilations), or follow the much-saved artists
npm run dev -- health --favourite-albums --apply
npm run dev -- health --follow-artists --apply
```

`health` reads your favourites and your own playlists once and reports, each
with its full count (the printed report and the page show the first lines or items of each):

- favourite songs that are in none of your playlists;
- albums with 3 or more of your favourite songs but not in your favourite
  albums (with how many songs the album has, for the 50 albums with the most
  saved songs; the rest are listed without a total); an album whose favourite
  songs are by several artists is listed as by Various Artists (a compilation);
- artists you follow none of whose songs you have saved;
- artists with 5 or more songs across your favourites and playlists whom you do
  not follow;
- albums that are in your favourite albums in two editions;
- empty playlists;
- playlists that are nearly the same: each with at least 5 songs, and 90% of
  the smaller one in the other (the same songs makes them identical). A song
  that is in more than 50 of your playlists does not by itself make two
  playlists candidates; it still counts in what they share.

Only your own playlists are read and judged (a playlist is yours when it names no
owner, you are the owner, or it is collaborative); playlists you follow
are counted and named, not read: the report says so above the loose songs, as
songs that are only in a playlist you follow are listed as in no playlist. The same song on two releases counts as one,
matched as Combine matches songs (by id, ISRC, or artist and title with the
version). A playlist or an album that cannot be read is named and left out of
the findings, and the report still finishes. `--json` prints the report as
JSON, with `orphans.trackIds`, `partAlbums.albumIds` (every album but the
compilations, which are marked `various`) and `unfollowedArtists.artistIds`
holding every id for the fixes, and `followed` naming the playlists you follow
(see [Output](#output)).

At most one fix flag. Without `--apply` it prints only that finding and what it
would do; with `--apply` it does it: `--orphans-playlist` creates a playlist of
all the loose songs (named "Favourites in no playlist" unless `--name` is
given, `--public` makes it public), `--favourite-albums` adds the albums to your
favourite albums, leaving out the compilations (it says how many it left out;
add those from the page, where each album can be ticked), and
`--follow-artists` follows the artists (an artist without an id from the
service cannot be followed and is skipped). The albums and artists are sent in
batches of 500; if one fails, the error says how many were added before it.
Each fix is one [History](#history-and-undo) entry that can be undone; nothing
is deleted. `--name` and `--public` go with `--orphans-playlist` only, and
`--apply` needs a fix flag, else the command exits with an error. When some of
your playlists could not be read, the fix flags say so first, and
`--orphans-playlist --apply` is refused (exit status 1, nothing created): the
loose songs may be in a playlist that was not read.

#### History and undo

```sh
# The latest changes, newest first (id, time, what, +added/-removed)
npm run dev -- history
npm run dev -- history --limit 50

# What undoing the latest change would do (report only), then do it
npm run dev -- undo
npm run dev -- undo --apply

# Undo a particular entry, by the id `history` shows
npm run dev -- undo 9f0dce48 --apply
```

**What is recorded.** Every change any tool makes to your account, from the
CLI or the web UI: playlists created (and deleted, by undo), tracks added to
and removed from playlists, entries moved, and tracks, albums and artists added
to or removed from your favourites. Recording sits underneath the tools, in the
Qobuz client itself, so no tool can skip it. Each command, or each save in the
web UI, is one entry with a label ("Created Road Trip with 15 tracks",
"Removed 12 duplicates from Favourites", "Upgraded 4 tracks in Late Night"),
the tool, where it ran and when. An action that fails part-way still records
what it did change. Dry runs change nothing and record nothing.

To be able to reverse a change, recording reads a little more: a playlist is
read back after tracks are added to it (to learn the new entries), and read
before tracks are removed from it (to keep each removed track and its
position). A removal or deletion whose playlist cannot be read first is not
made.

**Where, and for how long.** In `$XDG_CONFIG_HOME/crosstune/history.jsonl`
(usually `~/.config/crosstune/`), beside the session, readable by you only.
It is a JSON Lines file, one record per line, only ever appended to; undoing
appends a marker rather than editing the entry. The last 200 entries, up to 90
days old, are kept; older ones are dropped the next time something is written.

**What undo does.** For each playlist an entry touched, undo removes the
entries it added (by their entry ids, so copies of the same track you added
yourself are left alone; Spotify has no ids for a playlist's entries, so there
undo goes by the song and the place the change left it, and touches nothing
when it cannot tell which copy was the change's), puts the tracks it removed
back in their old positions and the ones it moved back where they were, and deletes a playlist the
entry created if it still holds only what the entry put there (otherwise it
removes just those tracks and keeps the playlist). A song is never taken out of
where a change put it if it could not be put back where it was. Changed playlist
names, descriptions and visibility are set back. Favourites it added are removed and favourites
it removed are added back. `undo` without an id picks the latest change that is
neither undone nor itself an undo, so running it again walks back through your
history. The undo is recorded as an entry of its own ("Undid: ..."), which can
in turn be undone to redo the change. A step that fails is reported and the
others still run; the entry then stays open, and undoing it again does only
what is left, without putting anything back twice. Once every step has gone
through, the entry cannot be undone again. Undoing entries one after another
works however they overlap: an earlier entry follows the songs a later undo
put back.

Undoing an entry that is not the latest is allowed; you are warned when later
entries touched the same playlist or favourites, since undo then cannot always
restore exactly what it found.

**What undo cannot restore.**

- Anything done outside crosstune: edits in the Qobuz apps are not recorded,
  and a playlist's name or description changed elsewhere stays changed.
- Tracks already gone: added tracks you have since removed are skipped (and
  listed), and a playlist deleted since cannot have its changes undone.
- Tracks Qobuz no longer streams cannot go back into a playlist (Qobuz ignores
  the request); undo says how many did not.
- Favourites come back as newly added, so their "date added" order is not the
  original one.
- Old positions assume the rest of the playlist is as the entry left it; after
  other changes, tracks go back at the same index, which may now be a different
  spot. If a move fails, the tracks stay at the end of the playlist (and undo
  says so).
- Reorderings recorded before crosstune kept what reversing them needs are
  reported, not reversed.
- A deleted playlist (undoing an undo) comes back as a new playlist, with a new
  id and link.

In the web UI, **History** (in the top bar) lists the entries by day with
their `+`/`-` counts; **Undo** first shows exactly what will be reversed, with
any notes and warnings, and only acts on confirmation. Undone entries are
dimmed. The home page shows the latest change with links to undo it or open
the history. With `--json`, `history` prints `entries` and `undo` prints
`entry`, `plan` (`steps`, `notes`, `warnings`), `applied` and `result`.

#### Managed playlists

A managed playlist is a *job*: a saved recipe crosstune refreshes on a
schedule. Its recipe is the new releases of some artists -- listed by name or
link, your favourite artists, or a playlist's artists -- optionally with each
one's top similar artists (a list kept for 30 days, then looked up again), and
a window:

- `--window last-days:30` -- released in the last 30 days (the default); older
  releases drop out of the playlist as they age;
- `--window since:2026-01-01` -- everything since a date; the playlist only grows;
- `--window latest:2` -- each artist's 2 newest releases, whenever they came out.

Reissues and remasters are left out as in [New releases](#commands); releases
already in your favourite albums are kept unless `--hide-favourites`.
`--max-releases`, `--max-tracks` and `--fit <minutes>` cap the playlist.

```sh
# Preview, then save: creates the playlist and fills it straight away
npm run dev -- jobs create new-releases "Air" "Bonobo" --similar 3 --name "New from my artists"
npm run dev -- jobs create new-releases "Air" "Bonobo" --similar 3 --name "New from my artists" --apply

# Your favourite artists, refreshed every Friday at 07:30
npm run dev -- jobs create new-releases --favourites --every week --weekday fri --at 07:30 --name "Fresh" --apply

npm run dev -- jobs                      # list them, with the last and next run
npm run dev -- jobs run <id> --dry-run   # what the next refresh would change
npm run dev -- jobs run <id>             # refresh now
npm run dev -- jobs pause <id>           # and: resume, show, remove [--delete-playlist]
```

**Your edits.** By default (`--edits respect`) a refresh only touches the tracks
it added: a track you remove from the playlist is remembered and never added
again, and a track you add yourself is never removed. (Spotify has no ids for
a playlist's entries, so there a refresh knows its own copies by when each was
added; a copy it cannot tell from one of yours counts as yours.) With `--edits mirror`
every refresh resets the playlist to exactly the recipe. Each refresh is one
[history](#history-and-undo) entry; undoing one counts as removing its tracks.

**Running on a schedule.** Refreshes happen whenever crosstune runs the jobs
that are due -- either from your system's scheduler, every 15 minutes:

```sh
npm run build
node dist/cli.js schedule print --systemd   # or --cron, --launchd, --windows
```

prints a ready-to-install snippet that calls `crosstune run-due` (which only
does something when a job is due); or from `crosstune serve`, the web UI
plus a ticker, for a machine that stays on (`serve --no-open --port 8080` on a
server). A refresh missed while the computer was off or asleep runs once when
it is back. `run-due` never opens a browser: if the session has expired, jobs
stop until you run `crosstune login` again (on a machine without a browser,
`login --print-url` prints a link to open on any device; paste back the address
you end up on). On a headless server, reach the web UI through an SSH tunnel:
`ssh -L 8080:127.0.0.1:8080 server`, then open `http://127.0.0.1:8080`.

When something is scheduled, a scheduled pass notes the time it ran in
`last-pass.json` (at most every five minutes, and not when nothing is scheduled),
so that [`doctor`](#checking-your-setup) can tell whether passes are running.

**Safety.** If anything cannot be read during a refresh (an artist, an album),
the refresh adds what it can and removes nothing. If you delete a managed
playlist in Qobuz, its job pauses; `jobs resume <id>` makes a new playlist.
Failures retry after 15 minutes, 1 hour, then 6 hours. The jobs live in
`jobs.json` beside the session (with `jobs-state/` and the run log
`jobs-runs.jsonl`); an invalid hand edit to one job is reported (and kept as
written, for you to fix) while the others keep running, and a job whose state
file cannot be read is skipped rather than started over. A refresh that fails
part-way picks up where it stopped on the next run. Feeds check at most 1,000
artists (with similar ones); past that, nothing is removed.

**Other sources.** Besides new releases, a managed playlist can be filled by:

```sh
# Combined: kept in sync with two playlists and your favourites
npm run dev -- jobs create combined 1234 5678 favourites --name "Road trip mix" --order shuffle --apply
# Follow a playlist (any you can open, e.g. a Qobuz editorial one) -- or archive it, keeping what it drops
npm run dev -- jobs create follow https://play.qobuz.com/playlist/9876 --archive --name "Editors' picks, kept" --apply
# Smart: hi-res favourites added in the last 30 days, newest first
npm run dev -- jobs create smart favourites --hires --favourited-within 30 --order newest-favourited --name "New in hi-res" --apply
# Smart: your favourites without explicit songs or live versions, and not already in playlist 1234
npm run dev -- jobs create smart favourites --explicit none --title live --not-in 1234 --name "Clean, new to me" --apply
# Smart: the rules from a file (any and not groups), the favourites and a playlist as the sources
npm run dev -- jobs create smart favourites 5678 --rules rules.json --name "Mellow" --apply
# Discovery radio: each week 10 artists like these you do not follow, 3 tracks each
npm run dev -- jobs create discovery "Air" "Bonobo" --artists-per-rotation 10 --tracks-per-artist 3 --name "Radio" --apply
```

Combined takes `--mode merge|only-first|common`, `--order
sequential|interleave|shuffle|spread`, `--keep highest-quality|first` and
`--exact-ids-only`, like [Combine](#commands); with `only-first` or `common`,
a pass that cannot read every input fails and retries rather than guessing.
In a managed playlist `shuffle` is the order that stays put as tracks come and
go. `spread` (a shuffle with no artist twice in a row where the songs allow it)
gives the same order for the same tracks and moves little as tracks come and
go, unless one artist has much of the playlist, when it can be reordered more.
A smart source takes `--order
as-listed|newest-favourited|newest-release|by-artist|shuffle|spread`, the last
two as above.

**Smart rules.** A song joins a smart playlist when it meets every rule.
`--hires`/`--cd`, `--decades 1990s,2000s`, `--genres jazz,soul`,
`--favourited-within DAYS` and `--min-length`/`--max-length M:SS` are as
before. The newer rules are:

- `--explicit only|none`: only songs marked explicit, or only songs not. TIDAL and Spotify say so for each song; for Qobuz crosstune reads the track's
  parental warning (this has not been checked against the live service). A song
  the service says nothing about matches neither `only` nor `none`. If a
  service gives the flag for none of its songs, a smart playlist with an
  explicit rule does not refresh in that pass (it fails and says so): the rule
  would match nothing and the pass would empty the playlist.
- `--released-within DAYS`: released in the last DAYS days. A release date
  that is only a year or a month counts as the first day of it; a song with no
  release date never matches.
- `--added-within DAYS`: added to the playlist it is read from in the last DAYS
  days (for the favourites, when you favourited it). A song with no added date
  never matches.
- `--in <playlist|favourites>` and `--not-in <playlist|favourites>`: also in,
  or not in, one of these playlists (an id, a link or `favourites`). Repeat the
  flag to name more; the song needs to be in any of them (`--in`) or in none of
  them (`--not-in`). The same song counts as in the playlist by id, ISRC, or
  artist and title, as in Combine.
- `--title <term>` and `--album <term>`: the title (with its version, so
  `live` finds "Song (Live)") or the album has any of the terms. Terms are as in
  the exclusion filters: a plain term matches whole words, `/pattern/` is a
  regular expression. Repeat the flag for more terms.

Two kinds of group take other rules, so "this or that" and "not this" can be
said. `any` holds when at least one of its rules does; `not` holds when its one
rule does not. They go in a JSON file given with `--rules <file>`, which holds
the whole list of rules (all of which must hold) and replaces the rule flags:
give one or the other. The inputs, `--order`, `--never-list` and the shared
options still apply. The file is read and checked before anything is signed in.

```json
[
  { "type": "any", "rules": [
    { "type": "genres", "genres": ["Jazz", "Soul"] },
    { "type": "decades", "decades": ["1970s"] }
  ] },
  { "type": "not", "rule": { "type": "title", "terms": ["live", "/remaster(ed)?/"] } },
  { "type": "not-in", "inputs": [{ "type": "playlist", "playlistId": "qobuz:1234" }] }
]
```

`not` is plain negation, so it includes every song the rule does not match,
including songs the rule knows nothing about: "not released within 30 days"
includes a song with no release date, and "not explicit only" includes a song
the service does not mark either way (use `--explicit none` to leave those
out). Groups nest up to 3 deep, a group holds up to 20 rules, a list holds up
to 10, and an `in` or `not-in` rule names up to 10 playlists. In the page,
the fields cover one rule of each plain kind, and *Leave out artists* is a rule
on artists that only excludes (the first one; it is shown by name, one per
line, and saving writes it back as one rule). Anything else (groups, `in` and
`not-in`, a rule on artists that includes some, a second rule of a kind) is in
the box *Advanced rules (JSON)*, where Preview checks it and says where it is
wrong. If a playlist an `in` or `not-in` rule names cannot be read, the smart
playlist does not refresh in that pass (it fails and tries again at the next)
rather than guess which songs belong. If that playlist was deleted, the rule
has to be edited or removed.

Discovery
keeps the same picks all week (or day, `--rotation day`), skips songs in your
favourites (`--keep-favourite-tracks` to include them) and does not repeat a
track for 8 rotations (`--avoid-repeats N`). A source may read other managed
playlists (a combination of two feeds, say): they run first. A source cannot,
through others, read back its own playlist.

**The never-list.** A managed playlist follows your
[never-list](#settings-and-the-never-list) only where you say so: the setting
`never-in-managed` (off by default) turns it on for all of them, and a playlist
with a new-releases, smart or discovery source can say `--never-list apply` or
`--never-list ignore` for itself. Where one follows it, in a playlist that
respects your edits the songs crosstune itself added go at the next pass and
the songs you added stay; a strict mirror equals its source, as always, so
there a song you added by hand goes too, never-list or not. A discovery
playlist keeps its current picks until its next rotation, and similar artists
are looked up again only every 30 days, so an artist taken off the list can take
that long to come back among them.

**Similar artists.** A new-releases or discovery playlist that takes similar
artists asks the source saved under *Similar artists from*
([Defaults](#defaults)); the list is kept 30 days. When the chosen source
cannot be reached at a refresh (it is off, not connected or failing), the
playlist keeps the list it had and the run says so as a notice, once and then
every 7 days by default (a [preference](#preferences)) while it lasts, unless that playlist's `--notify` is `off`. It
never turns to another source.

**Notifications.** When you have a [notification](#notifications) channel, a
managed playlist's changes and failures are in each scheduled pass's message.
`--notify failures` tells you only of its failures (not its changes) and
`--notify off` of nothing; `--notify changes`, the default, is everything. The
web form calls it *Tell me about*; `jobs` says "tells you of failures only" or
"tells you nothing" on the job's line.

**Your own playlists.** `--into <playlist>` gives a source to one of your
playlists instead of making a new one. Tracks already in it count as yours, so
nothing you put there is ever removed; strict mirror is only for playlists
crosstune made. Removing such a job never deletes the playlist.

**Tidy-ups.** Any managed playlist -- and any of your playlists, and your
favourites -- can be tidied on a schedule:

```sh
npm run dev -- jobs create tidy 1234 --dedupe --repair --apply           # one of your playlists
npm run dev -- jobs create tidy favourites --upgrade=weekly --suggest --apply
npm run dev -- jobs create combined 1234 5678 --name "Mix" --dedupe --upgrade --apply
```

| Tidy-up | Does | Default cadence |
| ------- | ---- | --------------- |
| `--repair` | replaces tracks that stopped playing with another copy (`--repair-remove`: removes them when there is none) | weekly |
| `--upgrade` | swaps tracks for a better-quality copy of the same recording, a few hundred searches a pass, each track re-checked after 90 days | monthly |
| `--dedupe` | removes extra copies of a song (`--dedupe-keep`, as in [Deduplicate](#commands); default best quality, then first added) | every pass |

Give a cadence as `--upgrade=weekly` (`every-pass`, `weekly`, `monthly`). Each
pass refreshes the source first, then runs the tidy-ups that are due. A tidy-up
and the source never undo each other: the source treats an upgraded or
de-duplicated track as the one it wanted. Tidy-up changes are in the
[history](#history-and-undo) with the rest of the pass; one you put back by
hand (or by undo) is left alone from then on.

**Suggestions.** With `--suggest` a tidy-up changes nothing; what it finds waits
for you:

```sh
npm run dev -- jobs suggestions <id>             # list them, with their keys
npm run dev -- jobs accept <id> upgrade:123>456  # or --all
npm run dev -- jobs ignore <id> --all            # never suggested again
```

Qobuz cannot swap a favourite in place: an upgraded or repaired favourite is
added anew and the old one removed, so the Qobuz app lists it as recently
added. crosstune keeps the original date, and its smart playlists and
first/last-added duplicate checks use that one.

**Digest.** What the scheduled passes did lately, for managed and linked
playlists together, read from the run log:

```sh
npm run dev -- jobs digest              # the last 7 days
npm run dev -- jobs digest --days 30    # 1 to 90
```

```text
The last 7 days

Failing mix: 3 passes, +2 songs; 2 failed (still failing)
Paused mix: 3 passes, +1 song; 1 failed; paused
Both ways: 6 passes, +2 songs; in conflict
Big mix: 6 passes, +30 -6 songs, 2 replaced
Small A: 6 passes, +18 songs
Small B: 6 passes, +6 songs
Waiting mix: 1 pass, +4 songs; 3 suggestions waiting
Deleted mix: 1 pass, +1 song
Settled since: 6 passes, +1 song; was in conflict

3 more ran with nothing to report.

In all: 12 playlists, 56 passes, +65 -6 songs, 2 replaced, 3 failed, 2 in conflict.

Needs attention:
- Failing mix has failed 3 times in a row; see crosstune for why.
- Paused mix is paused: its playlist was deleted or cannot be read. Resume or remove it in crosstune.
```

A line is a playlist, with how many passes it had in the period, the songs
added and removed (`+12 -3 songs`; songs a tidy-up removed are counted in the
removed number), the songs replaced by a tidy-up (`replaced`), songs you left
out by ignoring a suggestion (`kept out`), and then where its latest pass left
it: how many passes failed, with `(still failing)` while the latest one did;
`paused` while the latest pass paused it; `in conflict` for a linked playlist
whose copies disagreed at its latest pass, or `was in conflict` for one
settled since; and the suggestions its latest pass left waiting (`suggestions
waiting`). Playlists whose latest pass failed or paused them come first, then
those in conflict, then by the number of songs changed, then by name. A
playlist that ran and has nothing to report is counted in the closing "ran
with nothing to report" line, not listed; if no pass ran at all, it says so. A
playlist deleted or renamed since is shown under the name of its latest pass.
After the totals, `Needs attention` lists what a pass would also tell you as a
problem that lasts (failing or paused playlists, a sign-in, a conflict,
suggestions waiting, a failing backup). The run log keeps 90 days by default (a
[preference](#preferences)) and the
latest 5,000 passes, so on a very busy setup it may not reach back the whole
period: the digest then starts from the first pass it has and says so (`the
log goes back to ...`, a day in your computer's time zone). It only reads:
nothing is changed.

In the web UI, *Jobs* opens with a *This week* panel: a line such as "This
week: 12 playlists ran 340 times; +48 -17 songs, 3 replaced." (or "Since
<date>: ..." when the log starts later), then each playlist with something to
report: its name, which leads to its card below (not for one that is gone), and
the same line as above, which says in words whether it is still failing,
paused or in conflict. With more than five, the list is folded under *Show n
playlists*. The panel is the numbers only: what needs attention is on the page
already. It is read again with the managed playlists and after a linked
playlist's *Sync now* or any change to a link. If the digest cannot be read,
the panel is simply not shown.

*The weekly message.* Switch on the weekly summary
(`crosstune notify events digest on`, or *A weekly summary* under
*Settings > Notifications*; it is off until you do) and the
[notification](#notifications) channels get this digest, for the 7 days before,
on the first scheduled pass at or after its day and hour (Monday 08:00 local
time unless you change them under [Preferences](#preferences)): up to 5
lines of what needs attention first (a channel cuts a long message from the
end), then the first 15 playlists, "and k more", and the totals. Its title is
"crosstune: the last 7 days", or "crosstune: since <day>" when the run log
does not reach back that far. When no pass ran in those 7 days it says so, and
is sent only if something needs attention (a sign-in that ended writes no
pass). Switching it on never sends at once: the first one comes at the next
time that day and hour come round. (One exception: if it was switched off and on again while no
channel was set up, a channel added later may get one at once.) If every channel fails it is tried again at a later pass, no
more than once an hour; when two processes pass at once (a scheduler's
`run-due` beside `serve`), only one sends it. It carries playlist names and
counts only: no address, token or error text.

In the web UI, *Jobs* shows a card per managed playlist -- made by
crosstune, yours, or your favourites -- then what manages it: its source,
its tidy-ups, its schedule, its last and next pass, and any suggestions to
accept or ignore (Run now, Preview, Pause, Edit, Delete -- optionally with a
playlist crosstune made). *Manage a playlist* sets one up with a preview;
*New releases*, *Similar artists* and *Combine playlists* have a *Keep this
updated...* button that opens the form filled in.

#### Settings and the never-list

The never-list is the artists, and the words in song or album titles, that
crosstune never adds when it chooses music for you.

```sh
# Show it, and the two switches around it
npm run dev -- settings

# Add artists (the default), song titles or albums; /patterns/ work as in Filters
npm run dev -- settings never add "Drake" "/^the /"
npm run dev -- settings never add --track karaoke "/remix|edit/"
npm run dev -- settings never add --album "greatest hits"

# Take terms off it, or empty it
npm run dev -- settings never remove "Drake"
npm run dev -- settings never clear

# Whether managed playlists follow it, and whether Remove artists offers to add
npm run dev -- settings never-in-managed on
npm run dev -- settings offer-never off

# Leave it out of one run; give one managed playlist its own say
npm run dev -- playlist-from-artists --name "Anything" --no-never-list "Air"
npm run dev -- jobs create discovery "Air" --never-list apply --name "Radio" --apply
```

`never add` and `never remove` take one of `--artist` (the default), `--track`
or `--album` and any number of terms; terms are written as in
[Filters](#filters), an artist term matching the whole name. A term already on
the list is not added twice, and an invalid `/pattern/` is refused before
anything is saved. `settings` alone shows the lists and the switches.

The never-list applies to playlist from artists, playlist from albums, similar
artists, word play and new releases, each of which says so when the list holds
something, and takes `--no-never-list` to leave it out of that run. It does not
apply to copying between services, linked playlists, import, follow and
archive, combine, deduplicate, upgrade or editing a playlist: those keep what
you already have. A managed playlist follows it only where you say so (see
[Managed playlists](#managed-playlists)); `jobs create` takes `--never-list
apply|ignore` for the new-releases, smart and discovery sources, and a
job's line in `jobs` says so when it has one.

`offer-never` (on by default) is the offer that follows Remove artists in the
web UI. `forget <service>` leaves the never-list alone. The lists hold at most
2000 terms of each kind, of up to 200 characters, however they are added.

A `settings.json` that cannot be read at all (not JSON, say, after a hand edit)
is never overwritten. What would have used it stops with a message naming the
file: a tool that chooses music (unless the run ignores the never-list), and a
managed playlist whose source may follow the list, which fails that run while
the other jobs run as usual. A single bad value is left out and reported
(`settings` and the Settings page list it); the next change saved drops it
from the file, and says so.

#### Defaults

Defaults are the answers you would otherwise give each time. They are kept in
`settings.json` (set them here or in *Settings* in the web UI), and apply only
where you could have given the answer yourself.

```sh
# Show them (with the never-list), set them, clear one
npm run dev -- settings
npm run dev -- settings default keep highest-quality,oldest   # one or two strategies; `none` clears
npm run dev -- settings default public on                     # new playlists public; off is the default
npm run dev -- settings default fit 60                        # minutes, 1 to 1440; `none` clears
npm run dev -- settings default service tidal                 # `none` clears
npm run dev -- settings default similar-from lastfm           # where similar artists come from: service (default), qobuz, tidal, lastfm, listenbrainz
npm run dev -- settings default suggest-from listenbrainz     # where Suggest songs asks: lastfm (default) or listenbrainz
npm run dev -- settings default tracks-per-artist 5            # top tracks per artist, 1 to 100 (built in: 10); `none` clears
npm run dev -- settings default suggest-count 40              # songs Suggest songs looks for, 1 to 100 (built in: 25)
npm run dev -- settings default suggest-seeds 250             # songs it asks about: 50, 100, 250, 500 or all (built in: 100)
npm run dev -- settings default new-releases-days 14          # the window of New releases, 1 to 365 days (built in: 30)
npm run dev -- settings default new-releases-include albums,live  # kinds: albums, eps, live, compilations (built in: albums,eps)
npm run dev -- settings default discovery-artists 20          # a new discovery job's artists per rotation, 1 to 50 (built in: 10)
npm run dev -- settings default discovery-tracks 5            # and its tracks per artist, 1 to 10 (built in: 3)

# Say "not this time" for one run
npm run dev -- playlist-from-artists --name "Mix" --private --no-fit "Air"
```

- The tool defaults above (**tracks-per-artist** to **discovery-tracks**) fill
  what a command's flag would otherwise take from the built-in value, and
  the web page's forms start with them. Only two are also used by the server
  when a request leaves the value out: tracks per artist and New releases (its
  days and kinds). A flag or a value sent always wins, and a discovery job already saved keeps its own sizes.
- **keep** is the Deduplicator's chain: `deduplicate` takes it as `--keep`, and
  the web page's two *Keep the* boxes start with it. It is not used by
  `combine`, `backup` or `jobs create` (their `--keep` means something else),
  nor by a tidy-up job, which stores its own.
- **public** adds `--public` to every command that makes a new playlist:
  `playlist-from-artists`, `playlist-from-albums`, `similar-artists` (with
  `--name`, not `--playlist`), `combine`, `stats --decade-playlist`,
  `health --orphans-playlist`, `split`, `word-play` (not with `--add-to`),
  `new-releases --name`, `import --new-playlist` and `jobs create` (a new
  playlist, not `--into` and not a tidy-up). The web forms' *Public* ticks
  start ticked, and so do a new managed playlist's and the playlist editor's
  *New playlist of N songs*.
- **fit** adds `--fit <minutes>` to the same builders and to the web *Fit to
  length* boxes (a length the box does not list is added to it). It is not
  added to `jobs create`: a managed playlist would be trimmed again on every
  pass, so give `--fit` there yourself.
- **service** is for the web page: where a tool that works on one service
  opens when you have not chosen a service in this browser, falling back to
  the first connected if that one is not. A service you chose (a tab while a
  new playlist's tool is open, a *Use ...* link, an address that names one)
  wins over it until the default is changed: saving a different service in
  *Defaults* forgets that choice (but not *All*), and takes effect when the
  page is next loaded. With the page on *All*, a tool that works on one service
  opens on the default service, and the page stays on it afterwards. The
  command line's library commands work on Qobuz only, so it has no effect
  there.

- **similar-from** is where similar artists come from: `service` (the service
  the tool runs on, as before; the default), `qobuz`, `tidal`, `lastfm` or `listenbrainz`. It
  fills the *Similar artists from* select on the Similar artists form, is what
  `similar-artists` uses without `--similar-from`, and is what a managed
  playlist that takes similar artists uses (see
  [Managed playlists](#managed-playlists)). The command line runs on Qobuz
  alone, so with TIDAL saved `similar-artists` stops and says so until you give
  `--similar-from service` or `--similar-from qobuz` for that run.

Note that the three playlist builders (`playlist-from-artists`,
`playlist-from-albums`, `similar-artists --name`) write without an `--apply`
step: with **public** on their playlists are public at once, and with **fit**
set they are trimmed at once. Give `--private` or `--no-fit` to say not this
time; the line that says a playlist was created ends its name with
`(public)` when it is.

A flag you give always wins: `--public`, `--fit` and `--keep` are used as
given, `--private` and `--no-fit` say not this time (`--private` with
`--public`, or `--no-fit` with `--fit`, is refused). Either is accepted
wherever the command takes the flag it declines, even where no default is
added (`jobs create` with `--into`, or a tidy-up), and refused where that flag
would be. When a default is applied, one line on stderr says
so (`Using your saved defaults: --public, --fit 60`); it is left out of
`--json` output. Defaults are never applied to a scheduled pass, an existing
managed playlist, a copy between services, a linked playlist or a restore: those
keep their own values. `settings.json` is read only by a command a default
could apply to as given; if it cannot be read, the command goes on without
defaults and says so on stderr.

In the web UI, saving *Defaults* in *Settings* fills the forms at once, without a
reload. A box you changed by hand is left alone, and a new managed playlist's
form takes the defaults while an existing one shows its own.

#### Sources

*Settings* has a *Sources* area with one section for each of Last.fm,
ListenBrainz and MusicBrainz. Each is off until you turn it on, nothing is sent
to it before that, and none is a place to keep music: they only answer
questions. A source you chose for a tool answers alone; if it is off or fails,
the tool says so rather than turning to another.

#### Last.fm

Last.fm can tell crosstune which artists and songs resemble others, from many
listeners' habits. It is read-only: nothing is scrobbled, loved or written
there, and there is no Last.fm sign-in. It is off until you turn it on, and
nothing is sent to Last.fm before that.

**What it reads and sends.** Crosstune asks for the similar artists of an
artist and the similar songs of a song. What leaves your computer is the names
of the artists and songs asked about, and your username (once, when the pair is
checked). No playlist, account or sign-in of yours goes. The songs and artists
Last.fm names are then found on a real service by the usual matching.

**Getting an API key.** Register a Last.fm API application (the "API accounts"
page of your Last.fm account; any name will do) and note its 32-character API
key and your Last.fm username. Since 1 December 2026 Last.fm answers an API key
only if the account that made it has **Last.fm Pro**; without it every lookup is
refused, and crosstune says so (in *Settings*, `doctor` and the tools) rather
than retrying. Enter both in *Settings*, under *Last.fm*, or:

```sh
npm run dev -- settings lastfm <username> <api-key>   # turn it on (checked with Last.fm first)
npm run dev -- settings lastfm                        # show it: the key's last four characters only
npm run dev -- settings lastfm check                  # ask Last.fm once that the pair still works
npm run dev -- settings lastfm off                    # turn it off, and remove the cache
npm run dev -- settings lastfm clear-cache            # remove the cache, stay on
```

Typing the key on the command line leaves it in your shell's history; the
Settings page does not, and is the better way to enter it. The pair is checked
before it is saved, and kept in `settings.json` (owner-only, as the
notification tokens are). The key is never sent to the page, which sees only
its last four characters, and appears in no error, log line, notice or
`doctor` message. `doctor` has a *Last.fm* line (skipped when it is off or with
`--offline`) that asks Last.fm one question.

**Pace and cache.** At most 4 requests a second are made by each crosstune
process (the web UI's server, or one command), however many tools it is
running; a rate limit or a server failure is retried after 1, 2 and 4
seconds and then reported. A source that fails is never replaced by another.
Answers are cached for 30 days ("Last.fm does not know this", 7 days; both
can be changed, see [Cache](#cache)), so asking about the same names again
costs nothing. The cache is in
`$XDG_CACHE_HOME/crosstune/lastfm/` (usually `~/.cache/crosstune/lastfm/`), not
in the config folder, because it can be fetched again: it is not in backups,
and deleting it loses nothing. `settings lastfm clear-cache`, the *Clear cache*
button and turning Last.fm off all remove it.

#### ListenBrainz

ListenBrainz tells crosstune which artists and songs resemble others, from what
many listeners play together. It needs no account: *Turn on* in *Settings*
(under *Sources*) is enough. It is read-only (nothing is submitted or changed
there), and off until you turn it on.

**An optional token.** A ListenBrainz user token (from your profile's settings
page at listenbrainz.org) is checked before it is saved, and gives higher rate
limits and a faster way to find songs. It speeds up similar *songs* only;
similar artists are found through MusicBrainz either way. The token is kept in
`settings.json` (owner-only), is shown only as its last four characters, and
appears in no error, log line, notice or `doctor` message. If ListenBrainz later
refuses it, the tool stops and `doctor` says to paste a new one.

```sh
npm run dev -- settings listenbrainz on            # turn on (keeps a token already stored)
npm run dev -- settings listenbrainz <token>       # turn on with a token (checked first)
npm run dev -- settings listenbrainz               # show it: the token's last four characters only
npm run dev -- settings listenbrainz check         # ask ListenBrainz once that it answers
npm run dev -- settings listenbrainz off           # turn it off, and remove the cache
npm run dev -- settings listenbrainz clear-cache   # remove the cache, stay on
```

To drop a stored token, turn it `off` and then `on` again. The web page's
section has *Turn on*, a token box (*Save token* while on), *Check*, *Clear
cache* and *Turn off*.

**What it sends, and MusicBrainz.** ListenBrainz's answers are about
MusicBrainz ids, so crosstune looks the songs and artists up on MusicBrainz
first. Songs go by the ISRC when there is one, then (with a token) ListenBrainz's
metadata lookup, then ListenBrainz's own name lookup, then an exact-name
MusicBrainz search; the id found is turned into the song's canonical recording,
which is the one ListenBrainz has data for. **Turning ListenBrainz on
therefore also permits these MusicBrainz lookups**, whether or not MusicBrainz is
turned on below. What leaves your computer is artist names, song titles and
ISRCs, and the token if you set one. A name MusicBrainz cannot match exactly is
left out rather than guessed.

**Pace and cache.** Each crosstune process makes at most 1 ListenBrainz request
a second (2 with a token) and slows down when ListenBrainz's rate headers say
none remain; MusicBrainz is never asked more than once a second by the whole
process. A rate limit or server failure is retried after 1, 2 and 4 seconds
and then reported. Answers are cached for 30 days ("not known", 7 days) in
`$XDG_CACHE_HOME/crosstune/listenbrainz/` (usually
`~/.cache/crosstune/listenbrainz/`), not in backups; `clear-cache`, *Clear cache*
and turning it off remove it. A first run over a long playlist can take
minutes, since each uncached song may need up to two MusicBrainz requests.
`doctor` has a *ListenBrainz* line (skipped when off or with `--offline`).

#### MusicBrainz

MusicBrainz is a catalogue, not a source of similar music. Turn it on in
*Settings* (nothing to enter) for the features that need catalogue facts; today
only ListenBrainz's lookups use it, and those work without this switch. It is
read-only and off until turned on.

```sh
npm run dev -- settings musicbrainz                # show it
npm run dev -- settings musicbrainz on
npm run dev -- settings musicbrainz off            # and remove its cache
npm run dev -- settings musicbrainz clear-cache
```

It is paced at 1 request a second for the whole process, cached like the
others (`$XDG_CACHE_HOME/crosstune/musicbrainz/`), and `doctor` has a
*MusicBrainz* line that asks about one known ISRC.

#### Cache

crosstune keeps what the services answer on this computer, so the same
question is not asked twice: opening a large playlist a second time takes a
fraction of a second instead of several. Each kind of answer is kept for its
own time, shown and changed in *Settings > Your data > Cache* or with
`settings cache`:

| Kind | Kept for |
|---|---|
| Song details, songs found by ISRC, albums | 30 days |
| Artists, similar artists | 7 days |
| Artists' top songs and releases, searches, ISRCs with no song | 1 day |
| Last.fm, ListenBrainz and MusicBrainz answers ("not known": 7) | 30 days |

A time of 0 turns that kind off. **Playlists stay current:** a playlist's songs
are kept only while its service says the playlist has not changed (it is asked
each time one is opened), and only for showing it: every tool that changes a
playlist reads it whole first, and Upgrade & repair and Library health read
songs fresh. Qobuz and TIDAL say when a playlist changed; Spotify does not
reliably, so its playlists are always read whole. The page also keeps the
playlists opened since it was loaded and shows one at once when you go back
to it, checking it again behind.

```sh
npm run dev -- settings cache                   # each kind, its time and default, and the size
npm run dev -- settings cache track 7           # keep song details for a week
npm run dev -- settings cache topTracks 0       # never keep artists' top songs
npm run dev -- settings cache playlists off     # always read playlists whole
npm run dev -- settings cache size 500          # the size limit, in MB (default 200)
npm run dev -- settings cache reset             # every time back to its default
npm run dev -- settings cache clear [<kind>|playlists]
```

The cache is in `$XDG_CACHE_HOME/crosstune/` (usually `~/.cache/crosstune/`),
each service's account in its own folder named by a hash of the account id;
signing out of or forgetting a service removes that service's cache. It is not
in backups, and deleting it loses nothing. When it grows past its limit the
least recently used files go first. `doctor` has a *Cache* line.

#### Playback

Qobuz songs can be played in the web UI. TIDAL and Spotify do not give out their
audio through their official APIs, so their songs have no Play button.

- **Play** on a song row plays it and queues the rest of the list it is in. The
  bar along the bottom has play and pause, previous and next, a seek bar, the
  volume, the format Qobuz actually delivered (which can be below what was asked
  for: a 16-bit song stays 16-bit), shuffle, repeat and the queue. Shuffle is
  off, on, or **artist shuffle**: one artist's songs in random order, then
  another artist, until every artist has played. Repeat is off, the queue or one
  song. The keyboard's media keys and the system's now-playing panel work. The
  queue, the song and its position survive the page's reloads; if the browser
  will not start audio without a click after one, the bar shows the song paused
  at its place.
- **Preview** (the note button beside Play) plays a short stretch with a fade in
  and out, 10 seconds from 0:30 by default, from 0 for a song shorter than
  that. With *Preview snippets per song* above 1 it plays several snippets
  spread through the song instead (3 snippets of 10 seconds every 30 seconds:
  0:30, 1:00 and 1:30); a snippet that would run past the end is left out. The
  player is paused meanwhile and comes back after.
- **A playlist's page** has **Play** (the songs shown, in order, shuffle off),
  **Shuffle** (shuffle on, from a random song) and **Preview all** (each song
  shown previewed in turn); the selection bar has **Preview selected**. While
  songs are previewed, a small bar above the player shows which song and
  snippet is playing, with previous song, pause, stop and next song. On your
  own playlists it also has **Keep**, which goes on to the next song, and
  **Remove**, which takes the song out of the playlist's draft and goes on:
  nothing changes on Qobuz until you save, and undo puts it back. The song
  being previewed is marked in the list. Stop, or the end of the list, gives
  the player back as it was.
- **Quality.** Play and Preview ask for the best format up to the *Highest
  quality* preference and step down until one plays. Compare always uses the best
  Qobuz has.
- **A song Qobuz only offers as a 30-second sample** (some accounts do not have
  the rights to the whole song) is not played: you are told so instead.
- Settings: the *Player* group of [Preferences](#preferences) (highest quality,
  how many snippets a preview plays, where the first starts, how long each is
  and how far apart, how much memory audio may use,
  and *Use the older stream path*: skips Qobuz's newer encrypted-segment
  delivery (CMAF) and plays every song by the plain stream URL; use it when
  playback through the newer path fails; seeking may be slower. It applies to
  Play, Preview and Compare, and takes effect on the next song).

**What is not stored.** crosstune writes no audio to disk, and there is no
download button: what is fetched is decrypted in memory and kept only in a cache
of the size set by *Memory for audio* (1 GB by default), which is gone when
crosstune stops. The page never talks to Qobuz and never sees an address or a
key: it reads each song from your own crosstune server, which holds the sign-in.
Playing writes nothing to Qobuz, your library or History.

If Qobuz changes its web player, playing can stop until crosstune is updated, as
the rest of the Qobuz support can; the tools that do not play audio are not
affected.

##### Compare songs

Tick two to six Qobuz songs with **+ Compare** (a tray in the player bar counts
them) and open Compare. Each song is fetched whole at the best format Qobuz has
and measured on your machine, one at a time (a 24/192 song takes a few hundred
megabytes while it is measured). The popup shows, for each song:

- the format Qobuz delivered, from the file's own header, and whether two songs
  are **bit-identical** (the same audio data);
- a spectrum chart and **where the content stops**;
- loudness (LUFS), loudness range, true peak, sample peak and dynamic range;
- how many of the bits carry sound, clipping, left-right balance, DC offset and
  how mono it is;
- the songs aligned and, for two versions, the **difference** between them;
- a level-matched **ABX test** (16 trials) to find out whether you can hear a
  difference.

What the verdicts mean, and where they stop:

- *Content stops at N kHz: likely a CD master* -- a file that claims a high
  sample rate (24/96, say) but whose content stops below a quarter of that
  rate, well under what the format could hold, and within what a CD or a 48
  kHz master carries (24 kHz or below; a CD's content ends near 22 kHz). That
  suggests it was made from a CD master. It is a hint, not proof: a quiet
  record or a low-passed mix looks the same.
- *Content stops at N kHz: likely a lower-rate master* -- the same, but the
  content goes past 24 kHz: a 24/192 file whose content stops at 40 kHz, say,
  was likely made from an 88.2 or 96 kHz master, not a CD.
- *Cliff at N kHz: a lossy source* -- the spectrum drops sharply below 20 kHz
  (an MP3 or similar leaves a shelf like that). A strong sign the file was
  made from a lossy source, though some old recordings are genuinely limited
  that way.
- *Only N of M bits carry sound* -- the low bits are always zero: a 24-bit file
  that is really 16-bit with padding.
- *Clipped in N places* -- runs of samples at full scale; mastering loudness, not
  necessarily damage.
- *Near mono* -- the two channels are almost the same.

Compare reports what it measured and never says which version is better. The
verdicts depend on the song's content as well as on the file, and loudness
differences between masters make an unlevelled listening comparison unfair,
which is why ABX and the A/B switch match levels.

#### Preferences

Fixed values that you might want different are settings, shown and changed in
*Settings* and with `settings <group> <setting> <value>` (settings names are
lower case with dashes). Each has a default, which is what crosstune did
before, except the port. Only what you change is stored (the `preferences`
section of `settings.json`); a value there that cannot be used is read as the
default, and a change outside its range is refused with a message naming the
setting. `settings preferences` shows them all, `settings <group> reset` puts a
group back, and `settings preferences reset` everything. A flag you give on a
command line always wins over a preference.

| Group, on the page | Setting (`settings ...`) | Default | Range |
|---|---|---|---|
| `ui`, *Web UI* | `ui port` | 4567 | 1024 to 65535 (not 53683), or 0 for a random port at every start |
| | `ui open-browser` | on | `on` or `off` |
| `schedule`, *Notifications > Schedules* | `schedule job-at` | 06:00 | `HH:MM`; the time a new scheduled playlist starts with |
| | `schedule job-weekday` | 1 (Monday) | 0 (Sunday) to 6; a new weekly playlist's day |
| | `schedule digest-weekday` | 1 (Monday) | 0 to 6; the weekly summary's day |
| | `schedule digest-hour` | 8 | 0 to 23 |
| | `schedule remind-days` | 7 | 1 to 30; a standing problem is told again after this many days |
| | `schedule failures-before-notice` | 3 | 1 to 10; failed passes before a failure notice |
| | `schedule sign-in-warn-days` | 14 | 1 to 60; how far ahead an expiring sign-in is warned about, which `doctor`'s "ends soon" follows too |
| `kept`, *Your data > What is kept* | `kept snapshot-all-days` | 7 | 1 to 3650; every snapshot version is kept this long |
| | `kept snapshot-daily-days` | 60 | 1 to 3650; then one a day |
| | `kept snapshot-weekly-days` | 365 | 1 to 3650; then one a week |
| | `kept run-log-days` | 90 | 7 to 365; the job run log |
| `advanced`, *Advanced* (collapsed, last) | `advanced upgrade-ceiling` | `24/192` | `16/44.1`, `24/48`, `24/96` or `24/192` |
| | `advanced length-slack-seconds` | 5 | 0 to 30; two copies are the same recording if their lengths differ by no more |
| | `advanced reads-at-once` | 5 | 1 to 10; the tools' reads from the services that run together |
| `player`, *Player* | `player highest-quality` | `24/192` | `mp3`, `16/44.1`, `24/96` or `24/192`; the best format Play and Preview ask for |
| | `player preview-start-seconds` | 30 | 0 to 600; where a preview's first snippet starts |
| | `player preview-length-seconds` | 10 | 1 to 60; how long each snippet is |
| | `player preview-count` | 1 | 1 to 20; snippets per song |
| | `player preview-every-seconds` | 30 | 1 to 600; from one snippet's start to the next (below the length, they play back to back) |
| | `player memory-cache-mb` | 1024 | 128 to 8192; memory for audio already fetched |
| | `player legacy-stream` | off | `on` or `off`; *Use the older stream path*: every song by the plain stream URL, never the newer encrypted segments (CMAF), from the next song played |

```sh
npm run dev -- settings preferences                        # every value
npm run dev -- settings ui port 8080
npm run dev -- settings ui open-browser off
npm run dev -- settings schedule job-at 07:30
npm run dev -- settings kept run-log-days 30 --yes         # shortening asks first (below)
npm run dev -- settings advanced upgrade-ceiling 24/96
npm run dev -- settings advanced reset                     # one group back at its defaults
```

- **Snapshot times** must keep every version <= one a day <= one a week; a
  change that breaks it is refused.
- **Upgrade ceiling:** songs at or above it are not checked by Upgrade. A song
  below it may still be upgraded to a copy above it.
- **Reads at once** is for the tools' reads from the music services; the
  calls paced for Last.fm, ListenBrainz and MusicBrainz keep their own pace.
- **New jobs' time and weekday** apply to jobs made after the change; existing
  jobs keep theirs.
- **Shortening asks first.** A lower snapshot or run-log time removes data, so
  the page's dialog and the command (which needs `--yes`, and otherwise prints
  the count and stops) say how many snapshot versions and how many run-log
  entries it would remove. Nothing goes at once: the old versions are removed as
  each list's snapshots next change, and the log as it is next written.
- **The web UI's port** is 4567 by default, so the page can be bookmarked.
  `ui` and `serve` start there; when it is taken, a random free port is used
  and the start-up line says so. An explicit `--port` that is taken fails,
  and port 0 means a random port at every start. `ui` takes `--port` and
  `--no-open` as `serve` does; both win over the preference for that run.
- The saved tool defaults (tracks per artist, Suggest songs, New releases and
  discovery jobs) are described under [Defaults](#defaults). **new-releases-days**
  and **new-releases-include** apply to the New releases tool, not to
  `jobs create new-releases`.

#### Suggest songs

Songs that fit a playlist, from Last.fm or ListenBrainz: some of the playlist's
songs are put to that source, the answers are pooled (a song several of yours point to ranks
above one strong single match), and the best are looked up on the playlist's
own service. A song already in the playlist, or one on the never-list, is
never suggested; nothing in the playlist is removed or reordered. Each
suggestion is *exact* (the same song by the same artist, any studio version) or
*likely* (only a different take, or a near title or artist, matches); songs
the service does not have are only counted. Needs [Last.fm](#lastfm) or
[ListenBrainz](#listenbrainz) on.

```sh
# Report only: the ranked list, each with the songs of yours that point to it
npm run dev -- suggest-songs 12345678
npm run dev -- suggest-songs "https://play.qobuz.com/playlist/12345678" --count 40 --from-songs 250

# Add the exact ones (one History entry, which can be undone)
npm run dev -- suggest-songs 12345678 --apply
```

`--from lastfm|listenbrainz` is where similar songs come from for this run
(the saved `suggest-from` [default](#defaults) otherwise, Last.fm at first);
the chosen source answers alone. `--count N` is how many suggestions to look for (1-100, default 25).
`--from-songs 50|100|250|500|all` is how many of the playlist's songs to ask
about (default 100); over that, songs are spread evenly over the playlist, and
a song's other copies are asked once. `--ignore-never` (or `--no-never-list`)
leaves the never-list out of this run. Without `--apply` the command only
reports; with it, the exact suggestions are added and the likely ones are left
for the web page, where you can look at each. Progress ("Asking the source",
"Finding on Qobuz") is printed as it goes, before the list (and left out with
`--json`), and the first run on a long playlist can take minutes (the cache
makes the next one quick).

In the web UI, open a playlist and choose *Suggest songs*. Set *How many* and
*Use up to*, then *Suggest*: a *Similar songs from* select picks the source (an off one is marked), and a bar shows it being asked, then the songs
being found on the service. *Stop* ends the phase it is pressed in, and
the suggestions are made from what has come back; after a Stop or a failed
step, *Go on* carries on finding when there is more to find.
Each suggestion shows the songs of yours that it came from; exact ones start
ticked, likely ones do not and offer the other candidates to pick from. *Add
ticked songs* appends them to the playlist, and the change is in History.

#### Notifications

After each scheduled pass -- `run-due`, or the ticker in `serve` -- crosstune can
send one message, from this computer straight to the service you choose,
saying what changed and what needs you. Nothing is sent until you add a
channel, and then only for the groups below, each of which you can switch
off (the first four are on by default, the weekly summary off):

- **changes**: a managed or linked playlist gained, lost or replaced tracks, or
  a managed playlist has suggestions waiting for you;
- **failures**: a managed or linked playlist has failed three times in a row (the default;
  a [preference](#preferences)),
  and later, once it next runs and succeeds, that it works again; or a managed
  playlist was paused because its playlist was deleted or cannot be read;
- **sign-in**: a service needs you to sign in again, Qobuz changed its web
  player (so crosstune needs updating), or a sign-in ends within 14 days (the default; a
  [preference](#preferences)) or
  has ended (read from the saved sign-in, whether or not the pass used it);
- **conflicts**: a linked playlist's copies disagree, so nothing is written
  until you settle it;
- **digest**: a weekly summary of what the passes did (the
  [digest](#managed-playlists)), on Mondays at 08:00 unless you change the day
  and hour in [Preferences](#preferences); off until you switch it on.

A problem that lasts (failing, a paused playlist, a sign-in needed or ending, a
conflict) and suggestions that wait are told when they first appear and again
every 7 days (the default; a [preference](#preferences)) while they stand, not at each pass. A failing playlist's message
says how many times it failed and to look in crosstune for why; it does not
quote the error, which can hold ids, addresses and paths on this computer. A
pass with several things to say sends one message: the title says how many need
you or how many playlists were updated, then one line each (the first 30, then
"and k more"). Only scheduled passes send: `jobs run`, `sync`, a preview or a
dry run never do, and nor does a pass that finds another crosstune already
running the jobs (that one tells).

```sh
# Show the channels and the switches
npm run dev -- notify

# A phone, through ntfy (the address ends with your topic) or your Gotify server
npm run dev -- notify add ntfy https://ntfy.sh/my-secret-topic
npm run dev -- notify add gotify https://gotify.example.com --token "<app token>"

# A Discord webhook, any other service that takes JSON, or this computer's desktop
npm run dev -- notify add discord "https://discord.com/api/webhooks/..."
npm run dev -- notify add webhook https://example.com/hook --header "X-Key: abc"
npm run dev -- notify add desktop

# Send a test message to every channel, or to one; take one away
npm run dev -- notify test
npm run dev -- notify test a1b2c3d4
npm run dev -- notify remove a1b2c3d4

# Switch a group off or on
npm run dev -- notify events changes off
npm run dev -- notify events sign-in on
npm run dev -- notify events digest on
```

`notify add` takes the kind of channel and, for all but `desktop`, its address.
`--token` goes with ntfy (optional, for a topic that needs a sign-in) and with
Gotify (required); `--header "Name: value"` goes with `webhook` and may be
repeated. A webhook gets a POST of `{"title", "body", "urgent"}` as JSON. An
address must start with `http://` or `https://` (Discord: `https://`) and may
not contain a user name or password; use a token or a header. At most 10
channels, and one `desktop`. Each channel gets an id when it is added, and
`notify test` and `notify remove` take it; `notify events` takes `changes`,
`failures`, `sign-in`, `conflicts` or `digest`, then `on` or `off`.

An address is a secret like a token (an ntfy topic or a webhook address lets
anyone who has it post), so it is never shown again: `notify`, the web page and
the logs show a channel only as its kind, its host name and its id, as in `ntfy
at ntfy.sh (a1b2c3d4)`. That is why a channel is added or removed and never
edited. A token given with `--token` ends up in your shell's history; the
Settings page asks for it in a password field and does not. `notify test` says
for each channel whether it was sent, skipped (the desktop, where there is no
notification command) or failed, and exits with 1 if any failed.

Sending never fails or holds up a pass: each channel has 10 seconds, they are
tried at the same time, and one that fails is a warning in the log, without its
address. If every channel fails, that pass's "changes" lines are lost, and the
problems that last are tried again an hour later, not at every pass. The
desktop channel runs `notify-send` on Linux and `osascript` on macOS, and needs
your desktop session, which a cron job may not have; it is skipped on Windows,
where a desktop channel alone is the same as having no channel. A managed playlist can quiet itself with `jobs create
... --notify failures` (its failures only) or `--notify off` (nothing); the
default, `changes`, tells you everything. Linked playlists have no such
setting.

What has been told, and when, is in `notify-state.json`, so that a problem that
lasts is not told again at every pass. It holds no address or token, and
deleting it only makes crosstune tell you again of what still stands.

#### Services, accounts and copying

```sh
# Sign in to TIDAL or Spotify (Qobuz is just `login`)
npm run dev -- login tidal --client-id <your app's client id>
npm run dev -- login spotify --print-url

# Who is signed in to what, and forget a service
npm run dev -- accounts
npm run dev -- forget spotify

# Copy a playlist to another service (dry run, then --apply)
npm run dev -- copy --playlist 12345678 --to tidal
npm run dev -- copy --playlist 12345678 --to tidal --name "Road Trip" --apply

# Copy your Spotify favourites to Qobuz, taking the likely matches too
npm run dev -- copy --favourites --from spotify --to qobuz --apply --accept-likely
```

`login [tidal|spotify] [--client-id <id>] [--print-url]` signs in to one
service (Qobuz when none is named). TIDAL and Spotify need an app you
registered, whose client id you pass once with `--client-id` (it is then
remembered; the Accounts page in the web UI keeps it too). The browser comes
back to a temporary local address on port 53683. With `--print-url`, or when
that port cannot be used, the command prints the sign-in link instead: open it
on any device, then paste the address of the page it ends on (it may not
load).

`accounts` lists what is saved for each service: who is signed in, or that it
is not connected. It reads only your saved files and asks no service.
`forget <qobuz|tidal|spotify>` signs the service out and deletes what is kept
about it: its remembered matches, the linked and managed playlists that use it,
and its History entries.

`copy` matches a playlist's songs on another service by ISRC, then by name (see
[Several services](#several-services)). Give the source as `--playlist <id or
link>` (a plain number is Qobuz's; others are written `tidal:<id>` or `spotify:<id>`, or pasted as links) or as `--favourites --from <service>`,
and the destination with `--to <service>`, which must differ from the source's.
Like `import`, it only **reports** unless `--apply` is given: how many songs
were found exactly, how many are only likely, and which were not found. With
`--apply`, the exact matches are written to a new private playlist (named
`--name`, else the source playlist's name) or, for favourites, added to the
destination's favourites. Likely matches are left out unless `--accept-likely`
writes their best option too, unseen; the web UI lets you choose among them.
Your choices there are remembered in `matches.json`.

#### Checking your setup

```sh
npm run dev -- doctor            # or: crosstune doctor
npm run dev -- doctor --offline  # the same without the network
```

`doctor` looks at what crosstune needs in order to keep working by itself, and
says what to do about what it finds. It needs no sign-in and works when
something is broken. It prints one line a check, in this order:

- **Node**: the version, which must be 18 or newer;
- **Config folder**: it exists, can be written, and is yours alone (on Windows
  the last is not checked). A folder that belongs to another user (crosstune
  once run with `sudo`) is told how to give back to you;
- **Kept files**: each file crosstune keeps (see
  [What crosstune keeps](#what-crosstune-keeps)) can be read and holds what it
  should, and the ones with secrets in them cannot be read by other people on
  this computer; a bad file is a line of its own. A file crosstune reads but
  whose entries it partly skips (a managed or linked playlist, or a setting,
  it cannot use) is a warning: the rest of it is in use. A file it cannot read
  at all is a problem, with what moving it aside would cost (a managed or
  linked playlist's state is judged as crosstune reads it, so one of the
  wrong shape is named too); the doctor never tells you to remove a file;
- **Locks**: a `.lock` file left by a process that has stopped is a warning
  (crosstune takes it over by itself); one held by a running process, or on
  another computer (which is not named), is fine, unless a process here has
  held it for more than an hour: then `crosstune serve` or `run-due` may be
  stuck;
- **Qobuz web player**: whether Qobuz's page and bundle can be read afresh, and
  how old the saved copy is (not read without a saved Qobuz sign-in). When it
  cannot, it is a problem whenever Qobuz is set up;
- **Music services**: a line for each of Qobuz, TIDAL and Spotify: connected,
  not set up, the sign-in has run out, Qobuz's web player could not be read,
  the service could not be reached, or it answered with a problem; a sign-in
  that ends within 14 days (the default; a [preference](#preferences)) is a
  warning. Each service has its own time limit,
  so one that does not answer is that line's alone. When no service is
  connected and none has a sign-in saved, one more line says so. A sign-in is
  checked by using it, so one you revoked at the service shows here once its
  short-lived token runs out (within the hour);
- **Scheduled passes**: when something is scheduled (an enabled managed or
  linked playlist, or a scheduled backup), whether a scheduled pass has run in
  the last day; with nothing scheduled the line is skipped;
- **Playlists**: what a scheduled pass would tell you needs attention (a
  managed playlist failing again and again or paused, a linked playlist in
  conflict, a sign-in to renew, the backup failing), as `crosstune jobs digest`
  lists it: the first, and how many more. When a file they are kept in cannot
  be read (the Kept files line names it), it says so instead;
- **Last.fm**: when it is turned on, whether Last.fm answers and accepts the
  saved username and key (skipped when it is off, or with `--offline`);
- **ListenBrainz** and **MusicBrainz**: when turned on, whether each answers
  (ListenBrainz also whether its token is still accepted; skipped when off, or
  with `--offline`);
- **Backup folder**: when a scheduled backup is set, that its folder exists and
  can be written (a missing one may be on a disk that is not connected);
- **Sign-in port**: that port 53683, where a sign-in comes back to, is free (in
  use, it may be crosstune's own sign-in under way);
- **Web page files**: that the built web page is there.

Each line starts with how it came out: `ok`; `warn`, which crosstune can live
with for now but you should look at; `fail`, which stops something from
working; or `skip`, which does not apply (a service you have not set up,
nothing scheduled, or a check `--offline` leaves out). A `warn` or `fail` has a
second line saying what to do. The last line counts the problems and warnings
(`All good.` when there are none).

`--offline` skips what reaches the network: Qobuz's web player is not read
afresh (only the age of the saved copy is shown), and the sign-ins are not
resumed, so a service with a saved sign-in is skipped ("A sign-in is saved; not
checked offline.") rather than shown as working; but a saved sign-in whose end
is known and within 14 days (the default), or already past, is still a warning. Everything
else, the Playlists line too, is read from the computer as usual.

`--json` prints the report as one JSON document (see [Output](#output)). The
exit status is 1 when any check failed and 0 otherwise; warnings do not fail it.

It changes nothing, with one exception it shares with every command: when a
TIDAL or Spotify sign-in has run out of its short-lived token, `doctor` (without
`--offline`) refreshes it and saves the new one, under that sign-in file's own
lock, as any command does. Apart from that lock it never takes or removes a
lock; it never opens a browser or asks you to sign in, and never writes a
playlist, a job or a setting. A line shows the config folder's path, the names
of the files and locks in it and a process's id; it never shows a token, a
password, a notification address, any other path or the name part of an
e-mail address. An error from a service is shortened to one line, with those
hidden.

```
$ npm run dev -- doctor --offline
ok    Node: Node v22.23.1.
ok    Config folder: ~/.config/crosstune exists and is yours alone.
warn  Kept files: jobs.json has 1 entry crosstune cannot use and skips: job id must be 8 hex characters.
      Correct them by hand in jobs.json; everything else in it is in use.
fail  Kept files: matches.json cannot be read: not valid JSON (at position 2)
      Fix matches.json by hand, or move it aside: remembered matches are asked again.
warn  Locks: jobs.lock was left by a process that has stopped (process 999999).
      Nothing to do: crosstune takes it over by itself.
skip  Qobuz web player: Not read afresh.
warn  Music services: No music service is connected.
      Run crosstune login.
skip  Qobuz: Not set up.
skip  TIDAL: Not set up.
skip  Spotify: Not set up.
warn  Scheduled passes: No scheduled pass has been seen yet.
      Keep crosstune serve running, or set up cron with crosstune schedule print.
warn  Playlists: Fresh has failed 3 times in a row; see crosstune for why.
      Run crosstune jobs digest, or open the Jobs page.
skip  Backup folder: No scheduled backup is set up.
ok    Sign-in port: Port 53683 is free for a sign-in to come back to.
ok    Web page files: The web page's files are there.

1 problem, 5 warnings.
```

(The real command prints the full path of the config folder where this shows
`~/.config/crosstune`. The same checks run from *Settings > Check everything*
in the web page. In the page the sign-in port is crosstune's own while it is
listening, which is fine.)

#### What crosstune keeps

Everything is under `$XDG_CONFIG_HOME/crosstune/` (usually
`~/.config/crosstune/`). Directories are created private to you (0700) and
files owner-only (0600). `forget` and *Disconnect and forget* remove what
concerns one service.

| File | Holds |
| ---- | ----- |
| `session.json` | Qobuz's sign-in |
| `bundle.json` | the Qobuz web player's app id and secret, cached for a week |
| `sessions/<service>.json` | the TIDAL and Spotify sign-ins |
| `accounts.json` | who is signed in to each service, and the client ids of your apps (no secrets) |
| `links.json`, `links-state/` | linked playlists and the state of each |
| `jobs.json`, `jobs-state/`, `jobs-runs.jsonl`, `jobs-global.json` | managed playlists and tidy-ups, each one's state, the run log, and flags that stop every job |
| `matches.json` | the matches you chose when copying between services |
| `settings.json` | the never-list and the switches around it (see [Settings and the never-list](#settings-and-the-never-list)), your [defaults](#defaults), the notification channels and event switches, whose addresses and tokens are never shown (see [Notifications](#notifications)), the scheduled backup's settings, the [Last.fm](#lastfm) username and key and the [ListenBrainz](#listenbrainz) token (each shown only as its last four characters), and which of MusicBrainz and ListenBrainz are on |
| `notify-state.json` | which notices have been told and when, so a problem that lasts is told once and then weekly |
| `upkeep-state.json` | what the scheduled backup last did and when it is next due (the backup's own settings are in `settings.json`) |
| `history.jsonl` | History, for undo |
| `last-pass.json` | when a scheduled pass last ran, so `doctor` can tell passes are running (see [Checking your setup](#checking-your-setup)) |

Played audio is not kept anywhere: it is held in memory only (see [Playback](#playback)).

The caches of Last.fm, ListenBrainz and MusicBrainz are not in this folder: they
are in `$XDG_CACHE_HOME/crosstune/lastfm/` (and `listenbrainz/`, `musicbrainz/`;
usually under `~/.cache/crosstune/`), because they can be fetched again. They
are not in backups, and deleting them loses nothing (see [Sources](#sources)).

#### Logging

A global `--loglevel <level>` option controls how much any command logs. It may
appear anywhere in the arguments and defaults to `info`:

```sh
npm run dev -- --loglevel debug deduplicate --favourites
```

| Level    | Shows                                                |
| -------- | ---------------------------------------------------- |
| `silent` | nothing                                              |
| `error`  | errors only                                          |
| `warn`   | errors and warnings                                  |
| `info`   | the above plus normal progress and results (default) |
| `debug`  | the above plus one line per Qobuz API request        |

Progress and results go to stdout; warnings and errors go to stderr. Debug lines
log only the request method, API path and response status -- never the query, so
signed tokens never reach the logs.

#### Output

A global `--json` option (like `--loglevel`, it may appear anywhere) makes a
command print **exactly one JSON document** on stdout -- its plan or result --
and send every log line, progress included, to stderr. Redirecting stdout
therefore captures only the JSON:

```sh
npm run dev -- --json deduplicate --favourites > duplicates.json
npm run dev -- import --json --new-playlist "From Spotify" playlist.csv | jq .counts
```

The document is an object whose first key is `"command"`; the other keys follow
in a fixed order per command. Commands that only report until `--apply` record
the plan and `"applied": false`; with `--apply` they add `"applied": true` and
the write's `"result"`.

| Command | Keys |
| ------- | ---- |
| `deduplicate` | `source`, `keep`, `groups`, `versions` (or, with `--all-playlists`, `playlistCount`, `within`, `across`), `toRemove`, `applied`, `removed` |
| `remove-artists` | `artists`, `problems`, `playlists` (each with its `hits`), `includeGuests`, `toRemove`, `applied`, `removed`, `reports` |
| `upgrade` | `source`, `plan`, `changes`, `applied`, `result` |
| `import` | `file`, `target`, `format` (as read: a CSV may be `spotify`), `plan` (each matched item has `via`: `id`, `isrc` or `search`; `toCheck` holds the title-only lines with their `options`), `counts`, `applied`, `result` (`written`, and `skipped`: lines to check left out); restoring a backup: `file`, `target`, `backup`, `applied`, `result` |
| `export` (needs `--out` or `--out-dir`) | `source`, `format`, then `kind`, `count` and `out`; or a backup's `favourites`, `playlists` and `followed` counts; or, for `--all-playlists`, `outDir` and `files` |
| `similar-artists` | `source`, `plan`, `trackIds`, `applied`, `result` |
| `new-releases` | `plan`, `applied`, `result` |
| `word-play`, `combine` | `plan`, `name`, `trackIds`, `applied`, `result` |
| `split` | `plan`, `applied`, `result` (`made` and `failed`) |
| `stats` | the stats themselves (`label`, `trackCount`, `artistCount`, `totalDuration`, `quality`, `decades`, `topArtists`, `topArtistsShare`, `topAlbums`, `headline`), then `decadePlaylist` with `--decade-playlist` |
| `health` | the report (`counts`, `orphans`, `partAlbums`, `quietArtists`, `unfollowedArtists`, `doubleAlbums`, `emptyPlaylists`, `twinPlaylists`, `followed`, `unread`; each finding and `followed` has `total` and at most 200 `items`), then `applied`, and `playlist` or `added` with a fix |
| `playlist-from-artists`, `playlist-from-albums` | `applied`, `result` (the created playlist and per-artist or per-album details) |
| `history` | `entries` (each `id`, `at`, `tool`, `toolName`, `source`, `label`, `added`, `removed`, and `undoes`, `undoneAt`, `error` when set) |
| `undo` | `entry`, `plan` (`steps`, `notes`, `warnings`, `blocked`), `applied`, `result` (`done`, `failed`, `notes`, `undone`, `entryId`) |
| `check`, `logout` | `favouriteTracks`; `cleared` |
| `doctor` | `at`, `results` (each `id`, `label`, `status`, `detail`, and `fix` for a warning or a problem), `failed`, `warnings` |

`stats --json` keeps printing the same fields as before (now with `"command"`
first). `export --json` without `--out`/`--out-dir` is refused, since the
export itself would be written to stdout. When a command fails, stdout stays
empty, the error goes to stderr, and the exit status is non-zero.

### Web UI

```sh
npm run ui            # build the frontend, then serve it and open the browser
```

`crosstune ui` starts a small web server on `127.0.0.1`, opens your browser
at it, and runs until you stop it with Ctrl-C. It listens on port 4567 so the
page can be bookmarked (see [Preferences](#preferences) for the port and for
`--port` and `--no-open`).

The page starts from your library. The sidebar lists your playlists from every
connected service (a dot in each service's colour, ⇄ on a linked one), then
*Favourites* and *All playlists* for each service and *New releases*; the tabs
at the top (*All*, *Qobuz*, *TIDAL*, *Spotify*) narrow it to one service.
Open a playlist to edit its songs in place, or use the buttons over them:
*Find repeats*, *Upgrade*, *Copy to...*, *Link...*, *Stats*, *Split* and *Export*
(and, under *More*, *Similar artists* and *Combine*; on a playlist also
*Suggest songs*). Each opens that tool on
the playlist, on its own service; *Favourites* and *All playlists* have the
same buttons for the whole collection (finding repeats *across* playlists,
for one). Tick playlists in the sidebar to combine them, remove artists from
them, or delete them together.

*+ New* holds the tools that make a playlist from scratch: from artists, from
albums, similar artists, word play, combining playlists, or importing a file.
*Jobs* holds managed playlists, tidy-ups and linked playlists; *History* every
change, with undo; *Settings* the accounts, album covers, the never-list, the sources (Last.fm, ListenBrainz, MusicBrainz), and
import, export and backup. Multi-step tools show the step you are on at the top,
and while you review a selection the destination and save button stay docked at
the bottom of the window. Track rows show a quality badge such as "24/96" (bit
depth / sampling rate in kHz), in gold for hi-res. When the page has to load
afresh (a tool on another service, or on another playlist than it last showed),
it asks first if a tool has a preview you have not saved.

The **ask box** at the top (Ctrl+K, or `/`) takes anything: paste links
(Qobuz, Spotify or TIDAL), artist names or "Artist - Album" lines, one per line
(Shift+Enter for a new line), and it offers the tools that fit -- build a
playlist from the artists or the albums, find similar artists, and for a
playlist link: similar artists from it, and (when the playlist is yours) open it,
find repeats in it, upgrade it or see its stats. One line is also looked up
among your playlists and the tools: "tech" opens *Techno*, "repeats" finds
repeats in the playlist that is open (or your Favourites). Enter picks the
first suggestion. Nothing is looked up until the tool runs. The artists, albums
and similar-artists lists take links as well as names (see [Links](#links)).
With no playlist open, the page shows the playlists you changed most recently.

*Settings* also has *Notifications*: add a channel (ntfy, Gotify, a Discord
webhook, a JSON webhook or the desktop) with its address, and a token or
headers where the kind takes them, send a test to all of them or to one, remove
one, and tick which groups to be told of (see [Notifications](#notifications)).
The address and token are not shown again once added. A managed playlist's form
has *Tell me about*: changes and failures, failures only, or nothing.

Under *Your data*, *Scheduled backup* sets the folder, how many files to keep,
and every day or week with the time (see
[A scheduled backup](#commands)): *Save*, *Turn off* (the files stay), and
*Back up now*, with when it last ran, what it did for each service and when it
next runs.

*Settings* also has *Defaults* (see [Defaults](#defaults)): which copy of a
duplicate to keep, whether new playlists are public, a length to fit them to
and the service tools open on, with one *Save defaults* button.

*Settings* also holds the never-list (see
[Settings and the never-list](#settings-and-the-never-list)): one artist,
song-title or album term per line, a tick for *Also apply it to managed
playlists*, and a tick for the offer after *Remove artists*. While the list
holds something, each tool that chooses music (playlist from artists and from
albums, similar artists, word play, new releases) shows *Ignore my never-list
this time*, and the songs it left out are listed unticked with the reason.
When *Remove artists* has removed songs, the page offers to add those artists to
the list, a `/pattern/` line as that pattern (*Don't ask again* turns the offer
off). Saving the Settings page applies your edit to the list as it is by then,
so artists added meanwhile elsewhere (that offer in another tab, or the command
line) are kept. A managed playlist's form has *My never-list* for the
new-releases, smart and discovery sources: as in Settings, apply to this
playlist, or ignore for it.

Album covers are off by default; until you turn them on, each cover is drawn
from the album's or playlist's name. The first time a service is connected, the
page asks once whether to show them; *Show album covers* in *Settings* changes
it later. With covers on, your browser loads them straight from the services'
image servers (no sign-in details are involved) -- playlists' own covers too --
and a playlist's header takes its colour from its cover, read in the page
(ADR-0015). While covers are off, no image is requested at all. The setting is
remembered in this browser.

At the end, *Check everything* runs the same checks as [`doctor`](#checking-your-setup)
(a few seconds; it changes nothing) and lists what it found, problems first, each
with what to do about it and the time of the check; what does not apply is under
*Not applicable*. The last result stays until you reload the page; a check
that cannot run again clears it and says why.

**Playlist from artists:**

1. Paste one artist per line and choose how many top tracks to take from each.
   Optionally open *Filters* to exclude tracks, albums or artists by term (one
   per line). Under *Leave out*, tick *Skip tracks already in my Favourites*
   and *One copy of each song* (on by default).
2. Preview the tracks grouped by artist, and untick any you do not want. Tracks
   the filters excluded -- or already in your favourites ("Already in your
   Favourites"), or another copy of a song listed above ("Same song as ...
   above") -- are replaced by the next most popular, and listed
   unticked with the reason where they rank, so you can tick one back on in
   its place. Above the list, choose the *Order* (by artist, take turns -- the
   default -- shuffle, or shuffle with artists apart; "Plays as ..."
   previews the first few tracks) and
   *Fit to length* (any length, or about 30 to 120 minutes), which unticks
   tracks from the end of each artist's list in turn. The save bar shows the
   ticked tracks' count and total length. Names that matched
   nothing, artists Qobuz returned no tracks for (skipped from the list), and
   artists that yielded fewer tracks than requested are each called out above
   the preview.
3. Choose a destination -- create a new playlist, or add to an existing one
   (tracks already in it are skipped) -- and commit.

**Playlist from albums:**

1. Start from *A list of albums* -- paste one per line as "Artist - Album" --
   or from *An artist's discography*: type the artist, tick the kinds of
   release to include (studio albums, EPs and singles, live albums,
   compilations), and keep *One version of each album* ticked to group each
   album's editions into one entry (untick it to list every release). Pick a
   default version preference (highest quality, newest, or oldest).
   Optionally open *Filters* to exclude releases, tracks or artists by term,
   or to include only some discs, and choose what to *Leave out* (favourites,
   repeated songs).
2. Find the albums: each shows a dropdown to choose which version to use when
   several exist (defaulting to your preference), with the chosen release's
   quality and date shown alongside. Releases matching a release filter are not
   offered; albums with no release left are called out. A discography is
   listed oldest album first.
3. Fetch the tracks: each album lists its tracks (by disc, when it has more
   than one). Tracks on a disc you did not include, or matching a track or
   artist filter, start unticked with the reason; tick or untick any. If a version cannot be
   fetched, the next-best one is selected for you to retry. Once every album
   is in, choose the *Order* (as listed or shuffle) and *Fit to length*, which
   unticks tracks from the end of the list.
4. Choose a destination -- a new playlist, or an existing one (tracks already in
   it are skipped) -- and save the ticked tracks.

**Similar artists:**

1. Start from artists (one per line, with how many of their own top tracks to
   include) or from one of your playlists (with how many of its most frequent
   artists to start from). Under *Similar artists from*, choose where they come
   from: the service itself, Qobuz, TIDAL, Last.fm or ListenBrainz (the saved default
   fills it). Choose how many similar artists to take per artist,
   how many levels deep to go, after how many similar artists to stop, and how
   many top tracks each similar artist contributes. None of these has an upper
   limit: an estimate under the settings shows the largest possible outcome,
   turning orange for a very large run, which you are asked to confirm. Tick
   *Replace artists that already came up* to substitute the next most similar
   artist for repeats (see the CLI's `--replace-repeats`), and *Skip artists
   already in my favourite artists* to never suggest those. Under *Leave out*,
   skip tracks already in your favourites and keep one copy of each song.
   Optionally open *Filters*; similar artists matching an excluded artist are
   skipped in favour of the next most similar.
2. Find similar artists: the artists are found first, then their tracks are
   fetched in batches, with progress shown on the button.
3. Preview: each starting artist is listed with the similar artists that came
   up for it nested underneath, each labelled with every artist it is similar
   to. An artist shared between several is listed under each but added once,
   and ticking or unticking one of its tracks updates every copy. Untick any
   tracks you do not want; tracks the filters excluded (or left out as
   favourites or repeats) are listed unticked where they rank. Similar artists
   the filters left out are named above the preview. Choose the *Order* and
   *Fit to length* as for playlist from artists.
4. Choose a destination -- a new playlist, or an existing one (tracks already in
   it are skipped; when starting from a playlist, that playlist is preselected)
   -- and commit.

**Suggest songs:** open a playlist and choose *Suggest songs* (it asks you to
turn on a source in *Settings* if both are off). Choose *Similar songs from*
(Last.fm or ListenBrainz; the saved default fills it), *How many* and *Use up
to* (how many of the playlist's songs to ask about), then *Suggest*; a bar
shows the asking and then the finding, with *Stop* and *Go on* (see
[Suggest songs](#suggest-songs)). Tick the songs to add, choosing among the
options of a likely one, and *Add ticked songs*.

**Word play:**

1. Pick a mode (contains a word, is exactly a word, sentence, acrostic, or A to
   Z) and type the word or sentence. For a sentence, choose how to split it (as
   few songs as possible, one word per song, or any mix that works); for an
   acrostic or A to Z, choose whether to pick from your favourites or a
   playlist. Adjust the matching (punctuation and capitals, version labels,
   close forms, a different artist per song, hi-res first) and, optionally,
   the *Filters*.
2. Find songs: the reading is shown as cards in order, each with its phrase or
   letter, the chosen song and a list to swap it for another match. Badges mark
   a song matched as a close form or only by ignoring punctuation; phrases and
   letters nothing matched are called out and left out. For a sentence, the
   other ways to split it are offered underneath.
3. Choose a destination -- a new playlist (named after your text by default)
   or an existing one (songs already in it are skipped) -- and save. Songs are
   added in sentence or letter order.

**Playlists:**

1. Open a playlist from the list (or tick several and choose *Remove artists* to
   take artists out of all of them). Every song is on one page, with markers for
   duplicates, other versions of a song, and songs Qobuz no longer plays.
2. Select: click rows, shift-click for a range, *Select* for duplicates, other
   versions, live recordings, unplayable songs, dates and so on, *Artists* for
   the artists in it with their counts, or *By artist* to paste a list -- to
   remove those artists' songs or keep only theirs. A search narrows the list,
   and "all" then means what is shown.
3. Edit: remove; move or copy to another playlist; make a new playlist of them;
   favourite; drag by the handle (a selection moves together); top, bottom or a
   given place; *Sort* for sorting, shuffling (also with artists apart) or
   spreading out artists -- the whole playlist or just the selected songs.
   *Taken out* lists what you removed, to put any of it back.
   Keys: arrows move, Space selects, Shift+arrows extend, Ctrl+A selects all
   shown, Delete removes, Alt+Up/Down moves, Ctrl+Z and Ctrl+Shift+Z undo and
   redo, Escape clears the selection.
4. *Save changes* sums up what will happen and then writes it, as one entry in
   the History. Until then nothing in the playlist has changed on Qobuz, and you
   are asked before leaving with unsaved edits. Copying, favouriting, renaming,
   duplicating and deleting happen at once.

If the playlist changed on Qobuz since you opened it, nothing is written: the
page says what changed and can bring it into your draft. Songs you move are
taken out only once they are seen in the other playlist. Removing a song Qobuz
no longer plays cannot be undone, and the save dialog says so. Opening a managed
playlist tells you what its next refresh will do to your edits.

**Deduplicator:**

1. Choose a source (your favourites, a playlist, or all your playlists) and
   which copy to keep (first added, highest quality, oldest release, and so
   on), optionally with a second choice for when copies are equal.
2. Scan: each duplicate group shows its copies, the kept ones in green and the
   rest in red. Tick the copies you want to keep (you can keep more than one),
   or use "Keep all" to keep the whole group. Scanning all playlists first
   lists the songs saved in more than one playlist, one row per playlist, all
   ticked; untick a playlist to remove the song from it. Below that, each
   playlist's own duplicates are grouped under its name. Songs you have in
   *other versions* (live, acoustic, remixes) are listed after the duplicates,
   all kept; untick any you do not want, or tick *Also treat other versions as
   the same song* before scanning to count them as duplicates.
3. Apply to remove the unticked copies.

**Combine playlists:**

1. Choose two or more playlists (*Add a playlist* for more; your favourite
   tracks can be one of them) and what to keep: everything (each song once),
   only what the first has and the others lack, or only what all of them
   share. Untick *Treat remasters ... as the same song* to match by Qobuz id
   alone.
2. Combine: a bar shows how the playlists overlap (only in the first, shared,
   only in the others), above the resulting tracks. Choose the order (playlist
   1 then 2, taking turns, shuffled, or shuffled with artists apart) and, for
   a song in more than one,
   whether to keep its highest-quality or its first copy. Untick any track you
   do not want.
3. Save to a new playlist (named "A + B" until you change it) or add to an
   existing one (tracks already in it are skipped). The save bar shows the
   selection's track count and running time. With exactly two playlists and
   *only what the first has*, *Add these to ...* adds the ticked songs to the
   second playlist instead, on its own service (found there and reviewed
   first, when that is another service).

**Library stats:**

1. Choose what to show: your favourites (the default, loaded when you first
   open the tool), everything, or one playlist.
2. Read the headline, the quality bar (the hi-res share lit up), tracks by
   decade (the largest decade highlighted) and your most-saved artists, with
   the share of the tracks they make up.
3. Press *Playlist* next to a decade or an artist, check the suggested name
   (e.g. "Favourites: 1990s"), and create the playlist.

**Library health:**

1. Open *Library health* on *All playlists* of a service (it is not on one
   playlist or on *Favourites*) and press *Check my library*. It reads the
   service's favourites and your own playlists, which takes a while on a large
   library; the button waits meanwhile.
2. Read the headline and a section for each finding that is not empty, each
   with its full count and the first 200 items. A warning above them names any
   playlist that could not be read, and a line says how many playlists you
   follow were not read (their names under it, folded).
3. *Create playlist* (name prefilled, a *Public* tick) makes a playlist of
   every favourite song in no playlist, not only those listed; the section
   then goes and the line at the top says what was made. Each album and each
   artist listed has a tick box, ticked except the compilations (Various
   Artists); an artist the service gives no id for has none and says it cannot
   be followed from here. The button says how many are ticked (*Add 3 albums
   to my favourites*, *Follow 4 artists*), asks first, and sends only the
   ticked rows shown. The rows sent then leave the list, the count drops, and
   the line at the top says how many were added and how many were already
   there; when more remain than the page shows, *Check my library* again for
   them. *Check my library* waits while a fix is sent. Each fix is one entry
   in *History*, where it can be undone. When playlists could not be read the
   loose songs' playlist is not offered, as on the CLI. Opening another view
   drops the report.
4. Empty playlists and the pairs of near-identical ones link to the playlists;
   *Compare in Combine* opens Combine with the two. Nothing is deleted from
   here.

**Split:**

1. Open *Split* on a playlist or on *Favourites* (not on *All playlists*) and
   choose how: by decade, genre, artist, year added or quality, or into parts of
   a length or a number of songs, with the number each of the last three needs.
   Optionally give a name pattern ({name}, {part}, {n}).
2. Preview: each playlist it would make is a row with a tick-box, a name you
   can edit and its songs and length. Underneath, how many songs went into
   the last "Unknown ..." playlist, or were left out (other artists, or local
   files), and a note when there is nothing worth making. Changing the way of
   splitting clears the preview.
3. Tick *Public* if you want, and press *Create <n> playlists* (more than 20
   ask first). The page says how many were made and which could not be, and why.
   Each playlist made is marked *Created*, its name a link to it, and can no
   longer be ticked or renamed; one made but not filled says so on its row. A
   part that could not be created stays ticked, and the button then offers
   only those, so pressing it again never makes a playlist twice. A new
   Preview starts afresh. The source is not touched; History has one *Split*
   entry to undo them all.

**New releases:**

1. Choose whose releases to look at (your favourite artists, or the artists in
   one of your playlists), the date to look back to (30 days ago by default)
   and which kinds to include (albums and EPs/singles by default; live albums
   and compilations too if you tick them). Optionally open *Filters* to leave
   out artists, releases or tracks by term.
2. Find new releases: a sentence sums up what was found and what was hidden
   (releases already in your favourite albums, and reissues or remasters of
   older albums), then each release is a card -- cover, artist, title, kind,
   track count, date and quality badge -- newest first, all ticked. Untick any
   you do not want.
3. In the bar at the bottom, choose *Add to* a new playlist (named, optionally
   public) or your favourite albums, and save.

**Upgrade & repair:**

1. Choose what to check (your favourites, all your playlists, or one
   playlist). Untick *Only the same recording* to also accept the same song by
   artist and title; tick *Remove unplayable tracks with no replacement* to
   default those to removal.
2. Check, then review two lists. *Better quality available* shows each track's
   quality next to the replacement's ("16/44.1 -> 24/96"); untick any you want
   to keep, and pick another release when several were found. *No longer
   playable* offers, per track, a replacement (when one was found), "Remove
   it" or "Leave it". Matches by artist and title only are flagged.
3. Apply: the bar at the bottom counts the upgrades, replacements and removals.

**Import & export:**

1. *Export:* choose a source (favourite tracks, albums or artists, a playlist,
   every playlist, or your whole account) and a format, then download the file.
   A whole-account backup is always JSON; every playlist downloads as one .zip
   with a file per playlist, built by the local server (see
   [ADR-0005](docs/adr/0005-file-download-responses.md)).
2. *Import:* choose a destination (favourites or a playlist, or restore a
   backup), paste or upload the content (a Spotify CSV from Exportify too), and
   preview: the matched entries are counted, with how they were matched (by
   Qobuz id, ISRC, or artist and title), and any that could not be resolved
   are listed. A line with only a title is one *to check*: choose its song from
   the list beside it (artist, album and year), or leave it on *Don't add*;
   nothing is chosen for you.
3. Commit to add the matched items and the songs you chose, in the file's order
   (or restore the backup).

The browser only ever talks to the local server, which owns every service's
sign-in; no token is ever sent to the page. The server is reachable only from
your own machine, and every request must carry a per-run secret that only the
served page can read (guarding against other local pages acting on your
account). The page and every other file are served only to an allowed Host
(against DNS rebinding); a request is authorised from its headers *before* its
body is read, and a body over 32 MiB is refused. Every response carries a
Content-Security-Policy (the page's own scripts, styles and fonts only, and
images from the page or the services' image servers), `X-Content-Type-Options:
nosniff` and `X-Frame-Options: DENY`, so the page cannot be framed by another
site. See [ADR-0002](docs/adr/0002-web-ui-architecture.md) for the design.
The one exception to "the page talks only to the local server" is *Show album
covers*, asked once and kept in *Settings*: once you turn it on, the browser
loads cover images straight from the Qobuz, TIDAL and Spotify image servers;
see [ADR-0004](docs/adr/0004-optional-artwork.md) and
[ADR-0015](docs/adr/0015-cover-tint-in-the-page.md).

## Troubleshooting

First run [`crosstune doctor`](#checking-your-setup), or press *Check everything*
at the end of *Settings* in the web page: it looks at your sign-ins, the files
crosstune keeps, the schedule and the rest, and says what to do about what it
finds.

## Development

| Command             | What it does                          |
| ------------------- | ------------------------------------- |
| `npm test`          | Run the Vitest suite once             |
| `npm run test:watch`| Run tests in watch mode               |
| `npm run typecheck` | Type-check the server/CLI and the web UI |
| `npm run build`     | Compile TypeScript and bundle the web UI into `dist/` |
| `npm run ui`        | Build, then serve the web UI          |

See [CHANGELOG.md](CHANGELOG.md) for release notes.

## Legal

This project is not affiliated with or endorsed by Qobuz. It is intended for
personal use with your own account. Use it in accordance with Qobuz's terms of
service.

## Licence

MIT
