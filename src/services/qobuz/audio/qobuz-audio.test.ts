import { describe, expect, it, vi } from "vitest";
import { QobuzError } from "../errors.js";
import type { CmafFile, CmafSession, LegacyFile } from "../client.js";
import { ByteCache } from "./byte-cache.js";
import { withSeekTable } from "./flac-header.js";
import { b64u, cmafSegment, initHeader, initSegment, wrappedKey } from "./cmaf.test-support.js";
import { PlaybackError, QobuzAudio, type AudioClient, type OpenedAudio } from "./qobuz-audio.js";

const SEED = "00112233445566778899aabbccddeeff";
const CONTENT_KEY = Buffer.from("0123456789abcdef");
const NOW = 1_000_000;
const TRACK = 123;

/** Segment `n`'s decrypted bytes: varied, so a misplaced byte shows. */
function plainSegment(n: number, length: number): Buffer {
  return Buffer.from(Array.from({ length }, (_, j) => (n * 31 + j * 7) & 0xff));
}

const SEGMENT_LENGTHS = [700, 500, 900, 300];
const PLAIN = SEGMENT_LENGTHS.map((length, i) => plainSegment(i + 1, length));
/** The served header: STREAMINFO plus a seek table of one point per segment (4096 samples each). */
const HEADER = Buffer.from(withSeekTable(initHeader(), SEGMENT_LENGTHS.map((byteLength) => ({ byteLength, sampleCount: 4096 }))));
const CMAF_FILE = Buffer.concat([HEADER, ...PLAIN]);
/** A legacy file over three 1 MiB chunks. */
const LEGACY_FILE = Buffer.from(Array.from({ length: 2 * 2 ** 20 + 4321 }, (_, j) => (j * 13) & 0xff));

/** Encrypted segment `n` (1-based): one encrypted frame, one plain, and trailing bytes. */
function encryptedSegment(n: number): Buffer {
  const plain = PLAIN[n - 1]!;
  return cmafSegment(CONTENT_KEY, [
    { data: plain.subarray(0, 200), encrypt: true },
    { data: plain.subarray(200, 250), encrypt: false },
  ], plain.subarray(250));
}

function response(body: Uint8Array, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers });
}

interface FakeOptions {
  /** CMAF answers per format; a function to throw, absent for a 404. */
  cmaf?: Record<number, Partial<CmafFile> | (() => never)>;
  /** Legacy answers per format; absent for a 404. */
  legacy?: Record<number, Partial<LegacyFile>>;
  sessionSeconds?: number;
  initLengths?: number[];
}

function notFound(what: string): QobuzError {
  return new QobuzError("not-found", `Qobuz says this song is unavailable (${what} failed with HTTP 404)`);
}

const RESTRICTED = { restrictions: ["FormatRestrictedByFormatAvailability"] };

/** A fake client serving one CMAF song and one legacy file, counting calls. */
function fakeClient(options: FakeOptions = {}) {
  const clock = { now: NOW };
  let sessions = 0;
  let legacyVersion = 0;
  const state = { expiredLegacy: new Set<string>(), expiredTemplates: new Set<string>(), templateVersion: 0 };
  const infos = (n: number) => `${b64u(Buffer.from(`salt${n}`))}.${b64u(Buffer.from("info"))}`;
  const sessionInfos = new Map<string, string>();

  const client = {
    cmafSeed: SEED,
    startCmafSession: vi.fn(async (): Promise<CmafSession> => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      sessions += 1;
      const sessionId = `s${sessions}`;
      sessionInfos.set(sessionId, infos(sessions));
      return { sessionId, expiresAt: clock.now + (options.sessionSeconds ?? 3600), infos: infos(sessions) };
    }),
    cmafFileUrl: vi.fn(async (trackId: number, formatId: number, sessionId: string): Promise<CmafFile> => {
      const answer = (options.cmaf ?? { 27: {}, 7: {}, 6: {} })[formatId];
      if (answer === undefined) throw notFound("file/url");
      if (typeof answer === "function") answer();
      state.templateVersion += 1;
      return {
        urlTemplate: `https://cdn.test/cmaf/${trackId}/${formatId}/v${state.templateVersion}/$SEGMENT$`,
        key: wrappedKey(SEED, sessionInfos.get(sessionId)!, CONTENT_KEY),
        segmentCount: SEGMENT_LENGTHS.length,
        formatId,
        mimeType: "audio/flac",
        bitDepth: formatId === 27 || formatId === 7 ? 24 : 16,
        samplingRate: formatId === 27 ? 192 : formatId === 7 ? 96 : 44.1,
        sample: false,
        restrictions: [],
        ...(answer as Partial<CmafFile>),
      };
    }),
    getFileUrl: vi.fn(async (trackId: number, formatId: number): Promise<LegacyFile> => {
      const answer = options.legacy?.[formatId];
      if (answer === undefined) throw notFound("track/getFileUrl");
      legacyVersion += 1;
      return {
        url: `https://cdn.test/legacy/${trackId}/${formatId}?v=${legacyVersion}`,
        formatId,
        mimeType: formatId === 5 ? "audio/mpeg" : "audio/flac",
        bitDepth: 16,
        samplingRate: 44.1,
        sample: false,
        restrictions: [],
        ...answer,
      };
    }),
    fetchCdn: vi.fn(async (url: string, range?: { start: number; end: number }): Promise<Response> => {
      if (url.includes("/legacy/")) {
        if (state.expiredLegacy.has(url)) return response(new Uint8Array(0), 403);
        if (!range) return response(LEGACY_FILE);
        const end = Math.min(range.end, LEGACY_FILE.length - 1);
        return response(LEGACY_FILE.subarray(range.start, end + 1), 206, {
          "Content-Range": `bytes ${range.start}-${end}/${LEGACY_FILE.length}`,
        });
      }
      const template = url.slice(0, url.lastIndexOf("/"));
      if (state.expiredTemplates.has(template)) return response(new Uint8Array(0), 403);
      const n = Number(url.slice(url.lastIndexOf("/") + 1));
      if (n === 0) return response(initSegment({ segmentLengths: options.initLengths ?? SEGMENT_LENGTHS, sampleRate: 192000 }));
      if (n > SEGMENT_LENGTHS.length) return response(new Uint8Array(0), 404);
      return response(encryptedSegment(n));
    }),
  };
  /** Let every address handed out so far answer 403 from now on. */
  const expireAll = () => {
    for (const call of client.fetchCdn.mock.calls) {
      const url = call[0];
      if (url.includes("/legacy/")) state.expiredLegacy.add(url);
      else state.expiredTemplates.add(url.slice(0, url.lastIndexOf("/")));
    }
  };
  return { client: client satisfies AudioClient, clock, expireAll };
}

function audioOver(fake: ReturnType<typeof fakeClient>, segmentsAtOnce?: number, cache = new ByteCache(() => 64 * 2 ** 20)): QobuzAudio {
  return new QobuzAudio({
    client: fake.client,
    cache,
    now: () => fake.clock.now,
    ...(segmentsAtOnce !== undefined && { segmentsAtOnce }),
  });
}

async function readAll(audio: QobuzAudio, opened: OpenedAudio, start: number, end: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const part of audio.read(opened, start, end)) parts.push(part);
  return Buffer.concat(parts);
}

async function rejection(promise: Promise<unknown>): Promise<PlaybackError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PlaybackError);
  return error as PlaybackError;
}

describe("QobuzAudio.open", () => {
  it("opens by CMAF at the highest format: the header and segments' size, its label", async () => {
    const fake = fakeClient();
    const opened = await audioOver(fake).open(TRACK, "24/192");
    expect(opened).toEqual({
      key: "123:27",
      trackId: TRACK,
      formatId: 27,
      path: "cmaf",
      contentType: "audio/flac",
      size: HEADER.length + 700 + 500 + 900 + 300,
      label: "FLAC 24/192",
      bitDepth: 24,
      samplingRate: 192,
    });
    expect(fake.client.fetchCdn).toHaveBeenCalledWith("https://cdn.test/cmaf/123/27/v1/0");
    expect(fake.client.getFileUrl).not.toHaveBeenCalled();
  });

  it("uses the stream URL when CMAF fails, sized by the Content-Range total", async () => {
    const fake = fakeClient({
      cmaf: { 27: () => { throw new QobuzError("api-response", "file/url failed with HTTP 400"); } },
      legacy: { 27: { bitDepth: 24, samplingRate: 192 } },
    });
    const opened = await audioOver(fake).open(TRACK, "24/192");
    expect(opened).toMatchObject({ path: "legacy", formatId: 27, size: LEGACY_FILE.length, contentType: "audio/flac", label: "FLAC 24/192" });
    expect(fake.client.fetchCdn).toHaveBeenCalledWith(expect.stringContaining("/legacy/123/27"), { start: 0, end: 0 });
  });

  it("serves format 5 by the stream URL as MP3", async () => {
    const fake = fakeClient({ cmaf: {}, legacy: { 5: {} } });
    const opened = await audioOver(fake).open(TRACK, "mp3");
    expect(opened).toMatchObject({ path: "legacy", formatId: 5, contentType: "audio/mpeg", label: "MP3 320" });
  });

  it("steps down past a restricted format", async () => {
    const fake = fakeClient({
      cmaf: { 27: { restrictions: ["FormatRestrictedByFormatAvailability"], formatId: 7 }, 7: {} },
    });
    const opened = await audioOver(fake).open(TRACK, "24/192");
    expect(opened).toMatchObject({ formatId: 7, path: "cmaf", label: "FLAC 24/96" });
    expect(fake.client.getFileUrl).not.toHaveBeenCalled();
  });

  it("starts from the highest quality allowed", async () => {
    const fake = fakeClient();
    const opened = await audioOver(fake).open(TRACK, "16/44.1");
    expect(opened.formatId).toBe(6);
    expect(fake.client.cmafFileUrl).toHaveBeenCalledTimes(1);
  });

  it("refuses a song Qobuz only offers as a sample (CMAF), without trying the stream URL", async () => {
    const fake = fakeClient({ cmaf: { 27: { sample: true }, 7: { sample: true }, 6: { sample: true }, 5: { sample: true } } });
    const error = await rejection(audioOver(fake).open(TRACK, "24/192"));
    expect(error.kind).toBe("sample-only");
    expect(fake.client.getFileUrl).not.toHaveBeenCalled();
  });

  it("refuses a song Qobuz only offers as a sample (stream URL)", async () => {
    const sample = { sample: true };
    const fake = fakeClient({ cmaf: {}, legacy: { 27: sample, 7: sample, 6: sample, 5: sample } });
    const error = await rejection(audioOver(fake).open(TRACK, "24/192"));
    expect(error.kind).toBe("sample-only");
  });

  it("is unavailable when no format plays", async () => {
    const fake = fakeClient({ cmaf: {}, legacy: {} });
    const error = await rejection(audioOver(fake).open(TRACK, "24/192"));
    expect(error.kind).toBe("unavailable");
    expect(fake.client.getFileUrl).toHaveBeenCalledTimes(4);
  });

  it("failed when Qobuz could not be reached", async () => {
    const offline = () => { throw new QobuzError("network", "Qobuz could not be reached"); };
    const fake = fakeClient({ cmaf: { 27: offline, 7: offline, 6: offline, 5: offline } });
    fake.client.getFileUrl.mockRejectedValue(new QobuzError("network", "Qobuz could not be reached"));
    const error = await rejection(audioOver(fake).open(TRACK, "24/192"));
    expect(error.kind).toBe("failed");
    expect(error.cause).toBeInstanceOf(QobuzError);
  });

  it("remembers an opened song for 10 minutes", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const first = await audio.open(TRACK, "24/192");
    expect(await audio.open(TRACK, "24/192")).toEqual(first);
    expect(fake.client.cmafFileUrl).toHaveBeenCalledTimes(1);
    fake.clock.now += 601;
    await audio.open(TRACK, "24/192");
    expect(fake.client.cmafFileUrl).toHaveBeenCalledTimes(2);
  });

  it("with legacyOnly never touches CMAF and steps down by the stream URL", async () => {
    const fake = fakeClient({ legacy: { 27: { restrictions: ["FormatRestrictedByFormatAvailability"] }, 7: {}, 6: {} } });
    const opened = await audioOver(fake).open(TRACK, "24/192", { legacyOnly: true });
    expect(opened).toMatchObject({ key: "123:7", path: "legacy", size: LEGACY_FILE.length });
    expect(fake.client.startCmafSession).not.toHaveBeenCalled();
    expect(fake.client.cmafFileUrl).not.toHaveBeenCalled();
    expect(fake.client.getFileUrl.mock.calls.map((c) => c[1])).toEqual([27, 7]);
  });

  it("with legacyOnly keeps the sample-only and unavailable errors", async () => {
    const sample = fakeClient({ legacy: { 27: { sample: true }, 7: {}, 6: {}, 5: {} } });
    sample.client.getFileUrl.mockImplementation(async (trackId, formatId) => ({
      url: `https://cdn.test/legacy/${trackId}/${formatId}`, formatId, mimeType: "audio/flac", sample: true, restrictions: [],
    }));
    expect((await rejection(audioOver(sample).open(TRACK, "24/192", { legacyOnly: true }))).kind).toBe("sample-only");
    expect((await rejection(audioOver(fakeClient({ legacy: {} })).open(TRACK, "24/192", { legacyOnly: true }))).kind).toBe("unavailable");
  });

  it("does not reuse a remembered CMAF song once legacyOnly is on", async () => {
    const fake = fakeClient({ legacy: { 27: {}, 7: {}, 6: {} } });
    const audio = audioOver(fake);
    expect((await audio.open(TRACK, "24/192")).path).toBe("cmaf");
    const legacy = await audio.open(TRACK, "24/192", { legacyOnly: true });
    expect(legacy.path).toBe("legacy");
    expect(fake.client.getFileUrl).toHaveBeenCalledTimes(1);
    expect((await readAll(audio, legacy, 0, 9)).length).toBe(10);
  });

  it("does not reuse a song forced to the stream URL once legacyOnly is off", async () => {
    const fake = fakeClient({ legacy: { 27: {}, 7: {}, 6: {} } });
    const audio = audioOver(fake);
    expect((await audio.open(TRACK, "24/192", { legacyOnly: true })).path).toBe("legacy");
    expect(fake.client.cmafFileUrl).not.toHaveBeenCalled();
    expect((await audio.open(TRACK, "24/192")).path).toBe("cmaf");
    expect(fake.client.cmafFileUrl).toHaveBeenCalledTimes(1);
  });

  it("tries CMAF again for a later open of a song that fell back to the stream URL", async () => {
    const fake = fakeClient({ legacy: { 27: {} } });
    fake.client.cmafFileUrl.mockRejectedValueOnce(new QobuzError("network", "Qobuz could not be reached"));
    const audio = audioOver(fake);
    expect((await audio.open(TRACK, "24/192")).path).toBe("legacy");
    expect((await audio.open(TRACK, "24/192")).path).toBe("cmaf");
    expect(fake.client.getFileUrl).toHaveBeenCalledTimes(1);
  });

  it("is failed, not unavailable, when CMAF could not be reached and the stream URL answered 404", async () => {
    const offline = () => {
      throw new QobuzError("network", "Qobuz could not be reached");
    };
    const fake = fakeClient({ cmaf: { 27: offline, 7: offline, 6: offline, 5: offline }, legacy: {} });
    const error = await rejection(audioOver(fake).open(TRACK, "24/192"));
    expect(error.kind).toBe("failed");
  });

  it("is failed, not unavailable, when Qobuz answers anything but a 404", async () => {
    const refused = () => {
      throw new QobuzError("api-response", "file/url failed with HTTP 500");
    };
    const fake = fakeClient({ cmaf: { 27: refused, 7: refused, 6: refused, 5: refused } });
    fake.client.getFileUrl.mockRejectedValue(new QobuzError("api-response", "track/getFileUrl failed with HTTP 400"));
    expect((await rejection(audioOver(fake).open(TRACK, "24/192"))).kind).toBe("failed");
  });

  it("throws a refused sign-in as it is, without stepping down", async () => {
    const fake = fakeClient({ legacy: {} });
    const expired = new QobuzError("authentication", "Qobuz did not accept the sign-in");
    fake.client.cmafFileUrl.mockRejectedValue(expired);
    await expect(audioOver(fake).open(TRACK, "24/192")).rejects.toBe(expired);
    expect(fake.client.cmafFileUrl).toHaveBeenCalledTimes(1);
    expect(fake.client.getFileUrl).not.toHaveBeenCalled();
  });

  it("drops a session Qobuz refuses before it expires, so the next song starts a fresh one", async () => {
    const fake = fakeClient({ legacy: { 27: {} } });
    const audio = audioOver(fake);
    await audio.open(TRACK, "24/192");
    fake.client.cmafFileUrl.mockRejectedValueOnce(new QobuzError("api-response", "file/url failed with HTTP 400"));
    expect((await audio.open(456, "24/192")).path).toBe("legacy");
    await audio.open(789, "24/192");
    expect(fake.client.startCmafSession).toHaveBeenCalledTimes(2);
    expect(fake.client.cmafFileUrl).toHaveBeenLastCalledWith(789, 27, "s2");
  });

  it("keeps the session when a song is only unavailable (404)", async () => {
    const fake = fakeClient({ cmaf: { 27: {}, 7: {} }, legacy: {} });
    const audio = audioOver(fake);
    await audio.open(TRACK, "24/192");
    await audio.open(456, "16/44.1").catch(() => undefined);
    await audio.open(789, "24/192");
    expect(fake.client.startCmafSession).toHaveBeenCalledTimes(1);
  });

  it("renews a session with under 60 s left before the next file call", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    await audio.open(TRACK, "24/192");
    expect(fake.client.startCmafSession).toHaveBeenCalledTimes(1);
    fake.clock.now += 3600 - 30;
    await audio.open(456, "24/192");
    expect(fake.client.startCmafSession).toHaveBeenCalledTimes(2);
    expect(fake.client.cmafFileUrl).toHaveBeenLastCalledWith(456, 27, "s2");
  });

  it("keeps a session with more than 60 s left", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    await audio.open(TRACK, "24/192");
    fake.clock.now += 3600 - 61;
    await audio.open(456, "24/192");
    expect(fake.client.startCmafSession).toHaveBeenCalledTimes(1);
  });

  it("starts one session for concurrent opens", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const [a, b] = await Promise.all([audio.open(TRACK, "24/192"), audio.open(456, "24/192")]);
    expect(a.path).toBe("cmaf");
    expect(b.path).toBe("cmaf");
    expect(fake.client.startCmafSession).toHaveBeenCalledTimes(1);
  });
});

describe("QobuzAudio.reopen", () => {
  it("never asks again for the formats above the one delivered", async () => {
    const fake = fakeClient({ cmaf: { 27: RESTRICTED, 7: RESTRICTED, 6: {} } });
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    expect(opened.formatId).toBe(6);
    const asked = () => fake.client.cmafFileUrl.mock.calls.map((c) => c[1]);
    expect(asked()).toEqual([27, 7, 6]);
    for (let i = 0; i < 3; i++) {
      expect(await audio.reopen(opened)).toEqual(opened);
      await readAll(audio, opened, HEADER.length + i * 100, HEADER.length + i * 100 + 50);
    }
    fake.clock.now += 601;
    expect(await audio.reopen(opened)).toEqual(opened);
    await readAll(audio, opened, 0, 9);
    expect(asked()).toEqual([27, 7, 6, 6]);
    expect(fake.client.getFileUrl).not.toHaveBeenCalled();
  });

  it("fails rather than serve another file: another size, or only the other route", async () => {
    const options: FakeOptions = { legacy: { 27: {} } };
    const fake = fakeClient(options);
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    fake.clock.now += 601;
    options.initLengths = [700, 500, 900, 301];
    expect((await rejection(audio.reopen(opened))).kind).toBe("failed");
    options.initLengths = undefined;
    fake.client.cmafFileUrl.mockRejectedValueOnce(new QobuzError("network", "Qobuz could not be reached"));
    expect((await rejection(audio.reopen(opened))).kind).toBe("failed");
    expect(fake.client.getFileUrl).not.toHaveBeenCalled();
    expect(await audio.reopen(opened)).toEqual(opened);
  });

  it("fails when the same format comes back as another", async () => {
    const fake = fakeClient({ cmaf: {}, legacy: { 27: {} } });
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    fake.clock.now += 601;
    fake.client.getFileUrl.mockResolvedValueOnce({
      url: "https://cdn.test/legacy/123/7?v=9", formatId: 7, mimeType: "audio/flac", sample: false, restrictions: [],
    });
    expect((await rejection(audio.reopen(opened))).kind).toBe("failed");
  });

  it("throws a refused sign-in as it is", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    fake.clock.now += 601;
    const expired = new QobuzError("authentication", "Qobuz did not accept the sign-in");
    fake.client.cmafFileUrl.mockRejectedValueOnce(expired);
    await expect(audio.reopen(opened)).rejects.toBe(expired);
  });
});

describe("QobuzAudio.close", () => {
  it("lets go of the cache and opens nothing more", async () => {
    const fake = fakeClient();
    const cache = new ByteCache(() => 64 * 2 ** 20);
    const audio = audioOver(fake, undefined, cache);
    const opened = await audio.open(TRACK, "24/192");
    await readAll(audio, opened, 0, opened.size - 1);
    expect(cache.size).toBeGreaterThan(0);
    audio.close();
    expect(cache.size).toBe(0);
    expect((await rejection(audio.open(TRACK, "24/192"))).kind).toBe("failed");
    expect((await rejection(audio.reopen(opened))).kind).toBe("failed");
  });

  it("does not cache a load still under way when it closes", async () => {
    const fake = fakeClient();
    const cache = new ByteCache(() => 64 * 2 ** 20);
    const audio = audioOver(fake, undefined, cache);
    const opened = await audio.open(TRACK, "24/192");
    const real = fake.client.fetchCdn.getMockImplementation()!;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    fake.client.fetchCdn.mockImplementation(async (url, range) => {
      await held;
      return real(url, range);
    });
    const reading = readAll(audio, opened, HEADER.length, HEADER.length + 10);
    await new Promise((resolve) => setTimeout(resolve, 5));
    audio.close();
    release();
    expect((await reading).length).toBe(11);
    expect(cache.size).toBe(0);
  });
});

describe("QobuzAudio.read (CMAF)", () => {
  it("serves a seek table after STREAMINFO, one point per segment", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    expect(HEADER.length).toBe(42 + 4 + 4 * 18);
    expect(opened.size).toBe(HEADER.length + 2400);
    const head = await readAll(audio, opened, 0, HEADER.length - 1);
    expect(head.equals(HEADER)).toBe(true);
    expect(head[4]).toBe(0x00);
    expect(head[42]).toBe(0x83);
    expect(head.readBigUInt64BE(46 + 18 + 8)).toBe(700n);
  });

  it("reads the whole file: the header and every decrypted segment", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    const whole = await readAll(audio, opened, 0, opened.size - 1);
    expect(whole.equals(CMAF_FILE)).toBe(true);
  });

  it("reads a middle range across segments, fetching only those it covers", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    const before = fake.client.fetchCdn.mock.calls.length;
    const part = await readAll(audio, opened, HEADER.length + 650, HEADER.length + 1300);
    expect(part.equals(CMAF_FILE.subarray(HEADER.length + 650, HEADER.length + 1301))).toBe(true);
    const fetched = fake.client.fetchCdn.mock.calls.slice(before).map((c) => c[0]);
    expect(fetched.sort()).toEqual(["https://cdn.test/cmaf/123/27/v1/1", "https://cdn.test/cmaf/123/27/v1/2", "https://cdn.test/cmaf/123/27/v1/3"]);
  });

  it("reads the same range again from the cache", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    await readAll(audio, opened, 0, opened.size - 1);
    const calls = fake.client.fetchCdn.mock.calls.length;
    const again = await readAll(audio, opened, 0, opened.size - 1);
    expect(again.equals(CMAF_FILE)).toBe(true);
    expect(fake.client.fetchCdn.mock.calls.length).toBe(calls);
  });

  it("fetches one segment once for overlapping reads", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    const before = fake.client.fetchCdn.mock.calls.length;
    const at = HEADER.length;
    await Promise.all([readAll(audio, opened, at + 50, at + 60), readAll(audio, opened, at + 70, at + 80)]);
    expect(fake.client.fetchCdn.mock.calls.length - before).toBe(1);
  });

  it("fetches at most segmentsAtOnce segments at a time", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake, 2);
    const opened = await audio.open(TRACK, "24/192");
    let open = 0;
    let most = 0;
    const real = fake.client.fetchCdn.getMockImplementation()!;
    fake.client.fetchCdn.mockImplementation(async (url, range) => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 2));
      open -= 1;
      return real(url, range);
    });
    expect((await readAll(audio, opened, 0, opened.size - 1)).equals(CMAF_FILE)).toBe(true);
    expect(most).toBe(2);
  });

  it("gets a fresh segment address once when the CDN answers 403, and the read continues", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    await readAll(audio, opened, 0, HEADER.length + 10);
    fake.expireAll();
    const whole = await readAll(audio, opened, 0, opened.size - 1);
    expect(whole.equals(CMAF_FILE)).toBe(true);
    expect(fake.client.cmafFileUrl).toHaveBeenCalledTimes(2);
  });

  it("refuses a renewed segment address of another format", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    fake.expireAll();
    const real = fake.client.cmafFileUrl.getMockImplementation()!;
    fake.client.cmafFileUrl.mockImplementationOnce(async (trackId, _formatId, sessionId) => real(trackId, 7, sessionId));
    expect((await rejection(readAll(audio, opened, HEADER.length, HEADER.length + 10))).kind).toBe("failed");
  });

  it("fails a segment whose decrypted length is not the table's", async () => {
    const fake = fakeClient({ initLengths: [700, 501, 900, 300] });
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    const error = await rejection(readAll(audio, opened, HEADER.length + 700, HEADER.length + 800));
    expect(error.kind).toBe("failed");
  });

  it("opens the song again for a read after it is forgotten", async () => {
    const fake = fakeClient();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    fake.clock.now += 601;
    const whole = await readAll(audio, opened, 0, opened.size - 1);
    expect(whole.equals(CMAF_FILE)).toBe(true);
    expect(fake.client.cmafFileUrl).toHaveBeenCalledTimes(2);
  });

  it("reads by its own route when the stream URL has since opened the same format", async () => {
    const fake = fakeClient({ legacy: { 27: {} } });
    const audio = audioOver(fake);
    const byCmaf = await audio.open(TRACK, "24/192");
    fake.clock.now += 601;
    fake.client.cmafFileUrl.mockRejectedValueOnce(new QobuzError("network", "Qobuz could not be reached"));
    const byUrl = await audio.open(TRACK, "24/192");
    expect(byUrl).toMatchObject({ key: byCmaf.key, path: "legacy" });
    expect((await readAll(audio, byCmaf, 0, byCmaf.size - 1)).equals(CMAF_FILE)).toBe(true);
    expect((await readAll(audio, byUrl, 0, 99)).equals(LEGACY_FILE.subarray(0, 100))).toBe(true);
  });
});

describe("QobuzAudio.read (stream URL)", () => {
  const legacyOnly = () => fakeClient({ cmaf: {}, legacy: { 27: {} } });

  it("reads the whole file and a range across chunks", async () => {
    const fake = legacyOnly();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    expect((await readAll(audio, opened, 0, opened.size - 1)).equals(LEGACY_FILE)).toBe(true);
    const from = 2 ** 20 - 10;
    const to = 2 * 2 ** 20 + 100;
    expect((await readAll(audio, opened, from, to)).equals(LEGACY_FILE.subarray(from, to + 1))).toBe(true);
  });

  it("reads the same range again from the cache", async () => {
    const fake = legacyOnly();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    await readAll(audio, opened, 100, 2 ** 20 + 100);
    const calls = fake.client.fetchCdn.mock.calls.length;
    await readAll(audio, opened, 100, 2 ** 20 + 100);
    expect(fake.client.fetchCdn.mock.calls.length).toBe(calls);
  });

  it("gets the stream URL again once when the CDN answers 403, and the read completes", async () => {
    const fake = legacyOnly();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    fake.expireAll();
    const part = await readAll(audio, opened, 10, 2 ** 20 + 10);
    expect(part.equals(LEGACY_FILE.subarray(10, 2 ** 20 + 11))).toBe(true);
    expect(fake.client.getFileUrl).toHaveBeenCalledTimes(2);
  });

  it("refuses a renewed address that is a sample, restricted or another format", async () => {
    for (const renewal of [{ sample: true }, RESTRICTED, { formatId: 7 }]) {
      const fake = legacyOnly();
      const audio = audioOver(fake);
      const opened = await audio.open(TRACK, "24/192");
      fake.expireAll();
      fake.client.getFileUrl.mockResolvedValueOnce({
        url: "https://cdn.test/legacy/123/27?v=sample", formatId: 27, mimeType: "audio/flac", sample: false, restrictions: [], ...renewal,
      });
      const error = await rejection(readAll(audio, opened, 0, 10));
      expect(error.kind).toBe("failed");
      expect(fake.client.getFileUrl).toHaveBeenCalledTimes(2);
      expect(fake.client.fetchCdn).not.toHaveBeenCalledWith("https://cdn.test/legacy/123/27?v=sample", expect.anything());
    }
  });

  it("refuses a chunk of a file of another size", async () => {
    const fake = legacyOnly();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    fake.client.fetchCdn.mockImplementation(async (_url, range) =>
      response(LEGACY_FILE.subarray(range!.start, range!.end + 1), 206, {
        "Content-Range": `bytes ${range!.start}-${range!.end}/${LEGACY_FILE.length + 18}`,
      }),
    );
    expect((await rejection(readAll(audio, opened, 0, 10))).kind).toBe("failed");
  });

  it("refuses a 200 that is not the whole file of the opened size", async () => {
    const fake = legacyOnly();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    fake.client.fetchCdn.mockImplementation(async () => response(LEGACY_FILE.subarray(0, 2 ** 20)));
    expect((await rejection(readAll(audio, opened, 0, 10))).kind).toBe("failed");
  });

  it("fails when the fresh URL answers 403 too", async () => {
    const fake = legacyOnly();
    const audio = audioOver(fake);
    const opened = await audio.open(TRACK, "24/192");
    fake.client.fetchCdn.mockImplementation(async () => response(new Uint8Array(0), 403));
    const error = await rejection(readAll(audio, opened, 0, 10));
    expect(error.kind).toBe("failed");
    expect(fake.client.getFileUrl).toHaveBeenCalledTimes(2);
  });
});
