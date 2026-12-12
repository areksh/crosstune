/**
 * Opening a Qobuz song for playback and reading byte ranges of it: the newer
 * segmented, encrypted route (CMAF) first, the whole-file stream URL as the
 * fallback, stepping down from the highest quality allowed until a format
 * plays. A CMAF song is served as a plain FLAC file: the init segment's FLAC
 * header followed by every segment decrypted, in order.
 *
 * The orchestration follows qbz (github.com/vicrodh/qbz), MIT, (c) 2024
 * blitzkriegfc (crates/qbz-qobuz/src/cmaf.rs `setup_streaming`,
 * `fetch_all_segments`; crates/qbz-qobuz/src/client.rs
 * `get_stream_url_with_fallback`).
 *
 * Decrypted audio is held only in the memory cache it is given; nothing is
 * written to disk. No error message carries a CDN address (they hold tokens).
 *
 * Probed live on 2026-12-12 (read-only; one Qobuz account, three albums' songs):
 *
 *  - The web player's CMAF seed is not a literal in the bundle: it is rebuilt
 *    from `initialSeed("<head>", utimezone.berlin)` plus that zone's table
 *    entry (bundle.ts `extractCmafSeed`). It equalled the fallback seed.
 *  - Every FLAC format opened by CMAF (`session/start` with `profile=qbz-1`,
 *    then `file/url`) and, with CMAF forced to fail, by the stream URL: header,
 *    a range and the tail read correctly on each (16/44.1, 24/48, 24/88.2).
 *    Piped whole through ffmpeg's FLAC decoder (per-frame CRC), from the CMAF
 *    route only, with no error: 16/44.1 (28 MB) and 24/48 (64 MB). The 24/88.2
 *    song got header, range and tail reads only, not a whole decode.
 *  - MP3 has no CMAF form: "mp3" always opens by the stream URL (MP3 320).
 *  - Asking for a higher format than the song has delivers its own: 24/96 and
 *    24/192 asked of a 24/88.2 song both gave 24/88.2, of a 16/44.1 song both
 *    gave 16/44.1. No song in this probe had a 24/192 file; 24/192 was checked through Compare
 *    (Task 15): a 24/192 song fetched through /audio, decoded at 192 kHz in
 *    about 3.5 to 4 s and played in the popup, not on each path.
 *  - The same song's FLAC is 18 bytes larger by CMAF than by the stream URL
 *    (the synthesised SEEKTABLE), so the two routes' sizes are never mixed.
 *  - A range at 15% of the file answered in 0.2 to 0.5 s from either route;
 *    the last ten bytes and a range past the end behave as the route tests say
 *    (206, 416). One stream-URL open of a 133 MB file took 12.8 s once, 0.2 to
 *    0.4 s otherwise.
 *  - Songs flagged unstreamable (29 tried) were all "unavailable". Not seen: a
 *    song Qobuz offers only as a 30-second sample (this account has the rights
 *    to what it tried), an address that expired mid-song, Firefox, and audible
 *    playback (headless Chromium did not advance time).
 */

import type { QobuzClient } from "../client.js";
import { QobuzError } from "../errors.js";
import type { ByteCache } from "./byte-cache.js";
import { deriveSessionKey, unwrapContentKey } from "./cmaf-crypto.js";
import { decryptSegment, parseInitSegment, type SegmentEntry } from "./cmaf-parser.js";
import { withSeekTable } from "./flac-header.js";
import { deliveredLabel, stepDown, type PlayerQuality } from "./formats.js";
import { slicesFor } from "./segment-map.js";

/** The client calls playback needs (satisfied by `QobuzClient`). */
export type AudioClient = Pick<
  QobuzClient,
  "getFileUrl" | "startCmafSession" | "cmafFileUrl" | "fetchCdn" | "cmafSeed"
>;

/** A song opened in one format, as the routes see it. */
export interface OpenedAudio {
  /** `"<trackId>:<formatId>"`, the delivered format. */
  key: string;
  trackId: number;
  formatId: number;
  path: "cmaf" | "legacy";
  contentType: "audio/flac" | "audio/mpeg";
  /** Bytes of the whole file served. */
  size: number;
  /** What was delivered: "FLAC 24/96", "MP3 320". */
  label: string;
  bitDepth?: number;
  /** kHz, as Qobuz gives it. */
  samplingRate?: number;
}

export type PlaybackErrorKind = "sample-only" | "unavailable" | "failed";

/**
 * Why a song cannot be played: Qobuz offers only its 30-second sample, no
 * format of it plays (every format answered a 404, or was restricted), or a
 * call failed (Qobuz unreachable or refusing, an answer that could not be
 * read, a segment that did not decrypt to its length). A sign-in Qobuz no
 * longer accepts is not one of these: its `QobuzError` ("authentication")
 * is thrown as it is.
 */
export class PlaybackError extends Error {
  readonly kind: PlaybackErrorKind;

  constructor(kind: PlaybackErrorKind, message: string, options: { cause?: unknown } = {}) {
    super(message, options);
    this.name = "PlaybackError";
    this.kind = kind;
  }
}

/** Restriction codes that mean the asked format is not what would be served (as qbz judges). */
const UNPLAYABLE_RESTRICTIONS = new Set([
  "FormatRestrictedByFormatAvailability",
  "SampleRestrictedByRightHolders",
]);
/** Renew a CMAF session when fewer seconds than this remain. */
const SESSION_MARGIN_SECONDS = 60;
/** How long an opened song's addresses and keys are reused. */
const REMEMBER_SECONDS = 600;
/** The stream URL is read, and cached, in chunks of this many bytes, aligned. */
const CHUNK_BYTES = 2 ** 20;

interface CmafState {
  path: "cmaf";
  opened: OpenedAudio;
  openedAt: number;
  header: Uint8Array;
  segments: SegmentEntry[];
  urlTemplate: string;
  contentKey: Buffer;
  /** A fresh address being fetched, shared by the reads that found theirs expired. */
  refreshing?: Promise<void>;
}

interface LegacyState {
  path: "legacy";
  opened: OpenedAudio;
  openedAt: number;
  url: string;
  refreshing?: Promise<void>;
}

type OpenState = CmafState | LegacyState;

/** Why a format was passed over. */
type Miss = "sample" | "restricted";

interface Session {
  sessionId: string;
  expiresAt: number;
  sessionKey: Buffer;
}

function unplayable(file: { restrictions: readonly string[] }): boolean {
  return file.restrictions.some((code) => UNPLAYABLE_RESTRICTIONS.has(code));
}

/** Where an opened song is remembered: the two routes' files of one format are not the same bytes. */
function slot(key: string, path: "cmaf" | "legacy"): string {
  return `${key}/${path}`;
}

function isAuthentication(error: unknown): boolean {
  return error instanceof QobuzError && error.kind === "authentication";
}

/** Qobuz's 404 for one song: the only answer that says a format is unavailable. */
function isUnavailable(error: unknown): boolean {
  return error instanceof QobuzError && error.kind === "not-found";
}

function differentFile(): PlaybackError {
  return new PlaybackError("failed", "Qobuz no longer serves this song as it did");
}

function isExpiredAddress(status: number): boolean {
  return status === 403 || status === 410;
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

async function bytesOf(response: Response): Promise<Uint8Array> {
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Whether a stream-URL answer is bytes `start..end` of a file of `size` bytes:
 * a 206 naming exactly that range and total, or a 200 (the whole file) when
 * the chunk is the whole file.
 */
function answersPart(response: Response, length: number, start: number, end: number, size: number): boolean {
  if (length !== end - start + 1) return false;
  if (response.status === 200) return start === 0 && length === size;
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec((response.headers.get("Content-Range") ?? "").trim());
  return range !== null && Number(range[1]) === start && Number(range[2]) === end && Number(range[3]) === size;
}

function cdnFailure(status: number): PlaybackError {
  return new PlaybackError("failed", `The Qobuz audio server answered HTTP ${status}`);
}

/**
 * The results of `fetchOne(0..count-1)` in order, with up to `atOnce` of them
 * under way at a time. A fetch still running when the reader stops is left to
 * settle; its failure is not reported.
 */
async function* inOrder<T>(count: number, fetchOne: (i: number) => Promise<T>, atOnce: number): AsyncGenerator<T> {
  const pending: Promise<T>[] = [];
  let next = 0;
  for (let i = 0; i < count; i++) {
    while (next < count && pending.length < atOnce) {
      const fetching = fetchOne(next++);
      fetching.catch(() => undefined);
      pending.push(fetching);
    }
    yield await pending.shift()!;
  }
}

export class QobuzAudio {
  readonly #client: AudioClient;
  readonly #cache: ByteCache;
  readonly #now: () => number;
  readonly #segmentsAtOnce: number;
  readonly #opened = new Map<string, OpenState>();
  readonly #fetching = new Map<string, Promise<Uint8Array>>();
  #session: Session | undefined;
  #starting: Promise<Session> | undefined;
  /** Closed (signed out, or replaced): nothing is opened, remembered or cached any more. */
  #closed = false;

  constructor(options: { client: AudioClient; cache: ByteCache; now?: () => number; segmentsAtOnce?: number }) {
    this.#client = options.client;
    this.#cache = options.cache;
    this.#now = options.now ?? (() => Date.now() / 1000);
    this.#segmentsAtOnce = Math.max(1, options.segmentsAtOnce ?? 3);
  }

  /**
   * Open a song in the best format it plays in, from `highest` down: by CMAF,
   * else by the stream URL. A format answered as a sample or restricted is
   * passed over (a CMAF sample without asking the stream URL). Rejects with a
   * {@link PlaybackError}: "failed" when a call failed, else "sample-only" when
   * some format was offered as a sample, else "unavailable"; or with the
   * `QobuzError` itself when Qobuz no longer accepts the sign-in. With
   * `legacyOnly` CMAF is never tried; only a song remembered by the same route
   * choice (CMAF, or the stream URL with `legacyOnly`) is reused.
   */
  async open(trackId: number, highest: PlayerQuality, options: { legacyOnly?: boolean } = {}): Promise<OpenedAudio> {
    this.#refuseClosed();
    const legacyOnly = options.legacyOnly === true;
    this.#forgetOld();
    let sample = false;
    let failure: unknown;
    for (const formatId of stepDown(highest)) {
      const known = this.#opened.get(slot(`${trackId}:${formatId}`, legacyOnly ? "legacy" : "cmaf"));
      if (known) return { ...known.opened };
      let result: OpenState | Miss;
      try {
        result = await this.#openFormat(trackId, formatId, legacyOnly);
      } catch (error) {
        if (isAuthentication(error)) throw error;
        // Only a 404 says the format is unavailable; anything else failed.
        if (!isUnavailable(error)) failure ??= error;
        continue;
      }
      if (typeof result === "string") {
        sample ||= result === "sample";
        continue;
      }
      this.#remember(result);
      return { ...result.opened };
    }
    if (failure !== undefined) {
      throw new PlaybackError("failed", "Qobuz could not open this song", { cause: failure });
    }
    if (sample) {
      throw new PlaybackError("sample-only", "Qobuz only offers a sample of this song");
    }
    throw new PlaybackError("unavailable", "Qobuz cannot play this song");
  }

  /**
   * Make sure `opened` can still be read as the same file: the remembered
   * state, or the song opened again by the same route in the same format.
   * Never steps down. Rejects with a "failed" {@link PlaybackError} when it
   * cannot be opened again or Qobuz now serves another file (another format,
   * another size); or with the `QobuzError` when the sign-in is refused.
   */
  async reopen(opened: OpenedAudio): Promise<OpenedAudio> {
    return { ...(await this.#stateFor(opened)).opened };
  }

  /**
   * Let go of everything: the remembered songs (their addresses and keys), the
   * session and the cached audio. A load still under way is not cached, and
   * this object opens nothing more. Called when Qobuz is signed out or
   * signed in again.
   */
  close(): void {
    this.#closed = true;
    this.#opened.clear();
    this.#fetching.clear();
    this.#session = undefined;
    this.#cache.clear();
  }

  #refuseClosed(): void {
    if (this.#closed) throw new PlaybackError("failed", "Qobuz was signed out");
  }

  #remember(state: OpenState): void {
    if (!this.#closed) this.#opened.set(slot(state.opened.key, state.path), state);
  }

  /** The bytes `start..endInclusive` of an opened song, in order. */
  async *read(opened: OpenedAudio, start: number, endInclusive: number): AsyncIterable<Uint8Array> {
    const state = await this.#stateFor(opened);
    const last = Math.min(endInclusive, state.opened.size - 1);
    if (last < start) return;
    if (state.path === "cmaf") {
      const { header, slices } = slicesFor(start, last, state.header.length, state.segments);
      if (header) yield state.header.subarray(header.skip, header.skip + header.take);
      const segments = inOrder(slices.length, (i) => this.#segment(state, slices[i]!.segment), this.#segmentsAtOnce);
      let i = 0;
      for await (const data of segments) {
        const slice = slices[i++]!;
        yield data.subarray(slice.skip, slice.skip + slice.take);
      }
      return;
    }
    const first = Math.floor(start / CHUNK_BYTES);
    const count = Math.floor(last / CHUNK_BYTES) - first + 1;
    const chunks = inOrder(count, (i) => this.#chunk(state, first + i), this.#segmentsAtOnce);
    let chunk = first;
    for await (const data of chunks) {
      const base = chunk++ * CHUNK_BYTES;
      yield data.subarray(Math.max(start, base) - base, Math.min(last + 1, base + data.length) - base);
    }
  }

  #forgetOld(): void {
    const now = this.#now();
    for (const [key, state] of this.#opened) {
      if (now - state.openedAt >= REMEMBER_SECONDS) this.#opened.delete(key);
    }
  }

  /**
   * CMAF, and the stream URL when CMAF fails (only the stream URL when
   * `legacyOnly`); a miss passes the format over. When CMAF failed for any
   * reason but a 404, the stream URL's 404 does not make the format
   * unavailable: CMAF's failure is thrown instead.
   */
  async #openFormat(trackId: number, formatId: number, legacyOnly: boolean): Promise<OpenState | Miss> {
    if (legacyOnly) return this.#openLegacy(trackId, formatId);
    let cmafError: unknown;
    try {
      return await this.#openCmaf(trackId, formatId);
    } catch (error) {
      if (isAuthentication(error)) throw error;
      cmafError = error;
    }
    try {
      return await this.#openLegacy(trackId, formatId);
    } catch (error) {
      if (isUnavailable(error) && !isUnavailable(cmafError)) throw cmafError;
      throw error;
    }
  }

  /**
   * The opened song's state, opened again by the same route once it is
   * forgotten. The answer must be the same format and size, or it is another
   * file and the read fails.
   */
  async #stateFor(opened: OpenedAudio): Promise<OpenState> {
    this.#refuseClosed();
    const known = this.#opened.get(slot(opened.key, opened.path));
    if (known && known.opened.size === opened.size && this.#now() - known.openedAt < REMEMBER_SECONDS) {
      return known;
    }
    let result: OpenState | Miss;
    try {
      result = opened.path === "cmaf"
        ? await this.#openCmaf(opened.trackId, opened.formatId)
        : await this.#openLegacy(opened.trackId, opened.formatId);
    } catch (error) {
      if (isAuthentication(error)) throw error;
      throw new PlaybackError("failed", "Qobuz could not open this song again", { cause: error });
    }
    if (typeof result === "string" || result.opened.key !== opened.key || result.opened.size !== opened.size) {
      throw differentFile();
    }
    this.#remember(result);
    return result;
  }

  /** The CMAF session, started or renewed when under a minute remains; one start at a time. */
  async #ensureSession(): Promise<Session> {
    const current = this.#session;
    if (current && current.expiresAt - this.#now() >= SESSION_MARGIN_SECONDS) return current;
    this.#starting ??= (async () => {
      try {
        const started = await this.#client.startCmafSession();
        const session = {
          sessionId: started.sessionId,
          expiresAt: started.expiresAt,
          sessionKey: deriveSessionKey(this.#client.cmafSeed, started.infos),
        };
        if (!this.#closed) this.#session = session;
        return session;
      } finally {
        this.#starting = undefined;
      }
    })();
    return this.#starting;
  }

  /**
   * The segment URL template and content key of one format, or why it is
   * passed over. A session Qobuz refuses (any answer but a 404, a 429 or a
   * 401) is dropped, so the next call starts a fresh one rather than waiting
   * for its expiry.
   */
  async #cmafFile(trackId: number, formatId: number) {
    const session = await this.#ensureSession();
    let file;
    try {
      file = await this.#client.cmafFileUrl(trackId, formatId, session.sessionId);
    } catch (error) {
      if (error instanceof QobuzError && error.kind === "api-response" && this.#session === session) {
        this.#session = undefined;
      }
      throw error;
    }
    if (file.sample) return "sample" as const;
    if (unplayable(file)) return "restricted" as const;
    return { file, contentKey: unwrapContentKey(session.sessionKey, file.key) };
  }

  async #openCmaf(trackId: number, formatId: number): Promise<CmafState | Miss> {
    const found = await this.#cmafFile(trackId, formatId);
    if (typeof found === "string") return found;
    const { file, contentKey } = found;
    const response = await this.#client.fetchCdn(file.urlTemplate.replaceAll("$SEGMENT$", "0"));
    if (!response.ok) {
      await discard(response);
      throw cdnFailure(response.status);
    }
    const init = parseInitSegment(await bytesOf(response));
    if (init.segments.length === 0) throw new PlaybackError("failed", "Qobuz init segment lists no segments");
    const header = withSeekTable(init.flacHeader, init.segments);
    const size = init.segments.reduce((sum, s) => sum + s.byteLength, header.length);
    const bitDepth = file.bitDepth ?? init.bitsPerSample;
    const samplingRate = file.samplingRate ?? init.sampleRate / 1000;
    const delivered = file.formatId;
    return {
      path: "cmaf",
      opened: {
        key: `${trackId}:${delivered}`,
        trackId,
        formatId: delivered,
        path: "cmaf",
        contentType: "audio/flac",
        size,
        label: deliveredLabel({ mimeType: "audio/flac", bitDepth, samplingRate }),
        bitDepth,
        samplingRate,
      },
      openedAt: this.#now(),
      header,
      segments: init.segments,
      urlTemplate: file.urlTemplate,
      contentKey,
    };
  }

  async #openLegacy(trackId: number, formatId: number): Promise<LegacyState | Miss> {
    const file = await this.#client.getFileUrl(trackId, formatId);
    if (file.sample) return "sample";
    if (unplayable(file)) return "restricted";
    const response = await this.#client.fetchCdn(file.url, { start: 0, end: 0 });
    await discard(response);
    if (!response.ok) throw cdnFailure(response.status);
    // A 206 names the total after the slash; a server that ignores the range answers 200 with it all.
    const size = Number(
      response.status === 206
        ? (/\/(\d+)\s*$/.exec(response.headers.get("Content-Range") ?? "")?.[1] ?? NaN)
        : (response.headers.get("Content-Length") ?? NaN),
    );
    if (!Number.isSafeInteger(size) || size <= 0) {
      throw new PlaybackError("failed", "The Qobuz audio server did not say how long the file is");
    }
    const delivered = file.formatId;
    const opened: OpenedAudio = {
      key: `${trackId}:${delivered}`,
      trackId,
      formatId: delivered,
      path: "legacy",
      contentType: /mpeg|mp3/i.test(file.mimeType) ? "audio/mpeg" : "audio/flac",
      size,
      label: deliveredLabel(file),
    };
    if (file.bitDepth !== undefined) opened.bitDepth = file.bitDepth;
    if (file.samplingRate !== undefined) opened.samplingRate = file.samplingRate;
    return { path: "legacy", opened, openedAt: this.#now(), url: file.url };
  }

  /** One fetch of `key` at a time; the result is cached. */
  #cached(key: string, load: () => Promise<Uint8Array>): Promise<Uint8Array> {
    const hit = this.#cache.get(key);
    if (hit) return Promise.resolve(hit);
    const under = this.#fetching.get(key);
    if (under) return under;
    const loading = load()
      .then((bytes) => {
        // Closed meanwhile (a sign-out): the bytes go to this reader only.
        if (!this.#closed) this.#cache.set(key, bytes);
        return bytes;
      })
      .finally(() => this.#fetching.delete(key));
    this.#fetching.set(key, loading);
    return loading;
  }

  /**
   * A fetch of the state's current address, answered once more after a fresh
   * address when the CDN says the one used has expired. Concurrent readers
   * that find the same address expired share one renewal.
   */
  async #fetchFresh(
    state: OpenState,
    address: () => string,
    range: { start: number; end: number } | undefined,
    renew: () => Promise<void>,
  ): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const used = address();
      const response = await this.#client.fetchCdn(used, range);
      if (response.ok) return response;
      await discard(response);
      if (attempt > 0 || !isExpiredAddress(response.status)) throw cdnFailure(response.status);
      if (address() === used) {
        state.refreshing ??= renew().finally(() => {
          state.refreshing = undefined;
        });
        try {
          await state.refreshing;
        } catch (error) {
          throw new PlaybackError("failed", "Qobuz could not renew the song's address", { cause: error });
        }
      }
    }
  }

  /** Segment `n` (1-based) decrypted, checked against its length in the table. */
  #segment(state: CmafState, n: number): Promise<Uint8Array> {
    return this.#cached(`${state.opened.key}#${n}`, async () => {
      const response = await this.#fetchFresh(
        state,
        () => state.urlTemplate.replaceAll("$SEGMENT$", String(n)),
        undefined,
        async () => {
          const found = await this.#cmafFile(state.opened.trackId, state.opened.formatId);
          if (typeof found === "string" || found.file.formatId !== state.opened.formatId) throw differentFile();
          state.urlTemplate = found.file.urlTemplate;
          state.contentKey = found.contentKey;
        },
      );
      const encrypted = await bytesOf(response);
      let plain: Uint8Array;
      try {
        plain = decryptSegment(encrypted, state.contentKey);
      } catch (error) {
        throw new PlaybackError("failed", `Segment ${n} could not be decrypted`, { cause: error });
      }
      const expected = state.segments[n - 1]?.byteLength;
      if (plain.byteLength !== expected) {
        throw new PlaybackError("failed", `Segment ${n} decrypted to ${plain.byteLength} bytes, not ${expected}`);
      }
      return plain;
    });
  }

  /**
   * Chunk `c` of the stream URL's file: the aligned 1 MiB at `c * CHUNK_BYTES`.
   * A renewed address must be the same format, neither a sample nor
   * restricted; every answer must be this part of a file of the opened size.
   */
  #chunk(state: LegacyState, c: number): Promise<Uint8Array> {
    return this.#cached(`${state.opened.key}@${c}`, async () => {
      const start = c * CHUNK_BYTES;
      const end = Math.min(state.opened.size, start + CHUNK_BYTES) - 1;
      const response = await this.#fetchFresh(state, () => state.url, { start, end }, async () => {
        const file = await this.#client.getFileUrl(state.opened.trackId, state.opened.formatId);
        if (file.sample || unplayable(file) || file.formatId !== state.opened.formatId) throw differentFile();
        state.url = file.url;
      });
      const bytes = await bytesOf(response);
      if (!answersPart(response, bytes.byteLength, start, end, state.opened.size)) {
        throw new PlaybackError("failed", "The Qobuz audio server answered a different part of the file");
      }
      return bytes;
    });
  }
}
