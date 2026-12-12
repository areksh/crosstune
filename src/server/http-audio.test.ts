import * as http from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AudioTickets } from "./audio-tickets.js";
import { startServer, type RunningServer } from "./http.js";
import type { OpenedAudio, QobuzAudio } from "../services/qobuz/audio/qobuz-audio.js";

const opened: OpenedAudio = {
  key: "5:27", trackId: 5, formatId: 27, path: "cmaf",
  contentType: "audio/flac", size: 10, label: "FLAC",
};

let server: RunningServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("/audio over a real server", () => {
  it("closes the read when the client leaves while the song is being opened", async () => {
    let release: (o: OpenedAudio) => void = () => undefined;
    const next = vi.fn(async () => ({ done: false as const, value: new Uint8Array(1) }));
    const ret = vi.fn(async () => ({ done: true as const, value: undefined }));
    const audio = {
      open: () => new Promise<OpenedAudio>((r) => (release = r)),
      read: () => ({ [Symbol.asyncIterator]: () => ({ next, return: ret }) }),
    } as unknown as QobuzAudio;
    const tickets = new AudioTickets();
    const ticket = tickets.issue({ trackId: 5, highest: "24/192", legacyOnly: false });
    server = await startServer({ port: 0, player: { audio: () => audio, tickets } });

    const req = http.get(`${server.url}/audio/${ticket}`);
    req.on("error", () => undefined);
    await new Promise((r) => setTimeout(r, 100));
    req.destroy();
    await new Promise((r) => setTimeout(r, 100));
    release(opened);

    await vi.waitFor(() => expect(ret).toHaveBeenCalled(), { timeout: 2000 });
    expect(next).not.toHaveBeenCalled();
  }, 5000);

  it("streams the bytes to a client that stays", async () => {
    const audio = {
      open: async () => ({ ...opened, size: 4 }),
      read: async function* () {
        yield Uint8Array.from([1, 2, 3]);
        yield Uint8Array.from([4]);
      },
    } as unknown as QobuzAudio;
    const tickets = new AudioTickets();
    const ticket = tickets.issue({ trackId: 5, highest: "24/192", legacyOnly: false });
    server = await startServer({ port: 0, player: { audio: () => audio, tickets } });
    const body = await new Promise<number[]>((resolve, reject) => {
      http.get(`${server!.url}/audio/${ticket}`, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve([...Buffer.concat(chunks)]));
      }).on("error", reject);
    });
    expect(body).toEqual([1, 2, 3, 4]);
  }, 5000);
});
