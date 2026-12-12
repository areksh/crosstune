# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# Project: crosstune

Local-first tools for music on Qobuz, TIDAL and Spotify (playlist builders,
deduplicator, upgrade and repair, import/export/backup, a playlist manager,
managed playlists, copying between services and two-way linked playlists),
exposed through a CLI and a local web UI. TypeScript, Node >=18, ESM. It was
called `qobuz-helper` until ADR-0014; nothing of that name is kept in the code
or user docs (the CHANGELOG history and the immutable ADRs keep it). The README
is the user-facing manual; the architectural reasoning is in `docs/adr/` (read
0001-0003 before structural work, 0010-0013 before touching services,
accounts, matching or sync, and 0016-0017 before touching undo, History or
managed playlists: Spotify's entry ids are positional, so neither may treat a
stored entry id as identifying a copy over time; 0021-0022 before touching Last.fm, ListenBrainz or MusicBrainz).

## Commands

```sh
npm test                                   # vitest run (whole suite)
npx vitest run src/features/deduplicate.test.ts   # one file
npx vitest run -t "exact case-insensitive"  # tests whose name matches
npx vitest run --coverage                  # v8 branch coverage (diagnostic only)
npm run typecheck   # two passes: tsconfig.json (server/CLI) and tsconfig.web.json (DOM)
npm run build       # tsc -> dist/, then scripts/build-web.mjs (esbuild) -> dist/web/
npm run dev -- <command> [args]            # run the CLI via tsx, e.g. `npm run dev -- accounts`
npm run ui          # build, then serve the web UI (the UI needs a build; dev does not)
```

To start, drive or screenshot the running UI, call its API, or try an adapter
against the live services, use the `run-crosstune` skill
(`.claude/skills/run-crosstune/`): a headless-Chromium driver and a live-API
harness, with verified commands.

There is no linter or formatter configured. Run both `npm test` and
`npm run typecheck` before calling work done -- vitest does not type-check, and
`src/web` is only checked by the second tsconfig.

## Hard constraints

- **No official Qobuz API.** `app_id`/secrets are scraped from the web player's
  `bundle.js` (`src/services/qobuz/bundle.ts`, regex-fragile by nature) and
  requests are signed (`src/services/qobuz/signing.ts`). Breakage after a Qobuz
  bundle change is expected maintenance, not a design flaw.
- **TIDAL and Spotify through their official APIs**, each with an app the user
  registers (its client id is entered on the Accounts page; Spotify's owner
  needs Premium). OAuth with PKCE; the sign-in comes back to a loopback
  listener on port 53683 (`src/cli/sign-in-listener.ts`) or is pasted.
- **The browser never talks to a service**: the local server owns every client
  and sign-in, and no token is ever sent to the page.
- **Zero runtime dependencies** (for `npx` portability): `node:http`,
  `node:crypto`, built-in `fetch`. No server or UI framework. esbuild/vitest/tsx
  are dev-only. Do not add a runtime dependency without an ADR.
- `NodeNext` modules: relative imports use the `.js` extension. `strict` and
  `noUncheckedIndexedAccess` are on.

## Architecture

Layers, dependencies pointing downwards only:

- `src/services/` -- the music services behind one `MusicService` interface
  (`service.ts`, with `capabilities` saying what each can do) and a neutral
  model (`model.ts`). Every id is tagged with its service, `"<service>:<native>"`
  (`ids.ts`; ADR-0010). `hub.ts` holds the connected services (one, or all of
  them merged); `gap-filler.ts` wraps each to take what it lacks from another
  (Spotify's top tracks and similar artists) and to find another service's
  artist or album here. `similar-source.ts` (beside it) wraps a service to take
  its similar artists from the one chosen (`defaults.similarFrom`: service,
  Qobuz, TIDAL, Last.fm or ListenBrainz), found again here by exact name; the chosen source
  answers alone, never falling back. Adapters: `qobuz/` (the scraped-bundle client, batching
  and 400-backoff; import from `qobuz/index.js`), `tidal/` and `spotify/` (each
  a client, model parsers and the service; probed live 2026-11-23, results at
  the top of their `service.ts`). Each has a fake (`fake-*.test-support.ts`)
  and runs the shared contract tests (`contract.test-support.ts`).
- `src/sources/` -- the layer the fact sources share (ADR-0022): capability
  interfaces (`capabilities.ts`: similar songs, similar artists, recording and
  artist ids), `SourceError`, the request helper (`http.ts`: User-Agent, retries,
  no URL in an error), the limiter (with `X-RateLimit-*` pacing), the sharded
  cache and the table of what each source offers. A feature takes the minimal
  capability it needs; a chosen source that is off or failing is the error,
  never a fallback.
- `src/lastfm/` -- Last.fm, read-only, with a username and API key (ADR-0021).
  A source of names, not a `MusicService`: no account, no adapter. Settings
  section `lastfm` (the masked `publicLastfm` is the only view; the key is in
  no error or log), a client paced to 4 requests a second, and a 30-day cache
  of answers under `$XDG_CACHE_HOME/crosstune/lastfm/` (disposable, not in
  backups).
- `src/listenbrainz/` and `src/musicbrainz/` -- the same shape. ListenBrainz
  (similar songs and artists; an optional token, masked as `tokenEnds`) finds
  the MusicBrainz ids its labs answers need by ISRC, then name; MusicBrainz
  (ids by ISRC or exact name; nothing to enter) is held to 1 request a second
  by one limiter shared by the whole process. Both are off with no settings
  section and each has its own cache folder.
- `src/cli/source-store.ts` -- the settings sections, cache files and the
  registry that hands out each source's client (`processSources()`), with the
  `/api/lastfm`, `/api/listenbrainz` and `/api/musicbrainz` routes
  (`src/server/*-routes.ts`) and the Settings Sources area.
- `src/services/cached-service.ts` -- the cache over each service (ADR-0023),
  applied in `openConnections` beneath the gap filler: catalogue reads by kind
  with the user's times (`src/settings/cache.ts`, settings section `cache`), and
  a playlist's songs kept while its change mark (`playlist-stamp.ts`, probed
  live: Qobuz and TIDAL yes, Spotify no) is unchanged. Playlists are read whole
  unless the caller runs in `withSavedPlaylists` (`read-context.ts`; only the
  open and Compare resolve routes do); `withFreshSongs` reads every kind fresh,
  for whatever judges whether songs play (Upgrade, Library health, and
  `getTrack` checks in match, sync and restore). The page maps
  `node:async_hooks` to `src/web/shims/async-hooks.ts`. Nothing that writes may run in
  `withSavedPlaylists`. Folders: `$XDG_CACHE_HOME/crosstune/services/<service>/<account hash>/`
  (`src/cli/service-cache-store.ts`), removed on sign-out.
- `src/services/qobuz/audio/` -- Qobuz playback (ADR-0025). `QobuzAudio`
  (`qobuz-audio.ts`) opens a song from `player.highestQuality` down by CMAF
  (`cmaf-crypto.ts`, `cmaf-parser.ts`, ported from qbz, MIT, (c) 2024
  blitzkriegfc, credited in each file), else by the stream URL (only that
  with `player.legacyStream`), `reopen`s exactly that file (never stepping
  down) and reads byte ranges (`segment-map.ts`); `flac-header.ts`
  synthesises a SEEKTABLE; `byte-cache.ts` is a memory-only LRU capped by
  `player.memoryCacheMb`, one per sign-in (`audio-holder.ts` closes it on
  sign-out); `PlaybackError` is sample-only | unavailable (a 404 only) |
  failed, and a refused sign-in is thrown as it is. Nothing decrypted is
  written to disk. The seed is read by `extractCmafSeed` (`bundle.ts`, the
  live shape is a rebuild, not a literal) with a fallback; probe notes at the
  top of `qobuz-audio.ts`.
- `src/accounts/` -- signing in and out, one account per service (ADR-0011).
- `src/features/` -- the tools themselves, as pure functions. Each declares the
  minimal client interface it needs; services satisfy these structurally, and
  tests stub them with `vi.fn`. Every tool is split into **resolve** (build an
  editable plan, report unmatched input rather than failing) and **commit**
  (write it). The web UI reviews between the two; the CLI either composes both
  or only writes with `--apply`. Matching across services is `match.ts`
  (ISRC, then name; remembered choices; ADR-0012). Resolve fan-out goes through
  `mapWithConcurrency` (`concurrency.ts`), which preserves input order.
  Other tools' import files are read by `import-formats.ts` (and `plist.ts`).
  Compare (`compare.ts`) reuses Combine's song grouping (`groupCopies`); its
  removals go through `POST /api/compare/remove` (`src/server/compare-routes.ts`)
  and its adds through `/api/commit` or the transfer routes.
- `src/settings/` -- the pure settings model (the never-list, two switches
  and the saved defaults -- keep, public, fit, service; ADR-0018); the file is
  `src/cli/settings-store.ts`.
- `src/settings/preferences.ts` -- the `preferences` section of
  `settings.json` (ADR-0024): groups `ui`, `schedule`, `kept`, `advanced`, a
  pure model like the cache's (read with a fallback per field, a change
  refused naming the field, stored as only what differs from
  `PREFERENCE_DEFAULTS`); `shortening.ts` says whether a change shortens what
  is kept. The store and throttled reader are `src/cli/preferences-store.ts`,
  the routes `src/server/preferences-routes.ts`. `readsAtOnce()` and
  `lengthSlack()` are process configuration that glue sets at start, on each
  scheduled tick and after a change; features take every other value as a
  parameter, never reading it from disk. Tool defaults are not here but in
  `defaults`.
- `src/notify/` -- what a scheduled pass tells the user (ADR-0019): `noticesOf`
  turns a pass's facts into notices with stable keys, `toSend` keeps a standing
  problem to once and then weekly (`notify-state.json`, changed only through
  the store's atomic `update`, under a lock), `messageOf` and
  `requestFor` shape one message per channel, `send` posts it (10 s, in
  parallel, never throws; no result, name or error it produces carries an
  address) and `notifyAfterPass` ties them; the weekly digest is `digest.ts`
  (when it is due, from the stamp in `notify-state.json`; the message). Channels
  live in `settings.json` under `notify`; the masked `publicNotify` is the only
  view of them.
- `src/backup/` -- the scheduled backup, the first upkeep (ADR-0020): its
  settings (`backup` in `settings.json`) and state (`upkeep-state.json`), which
  files a run writes, keeps and removes, when it is due, and `runUpkeep`, which
  the scheduled pass calls after the jobs and links and which never throws.
- `src/jobs/` -- managed playlists and tidy-ups run on a schedule (ADR-0007);
  which copies a job owns on Spotify is `ownership.ts` (by song and added date,
  ADR-0017); what the passes did over a period, from the run log, is
  `digest.ts` (`jobs digest`, `GET /api/jobs/digest`, the weekly message).
- `src/sync/` -- linked playlists: a three-way merge per run that writes
  nothing on a conflict (ADR-0013).
- `src/cli/` + `src/cli.ts` -- `args.ts` parses each command's flags (pure,
  tested); `cli.ts` is the dispatcher and glue. Everything kept lives under
  `$XDG_CONFIG_HOME/crosstune/` (`config-dir.ts`): sign-ins, accounts, jobs,
  links, matches, settings, notifications, upkeep state, History, and
  `last-pass.json` (the mark a scheduled pass leaves, `src/jobs/heartbeat.ts`).
  (The backup folder is the user's own, outside it.) `doctor.ts` holds the
  `doctor` checks as pure functions over injected probes, `doctor-probes.ts`
  the real probes (they read, and write nothing; the Playlists check reuses
  `standingAttention` from `pass-facts.ts`, which `jobs digest` and the weekly
  summary use too), `doctor-accounts.ts` the
  accounts it resumes over read-only stores (only a refreshed sign-in is
  saved), and `connectors.ts` is where the service connectors are built.
- `src/server/` -- `router.ts` `handleApi` is a pure request -> response
  function (all `/api/*` routes, input validation, service errors mapped to
  4xx/502); route groups for accounts, links, playlists and transfer are in
  their own files. `security.ts` `authorise` checks Host (anti DNS rebinding),
  Origin, and a per-run nonce injected into the served page (header
  `X-Crosstune-Nonce`); `http.ts` is thin socket glue. The page names the
  service it is on in `X-Music-Service` (`all` where a view can show them all).
- `/audio/<ticket>` and the player routes -- `src/server/audio-route.ts`
  (byte ranges, 206/416), `audio-tickets.ts` (32 random bytes, 12 h, at most
  1000; a ticket names the opened file), `byte-range.ts` and
  `player-routes.ts` (`GET /api/player/config`, `POST /api/player/ticket`,
  which reads `player.legacyStream` for each new ticket). The page reads audio
  only from here; the CSP has `media-src 'self'` and `worker-src 'self'`.
- `src/ui/player/` (queue with shuffle, repeat and artist shuffle, saved state,
  controls, preview window, the nesting holds of a preview and Compare
  (`interruptions.ts`), the compare tray, at most 6 songs) and
  `src/ui/audio-analysis/` (FLAC header, FFT and spectrum, cutoff, levels,
  BS.1770-4 loudness with oversampled true peak, DR, alignment, ABX, the
  analysis in `analyse.ts`, verdicts and listening helpers) are DOM-free and
  tested; `src/web/player/` (engine, bar, row buttons, tray),
  `src/web/views/compare-*.ts` and `src/web/analysis-worker.ts` are the glue.
- `src/ui/` -- DOM-free, tested logic for the web page: the hash routes
  (`routes.ts`: `#/` library, `#/p/<id>[/<tool>]` a playlist and a tool on it,
  `#/favourites|all/<service>[/<tool>]`, `#/new/<tool>`, `#/jobs`; old
  addresses redirected), the tools each source offers and how each fills its
  view (`tools.ts`), whether opening a tool must reload the page
  (`hosting-decision.ts`), covers drawn from a name (`cover-art.ts`), what the
  sidebar shows (`library.ts`), which service a one-service tool names
  (`working-service.ts`), and where the saved defaults fill the forms and
  which service the page falls back to (`defaults.ts`). `src/web/` imports it;
  logic the page needs goes here rather than in the untested glue.
- `src/web/` -- vanilla TypeScript, bundled by esbuild. The frame is a top bar
  (`shell.ts`: service tabs that only filter, + New) over a library sidebar
  (`library.ts`: playlists, ticks and group actions); `main.ts` routes hashes
  onto the `VIEWS` sections. A playlist's page is its header and action row
  (`playlist-page.ts`) over the editor. Tools are *hosted* (`hosting.ts`): a
  tool route shows today's tool view under a context bar, its source picker
  hidden and filled from the route; when the route's service or source differs
  from the page's, the page reloads -- always through `reloadHere`, which asks
  about unsaved previews first. Anything handed to the next page across a
  reload is applied only on the page that stays (`VIEW_SHOWN` in
  `route-state.ts`); views ask `isViewShown(view)`, never compare the hash.
  Each tool has a view module in `views/` and a `<section id="view-...">` in
  `index.html`; `api.ts` is the only thing that calls the server, and takes the
  service per call (a playlist's own); a call that names no service waits
  until the page knows its own (the first reads of the settings and accounts).

Logic belongs in the tested pure modules; the glue files (`src/cli.ts`,
`src/web/**`, `src/server/http.ts`, `src/cli/oauth-login.ts`,
`src/cli/sign-in-listener.ts`, `src/cli/open-browser.ts`) are excluded from
coverage in `vitest.config.ts`. Keep them thin.

A new tool typically touches: a feature module and its test; `MusicService`
methods (and each adapter) if it needs new reads or writes; a command in
`cli.ts` with a parser in `args.ts`; routes in `router.ts`; a view, its
`index.html` section and its `VIEWS` entry; the README; and the CHANGELOG. A
new service is an adapter under `src/services/`, a name in `names.ts`, and a
connector in `cli.ts`.

## Conventions

- Tests are co-located `*.test.ts` (Vitest, `describe`/`it`/`expect`), with
  stubbed clients or a fake `fetch` -- no live service calls in the suite.
- Live checks against the real services (with the `run-crosstune` skill) write
  only to scratch playlists named "... (delete me)", deleted afterwards.
- Commits are Conventional Commits with scopes such as `qobuz`, `tidal`,
  `spotify`, `sync`, `cli`, `server`, `web`, or the feature name.
- `CHANGELOG.md` follows Keep a Changelog; add user-facing changes under
  `[Unreleased]`, explaining the symptom and the cause for fixes.
- ADRs are numbered `docs/adr/NNNN-title.md`, immutable once accepted.
- `crosstune.wiki/` is gitignored; it is not currently checked out. The
  repository is `git@github.com:areksh/crosstune.git`.
