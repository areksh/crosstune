import { describe, expect, it, vi } from "vitest";

import { MemoryStore } from "../features/fake-account.test-support.js";
import { parseHistory } from "../features/history.js";
import { Journal, recordingClient } from "../features/journal.js";
import { counting, ids, keep, playlistKey, t, world, wrote } from "../features/restore-version.test-support.js";
import type { RestoreClient } from "../features/restore-version.js";
import type { MusicService } from "../services/service.js";
import { memoryStore } from "../snapshots/capture.test-support.js";
import type { PassResult } from "../snapshots/pass.js";
import { DEFAULT_SNAPSHOT_SCHEDULE, SnapshotsError, type SnapshotsConfig } from "../snapshots/settings.js";
import { emptyState, type SnapshotsState } from "../snapshots/state.js";
import { WRITE_ROUTES, handleApi, type ApiDeps, type ApiRequest } from "./router.js";
import type { SnapshotsDeps } from "./snapshot-routes.js";
import { isWriteRequest } from "../ui/writes.js";

const NONCE = "test-nonce";
const PORT = 4747;
const V1 = "2026-03-01T05:00:00.000Z";

const request = (method: string, path: string, body?: unknown, query?: Record<string, string>, headers: Record<string, string | undefined> = {}): ApiRequest => ({
  method,
  path,
  headers: { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}`, nonce: NONCE, ...headers },
  ...(body !== undefined && { body }),
  ...(query !== undefined && { query }),
});

async function setup(playlists: Record<string, string> = { p1: "abc" }, options: { lock?: "busy" } = {}) {
  const w = await world(playlists);
  const store = memoryStore();
  const history = new MemoryStore();
  const journal = new Journal({ store: history, source: "web", now: () => new Date("2026-11-27T10:00:00.000Z"), newId: () => "entry1" });
  const recorded = recordingClient(w.service as unknown as MusicService, journal) as unknown as RestoreClient;
  let config: SnapshotsConfig | undefined;
  let state: SnapshotsState = emptyState();
  const asked: string[] = [];
  const snapshots = {
    store,
    read: vi.fn(() => ({ ...(config !== undefined && { config }), problems: [] as string[] })),
    set: vi.fn((next: SnapshotsConfig) => {
      config = next;
    }),
    off: vi.fn(() => {
      config = undefined;
    }),
    state: vi.fn(() => state),
    capture: vi.fn(async (): Promise<PassResult | undefined> => ({ ran: true, at: "2026-11-27T04:30:00.000Z", outside: [], outcomes: [] })),
    client: vi.fn((service: string) => {
      asked.push(service);
      return recorded;
    }),
  } satisfies SnapshotsDeps;
  const release = vi.fn();
  const acquireWriteLock = vi.fn(async () => (options.lock === "busy" ? undefined : { release }));
  const deps: ApiDeps = {
    service: {} as never,
    session: { displayName: "Me", subscriptionLabel: "" },
    nonce: NONCE,
    port: PORT,
    history: { journal },
    acquireWriteLock,
    snapshots,
  };
  const call = (method: string, path: string, body?: unknown, query?: Record<string, string>, headers?: Record<string, string | undefined>) =>
    handleApi(request(method, path, body, query, headers), deps);
  return {
    ...w,
    store,
    journal,
    history,
    snapshots,
    deps,
    call,
    asked,
    release,
    acquireWriteLock,
    setConfig: (next: SnapshotsConfig | undefined) => {
      config = next;
    },
    setState: (next: SnapshotsState) => {
      state = next;
    },
    entries: () => parseHistory(history.text).flatMap((record) => (record.type === "entry" ? [record] : [])),
  };
}

const KEY = { service: "spotify", kind: "playlist", id: t("p1") };
const keyQuery = { service: "spotify", kind: "playlist", id: t("p1") };

describe("GET /api/snapshots", () => {
  it("answers whether they are on, what the last capture did and every list kept, from files alone", async () => {
    const w = await setup();
    keep(w.store, playlistKey("p1"), [{ letters: "ab" }, { letters: "abc" }]);
    keep(w.store, playlistKey("old"), [{ letters: "a", name: "Old" }, { letters: "a", name: "Old", deleted: true }]);
    w.setConfig({ schedule: { every: "day", at: "04:30" } });
    const requests = w.fake.requests;
    w.setState({ ...emptyState(), lastRunAt: "2026-11-27T04:30:00.000Z", services: { spotify: { at: "2026-11-27T04:30:00.000Z", ok: true, read: 2, changed: 1, deleted: 0, failed: 0 } } });

    const res = await w.call("GET", "/api/snapshots");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      on: true,
      schedule: { every: "day", at: "04:30" },
      lastRunAt: "2026-11-27T04:30:00.000Z",
      services: [{ service: "spotify", at: "2026-11-27T04:30:00.000Z", ok: true, read: 2, changed: 1, deleted: 0, failed: 0 }],
      lists: [
        { key: playlistKey("p1"), name: "Mix", versions: 2, newestAt: "2026-03-02T05:00:00.000Z", outside: false, deleted: false },
        { key: playlistKey("old"), name: "Old", versions: 2, newestAt: "2026-03-02T05:00:00.000Z", outside: false, deleted: true },
      ],
      problems: [],
    });
    expect(w.snapshots.client).not.toHaveBeenCalled();
    expect(w.fake.requests).toBe(requests);
  });

  it("says off when they are off", async () => {
    const w = await setup();
    const res = await w.call("GET", "/api/snapshots");
    expect(res.body).toMatchObject({ on: false, services: [], lists: [] });
    expect(res.body).not.toHaveProperty("schedule");
  });
});

describe("PUT /api/snapshots", () => {
  it("switches them on, keeping the time already set, or off", async () => {
    const w = await setup();
    expect((await w.call("PUT", "/api/snapshots", { on: true })).body).toEqual({ on: true, schedule: DEFAULT_SNAPSHOT_SCHEDULE });
    expect((await w.call("PUT", "/api/snapshots", { on: true, at: "05:15" })).body).toEqual({ on: true, schedule: { every: "day", at: "05:15" } });
    expect((await w.call("PUT", "/api/snapshots", { on: true })).body).toEqual({ on: true, schedule: { every: "day", at: "05:15" } });
    expect((await w.call("PUT", "/api/snapshots", { on: false })).body).toEqual({ on: false });
    expect(w.snapshots.off).toHaveBeenCalledTimes(1);
  });

  it("refuses a body that is not exactly that, with 400", async () => {
    const w = await setup();
    for (const body of [undefined, null, "on", 5, [], {}, { on: "yes" }, { on: true, at: "25:00" }, { on: true, at: 4 }, { on: false, at: "04:30" }, { on: true, extra: 1 }]) {
      const res = await w.call("PUT", "/api/snapshots", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body).toHaveProperty("error");
    }
    expect(w.snapshots.set).not.toHaveBeenCalled();
    expect(w.snapshots.off).not.toHaveBeenCalled();
  });

  it("answers 400 for a setting the model refuses", async () => {
    const w = await setup();
    w.snapshots.set.mockImplementationOnce(() => {
      throw new SnapshotsError("no");
    });
    expect((await w.call("PUT", "/api/snapshots", { on: true })).status).toBe(400);
  });
});

describe("POST /api/snapshots/now", () => {
  it("runs a capture and answers its outcomes", async () => {
    const w = await setup();
    w.setConfig({ schedule: { every: "day", at: "04:30" } });
    const res = await w.call("POST", "/api/snapshots/now", {});
    expect(res).toEqual({ status: 200, body: { ran: true, at: "2026-11-27T04:30:00.000Z", outside: [], outcomes: [] } });
    expect(w.snapshots.capture).toHaveBeenCalledTimes(1);
  });

  it("is refused while another capture runs (409) and while snapshots are off (400)", async () => {
    const w = await setup();
    expect((await w.call("POST", "/api/snapshots/now", {})).status).toBe(400);
    w.setConfig({ schedule: { every: "day", at: "04:30" } });
    w.snapshots.capture.mockResolvedValueOnce(undefined);
    const res = await w.call("POST", "/api/snapshots/now", {});
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "A capture is already running." });
    w.snapshots.capture.mockResolvedValueOnce({ ran: false, outside: [], outcomes: [] });
    expect(await w.call("POST", "/api/snapshots/now", {})).toEqual({ status: 409, body: { error: "No music service is connected." } });
  });
});

describe("GET /api/snapshots/list", () => {
  it("answers the versions newest first, each with what changed since the one before", async () => {
    const w = await setup();
    keep(w.store, playlistKey("p1"), [{ letters: "ab" }, { letters: "abc" }, { letters: "bc", name: "Mix 2" }]);

    const res = await w.call("GET", "/api/snapshots/list", undefined, keyQuery);

    expect(res.status).toBe(200);
    const body = res.body as { key: unknown; name: string; versions: Record<string, unknown>[] };
    expect(body.key).toEqual(playlistKey("p1"));
    expect(body.name).toBe("Mix 2");
    expect(body.versions.map((version) => version["at"])).toEqual(["2026-03-03T05:00:00.000Z", "2026-03-02T05:00:00.000Z", "2026-03-01T05:00:00.000Z"]);
    expect(body.versions.map((version) => version["songs"])).toEqual([2, 3, 2]);
    expect(body.versions[0]).toMatchObject({ name: "Mix 2", diff: { renamed: { from: "Mix", to: "Mix 2" }, removed: [{ id: t("a"), count: 1 }], added: [], moved: 0, same: false } });
    expect(body.versions[1]).toMatchObject({ diff: { added: [{ id: t("c"), count: 1 }] } });
    expect(body.versions[2]).not.toHaveProperty("diff");
    expect(JSON.stringify(res.body)).not.toMatch(/token|account|#\d/);
  });

  it("is 404 for a list that is not kept and 400 for a query that is not a list", async () => {
    const w = await setup();
    expect((await w.call("GET", "/api/snapshots/list", undefined, keyQuery)).status).toBe(404);
    const bad: Record<string, string>[] = [
      {},
      { service: "nope", kind: "playlist", id: t("p1") },
      { service: "spotify", kind: "nope", id: t("p1") },
      { service: "spotify", kind: "playlist" },
      { service: "spotify", kind: "playlist", id: "qobuz:12" },
      { service: "spotify", kind: "favourite-tracks", id: t("p1") },
    ];
    for (const query of bad) {
      expect((await w.call("GET", "/api/snapshots/list", undefined, query)).status, JSON.stringify(query)).toBe(400);
    }
  });

  it("answers the favourites by their kind alone", async () => {
    const w = await setup();
    const favourites = { service: "spotify" as const, kind: "favourite-tracks" as const, id: "" };
    keep(w.store, favourites, [{ letters: "a", name: "Favourite tracks" }]);
    const res = await w.call("GET", "/api/snapshots/list", undefined, { service: "spotify", kind: "favourite-tracks" });
    expect(res.status).toBe(200);
  });
});

describe("GET /api/snapshots/diff", () => {
  it("compares two versions, named by date or counted back, and the last two by default", async () => {
    const w = await setup();
    keep(w.store, playlistKey("p1"), [{ letters: "ab" }, { letters: "abc" }, { letters: "bc" }]);

    const byDate = await w.call("GET", "/api/snapshots/diff", undefined, { ...keyQuery, from: "2026-03-01", to: "2026-03-03" });
    expect(byDate.body).toMatchObject({ from: "2026-03-01T05:00:00.000Z", to: "2026-03-03T05:00:00.000Z", added: [{ id: t("c"), count: 1 }], removed: [{ id: t("a"), count: 1 }] });

    const counted = await w.call("GET", "/api/snapshots/diff", undefined, { ...keyQuery, from: "2", to: "0" });
    expect(counted.body).toEqual(byDate.body);

    const last = await w.call("GET", "/api/snapshots/diff", undefined, keyQuery);
    expect(last.body).toMatchObject({ from: "2026-03-02T05:00:00.000Z", to: "2026-03-03T05:00:00.000Z" });
  });

  it("is 400 for a version that is not there and 404 for fewer than two", async () => {
    const w = await setup();
    keep(w.store, playlistKey("p1"), [{ letters: "ab" }]);
    expect((await w.call("GET", "/api/snapshots/diff", undefined, keyQuery)).status).toBe(404);
    keep(w.store, playlistKey("p1"), [{ letters: "ab" }, { letters: "abc" }]);
    expect((await w.call("GET", "/api/snapshots/diff", undefined, { ...keyQuery, from: "9" })).status).toBe(400);
    expect((await w.call("GET", "/api/snapshots/diff", undefined, { ...keyQuery, from: "whenever" })).status).toBe(400);
  });
});

describe("POST /api/snapshots/restore/resolve", () => {
  it("answers the plan, reading the list's own service whatever service the page is on", async () => {
    const w = await setup();
    keep(w.store, playlistKey("p1"), [{ letters: "cab" }, { letters: "abc" }]);

    const res = await w.call("POST", "/api/snapshots/restore/resolve", { key: KEY, version: V1 }, undefined, { service: "qobuz" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ key: KEY, version: V1, name: "Mix", basis: { name: "Mix", ids: ids("abc") }, remove: [], add: [], moved: 1, same: false, result: ids("cab") });
    expect(w.asked).toEqual(["spotify"]);
    expect(JSON.stringify(res.body)).not.toMatch(/entry|playlistTrackId|#\d/i);
    expect(wrote(w.fake.calls())).toEqual([]);
  });

  it("makes a new playlist's plan with asNew", async () => {
    const w = await setup();
    keep(w.store, playlistKey("p1"), [{ letters: "cab" }]);
    const res = await w.call("POST", "/api/snapshots/restore/resolve", { key: KEY, version: V1, asNew: { name: "Copy" } });
    expect(res.body).toMatchObject({ basis: "new", name: "Copy" });
  });

  it("refuses what cannot be restored with 400 and its reason", async () => {
    const w = await setup();
    keep(w.store, playlistKey("p1"), [{ letters: "ab" }, { letters: "ab", deleted: true }]);
    const res = await w.call("POST", "/api/snapshots/restore/resolve", { key: KEY, version: "2026-03-02T05:00:00.000Z" });
    expect(res).toEqual({ status: 400, body: { error: "That is the record of the playlist's deletion; choose a version before it." } });
  });

  it("refuses a malformed body with 400", async () => {
    const w = await setup();
    keep(w.store, playlistKey("p1"), [{ letters: "ab" }]);
    const bad: unknown[] = [
      undefined,
      null,
      "x",
      {},
      { key: KEY },
      { version: V1 },
      { key: "p1", version: V1 },
      { key: { ...KEY, service: "nope" }, version: V1 },
      { key: { ...KEY, kind: "nope" }, version: V1 },
      { key: { ...KEY, id: 5 }, version: V1 },
      { key: { ...KEY, extra: 1 }, version: V1 },
      { key: KEY, version: 5 },
      { key: KEY, version: V1, asNew: "Copy" },
      { key: KEY, version: V1, asNew: {} },
      { key: KEY, version: V1, asNew: { name: "" } },
      { key: KEY, version: V1, asNew: { name: "x".repeat(201) } },
      { key: KEY, version: V1, asNew: { name: "Copy", more: 1 } },
      { key: KEY, version: V1, other: 1 },
    ];
    for (const body of bad) {
      const res = await w.call("POST", "/api/snapshots/restore/resolve", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe("POST /api/snapshots/restore/commit", () => {
  async function previewed(playlists: Record<string, string> = { p1: "abc" }, letters = "cadf", options: { lock?: "busy" } = {}) {
    const w = await setup(playlists, options);
    keep(w.store, playlistKey("p1"), [{ letters }, { letters: playlists["p1"] ?? "" }]);
    const resolved = await w.call("POST", "/api/snapshots/restore/resolve", { key: KEY, version: V1 });
    expect(resolved.status).toBe(200);
    return { ...w, plan: resolved.body as Record<string, unknown> };
  }

  it("is a write route of tool snapshots, and the page counts it as a write", () => {
    expect(WRITE_ROUTES["/api/snapshots/restore/commit"]).toBe("snapshots");
    expect(isWriteRequest("POST", "/api/snapshots/restore/commit")).toBe(true);
    expect(isWriteRequest("POST", "/api/snapshots/restore/resolve")).toBe(false);
    expect(isWriteRequest("GET", "/api/snapshots")).toBe(false);
  });

  it("writes the version and records it as one History entry named Restore a version", async () => {
    const w = await previewed();

    const res = await w.call("POST", "/api/snapshots/restore/commit", { plan: w.plan });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ playlistId: t("p1"), added: 2, removed: 1, created: false });
    expect(w.now("p1")).toBe("cadf");
    const entries = w.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ tool: "snapshots", label: 'Restored "Mix" to its version of 2026-03-01' });
    expect(entries[0]!.ops.length).toBeGreaterThan(0);
    expect(w.journal.items()[0]?.tool).toBe("snapshots");
  });

  it("holds the write lock for the commit, and refuses when it is busy", async () => {
    const w = await previewed();
    await w.call("POST", "/api/snapshots/restore/commit", { plan: w.plan });
    expect(w.acquireWriteLock).toHaveBeenCalledTimes(1);
    expect(w.release).toHaveBeenCalledTimes(1);

    const busy = await previewed({ p1: "abc" }, "cadf", { lock: "busy" });
    const res = await busy.call("POST", "/api/snapshots/restore/commit", { plan: busy.plan });
    expect(res.status).toBe(409);
    expect(busy.now("p1")).toBe("abc");
  });

  it("does not take the lock to preview", async () => {
    const w = await previewed();
    expect(w.acquireWriteLock).not.toHaveBeenCalled();
  });

  it("recomputes the plan and writes nothing for one that was tampered with", async () => {
    const w = await previewed();
    const forgeries: Record<string, unknown>[] = [
      { ...w.plan, result: [...(w.plan["result"] as string[]), t("g")], add: [...(w.plan["add"] as unknown[]), { id: t("g"), count: 1 }] },
      { ...w.plan, remove: [], result: [...(w.plan["result"] as string[]), t("b")] },
      { ...w.plan, name: "Another name" },
      { ...w.plan, moved: 0 },
    ];
    for (const plan of forgeries) {
      const res = await w.call("POST", "/api/snapshots/restore/commit", { plan });
      expect([400, 409], JSON.stringify(plan)).toContain(res.status);
    }
    expect(w.now("p1")).toBe("abc");
    expect(w.entries()).toEqual([]);
  });

  it("refuses a stale plan with 409 and writes nothing", async () => {
    const w = await previewed();
    w.fake.edit("p1", (uris) => [...uris, "spotify:track:g"]);
    const res = await w.call("POST", "/api/snapshots/restore/commit", { plan: w.plan });
    expect(res.status).toBe(409);
    expect(res.body).toHaveProperty("error");
    expect(w.now("p1")).toBe("abcg");
    expect(w.entries()).toEqual([]);
  });

  it("refuses a plan of another account's versions", async () => {
    const w = await previewed();
    const history = w.store.load(playlistKey("p1"))!;
    w.store.save({ ...history, account: "spotify:someone-else" });
    const res = await w.call("POST", "/api/snapshots/restore/commit", { plan: w.plan });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "This version belongs to another Spotify account." });
    expect(w.now("p1")).toBe("abc");
  });

  it("refuses a plan that changes nothing", async () => {
    const w = await setup();
    keep(w.store, playlistKey("p1"), [{ letters: "abc" }]);
    const plan = (await w.call("POST", "/api/snapshots/restore/resolve", { key: KEY, version: V1 })).body;
    const res = await w.call("POST", "/api/snapshots/restore/commit", { plan });
    expect(res).toEqual({ status: 400, body: { error: "Nothing to restore: the playlist is already as it was then." } });
  });

  it("brings a deleted playlist back, private, as one entry labelled Brought back", async () => {
    const w = await setup({});
    keep(w.store, playlistKey("gone"), [{ letters: "cab", name: "Old mix" }, { letters: "cab", name: "Old mix", deleted: true }]);
    const key = { ...KEY, id: t("gone") };
    const plan = (await w.call("POST", "/api/snapshots/restore/resolve", { key, version: V1 })).body;
    const res = await w.call("POST", "/api/snapshots/restore/commit", { plan });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ added: 3, created: true });
    expect(w.entries()[0]).toMatchObject({ tool: "snapshots", label: 'Brought back "Old mix"' });
    expect([...w.fake.playlists.values()].find((playlist) => playlist.name === "Old mix")?.isPublic).toBe(false);
  });

  it("has no way to ask for a public playlist: visibility is not restored", async () => {
    const w = await setup({});
    keep(w.store, playlistKey("gone"), [{ letters: "ab", name: "Old" }]);
    const key = { ...KEY, id: t("gone") };
    const plan = (await w.call("POST", "/api/snapshots/restore/resolve", { key, version: V1 })).body;
    expect((await w.call("POST", "/api/snapshots/restore/commit", { plan, isPublic: true })).status).toBe(400);
    expect([...w.fake.playlists.values()].find((playlist) => playlist.name === "Old")).toBeUndefined();
    await w.call("POST", "/api/snapshots/restore/commit", { plan });
    expect([...w.fake.playlists.values()].find((playlist) => playlist.name === "Old")?.isPublic).toBe(false);
  });

  it("brings a playlist back once: a second commit of the same plan is refused with 409 and makes no second copy", async () => {
    const w = await setup({});
    keep(w.store, playlistKey("gone"), [{ letters: "cab", name: "Old mix" }]);
    const key = { ...KEY, id: t("gone") };
    const plan = (await w.call("POST", "/api/snapshots/restore/resolve", { key, version: V1 })).body;
    expect((await w.call("POST", "/api/snapshots/restore/commit", { plan })).status).toBe(200);
    const again = await w.call("POST", "/api/snapshots/restore/commit", { plan });
    expect(again.status).toBe(409);
    expect([...w.fake.playlists.values()].filter((playlist) => playlist.name === "Old mix")).toHaveLength(1);
    expect(w.entries()).toHaveLength(1);
  });

  it("makes a playlist without asking again about every song, and refuses a plan with a song that is not the version's", async () => {
    const w = await setup({});
    keep(w.store, playlistKey("gone"), [{ letters: "cab", name: "Old mix" }]);
    const key = { ...KEY, id: t("gone") };
    const plan = (await w.call("POST", "/api/snapshots/restore/resolve", { key, version: V1 })).body as Record<string, unknown>;
    const before = w.fake.calls().filter((call) => /^GET \/(v1\/)?tracks\/[^/?]+$/.test(call)).length;

    const forged = { ...plan, result: [...(plan["result"] as string[]), t("g")], add: [...(plan["add"] as unknown[]), { id: t("g"), count: 1 }] };
    expect((await w.call("POST", "/api/snapshots/restore/commit", { plan: forged })).status).toBe(409);
    expect([...w.fake.playlists.values()].find((playlist) => playlist.name === "Old mix")).toBeUndefined();

    expect((await w.call("POST", "/api/snapshots/restore/commit", { plan })).status).toBe(200);
    expect(w.fake.calls().filter((call) => /^GET \/(v1\/)?tracks\/[^/?]+$/.test(call)).length).toBe(before);
  });

  it("answers 404 to a resolve or commit for a list with no history", async () => {
    const w = await setup();
    expect((await w.call("POST", "/api/snapshots/restore/resolve", { key: KEY, version: V1 })).status).toBe(404);
  });

  it("accepts a plan with the longest name and song texts the store holds", async () => {
    const w = await setup({});
    const long = "n".repeat(2000);
    keep(w.store, playlistKey("gone"), [{ letters: "ab", name: long }]);
    const history = w.store.load(playlistKey("gone"))!;
    history.songs[t("a")] = { title: long, artist: long, album: long, isrc: long };
    w.store.save(history);
    const key = { ...KEY, id: t("gone") };
    const plan = (await w.call("POST", "/api/snapshots/restore/resolve", { key, version: V1 })).body;
    const res = await w.call("POST", "/api/snapshots/restore/commit", { plan });
    expect(res.status).toBe(200);
  });

  it("marks the History entry as not finished when the restore only went in part", async () => {
    const w = await previewed();
    const failing = counting(w.service as RestoreClient, { removeTracksFromPlaylist: new Error("remove failed") });
    w.snapshots.client.mockReturnValue(recordingClient(failing.client as unknown as MusicService, w.journal) as unknown as RestoreClient);
    await w.call("POST", "/api/snapshots/restore/commit", { plan: w.plan });
    expect(w.entries()[0]?.error).toBe("Remove songs: remove failed");
  });

  it("answers what was and was not done when the remove step fails after the adds", async () => {
    const w = await previewed();
    const failing = counting(w.service as RestoreClient, { removeTracksFromPlaylist: new Error("remove failed") });
    w.snapshots.client.mockReturnValue(recordingClient(failing.client as unknown as MusicService, w.journal) as unknown as RestoreClient);

    const res = await w.call("POST", "/api/snapshots/restore/commit", { plan: w.plan });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ added: 2, removed: 0, failed: { step: "Remove songs", reason: "remove failed" } });
    for (const letter of "cadf") {
      expect(w.now("p1")).toContain(letter);
    }
    // What was done is in History, so it can be undone.
    expect(w.entries()).toHaveLength(1);
  });

  it("refuses a malformed body with 400", async () => {
    const w = await previewed();
    const plan = w.plan;
    const bad: unknown[] = [
      undefined,
      null,
      "x",
      {},
      { plan: null },
      { plan: "x" },
      { plan: {} },
      { plan, extra: 1 },
      { plan, isPublic: false },
      { plan: { ...plan, key: undefined } },
      { plan: { ...plan, version: 5 } },
      { plan: { ...plan, basis: "elsewhere" } },
      { plan: { ...plan, basis: { name: "Mix" } } },
      { plan: { ...plan, add: "none" } },
      { plan: { ...plan, add: [{ id: t("g"), count: 0 }] } },
      { plan: { ...plan, add: [{ id: t("g"), count: 1.5 }] } },
      { plan: { ...plan, add: [{ id: t("g"), count: 1, playlistTrackId: "x" }] } },
      { plan: { ...plan, remove: [{ count: 1 }] } },
      { plan: { ...plan, result: [1] } },
      { plan: { ...plan, moved: -1 } },
      { plan: { ...plan, same: "no" } },
      { plan: { ...plan, missing: [{ id: 3 }] } },
      { plan: { ...plan, rename: { from: "a" } } },
      { plan: { ...plan, entries: [] } },
    ];
    for (const body of bad) {
      const res = await w.call("POST", "/api/snapshots/restore/commit", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(w.now("p1")).toBe("abc");
    expect(wrote(w.fake.calls().map((call) => call))).toEqual([]);
  });
});

describe("the snapshot routes in general", () => {
  const all: [string, string, unknown?, Record<string, string>?][] = [
    ["GET", "/api/snapshots"],
    ["PUT", "/api/snapshots", { on: false }],
    ["POST", "/api/snapshots/now", {}],
    ["GET", "/api/snapshots/list", undefined, keyQuery],
    ["GET", "/api/snapshots/diff", undefined, keyQuery],
    ["POST", "/api/snapshots/restore/resolve", { key: KEY, version: V1 }],
    ["POST", "/api/snapshots/restore/commit", { plan: {} }],
  ];

  it("is behind the same nonce and origin checks as every route", async () => {
    const w = await setup();
    for (const [method, path, body, query] of all) {
      expect((await w.call(method, path, body, query, { nonce: undefined })).status, path).toBe(403);
      expect((await w.call(method, path, body, query, { nonce: "wrong" })).status, path).toBe(403);
      expect((await w.call(method, path, body, query, { origin: "http://evil.example" })).status, path).toBe(403);
      expect((await w.call(method, path, body, query, { host: "evil.example" })).status, path).toBe(403);
    }
    expect(w.snapshots.capture).not.toHaveBeenCalled();
    expect(w.snapshots.set).not.toHaveBeenCalled();
    expect(w.snapshots.off).not.toHaveBeenCalled();
    expect(w.acquireWriteLock).not.toHaveBeenCalled();
  });

  it("answers 404 when no snapshots dependency is configured", async () => {
    const w = await setup();
    const { snapshots: _snapshots, ...without } = w.deps;
    for (const [method, path, body, query] of all) {
      const res = await handleApi(request(method, path, body, query), without);
      expect(res.status, path).toBe(404);
    }
  });

  it("answers 404 for a path or method it does not have", async () => {
    const w = await setup();
    expect((await w.call("GET", "/api/snapshots/nothing")).status).toBe(404);
    expect((await w.call("DELETE", "/api/snapshots")).status).toBe(404);
    expect((await w.call("GET", "/api/snapshots/restore/commit")).status).toBe(404);
  });
});
