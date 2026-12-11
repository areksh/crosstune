import { describe, expect, it, vi } from "vitest";

import type { SourceCache } from "../sources/cache.js";
import type { RecordingIds } from "../sources/capabilities.js";
import { sourceError, type SourceError } from "../sources/errors.js";
import { ARTIST_ALGORITHM, RECORDING_ALGORITHM, createListenbrainzClient } from "./client.js";

interface Call { url: string; headers: Record<string, string> }
type Reply = { status?: number; body?: unknown } | Error;

function setup(replies: Reply[], opts: { token?: string; mb?: Partial<RecordingIds> } = {}) {
  const calls: Call[] = [];
  let i = 0;
  const fakeFetch = (async (url: unknown, init?: { headers?: Record<string, string> }) => {
    calls.push({ url: String(url), headers: Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])) });
    const r = replies[Math.min(i++, replies.length - 1)]!;
    if (r instanceof Error) throw r;
    return { status: r.status ?? 200, json: async () => r.body };
  }) as unknown as typeof fetch;
  const store = new Map<string, unknown>();
  const cache: SourceCache = {
    get: (k) => (store.has(k) ? { value: store.get(k) as never } : undefined),
    set: (k, v) => void store.set(k, v),
    clear: () => store.clear(),
  };
  const musicbrainz = {
    recordingIds: vi.fn(async () => undefined as string[] | undefined),
    artistIds: vi.fn(async () => undefined as string[] | undefined),
    ...opts.mb,
  } as unknown as RecordingIds & { recordingIds: ReturnType<typeof vi.fn>; artistIds: ReturnType<typeof vi.fn> };
  const client = createListenbrainzClient({
    fetch: fakeFetch, limiter: { take: async () => {} }, cache, musicbrainz, sleep: async () => {},
    ...(opts.token ? { token: opts.token } : {}),
  });
  return { client, calls, musicbrainz, store };
}

const rec = (mbid: string, title: string, artist: string, score: number) => ({ recording_mbid: mbid, recording_name: title, artist_credit_name: artist, score, reference_mbid: "ref" });
const params = (c: Call) => Object.fromEntries(new URL(c.url).searchParams);
const rejection = async (p: Promise<unknown>): Promise<SourceError> => {
  try {
    await p;
  } catch (e) {
    return e as SourceError;
  }
  throw new Error("did not reject");
};

describe("similarTracks", () => {
  it("uses the ISRC through MusicBrainz, canonicalises the id and makes no metadata lookup", async () => {
    const recordingIds = vi.fn(async () => ["odd"]);
    const { client, calls } = setup([{ body: [{ canonical_recording_mbid: "ref" }] }, { body: [] }], { token: "t", mb: { recordingIds } });
    await client.similarTracks("A", "T", 5, { isrc: "GBAYE9200070" });
    expect(recordingIds).toHaveBeenCalledWith({ artist: "A", title: "T", isrc: "GBAYE9200070" });
    expect(calls.some((c) => c.url.includes("/1/metadata/lookup"))).toBe(false);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain("https://labs.api.listenbrainz.org/recording-mbid-lookup/json");
    expect(params(calls[0]!)).toEqual({ recording_mbid: "odd" });
    expect(new URL(calls[1]!.url).origin).toBe("https://labs.api.listenbrainz.org");
    expect(params(calls[1]!)).toEqual({ recording_mbids: "ref", algorithm: RECORDING_ALGORITHM });
    expect(calls[1]!.headers["authorization"]).toBe("Token t");
  });

  it("without a token and no ISRC, asks labs acr-lookup first and never MusicBrainz when it matches", async () => {
    const { client, calls, musicbrainz } = setup([
      { body: [{ recording_mbid: "canon", recording_name: "Karma Police", artist_credit_name: "Radiohead" }] },
      { body: [rec("r1", "One", "X", 1)] },
    ]);
    expect(await client.similarTracks("Radiohead", "Karma Police", 5)).toHaveLength(1);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain("https://labs.api.listenbrainz.org/acr-lookup/json");
    expect(params(calls[0]!)).toEqual({ artist_credit_name: "Radiohead", recording_name: "Karma Police" });
    expect(params(calls[1]!)["recording_mbids"]).toBe("canon");
    expect(musicbrainz.recordingIds).not.toHaveBeenCalled();
  });

  it("an acr-lookup naming another artist is ignored; MusicBrainz' search id is canonicalised", async () => {
    const recordingIds = vi.fn(async () => ["live"]);
    const { client, calls } = setup([
      { body: [{ recording_mbid: "wrong", recording_name: "T", artist_credit_name: "Someone Else" }] },
      { body: [{ canonical_recording_mbid: "canon" }] },
      { body: [rec("r1", "One", "X", 1)] },
    ], { mb: { recordingIds } });
    expect(await client.similarTracks("A", "T", 5)).toHaveLength(1);
    expect(recordingIds).toHaveBeenCalledWith({ artist: "A", title: "T" });
    expect(calls[1]!.url).toContain("recording-mbid-lookup/json");
    expect(params(calls[1]!)["recording_mbid"]).toBe("live");
    expect(params(calls[2]!)["recording_mbids"]).toBe("canon");
  });

  it("an acr-lookup that stays unavailable falls through to MusicBrainz", async () => {
    const recordingIds = vi.fn(async () => ["ref"]);
    const { client, calls } = setup([{ status: 503 }, { status: 503 }, { status: 503 }, { status: 503 }, { body: [] }, { body: [rec("r1", "One", "X", 1)] }], { mb: { recordingIds } });
    expect(await client.similarTracks("A", "T", 5)).toHaveLength(1);
    expect(recordingIds).toHaveBeenCalledWith({ artist: "A", title: "T" });
    expect(calls).toHaveLength(6);
  });

  it("a canonical lookup that stays unavailable is used once but not cached", async () => {
    const { client, calls } = setup([{ status: 503 }, { status: 503 }, { status: 503 }, { status: 503 }, { body: [rec("r1", "One", "X", 1)] }, { status: 503 }], { mb: { recordingIds: async () => ["odd"] } });
    await client.similarTracks("A", "T", 5, { isrc: "I" });
    expect(params(calls[4]!)["recording_mbids"]).toBe("odd");
    const before = calls.length;
    await client.similarTracks("A", "T", 5, { isrc: "I" }); // similar songs are cached, but the id must not be
    expect(calls).toHaveLength(before);
    expect(client.hasTracks("A", "T")).toBe(true);
  });

  it("a stayed-unavailable acr-lookup and an unknown MusicBrainz make no 'not known' answer: the next call asks again", async () => {
    const { client, calls, store } = setup([{ status: 503 }, { status: 503 }, { status: 503 }, { status: 503 }, { body: [rec("r1", "One", "X", 1)] }]);
    expect(await client.similarTracks("A", "T", 5)).toBeUndefined();
    expect(client.hasTracks("A", "T")).toBe(false);
    expect([...store.keys()].some((k) => k.includes("lb.recording-id"))).toBe(false);
    const before = calls.length;
    store.clear();
    expect(await client.similarTracks("A", "T", 5)).toBeUndefined();
    expect(calls.length).toBeGreaterThan(before);
  });

  it("after an unsettled miss, a recovered second call makes requests and returns songs", async () => {
    const { client, calls } = setup([
      { status: 503 }, { status: 503 }, { status: 503 }, { status: 503 }, // acr-lookup down
      { body: [{ recording_mbid: "canon", recording_name: "T", artist_credit_name: "A" }] }, // recovered
      { body: [rec("r1", "One", "X", 1)] },
    ]);
    expect(await client.similarTracks("A", "T", 5)).toBeUndefined();
    expect(client.hasTracks("A", "T")).toBe(false);
    const before = calls.length;
    expect(await client.similarTracks("A", "T", 5)).toHaveLength(1);
    expect(calls.length).toBeGreaterThan(before);
  });

  it("a MusicBrainz failure on the ISRC falls through to names and is not cached as not known", async () => {
    const recordingIds = vi.fn(async (q: { isrc?: string }) => {
      if (q.isrc) throw sourceError("musicbrainz", "unavailable");
      return undefined;
    });
    const { client, store } = setup([{ body: [{ recording_mbid: "canon", recording_name: "T", artist_credit_name: "A" }] }, { body: [rec("r1", "One", "X", 1)] }], { mb: { recordingIds } });
    expect(await client.similarTracks("A", "T", 5, { isrc: "GBAYE9200070" })).toHaveLength(1);
    expect(recordingIds).toHaveBeenCalledTimes(1);
    expect([...store.keys()].some((k) => k.includes("lb.recording-id"))).toBe(false);
  });

  it("a MusicBrainz failure on the ISRC with nothing else known is not kept as not known", async () => {
    const recordingIds = vi.fn(async (q: { isrc?: string }) => {
      if (q.isrc) throw sourceError("musicbrainz", "rate-limited");
      return undefined;
    });
    const { client } = setup([{ body: [] }], { mb: { recordingIds } });
    expect(await client.similarTracks("A", "T", 5, { isrc: "GBAYE9200070" })).toBeUndefined();
    expect(client.hasTracks("A", "T")).toBe(false);
  });

  it("a refused MusicBrainz on the ISRC still stops", async () => {
    const recordingIds = vi.fn(async () => {
      throw sourceError("musicbrainz", "bad-credentials");
    });
    const { client } = setup([{ body: [] }], { mb: { recordingIds } });
    expect((await rejection(client.similarTracks("A", "T", 5, { isrc: "GBAYE9200070" }))).kind).toBe("bad-credentials");
  });

  it("a transient canonical failure leaves the id uncached", async () => {
    const { client, store } = setup([{ status: 503 }, { status: 503 }, { status: 503 }, { status: 503 }, { body: [] }], { mb: { recordingIds: async () => ["odd"] } });
    await client.similarTracks("A", "T", 5, { isrc: "I" });
    expect([...store.keys()].some((k) => k.includes("lb.recording-id"))).toBe(false);
  });

  it("a canonical lookup answering 404 keeps the id and caches it", async () => {
    const { client, store } = setup([{ status: 404 }, { body: [] }], { mb: { recordingIds: async () => ["odd"] } });
    await client.similarTracks("A", "T", 5, { isrc: "I" });
    expect([...store.keys()].some((k) => k.includes("lb.recording-id"))).toBe(true);
  });

  it("keeps the id itself when the canonical lookup fails", async () => {
    const { client, calls } = setup([{ status: 404 }, { body: [rec("r1", "One", "X", 1)] }], { mb: { recordingIds: async () => ["odd"] } });
    await client.similarTracks("A", "T", 5, { isrc: "I" });
    expect(params(calls[1]!)["recording_mbids"]).toBe("odd");
  });

  it("with a token and no ISRC, looks the names up with the token", async () => {
    const { client, calls } = setup([
      { body: { recording_mbid: "ref", recording_name: "T", artist_credit_name: "A" } },
      { body: [rec("r1", "One", "X", 200)] },
    ], { token: "t" });
    const out = await client.similarTracks("A", "T", 5);
    expect(out).toEqual([{ artist: "X", title: "One", match: 1, mbid: "r1" }]);
    expect(calls[0]!.url).toContain("https://api.listenbrainz.org/1/metadata/lookup/");
    expect(params(calls[0]!)).toEqual({ artist_name: "A", recording_name: "T" });
    expect(calls[0]!.headers["authorization"]).toBe("Token t");
  });

  it("ignores a lookup naming a different artist and asks MusicBrainz' search", async () => {
    const recordingIds = vi.fn(async () => ["ref"]);
    const { client, calls } = setup([
      { body: { recording_mbid: "wrong", recording_name: "T", artist_credit_name: "Someone Else" } },
      { body: [] },
      { body: [] },
      { body: [rec("r1", "One", "X", 1)] },
    ], { token: "t", mb: { recordingIds } });
    await client.similarTracks("A", "T", 5);
    expect(recordingIds).toHaveBeenCalledWith({ artist: "A", title: "T" });
    expect(params(calls[3]!)["recording_mbids"]).toBe("ref");
  });

  it("a lookup that stays unavailable falls through to MusicBrainz' search", async () => {
    const recordingIds = vi.fn(async () => ["ref"]);
    const { client, calls } = setup([{ status: 503 }, { status: 503 }, { status: 503 }, { status: 503 }, { body: [] }, { body: [] }, { body: [rec("r1", "One", "X", 1)] }], { token: "t", mb: { recordingIds } });
    expect(await client.similarTracks("A", "T", 5)).toHaveLength(1);
    expect(recordingIds).toHaveBeenCalledWith({ artist: "A", title: "T" });
    expect(calls).toHaveLength(7);
  });

  it("a refused token in the lookup stops without asking MusicBrainz", async () => {
    const recordingIds = vi.fn(async () => ["ref"]);
    const { client } = setup([{ status: 401 }], { token: "t", mb: { recordingIds } });
    expect((await rejection(client.similarTracks("A", "T", 5))).kind).toBe("bad-credentials");
    expect(recordingIds).not.toHaveBeenCalled();
  });

  it("makes no metadata lookup without a token", async () => {
    const recordingIds = vi.fn(async () => ["ref"]);
    const { client, calls } = setup([{ body: [rec("r1", "One", "X", 1)] }], { mb: { recordingIds } });
    await client.similarTracks("A", "T", 5);
    expect(calls.some((c) => c.url.includes("/1/metadata/lookup"))).toBe(false);
    expect(calls[0]!.headers["authorization"]).toBeUndefined();
  });

  it("falls through a lookup with no recording_mbid", async () => {
    const recordingIds = vi.fn(async () => undefined);
    const { client } = setup([{ body: {} }], { token: "t", mb: { recordingIds } });
    expect(await client.similarTracks("A", "T", 5)).toBeUndefined();
    expect(recordingIds).toHaveBeenCalledTimes(1);
  });

  it("scores 200, 100 become 1, 0.5 and the reference is not returned", async () => {
    const { client } = setup([{ body: [rec("ref", "Self", "A", 999), rec("r1", "One", "X", 200), rec("r2", "Two", "Y", 100)] }], { mb: { recordingIds: async () => ["ref"] } });
    expect((await client.similarTracks("A", "T", 5))?.map((t) => [t.mbid, t.match])).toEqual([["r1", 1], ["r2", 0.5]]);
  });

  it("slices to the limit but caches the full list", async () => {
    const { client, calls } = setup([{ body: [] }, { body: [] }, { body: [rec("r1", "One", "X", 2), rec("r2", "Two", "Y", 1)] }], { mb: { recordingIds: async () => ["ref"] } });
    expect(await client.similarTracks("A", "T", 1)).toHaveLength(1);
    expect(await client.similarTracks("A", "T", 5)).toHaveLength(2);
    expect(calls).toHaveLength(3);
    expect(client.hasTracks("A", "T")).toBe(true);
  });

  it("an empty list is not known, and cached so a second call makes no request", async () => {
    const { client, calls } = setup([{ body: [] }], { mb: { recordingIds: async () => ["ref"] } });
    expect(await client.similarTracks("A", "T", 5)).toBeUndefined();
    expect(await client.similarTracks("A", "T", 5)).toBeUndefined();
    expect(calls).toHaveLength(3);
    expect(client.hasTracks("A", "T")).toBe(true);
  });

  it("labs 400 is not known, not an error", async () => {
    const { client } = setup([{ status: 400, body: {} }], { mb: { recordingIds: async () => ["ref"] } });
    expect(await client.similarTracks("A", "T", 5)).toBeUndefined();
  });

  it("an unresolvable song is not known after one acr-lookup and no similar-recordings request", async () => {
    const { client, calls } = setup([{ body: [] }]);
    expect(await client.similarTracks("A", "T", 5)).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(client.hasTracks("A", "T")).toBe(true);
  });

  it("a revoked token is bad-credentials without the token in the message", async () => {
    const { client } = setup([{ status: 401, body: { error: "Invalid authorization token." } }], { token: "SECRET-TOKEN" });
    const e = await rejection(client.similarTracks("A", "T", 5));
    expect(e.kind).toBe("bad-credentials");
    expect(e.message).not.toContain("SECRET-TOKEN");
  });

  it("makes no request for blank names", async () => {
    const { client, calls } = setup([{ body: [] }]);
    expect(await client.similarTracks(" ", "T", 5)).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
});

describe("similarArtists", () => {
  it("resolves one id and normalises scores", async () => {
    const { client, calls } = setup(
      [{ body: [{ artist_mbid: "a1", name: "Muse", score: 50, reference_mbid: "rad" }, { artist_mbid: "a2", name: "Blur", score: 25, reference_mbid: "rad" }] }],
      { mb: { artistIds: async () => ["rad"] } },
    );
    expect(await client.similarArtists("Radiohead", 5)).toEqual([{ name: "Muse", match: 1, mbid: "a1" }, { name: "Blur", match: 0.5, mbid: "a2" }]);
    expect(params(calls[0]!)).toEqual({ artist_mbids: "rad", algorithm: ARTIST_ALGORITHM });
  });
  it("is not known when MusicBrainz gives no id, and caches that", async () => {
    const artistIds = vi.fn(async () => undefined);
    const { client, calls } = setup([{ body: [] }], { mb: { artistIds } });
    expect(await client.similarArtists("Nobody", 5)).toBeUndefined();
    expect(await client.similarArtists("Nobody", 5)).toBeUndefined();
    expect(artistIds).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
  });
});

describe("check", () => {
  it("with a valid token gives the user", async () => {
    const { client, calls } = setup([{ body: { code: 200, valid: true, user_name: "someone" } }], { token: "t" });
    expect(await client.check()).toEqual({ user: "someone" });
    expect(calls[0]!.url).toBe("https://api.listenbrainz.org/1/validate-token");
  });
  it("valid:false is bad-credentials", async () => {
    const { client } = setup([{ body: { valid: false, message: "Invalid token" } }], { token: "t" });
    expect((await rejection(client.check())).kind).toBe("bad-credentials");
  });
  it("without a token makes one labs call for Radiohead", async () => {
    const { client, calls } = setup([{ body: [] }]);
    expect(await client.check()).toEqual({});
    expect(calls).toHaveLength(1);
    expect(params(calls[0]!)["artist_mbids"]).toBe("a74b1b7f-71a5-4011-9441-d0b5e4122711");
  });
});
