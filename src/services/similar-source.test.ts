import { describe, expect, it, vi } from "vitest";

import { SourceError, sourceError } from "../sources/errors.js";
import type { SimilarArtists } from "../sources/capabilities.js";
import type { SimilarFrom } from "../settings/model.js";
import { tagId, type ArtistId, type ServiceName } from "./ids.js";
import type { Artist } from "./model.js";
import { CAN, cannot, type MusicService } from "./service.js";
import { readableSimilarFrom, SIMILAR_NAMES_MAX, similarLayers, similarVia, withSimilarSource } from "./similar-source.js";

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

function setup(from: SimilarFrom | (() => SimilarFrom), options: { lastfm?: SimilarArtists | undefined; listenbrainz?: SimilarArtists | undefined; donors?: MusicService[]; own?: MusicService } = {}) {
  const own =
    options.own ??
    stub("qobuz", [artist("qobuz", 2, "Portishead"), artist("qobuz", 3, "Tricky"), artist("qobuz", 4, "Tricky")], [artist("qobuz", 9, "Own Answer")]);
  const lastfm = "lastfm" in options ? options.lastfm : undefined;
  const wrapped = withSimilarSource(own, typeof from === "function" ? from : () => from, {
    donors: () => options.donors ?? [own],
    factSource: (name) => (name === "lastfm" ? lastfm : options.listenbrainz),
  });
  return { own, wrapped };
}

function lastfmStub(): SimilarArtists & { similarArtists: ReturnType<typeof vi.fn> } {
  return { similarArtists: vi.fn(), similarTracks: vi.fn(), hasTracks: vi.fn() } as never;
}

describe("withSimilarSource", () => {
  it("service leaves the service's own answer", async () => {
    const lastfm = lastfmStub();
    const { own, wrapped } = setup("service", { lastfm });
    expect(await wrapped.getSimilarArtists(seed, 5)).toBe(await own.getSimilarArtists(seed, 5));
    expect(lastfm.similarArtists).not.toHaveBeenCalled();
  });

  it("listenbrainz is off until it is wired, as an off source is", async () => {
    const { wrapped } = setup("listenbrainz");
    await expect(wrapped.getSimilarArtists(seed, 5)).rejects.toThrow("ListenBrainz is off. Turn it on in Settings to take similar artists from it.");
    expect(wrapped.capabilities.similarArtists.ok).toBe(false);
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

  it("listenbrainz off is not connected, naming ListenBrainz", async () => {
    const { wrapped } = setup("listenbrainz");
    await expect(wrapped.getSimilarArtists(seed, 20)).rejects.toMatchObject({
      kind: "not-connected",
      message: "ListenBrainz is off. Turn it on in Settings to take similar artists from it.",
    });
    expect(wrapped.capabilities.similarArtists).toEqual({ ok: false, reason: "ListenBrainz is off. Turn it on in Settings to take similar artists from it." });
  });

  it("listenbrainz on finds names back by exact name, and its capability is ok", async () => {
    const listenbrainz = lastfmStub();
    listenbrainz.similarArtists.mockResolvedValue([{ name: "Portishead", match: 1 }]);
    const { wrapped } = setup("listenbrainz", { listenbrainz });
    expect((await wrapped.getSimilarArtists(seed, 20)).map((a) => a.name)).toEqual(["Portishead"]);
    expect(listenbrainz.similarArtists).toHaveBeenCalledWith("Massive Attack", 20);
    expect(wrapped.capabilities.similarArtists).toEqual({ ok: true });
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
    lastfm.similarArtists.mockRejectedValue(sourceError("lastfm", "unavailable"));
    const tidal = stub("tidal", [], []);
    const { own, wrapped } = setup("lastfm", { lastfm, donors: [tidal] });
    await expect(wrapped.getSimilarArtists(seed, 20)).rejects.toBeInstanceOf(SourceError);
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

  it("asks for at most 50 names, finds each once, and never the seed itself", async () => {
    const names = Array.from({ length: 80 }, (_, n) => ({ name: `A${n}`, match: 1 }));
    const lastfm = lastfmStub();
    lastfm.similarArtists.mockResolvedValue([{ name: "Massive Attack", match: 1 }, { name: "A1", match: 1 }, { name: "A1", match: 1 }, ...names]);
    const known = [artist("qobuz", 1, "Massive Attack"), ...names.map((one, n) => artist("qobuz", 100 + n, one.name))];
    const { wrapped } = setup("lastfm", { lastfm, own: stub("qobuz", known) });
    const found = await wrapped.getSimilarArtists(seed, 500);
    expect(lastfm.similarArtists).toHaveBeenCalledWith("Massive Attack", SIMILAR_NAMES_MAX);
    expect(found.map((one) => one.name).slice(0, 2)).toEqual(["A1", "A0"]);
    expect(found.filter((one) => one.id === seed)).toEqual([]);
    expect(new Set(found.map((one) => one.id)).size).toBe(found.length);
  });

  it("searches here at most four at a time, keeping the order", async () => {
    let running = 0;
    let most = 0;
    const own = stub("qobuz", []);
    own.searchArtists = vi.fn(async (name: string) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running -= 1;
      return [artist("qobuz", Number(name.slice(1)) + 10, name)];
    });
    const lastfm = lastfmStub();
    lastfm.similarArtists.mockResolvedValue(Array.from({ length: 12 }, (_, n) => ({ name: `N${n}`, match: 1 })));
    const found = await setup("lastfm", { lastfm, own }).wrapped.getSimilarArtists(seed, 20);
    expect(most).toBeLessThanOrEqual(4);
    expect(found.map((one) => one.name)).toEqual(Array.from({ length: 12 }, (_, n) => `N${n}`));
  });
});

describe("similarVia over a saved-default wrapper", () => {
  it("the request's choice wins over a saved default that is not service", async () => {
    const lastfm = lastfmStub();
    lastfm.similarArtists.mockResolvedValue([{ name: "Portishead", match: 1 }]);
    const inner = stub("qobuz", [artist("qobuz", 2, "Portishead"), artist("qobuz", 5, "Massive Attack")], [artist("qobuz", 9, "Own Answer")]);
    const tidal = stub("tidal", [artist("tidal", 5, "Massive Attack")], [artist("tidal", 6, "Portishead")]);
    const sources = { donors: () => [inner, tidal], factSource: (name: "lastfm" | "listenbrainz") => (name === "lastfm" ? lastfm : undefined) };
    // What the page's service is: the saved default ("lastfm") applied over the inner service.
    const page = withSimilarSource(inner, () => "lastfm", sources);
    const via = similarVia(() => inner, sources);
    const names = async (from: SimilarFrom) => (await via(page, from).getSimilarArtists(seed, 5)).map((one) => one.name);
    expect(await names("service")).toEqual(["Own Answer"]);
    expect(await names("qobuz")).toEqual(["Own Answer"]);
    expect(await names("tidal")).toEqual(["Portishead"]);
    expect(await names("lastfm")).toEqual(["Portishead"]);
    expect(via(page, "service").capabilities.similarArtists).toEqual(inner.capabilities.similarArtists);
    expect(via(page, "tidal").name).toBe("qobuz");
  });
});

describe("similarLayers, as the connections wrap each service", () => {
  /** Qobuz and a gap-filled Spotify, both connected, under a saved default; Last.fm on or off. */
  function connections(saved: SimilarFrom, lastfmOn: boolean) {
    const names = ["Massive Attack", "Portishead", "From Last.fm"];
    const known = (service: ServiceName) => names.map((name, n) => artist(service, n + 1, name));
    const qobuz = stub("qobuz", known("qobuz"), [artist("qobuz", 2, "Portishead")]);
    const spotify = stub("spotify", known("spotify"));
    const lastfm = lastfmStub();
    lastfm.similarArtists.mockResolvedValue([{ name: "From Last.fm", match: 1 }]);
    const layers = similarLayers({
      connected: () => ["qobuz", "spotify"],
      savedFrom: () => saved,
      factSource: (name) => (name === "lastfm" && lastfmOn ? lastfm : undefined),
      matches: { get: () => undefined, set: () => {} } as never,
    });
    // What the hub holds (the recording wrapper on top only records writes).
    const hub = { qobuz: layers.wrap(qobuz), spotify: layers.wrap(spotify) };
    /** Who answered a similar-artist question: Qobuz itself, Last.fm, or the error. */
    const who = async (ask: () => Promise<Artist[]>): Promise<string> => {
      vi.mocked(qobuz.getSimilarArtists).mockClear();
      lastfm.similarArtists.mockClear();
      try {
        await ask();
      } catch (error) {
        return (error as Error).message;
      }
      const asked = [
        ...(vi.mocked(qobuz.getSimilarArtists).mock.calls.length > 0 ? ["qobuz"] : []),
        ...(lastfm.similarArtists.mock.calls.length > 0 ? ["lastfm"] : []),
      ];
      return asked.join("+");
    };
    return { hub, layers, who };
  }

  const savedDefaults: [SimilarFrom, boolean][] = [
    ["service", true],
    ["qobuz", true],
    ["tidal", true],
    ["lastfm", true],
    ["lastfm", false],
  ];
  const spotifySeed = tagId<ArtistId>("spotify", 1);
  const OFF = "Last.fm is off. Turn it on in Settings to take similar artists from it.";
  const NO_TIDAL = "Connect TIDAL to take similar artists from it.";

  for (const [saved, lastfmOn] of savedDefaults) {
    const label = `saved ${saved}${saved === "lastfm" ? (lastfmOn ? " (on)" : " (off)") : ""}`;

    it(`${label}: a request's own source answers on Spotify and Qobuz pages`, async () => {
      const { hub, layers, who } = connections(saved, lastfmOn);
      const asked = (page: MusicService, seedId: ArtistId, from: SimilarFrom) =>
        who(() => layers.similarVia(page, from).getSimilarArtists(seedId, 5));
      for (const [page, seedId] of [[hub.spotify, spotifySeed], [hub.qobuz, seed]] as const) {
        expect(await asked(page, seedId, "service")).toBe("qobuz");
        expect(await asked(page, seedId, "qobuz")).toBe("qobuz");
        expect(await asked(page, seedId, "tidal")).toBe(NO_TIDAL);
        expect(await asked(page, seedId, "lastfm")).toBe(lastfmOn ? "lastfm" : OFF);
      }
    });

    it(`${label}: the saved default answers where no request chooses (a job)`, async () => {
      const { hub, who } = connections(saved, lastfmOn);
      const expected = saved === "tidal" ? NO_TIDAL : saved === "lastfm" ? (lastfmOn ? "lastfm" : OFF) : "qobuz";
      expect(await who(() => hub.spotify.getSimilarArtists(spotifySeed, 5))).toBe(expected);
      expect(await who(() => hub.qobuz.getSimilarArtists(seed, 5))).toBe(expected);
    });
  }
});

describe("readableSimilarFrom", () => {
  it("means service, said once, when the settings cannot be read", () => {
    const warn = vi.fn();
    const from = readableSimilarFrom(() => {
      throw new Error("corrupt");
    }, warn);
    expect(from()).toBe("service");
    expect(from()).toBe("service");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(readableSimilarFrom(() => "tidal", warn)()).toBe("tidal");
  });
});
