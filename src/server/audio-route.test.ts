import { describe, expect, it, vi } from "vitest";

import { QobuzError } from "../services/qobuz/errors.js";
import { PlaybackError, type OpenedAudio, type QobuzAudio } from "../services/qobuz/audio/qobuz-audio.js";
import { AUDIO_PREFIX, audioResponse, type PlayerDeps } from "./audio-route.js";
import { AudioTickets } from "./audio-tickets.js";

const PORT = 4000;
const opened: OpenedAudio = {
  key: "5:27",
  trackId: 5,
  formatId: 27,
  path: "cmaf",
  contentType: "audio/flac",
  size: 1000,
  label: "FLAC 24/192",
};

function setup(over: { reopen?: () => Promise<OpenedAudio>; connected?: boolean } = {}) {
  const tickets = new AudioTickets();
  const ticket = tickets.issue({ opened });
  const read = vi.fn(async function* (_o: OpenedAudio, start: number, end: number) {
    yield Uint8Array.from([start, end]);
  });
  const audio = { open: vi.fn(), reopen: vi.fn(over.reopen ?? (async () => opened)), read } as unknown as QobuzAudio;
  const signInRejected = vi.fn();
  const deps: PlayerDeps = { tickets, audio: () => (over.connected === false ? undefined : audio), signInRejected };
  const call = (extra: { method?: string; range?: string; host?: string; path?: string } = {}) =>
    audioResponse(
      {
        path: extra.path ?? AUDIO_PREFIX + ticket,
        method: extra.method ?? "GET",
        host: extra.host ?? `127.0.0.1:${PORT}`,
        port: PORT,
        ...(extra.range !== undefined && { range: extra.range }),
      },
      deps,
    );
  return { call, read, audio, signInRejected };
}

async function collect(body: AsyncIterable<Uint8Array> | undefined): Promise<number[]> {
  const out: number[] = [];
  if (body) for await (const chunk of body) out.push(...chunk);
  return out;
}

describe("audioResponse", () => {
  it("refuses a foreign host, other methods and unknown tickets", async () => {
    const { call } = setup();
    expect((await call({ host: "evil.example" })).status).toBe(403);
    expect((await call({ method: "POST" })).status).toBe(405);
    expect((await call({ path: AUDIO_PREFIX + "unknown" })).status).toBe(404);
  });
  it("answers 503 when Qobuz is not connected", async () => {
    expect((await setup({ connected: false }).call()).status).toBe(503);
  });
  it("maps reopen failures to 422 and 502", async () => {
    const fail = (e: unknown) => setup({ reopen: () => Promise.reject(e) }).call();
    expect((await fail(new PlaybackError("sample-only", "Qobuz only offers a sample of this song"))).status).toBe(422);
    expect((await fail(new PlaybackError("unavailable", "x"))).status).toBe(422);
    expect((await fail(new PlaybackError("failed", "x"))).status).toBe(502);
    expect((await fail(new Error("boom"))).status).toBe(502);
  });
  it("serves the whole file with 200", async () => {
    const { call, read } = setup();
    const r = await call();
    expect(r.status).toBe(200);
    expect(r.headers).toMatchObject({
      "Accept-Ranges": "bytes",
      "Content-Length": "1000",
      "Content-Type": "audio/flac",
      "Cache-Control": "no-store",
      "X-Audio-Format": "FLAC 24/192",
    });
    expect(r.headers["Content-Range"]).toBeUndefined();
    await collect(r.body);
    expect(read).toHaveBeenCalledWith(opened, 0, 999);
  });
  it("reopens the file the ticket names on every request, never stepping down again", async () => {
    const { call, audio } = setup();
    for (const range of ["bytes=0-9", "bytes=500-", undefined]) await call(range === undefined ? {} : { range });
    expect(audio.reopen).toHaveBeenCalledTimes(3);
    expect(audio.reopen).toHaveBeenCalledWith(opened);
    expect(audio.open).not.toHaveBeenCalled();
  });
  it("tells the accounts when Qobuz refuses the sign-in, before any header", async () => {
    const expired = new QobuzError("authentication", "Qobuz did not accept the sign-in");
    const { call, signInRejected } = setup({ reopen: () => Promise.reject(expired) });
    const r = await call();
    expect(r.status).toBe(502);
    expect(signInRejected).toHaveBeenCalledWith(expired);
  });
  it("serves a range with 206 and the bytes of that range", async () => {
    const { call } = setup();
    const r = await call({ range: "bytes=100-199" });
    expect(r.status).toBe(206);
    expect(r.headers["Content-Range"]).toBe("bytes 100-199/1000");
    expect(r.headers["Content-Length"]).toBe("100");
    expect(await collect(r.body)).toEqual([100, 199]);
  });
  it("serves the tail of the file", async () => {
    const r = await setup().call({ range: "bytes=-500" });
    expect(r.status).toBe(206);
    expect(r.headers["Content-Range"]).toBe("bytes 500-999/1000");
  });
  it("answers 416 with the size for a range starting at the size", async () => {
    const r = await setup().call({ range: "bytes=1000-" });
    expect(r.status).toBe(416);
    expect(r.headers["Content-Range"]).toBe("bytes */1000");
    expect(r.body).toBeUndefined();
  });
  it("sends no body for HEAD", async () => {
    const { call, read } = setup();
    const r = await call({ method: "HEAD", range: "bytes=0-9" });
    expect(r.status).toBe(206);
    expect(r.body).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
  it("lets a ticket be redeemed many times", async () => {
    const { call } = setup();
    for (let i = 0; i < 3; i++) expect((await call()).status).toBe(200);
  });
});
