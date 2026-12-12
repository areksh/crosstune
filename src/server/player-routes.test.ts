import { describe, expect, it, vi } from "vitest";

import { PREFERENCE_DEFAULTS, type Preferences } from "../settings/preferences.js";
import { QobuzError } from "../services/qobuz/errors.js";
import { PlaybackError, type QobuzAudio } from "../services/qobuz/audio/qobuz-audio.js";
import { AudioTickets } from "./audio-tickets.js";
import { AUDIO_PREFIX } from "./audio-route.js";
import { playerRoutes } from "./player-routes.js";

const OPENED = { key: "5:7", trackId: 5, formatId: 7, path: "cmaf", contentType: "audio/flac", size: 10, label: "FLAC 24/96", bitDepth: 24, samplingRate: 96 };

function setup(open: () => Promise<unknown> = async () => OPENED, connected = true, preferences: Preferences = PREFERENCE_DEFAULTS) {
  const openSpy = vi.fn(open);
  const tickets = new AudioTickets();
  const deps = { audio: () => (connected ? ({ open: openSpy } as unknown as QobuzAudio) : undefined), tickets };
  const call = (method: string, path: string, body?: unknown) =>
    playerRoutes({ method, path: `/api/player/${path}`, headers: {}, body } as never, deps, preferences);
  return { call, openSpy, tickets };
}

describe("playerRoutes", () => {
  it("says whether Qobuz can play and how a preview is cut", async () => {
    expect((await setup().call("GET", "config"))?.body).toEqual({ available: true, previewStartSeconds: 30, previewLengthSeconds: 10, previewCount: 1, previewEverySeconds: 30 });
    expect((await setup(undefined, false).call("GET", "config"))?.body).toMatchObject({ available: false });
  });

  it("opens the song once, then issues a ticket the audio route can redeem", async () => {
    const { call, openSpy, tickets } = setup();
    const answer = await call("POST", "ticket", { trackId: "qobuz:5" });
    expect(answer?.status).toBe(200);
    const body = answer?.body as { url: string; format: unknown };
    expect(body.format).toEqual({ label: "FLAC 24/96", contentType: "audio/flac", bitDepth: 24, samplingRate: 96, path: "cmaf" });
    expect(body.url.startsWith(AUDIO_PREFIX)).toBe(true);
    expect(openSpy).toHaveBeenCalledOnce();
    expect(openSpy).toHaveBeenCalledWith(5, "24/192", { legacyOnly: false });
    expect(tickets.redeem(body.url.slice(AUDIO_PREFIX.length))).toEqual({ opened: OPENED });
  });

  it("uses the preference, and 24/192 when best is asked", async () => {
    const prefs = { ...PREFERENCE_DEFAULTS, player: { ...PREFERENCE_DEFAULTS.player, highestQuality: "16/44.1" as const } };
    const { call, openSpy } = setup(undefined, true, prefs);
    await call("POST", "ticket", { trackId: "qobuz:5" });
    await call("POST", "ticket", { trackId: "qobuz:6", best: true });
    expect(openSpy.mock.calls).toEqual([[5, "16/44.1", { legacyOnly: false }], [6, "24/192", { legacyOnly: false }]]);
  });

  it("with the older stream path on, opens legacy-only (best too), from the next ticket", async () => {
    const off = PREFERENCE_DEFAULTS;
    const on = { ...PREFERENCE_DEFAULTS, player: { ...PREFERENCE_DEFAULTS.player, legacyStream: true } };
    let prefs: Preferences = off;
    const openSpy = vi.fn(async () => OPENED);
    const deps = { audio: () => ({ open: openSpy }) as unknown as QobuzAudio, tickets: new AudioTickets() };
    const call = (body: unknown) => playerRoutes({ method: "POST", path: "/api/player/ticket", headers: {}, body } as never, deps, prefs);
    await call({ trackId: "qobuz:4" });
    prefs = on;
    await call({ trackId: "qobuz:5" });
    await call({ trackId: "qobuz:6", best: true });
    prefs = off;
    await call({ trackId: "qobuz:5" });
    expect(openSpy.mock.calls).toEqual([
      [4, "24/192", { legacyOnly: false }],
      [5, "24/192", { legacyOnly: true }],
      [6, "24/192", { legacyOnly: true }],
      [5, "24/192", { legacyOnly: false }],
    ]);
  });

  it("refuses a non-Qobuz or malformed id with 400", async () => {
    const { call, openSpy } = setup();
    for (const trackId of ["tidal:5", "qobuz:abc", "5", 5, undefined]) {
      expect((await call("POST", "ticket", { trackId }))?.status).toBe(400);
    }
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("answers 503 when Qobuz is not connected", async () => {
    expect((await setup(undefined, false).call("POST", "ticket", { trackId: "qobuz:5" }))?.status).toBe(503);
  });

  it("answers 422 for a sample-only or unplayable song, naming why", async () => {
    const sample = setup(async () => {
      throw new PlaybackError("sample-only", "x");
    });
    expect(await sample.call("POST", "ticket", { trackId: "qobuz:5" })).toEqual({ status: 422, body: { error: "Qobuz only offers a sample of this song" } });
    const gone = setup(async () => {
      throw new PlaybackError("unavailable", "x");
    });
    expect(await gone.call("POST", "ticket", { trackId: "qobuz:5" })).toEqual({ status: 422, body: { error: "Qobuz cannot play this song" } });
  });

  it("throws a refused sign-in for the router to mark the account", async () => {
    const expired = new QobuzError("authentication", "Qobuz did not accept the sign-in");
    const { call } = setup(async () => {
      throw expired;
    });
    await expect(call("POST", "ticket", { trackId: "qobuz:5" })).rejects.toBe(expired);
  });

  it("answers 502 when the read failed, and nothing for other paths", async () => {
    const failed = setup(async () => {
      throw new PlaybackError("failed", "boom");
    });
    expect((await failed.call("POST", "ticket", { trackId: "qobuz:5" }))?.status).toBe(502);
    expect(await setup().call("GET", "other")).toBeUndefined();
  });
});
