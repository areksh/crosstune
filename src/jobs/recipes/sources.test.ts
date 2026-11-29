import { describe, expect, it, vi } from "vitest";
import { LastfmError } from "../../lastfm/parse.js";

import { shortId, tagId, type PlaylistId, type TrackId } from "../../services/ids.js";
import { qid } from "../../services/ids.test-support.js";
import type { Artist, Track } from "../../services/model.js";
import { validateJob, type PlaylistInput, type SmartRule, type CombinedSource, type DiscoverySource, type SmartSource } from "../model.js";
import { resolveCombined } from "./combined.js";
import { neverFor, stableShuffle, stableSpread } from "./common.js";
import { resolveDiscovery, rotationNumber, type DiscoveryClient } from "./discovery.js";
import { resolveFollow } from "./follow.js";
import { meetsRule as meetsRuleAt, resolveSmart, songSet, type RuleContext } from "./smart.js";
import { resolveSource } from "./index.js";

const NOW = new Date("2026-11-02T12:00:00Z");
const tr = (id: number, extra: Partial<Track> = {}): Track => ({ id: qid(id), title: `T${id}`, ...extra });
const ids = (result: { tracks: { trackId: TrackId }[] }) => result.tracks.map((t) => Number(shortId(t.trackId)));

function source<T>(raw: Record<string, unknown>): T {
  return validateJob({
    id: "a1b2c3d4",
    name: "x",
    createdAt: "2026-10-01T00:00:00.000Z",
    kind: "playlist",
    schedule: { every: "day" },
    target: { type: "created" },
    source: raw,
  }).source as T;
}

function inputs(lists: Record<string, Track[] | Error>) {
  const read = (key: string) => {
    const value = lists[key];
    if (value === undefined || value instanceof Error) {
      throw value ?? new Error(`no ${key}`);
    }
    return value;
  };
  return {
    getFavoriteTracks: vi.fn(async () => read("f")),
    getPlaylistTracks: vi.fn(async (id: PlaylistId) => read(`p${shortId(id)}`)),
  };
}

describe("stableShuffle", () => {
  it("keeps the others' order when an item is added", () => {
    const before = stableShuffle("job", [1, 2, 3, 4, 5, 6], (n) => qid(n));
    const after = stableShuffle("job", [1, 2, 3, 4, 5, 6, 7], (n) => qid(n));
    expect(after.filter((n) => n !== 7)).toEqual(before);
    expect(stableShuffle("other", [1, 2, 3, 4, 5, 6], (n) => qid(n))).not.toEqual(before);
  });
});

describe("stableSpread", () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ n: i + 1, artist: ["a", "b", "c"][i % 3]! }));
  const spread = (list: typeof items) => stableSpread("job", list, (x) => qid(x.n), (x) => x.artist);

  it("stableSpread gives the same order whatever order the items came in", () => {
    expect(spread(items)).toEqual(spread([...items].reverse()));
  });
  it("stableSpread has no artist twice in a row where that can be done", () => {
    const out = spread(items);
    expect(out).toHaveLength(12);
    expect(out.filter((x, i) => i > 0 && out[i - 1]!.artist === x.artist)).toEqual([]);
  });
});

describe("combined source", () => {
  const def = (overrides: Record<string, unknown> = {}) =>
    source<CombinedSource>({
      type: "combined",
      inputs: [{ type: "playlist", playlistId: qid(1) }, { type: "playlist", playlistId: qid(2) }],
      ...overrides,
    });

  it("merges the inputs, each song once", async () => {
    const client = inputs({ p1: [tr(1), tr(2)], p2: [tr(2), tr(3)] });
    const result = await resolveCombined(client, def(), { jobId: "j" });
    expect(ids(result)).toEqual([1, 2, 3]);
    expect(result.complete).toBe(true);
    expect(result.tracks[2]?.source).toBe("playlist:2");
  });

  it("keeps what it read when one merge input fails, removing nothing", async () => {
    const client = inputs({ p1: [tr(1)], p2: new Error("down") });
    const result = await resolveCombined(client, def(), { jobId: "j" });
    expect(ids(result)).toEqual([1]);
    expect(result.complete).toBe(false);
  });

  it("fails when an input of a common or only-first combination fails", async () => {
    const client = inputs({ p1: [tr(1)], p2: new Error("down") });
    await expect(resolveCombined(client, def({ mode: "common" }), { jobId: "j" })).rejects.toThrow(/playlist 2/);
  });

  it("shuffles stably by job", async () => {
    const client = inputs({ p1: [tr(1), tr(2), tr(3)], p2: [tr(4), tr(5)] });
    const a = await resolveCombined(client, def({ order: "shuffle" }), { jobId: "j" });
    const b = await resolveCombined(client, def({ order: "shuffle" }), { jobId: "j" });
    expect(ids(a)).toEqual(ids(b));
    expect([...ids(a)].sort()).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("spread order in sources", () => {
  const artists = { 1: "Air", 2: "Air", 3: "Air", 4: "Moby", 5: "Beck", 6: "Beck" } as const;
  const list = (...n: (keyof typeof artists)[]) => n.map((i) => tr(i, { artist: artists[i], duration: 100 }));
  const apart = (order: number[]) => order.filter((id, i) => i > 0 && artists[id as keyof typeof artists] === artists[order[i - 1] as keyof typeof artists]);

  it("a combined source ordered spread keeps artists apart, the same way each pass", async () => {
    const client = inputs({ p1: list(1, 2, 3, 4), p2: list(5, 6) });
    const def = source<CombinedSource>({
      type: "combined",
      inputs: [{ type: "playlist", playlistId: qid(1) }, { type: "playlist", playlistId: qid(2) }],
      order: "spread",
    });
    const a = ids(await resolveCombined(client, def, { jobId: "j" }));
    const b = ids(await resolveCombined(inputs({ p1: list(4, 3, 2, 1), p2: list(6, 5) }), def, { jobId: "j" }));
    expect([...a].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(apart(a)).toEqual([]);
    expect(ids(await resolveCombined(client, def, { jobId: "j" }))).toEqual(a);
    expect(apart(b)).toEqual([]);
  });

  it("a smart source ordered spread keeps artists apart", async () => {
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "playlist", playlistId: qid(1) }],
      rules: [{ type: "duration", maxSeconds: 1000 }],
      order: "spread",
    });
    const client = inputs({ p1: list(1, 2, 3, 4, 5, 6) });
    const out = ids(await resolveSmart(client, def, { now: NOW, jobId: "j" }));
    expect([...out].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(apart(out)).toEqual([]);
  });
});

describe("follow source", () => {
  it("follows the playlist's tracks in its order", async () => {
    const result = await resolveFollow(inputs({ p9: [tr(3), tr(1)] }), { type: "follow", playlistId: qid(9), keepRemoved: false }, { state: {} });
    expect(ids(result)).toEqual([3, 1]);
    expect(result.state).toEqual({});
  });

  it("archives: keeps every track ever seen, newest last", async () => {
    const def = { type: "follow" as const, playlistId: qid(9), keepRemoved: true };
    const result = await resolveFollow(inputs({ p9: [tr(3), tr(4)] }), def, { state: { seen: [qid(1), qid(3)] } });
    expect(ids(result)).toEqual([1, 3, 4]);
    expect(result.state.seen).toEqual([qid(1), qid(3), qid(4)]);
  });

  it("is incomplete when the playlist cannot be read (an archive keeps its list)", async () => {
    const failing = inputs({ p9: new Error("down") });
    const followed = await resolveFollow(failing, { type: "follow", playlistId: qid(9), keepRemoved: false }, { state: {} });
    expect(followed).toMatchObject({ tracks: [], complete: false });
    const archived = await resolveFollow(failing, { type: "follow", playlistId: qid(9), keepRemoved: true }, { state: { seen: [qid(1)] } });
    expect(ids(archived)).toEqual([1]);
    expect(archived.complete).toBe(false);
  });
});

/** The rule context of the tests: the clock, and no other playlists. */
const meetsRule = (track: Track, rule: SmartRule, now: Date, ctx: Partial<RuleContext> = {}) =>
  meetsRuleAt(track, rule, { now, inSongs: () => songSet([]), ...ctx });

describe("smart source", () => {
  it.each([
    [{ type: "quality", quality: "hires" }, tr(1, { bitDepth: 24, samplingRate: 96 }), true],
    [{ type: "quality", quality: "hires" }, tr(1, { bitDepth: 16, samplingRate: 44.1 }), false],
    [{ type: "decades", decades: ["1990s"] }, tr(1, { releaseDate: "1994-05-01" }), true],
    [{ type: "decades", decades: ["1990s"] }, tr(1), false],
    [{ type: "genres", genres: ["jazz"] }, tr(1, { genre: "Jazz" }), true],
    [{ type: "favourited-within", days: 30 }, tr(1, { favouritedAt: "2026-10-20T00:00:00.000Z" }), true],
    [{ type: "favourited-within", days: 30 }, tr(1, { favouritedAt: "2026-01-01T00:00:00.000Z" }), false],
    [{ type: "artists", exclude: [{ id: qid(5), name: "X" }] }, tr(1, { artistId: qid(5) }), false],
    [{ type: "artists", include: [{ id: qid(5), name: "Air" }] }, tr(1, { artist: "AIR" }), true],
    [{ type: "duration", maxSeconds: 200 }, tr(1, { duration: 250 }), false],
  ] as const)("rule %j on %j -> %s", (rule, track, expected) => {
    expect(meetsRule(track, rule as never, NOW)).toBe(expected);
  });

  it("keeps the tracks meeting every rule, carrying favourite dates over to playlist copies", async () => {
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "playlist", playlistId: qid(1) }, { type: "favourites" }],
      rules: [{ type: "favourited-within", days: 30 }],
      order: "newest-favourited",
    });
    const client = inputs({
      p1: [tr(1), tr(2)],
      f: [
        tr(1, { favouritedAt: "2026-10-10T00:00:00.000Z" }),
        tr(3, { favouritedAt: "2026-10-30T00:00:00.000Z" }),
        tr(4, { favouritedAt: "2025-01-01T00:00:00.000Z" }),
      ],
    });
    const result = await resolveSmart(client, def, { now: NOW, jobId: "j" });
    expect(ids(result)).toEqual([3, 1]);
    expect(result.complete).toBe(true);
  });

  it("uses a favourite's original date when a tidy-up replaced it", async () => {
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "favourites" }],
      rules: [{ type: "favourited-within", days: 30 }],
    });
    // Track 8 was favourited years ago; an upgrade swapped it in today.
    const client = inputs({ f: [tr(8, { favouritedAt: NOW.toISOString() })] });
    const result = await resolveSmart(client, def, {
      now: NOW,
      jobId: "j",
      favouriteDates: new Map([[qid(8), "2020-01-01T00:00:00.000Z"]]),
    });
    expect(ids(result)).toEqual([]);
  });

  it("smart leaves out a never-listed artist, and a never-listed title term", async () => {
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "playlist", playlistId: qid(1) }],
      rules: [{ type: "duration", minSeconds: 1 }],
    });
    const client = inputs({
      p1: [
        tr(1, { artist: "Air", duration: 100 }),
        tr(2, { artist: "X", duration: 100 }),
        tr(3, { artist: "Y", title: "Song (Live)", duration: 100 }),
      ],
    });
    const never = { artists: ["X"], tracks: ["live"], albums: [] };
    expect(ids(await resolveSmart(client, def, { now: NOW, jobId: "j", never }))).toEqual([1]);
    expect(ids(await resolveSmart(client, def, { now: NOW, jobId: "j" }))).toEqual([1, 2, 3]);
  });

  it("is incomplete when an input fails", async () => {
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "playlist", playlistId: qid(1) }],
      rules: [{ type: "quality", quality: "cd" }],
    });
    const result = await resolveSmart(inputs({ p1: new Error("down") }), def, { now: NOW, jobId: "j" });
    expect(result).toMatchObject({ tracks: [], complete: false, notes: [expect.stringMatching(/playlist 1/)] });
  });
});

describe("discovery source", () => {
  it("numbers rotations in local days and ISO weeks since creation", () => {
    const created = "2026-10-01T10:00:00"; // a Thursday, local time
    expect(rotationNumber("day", created, new Date("2026-10-01T23:00:00"))).toBe(0);
    expect(rotationNumber("day", created, new Date("2026-10-03T01:00:00"))).toBe(2);
    expect(rotationNumber("week", created, new Date("2026-10-04T23:00:00"))).toBe(0); // Sunday
    expect(rotationNumber("week", created, new Date("2026-10-05T00:30:00"))).toBe(1); // Monday
  });

  const seed: Artist = { id: qid(1), name: "Seed" };
  const similar: Artist[] = [2, 3, 4, 5].map((id) => ({ id, name: `S${id}` }));
  function client(): DiscoveryClient & Record<string, ReturnType<typeof vi.fn>> {
    return {
      getFavoriteArtists: vi.fn(async () => [seed]),
      getPlaylistTracks: vi.fn(async () => []),
      getSimilarArtists: vi.fn(async () => similar),
      getArtistTopTracks: vi.fn(async (id: PlaylistId) => [tr(id * 10), tr(id * 10 + 1), tr(id * 10 + 2)]),
      getFavoriteTracks: vi.fn(async () => [tr(20)]),
    } as never;
  }
  const def = source<DiscoverySource>({
    type: "discovery",
    seeds: { type: "list", artists: [seed] },
    artistsPerRotation: 2,
    tracksPerArtist: 2,
    rotation: "week",
  });
  const ctx = { now: NOW, jobId: "j", createdAt: "2026-10-01T00:00:00.000Z" };

  it("picks artists and their top tracks, skipping favourites, and reuses them within the rotation", async () => {
    const c = client();
    const first = await resolveDiscovery(c, def, { ...ctx, state: {} });
    expect(first.tracks).toHaveLength(4);
    expect(ids(first)).not.toContain(20);
    expect(first.state.rotation?.artistIds).toHaveLength(2);
    const again = await resolveDiscovery(c, def, { ...ctx, state: first.state });
    expect(ids(again)).toEqual(ids(first));
    expect(c.getArtistTopTracks).toHaveBeenCalledTimes(2);
  });

  it("neither suggests nor picks a never-listed artist", async () => {
    const never = { artists: ["S2", "S3", "S4"], tracks: [], albums: [] };
    const result = await resolveDiscovery(client(), def, { ...ctx, state: {}, never });
    expect(result.state.rotation?.artistIds).toEqual([5]);
    expect(result.state.similar?.artists.map((artist) => artist.name)).toEqual(["S5"]);
    expect(ids(result).every((id) => id >= 50 && id < 60)).toBe(true);
  });

  it("marks a failed refresh with an old list as stale, and one with no list as not", async () => {
    const failing = client();
    failing.getSimilarArtists.mockRejectedValue(new Error("boom"));
    const old = { takenAt: "2026-01-01T00:00:00.000Z", artists: [{ id: qid(2), name: "S2" }] };
    const kept = await resolveDiscovery(failing, def, { ...ctx, state: { similar: old } });
    expect(kept.similarStale).toBe(true);
    expect(kept.state.similar).toEqual(old);
    const none = await resolveDiscovery(failing, def, { ...ctx, state: {} });
    expect(none.similarStale).toBeUndefined();
    const fresh = await resolveDiscovery(client(), def, { ...ctx, state: {} });
    expect(fresh.similarStale).toBeUndefined();
  });

  it("keeps the old list when Last.fm fails, and its note says why without the key", async () => {
    const failing = client();
    failing.getSimilarArtists.mockRejectedValue(new LastfmError("bad-key", "Last.fm refused the API key."));
    const old = { takenAt: "2026-01-01T00:00:00.000Z", artists: [{ id: qid(2), name: "S2" }] };
    const kept = await resolveDiscovery(failing, def, { ...ctx, state: { similar: old } });
    expect(kept.similarStale).toBe(true);
    expect(kept.state.similar).toEqual(old);
    expect(kept.complete).toBe(false);
    expect(kept.notes).toContain("Similar artists could not be refreshed (Last.fm refused the API key.); kept the previous list.");
    // One lookup in flight per window, not one wait per seed.
    expect(failing.getSimilarArtists).toHaveBeenCalledTimes(1);
  });

  it("is the same for the same job and rotation", async () => {
    const a = await resolveDiscovery(client(), def, { ...ctx, state: {} });
    const b = await resolveDiscovery(client(), def, { ...ctx, state: {} });
    expect(ids(a)).toEqual(ids(b));
  });

  it("does not serve last rotation's tracks again", async () => {
    const first = await resolveDiscovery(client(), def, { ...ctx, state: {} });
    const nextWeek = new Date(NOW.getTime() + 7 * 86_400_000);
    const second = await resolveDiscovery(client(), def, { ...ctx, now: nextWeek, state: first.state });
    expect(ids(second).some((id) => ids(first).includes(id))).toBe(false);
    expect(second.state.served?.map((entry) => entry.rotation)).toHaveLength(2);
  });

  it("fails the run, rather than keep a short rotation, when an artist's tracks cannot be read", async () => {
    const c = client();
    c.getArtistTopTracks!.mockRejectedValue(new Error("HTTP 500"));
    await expect(resolveDiscovery(c, def, { ...ctx, state: {} })).rejects.toThrow(/top tracks/);
  });
});

describe("neverFor", () => {
  const list = { artists: ["X"], tracks: [], albums: [] };
  it.each([
    [undefined, false, undefined],
    [undefined, true, list],
    ["apply", false, list],
    ["ignore", true, undefined],
  ] as const)("neverFor(never: %j, byDefault: %j)", (never, byDefault, expected) => {
    expect(neverFor(never === undefined ? {} : { never }, { list, byDefault })).toEqual(expected);
  });

  it("is undefined when no never-list was handed over", () => {
    expect(neverFor({ never: "apply" }, undefined)).toBeUndefined();
  });
});

describe("resolveSource and the never-list", () => {
  const list = { artists: ["X"], tracks: [], albums: [] };
  const smart = (never?: "apply" | "ignore") =>
    validateJob({
      id: "a1b2c3d4",
      name: "x",
      createdAt: "2026-10-01T00:00:00.000Z",
      kind: "playlist",
      schedule: { every: "day" },
      target: { type: "created" },
      source: {
        type: "smart",
        from: [{ type: "playlist", playlistId: qid(1) }],
        rules: [{ type: "duration", minSeconds: 1 }],
        ...(never !== undefined && { never }),
      },
    }) as never;
  const client = () => inputs({ p1: [tr(1, { artist: "Air", duration: 9 }), tr(2, { artist: "X", duration: 9 })] });
  const run = async (job: ReturnType<typeof smart>, byDefault: boolean) =>
    ids(await resolveSource(client() as never, job, {}, { now: NOW, never: () => ({ list, byDefault }) }));

  it("applies the list to a source that says apply, though Settings says no", async () => {
    expect(await run(smart("apply"), false)).toEqual([1]);
  });
  it("does not apply it to a source that says ignore, though Settings says yes", async () => {
    expect(await run(smart("ignore"), true)).toEqual([1, 2]);
  });
  it("applies it to a source that says nothing when Settings says yes", async () => {
    expect(await run(smart(), true)).toEqual([1]);
  });
  it("does not apply it by default", async () => {
    expect(await run(smart(), false)).toEqual([1, 2]);
  });

  it("combined is not touched by the never-list", async () => {
    const job = validateJob({
      id: "a1b2c3d4",
      name: "x",
      createdAt: "2026-10-01T00:00:00.000Z",
      kind: "playlist",
      schedule: { every: "day" },
      target: { type: "created" },
      source: {
        type: "combined",
        inputs: [{ type: "playlist", playlistId: qid(1) }, { type: "playlist", playlistId: qid(2) }],
      },
    }) as never;
    const c = inputs({ p1: [tr(1, { artist: "Air" })], p2: [tr(2, { artist: "X" })] });
    const never = vi.fn(() => ({ list, byDefault: true }));
    const result = await resolveSource(c as never, job, {}, { now: NOW, never });
    expect(ids(result)).toEqual([1, 2]);
    expect(never).not.toHaveBeenCalled();
  });

  it("reads the never-list only for a source that may follow it", async () => {
    const never = vi.fn(() => ({ list, byDefault: true }));
    await resolveSource(client() as never, smart("ignore"), {}, { now: NOW, never });
    expect(never).not.toHaveBeenCalled();
    await resolveSource(client() as never, smart(), {}, { now: NOW, never });
    expect(never).toHaveBeenCalledTimes(1);
  });
});

describe("smart rules on a track", () => {
  const songs = (...tracks: Track[]): RuleContext["inSongs"] => {
    const set = songSet(tracks);
    return () => set;
  };
  const ctxOf = (inSongs: RuleContext["inSongs"]) => ({ inSongs });

  it.each([
    [{ explicit: true }, "only", true],
    [{ explicit: false }, "only", false],
    [{}, "only", false],
    [{ explicit: false }, "none", true],
    [{ explicit: true }, "none", false],
    [{}, "none", false],
  ] as const)("explicit %j %s -> %s", (extra, which, expected) => {
    expect(meetsRule(tr(1, extra), { type: "explicit", explicit: which }, NOW)).toBe(expected);
  });

  it("matches a release within the days, not an older one, not one without a date", () => {
    const rule: SmartRule = { type: "released-within", days: 30 };
    expect(meetsRule(tr(1, { releaseDate: "2026-10-20" }), rule, NOW)).toBe(true);
    expect(meetsRule(tr(1, { releaseDate: "2026-12-01" }), rule, NOW)).toBe(true);
    expect(meetsRule(tr(1, { releaseDate: "2026-09-01" }), rule, NOW)).toBe(false);
    expect(meetsRule(tr(1), rule, NOW)).toBe(false);
    // A year or a month alone is the first day of that period.
    expect(meetsRule(tr(1, { releaseDate: "2026-10" }), { type: "released-within", days: 40 }, NOW)).toBe(true);
    expect(meetsRule(tr(1, { releaseDate: "1994" }), { type: "released-within", days: 40 }, NOW)).toBe(false);
  });

  it("matches a song added within the days", () => {
    const rule: SmartRule = { type: "added-within", days: 7 };
    expect(meetsRule(tr(1, { addedAt: "2026-10-30T00:00:00.000Z" }), rule, NOW)).toBe(true);
    expect(meetsRule(tr(1, { addedAt: "2026-10-01T00:00:00.000Z" }), rule, NOW)).toBe(false);
    expect(meetsRule(tr(1), rule, NOW)).toBe(false);
    // A favourite has a favourited date instead.
    expect(meetsRule(tr(1, { favouritedAt: "2026-10-30T00:00:00.000Z" }), rule, NOW)).toBe(true);
  });

  const other = { type: "playlist", playlistId: qid(9) } as const;
  it("matches a song that is also in a named playlist, by id, by ISRC and by artist and title", () => {
    const rule: SmartRule = { type: "in", inputs: [other] };
    const ctx = ctxOf(songs(tr(1, { artist: "Air", title: "La Femme d'Argent", isrc: "FR-ABC-0000001" })));
    expect(meetsRule(tr(1, { title: "Else" }), rule, NOW, ctx)).toBe(true);
    expect(meetsRule(tr(2, { isrc: "frabc0000001" }), rule, NOW, ctx)).toBe(true);
    expect(meetsRule(tr(3, { artist: "AIR", title: "La Femme d'Argent" }), rule, NOW, ctx)).toBe(true);
    expect(meetsRule(tr(4, { artist: "Air", title: "Another" }), rule, NOW, ctx)).toBe(false);
  });

  it("matches not-in only when the song is in none of them", () => {
    const a = { type: "playlist", playlistId: qid(8) } as const;
    const lists = new Map([
      ["8", songSet([tr(1)])],
      ["9", songSet([tr(2)])],
    ]);
    const ctx = ctxOf((input) => (input.type === "playlist" ? lists.get(String(Number(shortId(input.playlistId)))) : undefined));
    const rule: SmartRule = { type: "not-in", inputs: [a, other] };
    expect(meetsRule(tr(1), rule, NOW, ctx)).toBe(false);
    expect(meetsRule(tr(2), rule, NOW, ctx)).toBe(false);
    expect(meetsRule(tr(3), rule, NOW, ctx)).toBe(true);
  });

  it("treats a version label as part of the song", () => {
    const rule: SmartRule = { type: "in", inputs: [other] };
    const ctx = ctxOf(songs(tr(1, { artist: "Air", title: "Song" })));
    expect(meetsRule(tr(2, { artist: "Air", title: "Song", version: "Live" }), rule, NOW, ctx)).toBe(false);
    const live = ctxOf(songs(tr(1, { artist: "Air", title: "Song", version: "Live" })));
    expect(meetsRule(tr(2, { artist: "Air", title: "Song", version: "Live" }), rule, NOW, live)).toBe(true);
  });

  it("matches a title or album term as the exclusion filter does", () => {
    const title: SmartRule = { type: "title", terms: ["live"] };
    expect(meetsRule(tr(1, { title: "Song (Live at Wembley)" }), title, NOW)).toBe(true);
    expect(meetsRule(tr(1, { title: "Song", version: "Live" }), title, NOW)).toBe(true);
    expect(meetsRule(tr(1, { title: "Alive" }), title, NOW)).toBe(false);
    expect(meetsRule(tr(1, { title: "Song 1999" }), { type: "title", terms: ["/\\d{4}/"] }, NOW)).toBe(true);
    const album: SmartRule = { type: "album", terms: ["greatest hits", "demo"] };
    expect(meetsRule(tr(1, { album: "Their Greatest Hits" }), album, NOW)).toBe(true);
    expect(meetsRule(tr(1, { album: "Other" }), album, NOW)).toBe(false);
    expect(meetsRule(tr(1), album, NOW)).toBe(false);
  });

  it("any holds when one of its rules does; not holds when its rule does not", () => {
    const any: SmartRule = { type: "any", rules: [{ type: "explicit", explicit: "only" }, { type: "genres", genres: ["jazz"] }] };
    expect(meetsRule(tr(1, { genre: "Jazz" }), any, NOW)).toBe(true);
    expect(meetsRule(tr(1, { explicit: true }), any, NOW)).toBe(true);
    expect(meetsRule(tr(1, { genre: "Rock", explicit: false }), any, NOW)).toBe(false);
    const not: SmartRule = { type: "not", rule: { type: "explicit", explicit: "only" } };
    expect(meetsRule(tr(1, { explicit: true }), not, NOW)).toBe(false);
    expect(meetsRule(tr(1, { explicit: false }), not, NOW)).toBe(true);
  });

  it("lets not include a song whose value is unknown", () => {
    expect(meetsRule(tr(1), { type: "not", rule: { type: "released-within", days: 30 } }, NOW)).toBe(true);
  });

  it("still needs every top-level rule", async () => {
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "playlist", playlistId: qid(1) }],
      rules: [{ type: "explicit", explicit: "none" }, { type: "genres", genres: ["jazz"] }],
    });
    const client = inputs({
      p1: [tr(1, { explicit: false, genre: "Jazz" }), tr(2, { explicit: false, genre: "Rock" }), tr(3, { explicit: true, genre: "Jazz" })],
    });
    expect(ids(await resolveSmart(client, def, { now: NOW, jobId: "j" }))).toEqual([1]);
  });
});

describe("smart source reading other playlists", () => {
  const rules = (...inputsNamed: PlaylistInput[][]): SmartRule[] =>
    inputsNamed.map((named, index) => ({ type: index % 2 === 0 ? "in" : "not-in", inputs: named }));

  it("reads the playlists a rule names once, however many rules name them", async () => {
    const two: PlaylistInput = { type: "playlist", playlistId: qid(2) };
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "playlist", playlistId: qid(1) }, { type: "favourites" }],
      rules: [
        ...rules([two], [two, { type: "playlist", playlistId: qid(1) }], [{ type: "favourites" }]),
        { type: "any", rules: [{ type: "in", inputs: [two] }] },
      ],
    });
    const client = inputs({ p1: [tr(1), tr(2)], p2: [tr(1)], f: [tr(1)] });
    const result = await resolveSmart(client, def, { now: NOW, jobId: "j" });
    expect(client.getPlaylistTracks).toHaveBeenCalledTimes(2);
    expect(client.getFavoriteTracks).toHaveBeenCalledTimes(1);
    expect(result.complete).toBe(true);
  });

  const named = { type: "playlist", playlistId: qid(2) } as const;
  it.each([
    ["not-in", { type: "not-in", inputs: [named] }],
    ["in", { type: "in", inputs: [named] }],
    ["not around in", { type: "not", rule: { type: "in", inputs: [named] } }],
    ["any around not-in", { type: "any", rules: [{ type: "explicit", explicit: "only" }, { type: "not-in", inputs: [named] }] }],
  ])("fails the pass when a rule's playlist cannot be read (%s)", async (_label, rule) => {
    const def = source<SmartSource>({ type: "smart", from: [{ type: "playlist", playlistId: qid(1) }], rules: [rule] });
    const client = inputs({ p1: [tr(1), tr(2)], p2: new Error("down") });
    await expect(resolveSmart(client, def, { now: NOW, jobId: "j" })).rejects.toThrow(/^Could not read playlist 2 \(down\)\.$/);
  });

  it("fails the pass when a playlist it reads itself is also named by a rule and cannot be read", async () => {
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "playlist", playlistId: qid(2) }],
      rules: [{ type: "not-in", inputs: [named] }],
    });
    await expect(resolveSmart(inputs({ p2: new Error("down") }), def, { now: NOW, jobId: "j" })).rejects.toThrow(/Could not read playlist 2/);
  });

  it("is still incomplete, with a note, when one of its own inputs cannot be read", async () => {
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "playlist", playlistId: qid(1) }, { type: "playlist", playlistId: qid(3) }],
      rules: [{ type: "not-in", inputs: [named] }],
    });
    const result = await resolveSmart(inputs({ p1: [tr(1)], p2: [tr(2)], p3: new Error("down") }), def, { now: NOW, jobId: "j" });
    expect(result.complete).toBe(false);
    expect(result.notes).toEqual([expect.stringMatching(/playlist 3 \(down\)/)]);
    expect(ids(result)).toEqual([1]);
  });

  it("gives the same tracks for the same library and clock", async () => {
    const def = source<SmartSource>({
      type: "smart",
      from: [{ type: "playlist", playlistId: qid(1) }],
      rules: [{ type: "in", inputs: [{ type: "playlist", playlistId: qid(2) }] }, { type: "released-within", days: 400 }],
      order: "shuffle",
    });
    const lists = { p1: [1, 2, 3, 4, 5, 6].map((n) => tr(n, { releaseDate: "2026-01-01" })), p2: [tr(2), tr(3), tr(5), tr(6)] };
    const run = async () => ids(await resolveSmart(inputs(lists), def, { now: NOW, jobId: "j" }));
    expect(await run()).toEqual(await run());
    expect([...(await run())].sort()).toEqual([2, 3, 5, 6]);
  });
});

describe("smart source with an explicit rule on a service that never says", () => {
  const fav = [{ type: "favourites" }];
  const run = (rules: unknown[], f: Track[], from: unknown[] = fav) =>
    resolveSmart(inputs({ f }), source<SmartSource>({ type: "smart", from, rules }), { now: NOW, jobId: "j" });
  const message = "Qobuz did not say whether any of these songs is explicit, so the explicit rule cannot be applied.";
  const none = { type: "explicit", explicit: "none" };
  const only = { type: "explicit", explicit: "only" };

  it.each([
    ["none", [none]],
    ["only", [only]],
    ["not around it", [{ type: "not", rule: only }]],
    ["any around it", [{ type: "any", rules: [{ type: "quality", quality: "cd" }, none] }]],
  ])("fails the pass when no song carries the flag (%s)", async (_label, rules) => {
    await expect(run(rules, [tr(1), tr(2)])).rejects.toThrow(message);
  });

  it("evaluates as before when some songs carry the flag", async () => {
    expect(ids(await run([none], [tr(1), tr(2, { explicit: false }), tr(3, { explicit: true })]))).toEqual([2]);
  });

  it("never fails this way without an explicit rule, or with no songs at all", async () => {
    expect(ids(await run([{ type: "genres", genres: ["jazz"] }], [tr(1, { genre: "Jazz" })]))).toEqual([1]);
    expect(ids(await run([none], []))).toEqual([]);
  });

  it("does not count an episode or a video as a song", async () => {
    expect(ids(await run([none], [tr(1, { other: "episode" }), tr(2, { explicit: false })]))).toEqual([2]);
    expect(ids(await run([none], [tr(1, { other: "video" })]))).toEqual([]);
  });

  it("names the service that did not say, when another does", async () => {
    const tidal = (n: number, extra: Partial<Track> = {}): Track => ({ id: tagId("tidal", n), title: `T${n}`, ...extra });
    const lists = { f: [tr(1, { explicit: false }), tidal(2)], p9: [tidal(3)] };
    const def = source<SmartSource>({ type: "smart", from: [...fav, { type: "playlist", playlistId: qid(9) }], rules: [none] });
    await expect(resolveSmart(inputs(lists), def, { now: NOW, jobId: "j" })).rejects.toThrow(
      "TIDAL did not say whether any of these songs is explicit, so the explicit rule cannot be applied.",
    );
    const both = { f: [tr(1), tidal(2)] };
    await expect(resolveSmart(inputs(both), source<SmartSource>({ type: "smart", from: fav, rules: [none] }), { now: NOW, jobId: "j" })).rejects.toThrow(
      "Qobuz and TIDAL did not say whether any of these songs is explicit, so the explicit rule cannot be applied.",
    );
  });
});
