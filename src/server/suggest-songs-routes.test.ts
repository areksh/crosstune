import { describe, expect, it, vi } from "vitest";

import { HISTORY_TOOLS, toolName } from "../features/history.js";
import type { LastfmClient } from "../lastfm/client.js";
import { SourceError, sourceError } from "../sources/errors.js";
import { tagId, type PlaylistId, type TrackId } from "../services/ids.js";
import type { Track } from "../services/model.js";
import type { ApiDeps, ApiRequest } from "./router.js";
import { MAX_SEEDS, suggestSongsRoutes } from "./suggest-songs-routes.js";

const PL = "qobuz:1";
const tid = (n: number): TrackId => tagId<TrackId>("qobuz", n);
const held: Track[] = [
  { id: tid(1), title: "Held", artist: "Band" },
  { id: tid(2), title: "Other", artist: "Band" },
];

function setup(options: { lastfm?: boolean; listenbrainz?: boolean; saved?: "lastfm" | "listenbrainz"; token?: boolean; similar?: (artist: string, title: string) => Promise<{ artist: string; title: string; match: number }[] | undefined> } = {}) {
  const similarTracks = vi.fn(options.similar ?? (async () => [] as { artist: string; title: string; match: number }[]));
  const client = { similarTracks, hasTracks: (_a: string, title: string) => title === "Held" } as unknown as LastfmClient;
  const searchTracks = vi.fn(async (query: string): Promise<Track[]> => {
    const [artist, ...rest] = query.split(" ");
    const title = rest.join(" ");
    return title.startsWith("Gone") ? [] : [{ id: tid(100 + title.length), title, artist: artist! }];
  });
  const service = { name: "qobuz", getPlaylistTracks: vi.fn(async () => held), searchTracks };
  const lbTracks = vi.fn(async () => [] as { artist: string; title: string; match: number }[]);
  const lb = { similarTracks: lbTracks, hasTracks: () => false };
  const deps = {
    service,
    settings: options.saved === undefined ? undefined : { read: () => ({ settings: { defaults: { suggestFrom: options.saved } } }) },
    sources: {
      registry: {
        similarSongs: (name: string) => (name === "lastfm" ? (options.lastfm === false ? undefined : client) : options.listenbrainz === true ? lb : undefined),
      },
      stores: { listenbrainz: { read: () => (options.token === true ? { token: "t" } : {}) } },
    },
  } as unknown as ApiDeps;
  const call = (action: string, body: unknown) =>
    suggestSongsRoutes({ method: "POST", path: `/api/suggest-songs/${action}`, headers: {}, body } as ApiRequest, deps);
  return { call, lbTracks, similarTracks, searchTracks, service };
}

const seed = (n: number) => ({ artist: "Band", title: `Song${n}` });
const sim = (names: string[]) => async () => names.map((title, i) => ({ artist: "Zed", title, match: 1 - i / 10 }));

describe("suggest songs routes", () => {
  it("is 409 when Last.fm is off", async () => {
    const res = await setup({ lastfm: false }).call("seeds", { playlistId: PL, cap: 100 });
    expect(res).toEqual({ status: 409, body: { error: "Last.fm is off. Turn it on in Settings.", code: "source-off", source: "lastfm" } });
  });

  it("is 409 naming ListenBrainz when it is chosen and off", async () => {
    const res = await setup().call("seeds", { playlistId: PL, cap: 100, from: "listenbrainz" });
    expect(res).toEqual({ status: 409, body: { error: "ListenBrainz is off. Turn it on in Settings.", code: "source-off", source: "listenbrainz" } });
  });

  it("asks the saved source when the body names none", async () => {
    const { call, lbTracks, similarTracks } = setup({ listenbrainz: true, saved: "listenbrainz" });
    expect((await call("ask", { seeds: [seed(1)] }))?.status).toBe(200);
    expect(lbTracks).toHaveBeenCalledTimes(1);
    expect(similarTracks).not.toHaveBeenCalled();
  });

  it("reports the pace of each source", async () => {
    const perSecond = async (o: Parameters<typeof setup>[0], from: string) =>
      ((await setup(o).call("seeds", { playlistId: PL, cap: 100, from }))?.body as { perSecond: number }).perSecond;
    expect(await perSecond({}, "lastfm")).toBe(4);
    expect(await perSecond({ listenbrainz: true, token: true }, "listenbrainz")).toBe(2);
    expect(await perSecond({ listenbrainz: true }, "listenbrainz")).toBe(1 / 3);
  });

  it("accepts seeds without an isrc and passes one that is there", async () => {
    const { call, similarTracks } = setup();
    expect((await call("ask", { seeds: [seed(1), { ...seed(2), isrc: "GBAYE9700120" }] }))?.status).toBe(200);
    expect(similarTracks).toHaveBeenCalledWith("Band", "Song1", expect.any(Number), { isrc: undefined });
    expect(similarTracks).toHaveBeenCalledWith("Band", "Song2", expect.any(Number), { isrc: "GBAYE9700120" });
  });

  it("refuses an isrc that is not short text, and an unknown source", async () => {
    expect((await setup().call("ask", { seeds: [{ ...seed(1), isrc: 42 }] }))?.status).toBe(400);
    expect((await setup().call("ask", { seeds: [{ ...seed(1), isrc: "x".repeat(21) }] }))?.status).toBe(400);
    expect((await setup().call("ask", { seeds: [seed(1)], from: "spotify" }))?.status).toBe(400);
  });

  it("chooses seeds and counts the uncached", async () => {
    const res = await setup().call("seeds", { playlistId: PL, cap: 100 });
    expect(res?.status).toBe(200);
    expect(res?.body).toEqual({
      seeds: [
        { artist: "Band", title: "Held" },
        { artist: "Band", title: "Other" },
      ],
      uncached: 1,
      perSecond: 4,
    });
  });

  it("never returns more seeds than find accepts, even on all", async () => {
    const many = Array.from({ length: MAX_SEEDS + 500 }, (_, n) => ({ id: tid(n + 1), title: `T${n}`, artist: `A${n}` }));
    const { call, service } = setup();
    service.getPlaylistTracks.mockResolvedValueOnce(many);
    const res = await call("seeds", { playlistId: PL, cap: "all" });
    const seeds = (res?.body as { seeds: { title: string }[] }).seeds;
    expect(seeds).toHaveLength(MAX_SEEDS);
    expect(seeds[0]?.title).toBe("T0");
    expect(seeds[MAX_SEEDS - 1]!.title).not.toBe(`T${MAX_SEEDS + 499}`);
    expect((await call("find", { playlistId: PL, seeds, skip: 0, want: 1, exclude: [] }))?.status).toBe(200);
  });

  it("refuses a bad cap", async () => {
    expect((await setup().call("seeds", { playlistId: PL, cap: 7 }))?.status).toBe(400);
  });

  it("refuses a playlist of another service", async () => {
    const { call } = setup();
    await expect(call("seeds", { playlistId: "tidal:abc", cap: 100 })).rejects.toMatchObject({ kind: "bad-id" });
  });

  it("refuses more than 25 seeds to ask, and long names", async () => {
    const { call, similarTracks } = setup();
    expect((await call("ask", { seeds: Array.from({ length: 26 }, (_, n) => seed(n)) }))?.status).toBe(400);
    expect((await call("ask", { seeds: [] }))?.status).toBe(400);
    expect((await call("ask", { seeds: [{ artist: "x".repeat(301), title: "t" }] }))?.status).toBe(400);
    expect(similarTracks).not.toHaveBeenCalled();
  });

  it("asks and counts what Last.fm does not know", async () => {
    const { call } = setup({ similar: async (_a, title) => (title === "Song2" ? undefined : []) });
    expect((await call("ask", { seeds: [seed(1), seed(2)] }))?.body).toEqual({ answered: 1, unknown: 1 });
  });

  it("maps a Last.fm failure", async () => {
    const { call } = setup({ similar: async () => { throw sourceError("lastfm", "rate-limited"); } });
    expect((await call("ask", { seeds: [seed(1)] }))?.status).toBe(429);
  });

  const findBody = (extra: object = {}) => ({ playlistId: PL, seeds: [seed(1)], skip: 0, want: 2, exclude: [], ...extra });

  it("finds the next few and says where to go on", async () => {
    const { call } = setup({ similar: sim(["A1", "B22", "C333", "D4444"]) });
    const res = await call("find", findBody());
    const body = res?.body as { suggestions: unknown[]; next: number; missing: number; candidates: number };
    expect(body.suggestions).toHaveLength(2);
    expect(body.next).toBe(2);
    expect(body.candidates).toBe(4);
    const more = await call("find", findBody({ skip: body.next, want: 10 }));
    expect((more?.body as { suggestions: unknown[] }).suggestions).toHaveLength(2);
  });

  it("says next is null when the ranking is used up", async () => {
    const { call } = setup({ similar: sim(["A1", "Gone"]) });
    const res = await call("find", findBody({ want: 10 }));
    expect(res?.body).toMatchObject({ next: null, missing: 1, candidates: 2 });
  });

  it("validates find's numbers and exclude", async () => {
    const { call } = setup();
    expect((await call("find", findBody({ want: 11 })))?.status).toBe(400);
    expect((await call("find", findBody({ want: 0 })))?.status).toBe(400);
    expect((await call("find", findBody({ skip: -1 })))?.status).toBe(400);
    expect((await call("find", findBody({ exclude: ["nope"] })))?.status).toBe(400);
    expect((await call("find", findBody({ ignoreNever: "yes" })))?.status).toBe(400);
  });

  it("keeps its place in the ranking after the run's songs are added to the playlist", async () => {
    const { call, service } = setup({ similar: sim(["A1", "B22", "C333", "D4444", "E55555", "F666666"]) });
    const playlist = [...held];
    service.getPlaylistTracks.mockImplementation(async () => [...playlist]);
    type Found = { suggestions: { track: Track }[]; next: number };
    const first = (await call("find", findBody()))?.body as Found;
    expect(first.suggestions.map((s) => s.track.title)).toEqual(["A1", "B22"]);
    const added = first.suggestions.map((s) => s.track);
    playlist.push(...added);
    const exclude = added.map((track) => track.id);
    const then = (await call("find", findBody({ skip: first.next, exclude })))?.body as Found;
    expect(then.suggestions.map((s) => s.track.title)).toEqual(["C333", "D4444"]);
    expect(then.next).toBe(4);
  });

  it("passes exclude through", async () => {
    const { call } = setup({ similar: sim(["A1"]) });
    const res = await call("find", findBody({ exclude: [tid(102)] }));
    expect((res?.body as { suggestions: unknown[] }).suggestions).toHaveLength(0);
  });

  it("commit with tool suggest-songs is journalled under Suggest songs", () => {
    expect(HISTORY_TOOLS).toContain("suggest-songs");
    expect(toolName("suggest-songs")).toBe("Suggest songs");
  });

  it("leaves other paths alone", async () => {
    const { call } = setup();
    expect(await call("other", {})).toBeUndefined();
  });
});
