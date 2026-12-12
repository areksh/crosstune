# ADR-0025: Playback, previews and Compare songs

- Status: accepted
- Date: 2026-12-12

## Context

crosstune builds and cleans playlists. The user also wanted to hear the songs
while doing it, to preview a song quickly, and to tell versions of a song apart
(is a "hi-res" file real, which master is louder or more squashed, what one
copy carries that another lacks). Qobuz is the only one of the three services
that can be played this way: TIDAL's and Spotify's official APIs give no audio.

Qobuz has no official API (the adapter scrapes its web player's bundle), so playing a song means doing what its web
player does. The web player has two ways to get a song's file:

- the older **stream URL** (`track/getFileUrl`): a signed request answered with
  the address of one whole FLAC or MP3 file;
- the newer **CMAF** route (`session/start` with `profile=qbz-1`, then
  `file/url`): a session, a per-song content key wrapped for it, and the song as
  an initialisation segment plus encrypted segments.

The CMAF route is documented in no place we can rely on. It was ported from qbz
(github.com/vicrodh/qbz), MIT, (c) 2024 blitzkriegfc, whose Rust crates
(`qbz-cmaf`, `qbz-qobuz`) are credited in a header comment of every file
ported from them and here.

## Decision

- **Two paths, CMAF first.** `QobuzAudio` (`src/services/qobuz/audio/`) opens a
  song from the highest quality allowed (`player.highestQuality`, default
  24/192) and steps down 24/192, 24/96, 16/44.1, MP3 until a format plays. For
  each format it tries CMAF and, when that fails, the stream URL. A song is
  served as one plain file, so the page needs no special player: a CMAF song is
  the init segment's FLAC header followed by every segment decrypted, in order,
  with a **synthesised SEEKTABLE** added to the header. Without it a browser
  seeking in a FLAC it cannot index takes roughly 11 s to start a preview; with
  it roughly 1.2 s (a range request at 0:30 timed with curl, before and after
  the SEEKTABLE; approximate). MP3 has no CMAF form and always uses the stream URL.
  Only Qobuz's 404 for a format makes it "unavailable"; any other refusal or
  failure is a failure (502), and a refused sign-in marks Qobuz expired.
- **The older path on demand.** The preference `player.legacyStream` (*Use the
  older stream path*, off by default) skips CMAF: every format is opened by the
  stream URL only. It is read when a ticket is issued, so a change applies from
  the next song played; a song already playing keeps its file.
- **Two known fragilities.**
  - *The seed.* The CMAF session key is derived from an app seed in the web
    player's bundle. Probed on 2026-12-12 it is not a literal: the bundle
    rebuilds it from a base64 head and a table entry for one zone (a web player
    habit, not a standard). `extractCmafSeed` does the same rebuild; when it
    cannot, the client uses a built-in fallback seed, which equalled the live one
    that day. A bundle change that moves the seed is expected maintenance, like
    the app id and secrets, and the stream URL path keeps playing meanwhile.
  - *`profile=qbz-1`.* It is the profile name the web player sends today. If
    Qobuz renames or retires it the CMAF route fails and the stream URL path
    serves everything.
- **Nothing is stored.** Decrypted audio is never written to disk and there is
  no download button. Audio lives only in a memory LRU (`byte-cache.ts`) capped
  by `player.memoryCacheMb` (default 1024 MB), lost when the process stops.
  Each Qobuz sign-in has its own cache; a sign-out or a new sign-in drops it,
  with the remembered addresses and keys.
  A song's addresses and keys are remembered for ten minutes and renewed once
  when the CDN answers 403 or 410 or a session nears its end.
- **The page never talks to Qobuz** (ADR-0002). It asks `POST /api/player/ticket`
  for a song and gets back what Qobuz delivers (label, bit depth, rate, path)
  and a ticket; it then reads `GET /audio/<ticket>` from the local server, which
  supports byte ranges (206, 416) so the browser can seek. A ticket is 32 random
  bytes (hex), valid 12 hours, at most 1000 at a time, and names the file it
  was issued for (the song, the format delivered, the path and the size), never
  an address or a key. Each range request reopens exactly that file before any
  header is sent, and never steps down again: a reopen that would give another
  format or size fails (502) rather than serve another file mid-song. No token,
  URL or key is in any answer, error or log; errors name the HTTP status, not
  the CDN address.
- **CSP.** The page's policy gains `media-src 'self'` (the audio, from
  `/audio`; Compare plays decoded `AudioBuffer`s, which need no media source)
  and `worker-src 'self'` (the analysis worker), nothing else.
- **A sample is not a song.** When Qobuz answers a format with `sample: true`
  (or a restriction that means another format would be served), that format is
  passed over; a song with only a sample is an error, "Qobuz only offers a
  sample of this song" (422), never played as if whole.
- **Only Qobuz songs** that are not marked unstreamable get Play, Preview and
  "+ Compare".
- **Compare songs** fetches two to six songs whole at the best format Qobuz has
  (ignoring `highestQuality`), decodes them in the page, and measures them in a
  worker (`src/ui/audio-analysis/`): the FLAC header's rate, depth and MD5 (the
  same MD5 means the same audio), spectrum and the frequency where content
  stops, the bits that carry sound, clipping, loudness (ITU-R BS.1770-4, with
  the true peak oversampled 4x below 60 kHz, 2x below 120 kHz and 1x above),
  dynamic range, balance, DC offset and stereo correlation, then alignment, a
  difference test and a level-matched ABX test. What it says about a song is a
  statement of what was measured, never which version is better.
- **Preferences** `player`: highest quality (24/192), preview start (30 s) and
  length (10 s), memory for audio (1024 MB) and the older stream path (off),
  in the `preferences` section (ADR-0024).
- **Reading is read-only.** Playback writes nothing to Qobuz and nothing to the
  user's library; no History entry is made.

## Consequences

- Playing depends on a scraped seed and an undocumented profile, like the rest
  of the Qobuz adapter. Either can break after a Qobuz change; the two paths mean
  one rarely breaks playing altogether, and the repair is a new regex or fallback
  seed, with the tests' fixture taken from the live bundle.
- The synthesised SEEKTABLE makes a CMAF song's file 18 bytes longer than the
  same song by stream URL. The two routes' bytes are therefore never mixed for
  one song: a state remembered for one path is not read through the other.
- A reload of the page loses nothing the user cares about: the queue, the song
  and the position are saved in the browser and resumed (a click may be needed
  where the browser refuses audio without one).
- 24/192 songs are large (about 460 MB decoded: 5 minutes x 192,000 samples a second x 2 channels x 4
  bytes, a calculation, not a measurement); Compare decodes and measures
  one song at a time and keeps only results and a copy at the playback rate.
- The audio is the user's own subscription's, on their machine, held in memory;
  nothing about it is kept, shared or sent anywhere else.

## Not verified live

Checked against the real account on 2026-12-12 (see the probe note in
`qobuz-audio.ts`), with these gaps:

- a song Qobuz offers only as a sample (the 422 path is covered by unit tests
  only);
- Firefox;
- audible playback (headless Chromium did not advance time);
- an address expiring mid-song.

24/192 was not found in the per-path probe; it was checked through Compare (a
24/192 song fetched through `/audio`, decoded at 192 kHz in about 3.5 to 4 s and
played in the popup), not on each path.

## Alternatives considered

- **Only the stream URL.** Simple, but it is the route Qobuz is moving away from,
  and stops working for songs it only offers by CMAF. Kept as the fallback.
- **Giving the page the Qobuz address.** Rejected: it breaks the rule that the browser never talks to a service (ADR-0002) and puts a
  signed address, and so a credential, in the page.
- **Caching decrypted audio on disk** for faster replays. Rejected: it would
  leave copies of the music on disk and amounts to a download. Memory only.
- **A bundled player library or a native player.** Rejected: no runtime
  dependencies, and the browser's audio element does everything
  needed once the server speaks byte ranges.
