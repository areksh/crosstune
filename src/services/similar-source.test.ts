import { describe, expect, it, vi } from "vitest";

import { LastfmError } from "../lastfm/parse.js";
import type { LastfmSimilar } from "../lastfm/client.js";
import type { SimilarFrom } from "../settings/model.js";
import { tagId, type ArtistId, type ServiceName } from "./ids.js";
import type { Artist } from "./model.js";
import { CAN, cannot, type MusicService } from "./service.js";
import { withSimilarSource } from "./similar-source.js";

const artist = (service: ServiceName, n: number, name: string): Artist => ({ id: tagId<ArtistId>(service, n), name });

/** A service that knows these artists by name, and answers `similar` for any seed. */
function stub(name: ServiceName, known: Artist[], similar: Artist[] = []): MusicService {
  return {
    name,
    capabilities: { topTracks: CAN, similarArtists: name === "spotify" ? cannot("no") : CAN },
    getArtist: vi.fn(async () => artist(name, 1, "Massive Attack")),
    searchArtists: vi.fn(async (query: string) => known.filter((one) => one.name === query)),
    getSimilarArtists: vi.fn(async () => similar),
  } as unknown as MusicService;
}

const seed = tagId<ArtistId>("qobuz", 1);

function setup(from: SimilarFrom | (() => SimilarFrom), options: { lastfm?: LastfmSimilar | undefined; donors?: MusicService[]; own?: MusicService } = {}) {
  const own =
    options.own ??
    stub("qobuz", [artist("qobuz", 2, "Portishead"), artist("qobuz", 3, "Tricky"), artist("qobuz", 4, "Tricky")], [artist("qobuz", 9, "Own Answer")]);
  const lastfm = "lastfm" in options ? options.lastfm : undefined;
  const wrapped = withSimilarSource(own, typeof from === "function" ? from : () => from, {
    donors: () => options.donors ?? [own],
    lastfm: () => lastfm,
  });
  return { own, wrapped };
}

function lastfmStub(): LastfmSimilar & { similarArtists: ReturnType<typeof vi.fn> } {
  return { similarArtists: vi.fn(), similarTracks: vi.fn(), hasTracks: vi.fn() } as never;
}

describe("withSimilarSource", () => {
  it("service leaves the service's own answer", async () => {
    const lastfm = lastfmStub();
    const { own, wrapped } = setup("service", { lastfm });
    expect(await wrapped.getSimilarArtists(seed, 5)).toBe(await own.getSimilarArtists(seed, 5));
    expect(lastfm.similarArtists).not.toHaveBeenCalled();
  });

  it("lastfm finds each similar name here by exact name, and drops names shared by several", async () => {
    const lastfm = lastfmStub();
    lastfm.similarArtists.mockResolvedValue([
      { name: "Portishead", match: 1 },
      { name: "Tricky", match: 0.9 },
      { name: "Nobody", match: 0.5 },
    ]);
    const { wrapped } = setup("lastfm", { lastfm });
    expect((await wrapped.getSimilarArtists(seed, 20)).map((one) => one.name)).toEqual(["Portishead"]);
    expect(lastfm.similarArtists).toHaveBeenCalledWith("Massive Attack", 20);
  });

  it("lastfm not knowing the artist is an empty answer", async () => {
    const lastfm = lastfmStub();
    lastfm.similarArtists.mockResolvedValue(undefined);
    expect(await setup("lastfm", { lastfm }).wrapped.getSimilarArtists(seed, 20)).toEqual([]);
  });

  it("lastfm when off says how to turn it on", async () => {
    await expect(setup("lastfm").wrapped.getSimilarArtists(seed, 20)).rejects.toThrow(/Turn it on in Settings/);
  });

  it("a Last.fm failure is not answered from elsewhere", async () => {
    const lastfm = lastfmStub();
    lastfm.similarArtists.mockRejectedValue(new LastfmError("unavailable", "Last.fm is not answering just now."));
    const tidal = stub("tidal", [], []);
    const { own, wrapped } = setup("lastfm", { lastfm, donors: [tidal] });
    await expect(wrapped.getSimilarArtists(seed, 20)).rejects.toBeInstanceOf(LastfmError);
    expect(tidal.getSimilarArtists).not.toHaveBeenCalled();
    expect(own.getSimilarArtists).not.toHaveBeenCalled();
  });

  it("tidal on Qobuz takes TIDAL's similar artists", async () => {
    const tidal = stub("tidal", [artist("tidal", 5, "Massive Attack")], [artist("tidal", 6, "Portishead"), artist("tidal", 7, "Elsewhere")]);
    const { wrapped } = setup("tidal", { donors: [tidal] });
    expect((await wrapped.getSimilarArtists(seed, 20)).map((one) => one.name)).toEqual(["Portishead"]);
    expect(tidal.getSimilarArtists).toHaveBeenCalledWith(tagId<ArtistId>("tidal", 5), 20);
  });

  it("an artist TIDAL cannot tell apart gives nothing", async () => {
    const tidal = stub("tidal", [artist("tidal", 5, "Massive Attack"), artist("tidal", 6, "Massive Attack")]);
    expect(await setup("tidal", { donors: [tidal] }).wrapped.getSimilarArtists(seed, 20)).toEqual([]);
    expect(tidal.getSimilarArtists).not.toHaveBeenCalled();
  });

  it("qobuz on Qobuz is the service's own answer", async () => {
    const { own, wrapped } = setup("qobuz");
    expect(await wrapped.getSimilarArtists(seed, 5)).toEqual([artist("qobuz", 9, "Own Answer")]);
    expect(own.getSimilarArtists).toHaveBeenCalledTimes(1);
  });

  it("a source not connected is an error, not a fallback", async () => {
    const { own, wrapped } = setup("tidal");
    await expect(wrapped.getSimilarArtists(seed, 5)).rejects.toThrow("Connect TIDAL to take similar artists from it.");
    expect(own.getSimilarArtists).not.toHaveBeenCalled();
  });

  it("reads the choice on every call", async () => {
    let choice: SimilarFrom = "service";
    const lastfm = lastfmStub();
    lastfm.similarArtists.mockResolvedValue([{ name: "Portishead", match: 1 }]);
    const { wrapped } = setup(() => choice, { lastfm });
    expect((await wrapped.getSimilarArtists(seed, 5)).map((one) => one.name)).toEqual(["Own Answer"]);
    choice = "lastfm";
    expect((await wrapped.getSimilarArtists(seed, 5)).map((one) => one.name)).toEqual(["Portishead"]);
  });

  it("says what it can in capabilities", () => {
    expect(setup("lastfm", { lastfm: lastfmStub() }).wrapped.capabilities.similarArtists).toEqual({ ok: true });
    expect(setup("lastfm").wrapped.capabilities.similarArtists).toMatchObject({ ok: false, reason: expect.stringMatching(/Turn it on in Settings/) });
    const tidal = stub("tidal", []);
    expect(setup("tidal", { donors: [tidal] }).wrapped.capabilities.similarArtists).toEqual({ ok: true, from: "tidal" });
    expect(setup("tidal").wrapped.capabilities.similarArtists).toMatchObject({ ok: false, reason: "Connect TIDAL to take similar artists from it." });
    const own = stub("qobuz", []);
    expect(setup("service", { own }).wrapped.capabilities).toBe(own.capabilities);
  });
});
