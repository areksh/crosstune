# Qobuz playback, previews and song comparison -- design

Status: draft for the user's approval, 2026-12-12.

## Why

The user wants crosstune to be a music player as well as a set of playlist
tools: listen to music in it, and, while building and cleaning playlists,
hear songs quickly and tell versions apart. When they compare versions they
are after all of these:

- **Is the resolution real?** A "hi-res" release that is a CD master or a
  lossy file scaled up.
- **Which master is better?** Loudness, compression, clipping.
- **Watermarks.** What one version carries that another does not.

They asked for everything listed under Compare in the first version, and for
Qobuz only for now (TIDAL and Spotify are not playable through their official
APIs; see "Non-goals").

## Goals

### Player

- A **player bar** fixed along the bottom of every page:

  ```
  ▶ ⏮ ⏭  ━━━━━━━●━━━━━━━  2:14 / 5:02   Song — Artist · Album   FLAC 24/96   🔊━━  ⇄ ↻  ☰ Queue
  ```

  play/pause, previous/next, seek, time, now playing (cover, title, artist,
  album), the format **actually delivered** (which may be below the one
  asked for), volume, shuffle, repeat, and a queue panel.
- **Play** on a song row plays that song and queues the rest of the list it
  is in (a playlist, an album, a tool's list), in the list's order.
- **Queue panel**: the songs to come, reorder by dragging, remove, clear.
- **Shuffle**: off, shuffle, **artist shuffle**. Artist shuffle groups the
  queue's songs by main artist (`Track.artistId`, else the artist name),
  picks an artist at random, plays all of that artist's songs in a random
  order, then picks another artist, until every artist has played. With
  repeat on, the next round is shuffled afresh.
- **Repeat**: off, the queue, one song.
- **Media keys and the system's now-playing panel** through the Media
  Session API (play, pause, previous, next, seek; title, artist, album,
  cover).
- **Survives the page's reloads** (chosen: option 1). The page reloads on
  switching service tab, on opening a tool on another source and on signing
  in or out (`reloadHere`, `src/web/hosting.ts`). The player keeps its queue,
  the current song, the position, the shuffle and repeat state and whether
  it was playing, and after a reload starts again from there (a gap of a
  second or two). If the browser refuses to start audio without a click
  after the reload (autoplay rules, likely in Firefox), the bar shows the
  song paused at its position, one click from resuming. Removing the reloads
  is a later, separate project.

### Preview

- **Preview** next to Play on every song row: a sample of a set length from
  a set point (default **10 s from 0:30**), faded in and out (~0.3 s). A song
  shorter than start + length is previewed from the start.
- A preview **interrupts** the player: the player pauses, and resumes where
  it was when the preview ends or is stopped. It does not change the queue.
- Start and length are preferences (below).

### Compare songs

- With **two or more** songs selected in a list, **Compare** opens a popup
  (the wide `openDialog`, or a larger dialog of its own). Up to **6** songs
  (memory; see "Constraints"). Opening it pauses the player.
- For each song (a column or a card): what Qobuz claims (format, label,
  release, release date, ISRC), a **Play** and a **Preview** button, and
  everything below, filled in as each song finishes downloading and
  analysing (with progress).
- Compare always asks for the **best format Qobuz has** (stepping down
  from 24/192), ignoring `highestQuality`, and labels each song with the
  format delivered: a check of whether hi-res is real means nothing on a
  file fetched at 16/44.1. (Designer's call.)
- **Is the resolution real?**
  - **Spectrogram**, full frequency range of the file's own rate (a 96 kHz
    file to 48 kHz), zoomable in time and frequency, linear and log
    frequency axes, so narrow-band marks (watermarks) can be looked for.
  - **Frequency cutoff**: where the content stops, against what the claimed
    rate allows, with a plain verdict ("content stops at 22 kHz: likely a
    CD master", "cliff at 16 kHz: lossy source").
  - **Real bit depth**: whether a 24-bit file's low bits carry anything or
    are padding on a 16-bit master.
  - **Average spectrum**: the long-term frequency curve of every song,
    overlaid on one chart.
- **How was it mastered?**
  - Integrated loudness (LUFS), loudness range (LU), true peak (dBTP) and
    sample peak (dBFS), per ITU-R BS.1770 / EBU R128.
  - **DR score**, the dynamic range meter's figure (as in the DR database).
  - **Clipping**: runs of consecutive samples at full scale, counted.
  - **Waveform** overview.
- **Stereo and faults**: channel balance (dB), stereo correlation
  (flagging mono or near-mono), DC offset.
- **Identity**: **bit-identical** marks from the MD5 every FLAC's
  STREAMINFO carries (the MD5 of the decoded audio), so songs with the same
  audio are grouped as identical whatever their release.
- **Difference test**, between any two chosen songs: line them up in time
  (cross-correlation), match levels, subtract; show the remainder's level
  and its own spectrogram, and play it. Shows what differs: another master,
  a watermark, encoding damage. Different masters will not cancel, and the
  readout says how far apart they are; it draws no conclusion about what a
  difference is.
- **Listening**:
  - **Level-matched playback**: every song played at the same integrated
    loudness (a switch, on by default), so the louder does not win for
    being louder.
  - **Instant switching**: switch between songs at the same point in the
    music (keys 1-6 and clicks), with the time offset from alignment
    applied.
  - **ABX blind test**: choose two songs; play A, B and X (randomly A or B),
    the user says which X is; N trials; the score and the chance of guessing
    that well (binomial p-value).

### Settings

A new `player` group in `preferences` (ADR-0024's model: a fallback per
field, stored only where it differs from the default):

- `highestQuality`: `"mp3" | "16/44.1" | "24/96" | "24/192"`, default
  `"24/192"` (format ids 5, 6, 7, 27). The server steps down from it until a
  format plays (restricted or unavailable formats are skipped, as qbz does).
- `previewStartSeconds` (default 30), `previewLengthSeconds` (default 10).
- `memoryCacheMb` (default 1024): the in-memory audio cache's cap.

## Non-goals

- TIDAL and Spotify playback. Their rows show **no** Play or Preview
  buttons (nothing that does nothing when clicked). Spotify could later be
  driven as a remote control of the user's own Spotify app (Connect);
  TIDAL would need a live check of its SDK's player first.
- Bit-perfect output: the browser resamples to the output device's rate.
- Downloading songs, offline playback, gapless or crossfade playback,
  lyrics, scrobbling (Last.fm is read-only here, ADR-0021).
- Removing the page reloads.
- Song search (there is no song search view today).

## Anti-goals

- **No decrypted audio on disk, ever**, and no Download button. Audio is
  held in the server's memory only, bounded, emptied when it stops. Writing
  decrypted Qobuz files to disk would make crosstune a ripping tool.
- **The page never talks to Qobuz** and never sees a token or a stream URL:
  every byte goes through the local server.
- No runtime dependency (no FLAC decoder, no audio library): `node:crypto`
  and built-in `fetch` on the server; the browser's own decoder and Web
  Audio on the page.

## Constraints and facts

### Getting the audio (server)

Two paths, both ported from qbz (`../qbz/crates`, MIT, credited in the code
and the ADR). The newer is tried first, the older is the fallback, as in qbz
(`qbz-player/src/player/mod.rs:3845-3957`). Each is tried per format,
stepping down from `highestQuality`.

**Newer: segmented and encrypted** (`qbz-qobuz/src/cmaf.rs`,
`qbz-cmaf/src/{crypto,parser}.rs`, ~460 lines of Rust):

1. `POST /session/start` with `profile=qbz-1`, `request_ts`, `request_sig`
   = MD5(`"sessionstart"` + sorted key/value pairs + timestamp + seed).
   Returns `session_id`, `expires_at`, `infos`. Kept and renewed when under
   60 s remain; renewals serialised (one in flight).
2. `GET /file/url` with `track_id`, `format_id`, `intent=stream`,
   `request_ts`, `request_sig` (method `"fileurl"`, same scheme), header
   `X-Session-Id`. Returns `url_template` (with `$SEGMENT$`), `key`
   (wrapped), `n_segments`, `format_id`, `mime_type`.
3. Session key = HKDF-SHA256(IKM = hex-decoded seed, salt and info from
   `infos`, dot-separated base64url), 16 bytes. Content key = AES-128-CBC
   (PKCS7) unwrap of `key` (`"qbz-1.<wrapped>.<iv>"`).
4. Segment 0 (init) holds the FLAC header and a **segment table**: each
   segment's decrypted byte length and sample count. So the whole file's
   size and every segment's byte range and time are known before any audio
   is fetched.
5. Segments 1..n: parse the crypto box (frame sizes, flags, 8-byte IVs),
   AES-128-CTR-decrypt each frame, keep any unencrypted trailing bytes.
   Header + decrypted segments = a plain FLAC file.
6. The CDN rate-limits past ~5 parallel requests per client; qbz fetches 3
   at a time.

The **seed** (`abb21364945c0583309667d13ca3d93a` in qbz, `auth.rs:171`) is
described there as taken from the web player's bundle, which
`src/services/qobuz/bundle.ts` already scrapes. Extract it from the bundle
with the app id and secrets if it is there (check live); keep qbz's value as
the fallback. `profile=qbz-1` is qbz's choice and a known fragility: if
Qobuz refuses it, the older path carries playback.

**Older: `track/getFileUrl`** (already signed by `signGetFileUrl`,
`src/services/qobuz/signing.ts:41`, and called by the secret probe,
`client.ts:1123`): returns a plain URL to the whole file (FLAC, or MP3 for
format 5). The server proxies it, forwarding `Range`. If the URL has
expired (a 403 or similar), get a fresh one once.

**Serving bytes.** The page gets a plain FLAC/MP3 file per song, with
`Content-Length`, `Accept-Ranges: bytes` and `206` answers to ranges, so
`<audio>` can seek. On the newer path a range is answered by fetching only
the segments that cover it (the segment table gives the byte map), so a
preview can start at 0:30 and seeking does not wait for the bytes before it.
Fetched/decrypted data goes into the memory cache (LRU by bytes, capped by
`memoryCacheMb`), keyed by song and delivered format; a seek, a preview, and
Compare's whole-file download reuse it. The delivered format is reported to
the page (a response header the page can read, or a small JSON call before
playing).

### The server's shape today

- `handleApi` returns a whole `ApiResponse` (JSON, or `DownloadFile` bytes);
  nothing streams. Playback needs a **streaming response**: a new response
  kind (or a separate handler beside `handleApi` in `http.ts`) that writes a
  status, headers and then bytes as they come, and honours `Range`. The
  logic that decides which bytes and headers (range parsing, segment map,
  cache) belongs in tested pure modules; `http.ts` stays thin glue.
- **An `<audio src>` request cannot send the `X-Crosstune-Nonce` header**
  (`src/server/security.ts`). The audio route needs another check: e.g. an
  authorised JSON call that returns a short-lived, unguessable ticket for
  one song, and an audio URL carrying the ticket; Host is still checked.
  Compare's whole-file downloads go through `fetch`, which can send the
  header.
- **CSP** (`SECURITY_HEADERS`, `http.ts:59-66`) has `default-src 'none'`:
  add `media-src 'self' blob:` (and `worker-src 'self'` if analysis runs in
  a worker, which it should, so the page does not freeze).
- Routes as a group (`src/server/player-routes.ts`, a prefix, an `ApiDeps`
  entry), working whatever the page's service, including `all` (in
  `FOR_ALL`): a Qobuz song plays whenever Qobuz is connected.

### The page

- **Song rows.** The shared `trackRow` (`src/web/tracks.ts:137`) is used by
  the playlist preview, Similar, Albums and Combine. Other lists build their
  own rows: the playlist editor (`createRow`, `playlist-editor.ts:479`),
  Deduplicate, Upgrade, Compare playlists, Suggest songs, Word play, the
  playlist manager's hits, favourites. **All of them** get Play and Preview
  on Qobuz songs, through one shared helper so they look and behave alike.
- **Selection for Compare.** Lists that already tick songs offer Compare on
  the ticked songs: `trackRow` lists (the checkbox is the state), the
  playlist editor (`Editor.selected`), Deduplicate, Compare playlists,
  Suggest songs. Where several of a list's ticked songs are not Qobuz songs,
  Compare uses the Qobuz ones and says so.
- The web `Track` type (`src/web/api.ts:23-40`) lacks `artistId` and
  `streamable`; widen it. A song with `streamable: false` gets no buttons.
- The bar is a new element after `.layout` (`index.html`), fixed to the
  bottom; the sticky per-view commit bars and the sidebar's bottom panel
  must sit above it, not under it.
- Queue order, shuffle (both modes), repeat, the step-down order, range
  maths, what to save across a reload and the analyses belong in tested
  DOM-free modules (`src/ui/`, and a `src/ui/audio-analysis/` or similar for
  the measurements); `src/web/` stays glue.

### Analysis (page)

- Compare downloads each song whole (through the server, `fetch`), reads
  the FLAC STREAMINFO (rate, bit depth, MD5), decodes it with
  `decodeAudioData` in an `OfflineAudioContext` **at the file's own rate**
  (check the browser's ceiling; Chrome and Firefox go well above 192 kHz),
  hands the samples to a worker for the measurements, then **drops the
  full-rate samples**. For playback inside the popup (switching, level
  matching, ABX, the difference) it keeps a copy decoded at the
  `AudioContext`'s own rate, which is what the speakers get anyway. This
  bounds memory (about 115 MB per 5-minute song at 48 kHz stereo); hence the
  6-song limit.
- Decoded float samples hold 24-bit values exactly, so the bit-depth check
  can work on them.
- The measurements follow their standards: BS.1770-4 (K-weighting, gating,
  true peak by 4x oversampling), EBU Tech 3342 (loudness range), the DR
  meter algorithm (3 s blocks, top 20% RMS, second-highest peak).
- Spectrograms are computed once per song at a fixed resolution and drawn
  to a canvas; zooming redraws from those numbers.
- Time alignment for switching and the difference test: cross-correlation
  over an excerpt; songs at different rates are compared at a common rate.

## Approaches considered

**Keeping playback going across the page's reloads** (the user chose 1):

1. *Resume after a reload*: save the player's state, start again from it
   after the reload; a gap of a second or two. Small, self-contained, and
   becomes unneeded if the reloads go.
2. *A pop-out player window* that never reloads, controlled from the page:
   no gaps, but two windows and a bar that is only a remote.
3. *Remove the reloads*: no gaps, one window, but a large, risky refactor
   of `hosting.ts` and the views; a project of its own.

**Getting the audio**: only the older path (simpler, one fragile scrape
fewer) or both (the user chose both, newer first as in qbz, because Qobuz
is expected to retire the older one).

**Where audio lives**: memory only (chosen) versus a disk cache (faster
replays, but decrypted files on disk; an anti-goal).

**Where the analysis runs**: the server cannot decode FLAC without writing a
decoder (no dependencies), so it runs in the browser, which decodes FLAC
natively.

## Order of work

One release with everything above (the user's choice), built in this order
on one branch, each step working and tested before the next (designer's
call): (1) the audio route with both paths, the memory cache and the player
bar with queue, shuffle, repeat, Media Session and resuming after a reload;
(2) Preview; (3) Compare, its analyses, the difference test and ABX.

## Left to the builder

- The exact ticket scheme for the audio route, and whether the delivered
  format travels in a header or a JSON call.
- The streaming response's shape in `http.ts`/`router.ts`.
- Cache eviction details beyond "LRU by bytes, capped".
- How the queue panel, the Compare popup and the buttons look, within the
  existing styles (`styles.css`, the Cover glow direction).
- Spectrogram resolution, colours and zoom controls; the number of ABX
  trials (default 16 is common) and the layout of the results.
- Keyboard shortcuts beyond Compare's 1-6 (space for play/pause is
  expected).
- The ADR (next number, 0025): playback, the two paths and their
  fragilities, the streaming route and its ticket, memory-only audio, the
  CSP change, and the qbz credit.
- README section, CHANGELOG entry, CLAUDE.md lines for the new modules.
- Live checks (the `run-crosstune` skill): both paths, every format, the
  seed in the bundle, a range at 0:30 on each path, resuming after a reload
  in Chrome and Firefox.
