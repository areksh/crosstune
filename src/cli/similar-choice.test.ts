import { describe, expect, it, vi } from "vitest";

import type { MusicService } from "../services/service.js";
import { similarClient } from "./similar-choice.js";

const own = { name: "qobuz", capabilities: {}, getSimilarArtists: vi.fn() } as unknown as MusicService;
const on = { similarArtists: vi.fn() };

describe("similarClient", () => {
  it("leaves the service as it is for service, qobuz and tidal", () => {
    expect(similarClient(own, "service", false, () => undefined)).toBe(own);
    expect(similarClient(own, "qobuz", true, () => undefined)).toBe(own);
  });

  it("refuses ListenBrainz when it is off, saying how to turn it on", () => {
    expect(() => similarClient(own, "listenbrainz", true, () => undefined)).toThrow(
      "ListenBrainz is off. Turn it on with: crosstune settings listenbrainz on",
    );
    expect(() => similarClient(own, "listenbrainz", false, () => undefined)).toThrow(/pass --similar-from service.*saved default is ListenBrainz/);
  });

  it("keeps Last.fm's text", () => {
    expect(() => similarClient(own, "lastfm", true, () => undefined)).toThrow("Last.fm is off. Turn it on with: crosstune settings lastfm <username> <api-key>");
  });

  it("wraps with the chosen source when it is on", () => {
    const factSource = vi.fn((name: string) => (name === "listenbrainz" ? on : undefined));
    const client = similarClient(own, "listenbrainz", true, factSource);
    expect(client).not.toBe(own);
    expect(client.capabilities.similarArtists).toEqual({ ok: true });
  });
});
