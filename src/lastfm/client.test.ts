import { describe, expect, it, vi } from "vitest";
import { cacheKey, type SourceCache } from "../sources/cache.js";
import { createLastfmClient, type LastfmClientOptions } from "./client.js";
import { USER_AGENT } from "../sources/version.js";
import type { SourceError } from "../sources/errors.js";

interface Call { url: string; headers: Record<string, string> }

function setup(replies: Array<{ status?: number; body: unknown } | Error>, extra: Partial<LastfmClientOptions> = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let i = 0;
  const take = vi.fn(async () => {});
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
  const options: LastfmClientOptions = {
    apiKey: "KEY", username: "rj", fetch: fakeFetch, limiter: { take }, cache,
    sleep: async (ms) => void sleeps.push(ms), ...extra,
  };
  return { client: createLastfmClient(options), calls, sleeps, take, options };
}

const tracksBody = { similartracks: { track: [
  { name: "A", match: "0.9", artist: { name: "X" } },
  { name: "B", match: "0.8", artist: { name: "Y" } },
] } };

describe("createLastfmClient", () => {
  it("asks track.getSimilar with autocorrect and the key", async () => {
    const { client, calls } = setup([{ body: tracksBody }]);
    await client.similarTracks("Massive Attack", "Teardrop", 30);
    const url = new URL(calls[0]!.url);
    expect(url.origin + url.pathname).toBe("https://ws.audioscrobbler.com/2.0/");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ method: "track.getsimilar", artist: "Massive Attack", track: "Teardrop", limit: "30", autocorrect: "1", format: "json", api_key: "KEY" });
    expect(calls[0]!.headers["user-agent"]).toBe(USER_AGENT);
  });
  it("asks artist.getSimilar", async () => {
    const { client, calls } = setup([{ body: { similarartists: { artist: [{ name: "Portishead", match: "1" }] } } }]);
    expect(await client.similarArtists("Massive Attack", 30)).toEqual([{ name: "Portishead", match: 1 }]);
    expect(new URL(calls[0]!.url).searchParams.get("method")).toBe("artist.getsimilar");
  });
  it("answers a second time from the cache, without a request or a wait", async () => {
    const { client, calls, take } = setup([{ body: tracksBody }]);
    const first = await client.similarTracks("a", "b", 30);
    const second = await client.similarTracks("A", " B ", 30);
    expect(second).toEqual(first);
    expect(calls).toHaveLength(1);
    expect(take).toHaveBeenCalledTimes(1);
  });
  it("slices to a smaller limit, from the stored full answer", async () => {
    const { client, calls } = setup([{ body: tracksBody }]);
    expect(await client.similarTracks("a", "b", 1)).toHaveLength(1);
    expect(await client.similarTracks("a", "b", 30)).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0]!.url).searchParams.get("limit")).toBe("30");
  });
  it("returns undefined for a song Last.fm does not know, and remembers that", async () => {
    const { client, calls } = setup([{ body: { error: 6, message: "x" } }]);
    expect(await client.similarTracks("a", "b", 30)).toBeUndefined();
    expect(await client.similarTracks("a", "b", 30)).toBeUndefined();
    expect(calls).toHaveLength(1);
  });
  it("retries a rate limit three times, then fails", async () => {
    const { client, calls, sleeps } = setup([{ body: { error: 29 } }]);
    await expect(client.similarTracks("a", "b", 30)).rejects.toMatchObject({ kind: "rate-limited" });
    expect(calls).toHaveLength(4);
    expect(sleeps).toEqual([1000, 2000, 4000]);
  });
  it("retries an unavailable reply and recovers", async () => {
    const { client, calls, sleeps } = setup([{ status: 503, body: null }, { body: tracksBody }]);
    expect(await client.similarTracks("a", "b", 30)).toHaveLength(2);
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([1000]);
  });
  it("does not retry a bad key", async () => {
    const { client, calls } = setup([{ body: { error: 10 } }]);
    await expect(client.similarTracks("a", "b", 30)).rejects.toMatchObject({ kind: "bad-credentials" });
    expect(calls).toHaveLength(1);
  });
  it("does not retry a key that needs Last.fm Pro", async () => {
    const { client, calls } = setup([{ status: 403, body: { error: 33, message: "Pro Required" } }]);
    await expect(client.similarTracks("a", "b", 30)).rejects.toMatchObject({ kind: "pro-required" });
    expect(calls).toHaveLength(1);
  });
  it("never puts the key in an error", async () => {
    const { options } = setup([{ body: {} }]);
    const failing = createLastfmClient({ ...options, fetch: (async (u: unknown) => { throw new TypeError(`fetch failed ${String(u)}`); }) as unknown as typeof fetch });
    await expect(failing.similarTracks("a", "b", 30)).rejects.toSatisfy((e: Error) => e.name === "SourceError" && !e.message.includes("KEY") && !e.message.includes("api_key") && !e.message.includes("http"));
  });
  it("check reads the user", async () => {
    const { client, calls } = setup([{ body: { user: { name: "rj", playcount: "12" } } }]);
    expect(await client.check()).toEqual({ username: "rj", playcount: 12 });
    const p = new URL(calls[0]!.url).searchParams;
    expect(p.get("method")).toBe("user.getinfo");
    expect(p.get("user")).toBe("rj");
  });
  it("check maps a missing user to no-user and never caches", async () => {
    const { client, calls } = setup([{ body: { error: 6 } }]);
    await expect(client.check()).rejects.toSatisfy((e: SourceError) => e.kind === "no-user");
    await expect(client.check()).rejects.toMatchObject({ kind: "no-user" });
    expect(calls).toHaveLength(2);
  });
  it("hasTracks says whether an answer is cached", async () => {
    const { client } = setup([{ body: tracksBody }]);
    expect(client.hasTracks("a", "b")).toBe(false);
    await client.similarTracks("a", "b", 30);
    expect(client.hasTracks("a", "b")).toBe(true);
  });
  it("hasTracks is false without a cache", () => {
    const { client } = setup([{ body: tracksBody }], { cache: undefined });
    expect(client.hasTracks("a", "b")).toBe(false);
  });
  it("gives up on a request that does not answer in time, as unavailable", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const { options } = setup([{ body: {} }]);
    const hanging = (async (_u: unknown, init?: { signal?: AbortSignal }) => {
      signals.push(init?.signal);
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    }) as unknown as typeof fetch;
    const client = createLastfmClient({ ...options, fetch: hanging, timeoutMs: 5 });
    await expect(client.similarTracks("a", "b", 30)).rejects.toMatchObject({ kind: "unavailable" });
    expect(signals).toHaveLength(4);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
  });
  it("takes a cached value of the wrong shape as a miss", async () => {
    const { client, calls, options } = setup([{ body: tracksBody }]);
    options.cache!.set(cacheKey("track.getsimilar", "a", "b"), { not: "a list" });
    expect(client.hasTracks("a", "b")).toBe(false);
    expect(await client.similarTracks("a", "b", 30)).toHaveLength(2);
    expect(calls).toHaveLength(1);
  });
  it("goes on when the cache throws", async () => {
    const broken: SourceCache = { get: () => { throw new Error("disk"); }, set: () => { throw new Error("disk"); }, clear: () => {} };
    const { client, calls } = setup([{ body: tracksBody }], { cache: broken });
    expect(await client.similarTracks("a", "b", 30)).toHaveLength(2);
    expect(client.hasTracks("a", "b")).toBe(false);
    expect(calls).toHaveLength(1);
  });
});
