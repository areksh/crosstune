import { describe, expect, it, vi } from "vitest";

import { cacheKey, type SourceCache } from "../sources/cache.js";
import type { SourceError } from "../sources/errors.js";
import { USER_AGENT } from "../sources/version.js";
import { createMusicbrainzClient, luceneEscape, type MusicbrainzClientOptions } from "./client.js";

interface Call { url: string; headers: Record<string, string> }
type Reply = { status?: number; body?: unknown } | Error;

function setup(replies: Reply[], extra: Partial<MusicbrainzClientOptions> = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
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
  const take = vi.fn(async () => {});
  const client = createMusicbrainzClient({ fetch: fakeFetch, limiter: { take }, cache, sleep: async (ms) => void sleeps.push(ms), ...extra });
  return { client, calls, sleeps, store, take };
}

const credit = (name: string) => [{ name, joinphrase: "", artist: { id: "x", name } }];
const rec = (id: string, title: string, artist: string) => ({ id, title, "artist-credit": credit(artist) });
const params = (call: Call) => Object.fromEntries(new URL(call.url).searchParams);

describe("luceneEscape", () => {
  it("escapes a slash", () => expect(luceneEscape("AC/DC")).toBe("AC\\/DC"));
  it("escapes every special character", () => {
    for (const ch of ['"', "+", "-", "&", "|", "!", "(", ")", "{", "}", "[", "]", "^", "~", "*", "?", ":", "\\", "/"]) {
      expect(luceneEscape(ch)).toBe(`\\${ch}`);
    }
  });
  it("leaves plain names and apostrophes alone", () => expect(luceneEscape("Guns N' Roses")).toBe("Guns N' Roses"));
  it("escapes quotes in a title", () => expect(luceneEscape('"Weird Al"')).toBe('\\"Weird Al\\"'));
});

describe("createMusicbrainzClient", () => {
  it("finds one artist id when one name is exact and others only near", async () => {
    const { client, calls } = setup([{ body: { artists: [
      { id: "a1", name: "Sigur Rós" }, { id: "a2", name: "Sigur Rós Tribute" }, { id: "a3", name: "Sigur" },
    ] } }]);
    expect(await client.artistIds("sigur ros")).toEqual(["a1"]);
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://musicbrainz.org/ws/2/artist");
    expect(params(calls[0]!)).toEqual({ query: 'artist:"sigur ros"', limit: "10", fmt: "json" });
    expect(calls[0]!.headers["user-agent"]).toBe(USER_AGENT);
  });
  it("gives no artist id when two names are exact", async () => {
    const { client } = setup([{ body: { artists: [{ id: "a1", name: "Nirvana" }, { id: "a2", name: "Nirvana" }] } }]);
    expect(await client.artistIds("Nirvana")).toBeUndefined();
  });
  it("gives no artist id when none is exact", async () => {
    const { client } = setup([{ body: { artists: [{ id: "a1", name: "Nirvana UK" }] } }]);
    expect(await client.artistIds("Nirvana")).toBeUndefined();
  });
  it("escapes a name with special characters in the query", async () => {
    const { client, calls } = setup([{ body: { artists: [{ id: "a1", name: "AC/DC" }] } }]);
    expect(await client.artistIds("AC/DC")).toEqual(["a1"]);
    expect(params(calls[0]!)["query"]).toBe('artist:"AC\\/DC"');
  });

  it("keeps only the ISRC's recordings that match the title and artist", async () => {
    const { client, calls } = setup([{ body: { isrc: "I", recordings: [rec("r1", "Creep", "Radiohead"), rec("r2", "Creep (live)", "Radiohead"), rec("r3", "creep", "RADIOHEAD")] } }]);
    expect(await client.recordingIds({ artist: "Radiohead", title: "Creep", isrc: "GBAYE9200070" })).toEqual(["r1", "r3"]);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/ws/2/isrc/GBAYE9200070");
    expect(params(calls[0]!)).toEqual({ inc: "artist-credits", fmt: "json" });
  });
  it("gives undefined when the ISRC's recordings all differ (the caller goes on to names)", async () => {
    const { client, calls } = setup([{ body: { recordings: [rec("r2", "Other", "Radiohead")] } }]);
    expect(await client.recordingIds({ artist: "Radiohead", title: "Creep", isrc: "GBAYE9200070" })).toBeUndefined();
    expect(calls).toHaveLength(1);
  });
  it("treats a 404 for an ISRC as not known, and remembers it", async () => {
    const { client, calls, store } = setup([{ status: 404, body: { error: "Not Found" } }]);
    expect(await client.recordingIds({ artist: "A", title: "T", isrc: "GBAYE9200070" })).toBeUndefined();
    expect(store.get(cacheKey("mb.isrc", "GBAYE9200070"))).toBeNull();
    expect(await client.recordingIds({ artist: "A", title: "T", isrc: "GBAYE9200070" })).toBeUndefined();
    expect(calls).toHaveLength(1);
  });
  it("searches recordings by names without an ISRC, keeping result order and exact matches", async () => {
    const { client, calls } = setup([{ body: { recordings: [rec("r1", "Teardrop", "Massive Attack"), rec("r2", "Teardrop", "Someone Else"), rec("r3", "Teardrop", "massive attack")] } }]);
    expect(await client.recordingIds({ artist: "Massive Attack", title: "Teardrop" })).toEqual(["r1", "r3"]);
    expect(params(calls[0]!)).toEqual({ query: 'recording:"Teardrop" AND artist:"Massive Attack"', limit: "10", fmt: "json" });
  });
  it("compares the whole credit phrase", async () => {
    const { client } = setup([{ body: { recordings: [{ id: "r1", title: "T", "artist-credit": [{ name: "A", joinphrase: " & " }, { name: "B", joinphrase: "" }] }] } }]);
    expect(await client.recordingIds({ artist: "A & B", title: "T" })).toEqual(["r1"]);
  });
  it("gives undefined when no search result matches", async () => {
    const { client } = setup([{ body: { recordings: [rec("r1", "Other", "X")] } }]);
    expect(await client.recordingIds({ artist: "A", title: "T" })).toBeUndefined();
  });
  it("answers from the cache without a request", async () => {
    const { client, calls } = setup([{ body: { artists: [{ id: "a1", name: "Nirvana" }] } }]);
    await client.artistIds("Nirvana");
    await client.artistIds("Nirvana");
    expect(calls).toHaveLength(1);
  });

  it("retries a 503 and then answers", async () => {
    const { client, calls, sleeps } = setup([{ status: 503, body: { error: "busy" } }, { body: { artists: [{ id: "a1", name: "Nirvana" }] } }]);
    expect(await client.artistIds("Nirvana")).toEqual(["a1"]);
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([1000]);
    expect(calls[1]!.headers["user-agent"]).toBe(USER_AGENT);
  });
  it("gives up as rate-limited after the retries, without the service's text", async () => {
    const { client, calls } = setup([{ status: 503, body: { error: "secret busy text" } }]);
    const err = (await client.artistIds("N").catch((e: unknown) => e)) as SourceError;
    expect(err.kind).toBe("rate-limited");
    expect(err.message).not.toContain("secret");
    expect(calls).toHaveLength(4);
  });
  it("takes a 400 as not known after one request, and remembers it", async () => {
    const { client, calls, store, sleeps } = setup([{ status: 400, body: {} }]);
    expect(await client.artistIds("N")).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
    expect(store.get(cacheKey("mb.artist", "N"))).toBeNull();
  });
  it("stops at once on a 401 without retrying", async () => {
    const { client, calls } = setup([{ status: 401, body: {} }]);
    expect(((await client.artistIds("N").catch((e: unknown) => e)) as SourceError).kind).toBe("bad-credentials");
    expect(calls).toHaveLength(1);
  });
  it("stores an empty answer as not known, not as an empty list", async () => {
    const { client, store, calls } = setup([{ body: { artists: [] } }]);
    expect(await client.artistIds("N")).toBeUndefined();
    expect(store.get(cacheKey("mb.artist", "N"))).toBeNull();
    await client.artistIds("N");
    expect(calls).toHaveLength(1);
  });
  it("normalises an ISRC before asking", async () => {
    const { client, calls } = setup([{ body: { recordings: [rec("r1", "Creep", "Radiohead")] } }]);
    expect(await client.recordingIds({ artist: "Radiohead", title: "Creep", isrc: " gbay-e92 00070 " })).toEqual(["r1"]);
    expect(new URL(calls[0]!.url).pathname).toBe("/ws/2/isrc/GBAYE9200070");
  });
  it.each(["", "   ", "nope", "GBAYE92000", "GBAYE92000701"])("goes to names for the ISRC %j", async (isrc) => {
    const { client, calls } = setup([{ body: { recordings: [rec("r1", "Creep", "Radiohead")] } }]);
    expect(await client.recordingIds({ artist: "Radiohead", title: "Creep", isrc })).toEqual(["r1"]);
    expect(new URL(calls[0]!.url).pathname).toBe("/ws/2/recording");
  });
  it("asks nothing for blank names", async () => {
    const { client, calls } = setup([{ body: {} }]);
    expect(await client.artistIds("  ")).toBeUndefined();
    expect(await client.recordingIds({ artist: "", title: "T" })).toBeUndefined();
    expect(await client.recordingIds({ artist: "A", title: " ", isrc: "GBAYE9200070" })).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
  it("goes through the limiter for each request", async () => {
    const { client, take } = setup([{ body: { artists: [] } }]);
    await client.artistIds("N");
    expect(take).toHaveBeenCalledTimes(1);
  });
  it("survives a cache that throws", async () => {
    const broken: SourceCache = { get: () => { throw new Error("x"); }, set: () => { throw new Error("x"); }, clear: () => {} };
    const { client } = setup([{ body: { artists: [{ id: "a1", name: "N" }] } }], { cache: broken });
    expect(await client.artistIds("N")).toEqual(["a1"]);
  });

  it("checks with one known ISRC", async () => {
    const { client, calls } = setup([{ body: { recordings: [rec("r1", "Creep", "Radiohead")] } }]);
    await client.check();
    expect(new URL(calls[0]!.url).pathname).toBe("/ws/2/isrc/GBAYE9200070");
  });
  it("fails the check when MusicBrainz does not answer", async () => {
    const { client } = setup([{ status: 500, body: {} }]);
    expect(((await client.check().catch((e: unknown) => e)) as SourceError).kind).toBe("unavailable");
  });
  it("check always makes a real request, even after the ISRC was cached", async () => {
    const { client, calls } = setup([{ body: { recordings: [rec("r1", "Creep", "Radiohead")] } }]);
    await client.check();
    await client.check();
    expect(calls).toHaveLength(2);
  });
  it("check does not use a cached answer for the known ISRC", async () => {
    const { client, calls, store } = setup([{ body: { recordings: [rec("r1", "Creep", "Radiohead")] } }]);
    store.set(cacheKey("mb.isrc", "GBAYE9200070"), [{ id: "r1", title: "Creep", artist: "Radiohead" }]);
    await client.check();
    expect(calls).toHaveLength(1);
  });
  it("a check after a failing fetch rejects", async () => {
    const { client, calls } = setup([{ body: { recordings: [rec("r1", "Creep", "Radiohead")] } }, { status: 500, body: {} }]);
    await client.check();
    expect(((await client.check().catch((e: unknown) => e)) as SourceError).kind).toBe("unavailable");
    expect(calls.length).toBeGreaterThan(1);
  });
});
