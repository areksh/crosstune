import { describe, expect, it } from "vitest";

import { album, artist, fakeClient, memoryStore, playlist, track } from "./capture.test-support.js";
import { captureService, EMPTY_SEEN, readOnly, type ServiceSeen } from "./capture.js";
import { markDeleted, type ListKey } from "./model.js";

const D1 = new Date("2026-11-01T04:30:00.000Z");
const D2 = new Date("2026-11-02T04:30:00.000Z");
const D3 = new Date("2026-11-03T04:30:00.000Z");
const D4 = new Date("2026-11-04T04:30:00.000Z");
const hoursAfter = (d: Date, h: number): Date => new Date(d.getTime() + h * 3_600_000);

const PL1: ListKey = { service: "spotify", kind: "playlist", id: "spotify:p1" };
const FAV: ListKey = { service: "spotify", kind: "favourite-tracks", id: "" };

function setup() {
  const client = fakeClient("spotify");
  client.playlists = [playlist("spotify", 1), playlist("spotify", 2)];
  client.tracks["spotify:p1"] = [track("spotify", 1), track("spotify", 2)];
  client.tracks["spotify:p2"] = [track("spotify", 3)];
  return { client, store: memoryStore() };
}

async function capture(client: ReturnType<typeof fakeClient>, store: ReturnType<typeof memoryStore>, seen: ServiceSeen, now: Date) {
  return await captureService(client, store, seen, now);
}

describe("captureService", () => {
  it("stores a version of each own list and none of a followed one", async () => {
    const { client, store } = setup();
    client.playlists.push(playlist("spotify", 9, { ownerId: "spotify:someone" as never }));
    client.tracks["spotify:p9"] = [track("spotify", 9)];
    const { outcome } = await capture(client, store, EMPTY_SEEN, D1);
    expect(outcome).toMatchObject({ service: "spotify", ok: true, changed: 5, deleted: 0, failed: [] });
    expect(store.keys().map((k) => `${k.kind}:${k.id}`).sort()).toEqual([
      "favourite-albums:",
      "favourite-artists:",
      "favourite-tracks:",
      "playlist:spotify:p1",
      "playlist:spotify:p2",
    ]);
    const stored = store.load(PL1)!;
    expect(stored.versions).toEqual([{ at: D1.toISOString(), name: "Playlist 1", ids: ["spotify:t1", "spotify:t2"] }]);
    expect(stored.songs["spotify:t1"]).toEqual({ title: "Song 1", artist: "Artist 1", album: "Album 1", isrc: "ISRC1" });
    expect(client.calls.filter((c) => c === "getPlaylistTracks")).toHaveLength(2);
  });

  it("takes every listed playlist as own when the account has no id", async () => {
    const { store } = setup();
    const client = fakeClient("spotify", null);
    client.playlists = [playlist("spotify", 1, { ownerId: "spotify:someone" as never })];
    await capture(client, store, EMPTY_SEEN, D1);
    expect(store.keys().some((k) => k.id === "spotify:p1")).toBe(true);
  });

  it("names a song with its version label, as the app shows it", async () => {
    const { client, store } = setup();
    client.tracks["spotify:p1"] = [track("spotify", 1, { version: "Live" })];
    await capture(client, store, EMPTY_SEEN, D1);
    expect(store.load(PL1)!.songs["spotify:t1"]?.title).toBe("Song 1 (Live)");
  });

  it("captures the three favourites lists, albums and artists by name", async () => {
    const { client, store } = setup();
    client.favTracks = [track("spotify", 5), track("spotify", 4)];
    client.favAlbums = [album("spotify", 1)];
    client.favArtists = [artist("spotify", 1)];
    await capture(client, store, EMPTY_SEEN, D1);
    expect(store.load(FAV)!.versions[0]!.ids).toEqual(["spotify:t5", "spotify:t4"]);
    const albums = store.load({ ...FAV, kind: "favourite-albums" })!;
    expect(albums.versions[0]!.ids).toEqual(["spotify:a1"]);
    expect(albums.songs["spotify:a1"]).toMatchObject({ title: "Album 1", artist: "Artist 1" });
    expect(store.load({ ...FAV, kind: "favourite-artists" })!.songs["spotify:r1"]).toEqual({ title: "Artist 1" });
  });

  it("writes nothing when nothing changed", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    const saves = store.saves;
    const { outcome } = await capture(client, store, EMPTY_SEEN, D2);
    expect(store.saves).toBe(saves);
    expect(outcome).toMatchObject({ ok: true, changed: 0, read: 5 });
  });

  it("stores a version of a list that changed", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    client.tracks["spotify:p1"] = [track("spotify", 1)];
    const { outcome } = await capture(client, store, EMPTY_SEEN, D2);
    expect(outcome.changed).toBe(1);
    expect(store.load(PL1)!.versions.map((v) => v.ids.length)).toEqual([2, 1]);
  });

  it("stores nothing for a list whose read failed, and reports it", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    client.tracks["spotify:p1"] = [];
    client.tracks["spotify:p2"] = [track("spotify", 7)];
    client.failTracksOf.add("spotify:p1");
    const { outcome } = await capture(client, store, EMPTY_SEEN, D2);
    expect(outcome.ok).toBe(true);
    expect(outcome.failed).toEqual([{ key: PL1, error: "cannot read spotify:p1" }]);
    expect(store.load(PL1)!.versions).toHaveLength(1);
    expect(store.load({ ...PL1, id: "spotify:p2" })!.versions).toHaveLength(2);
  });

  it("puts a list whose stored history cannot be read among the failed", async () => {
    const { client } = setup();
    const store = memoryStore();
    const load = store.load;
    store.load = (key) => {
      if (key.id === "spotify:p1") {
        throw new Error("snapshots/spotify/x.json cannot be read\n(bad)");
      }
      return load(key);
    };
    const { outcome } = await capture(client, store, EMPTY_SEEN, D1);
    expect(outcome.failed).toEqual([{ key: PL1, error: "snapshots/spotify/x.json cannot be read (bad)" }]);
    expect(outcome.changed).toBe(4);
  });

  it("captures nothing and deletes nothing when the list of playlists cannot be read", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    const saves = store.saves;
    client.failPlaylists = true;
    client.playlists = [];
    const seen: ServiceSeen = { seen: { "spotify:p1": 1 }, pendingEmpty: {} };
    const result = await capture(client, store, seen, D2);
    expect(result.outcome).toMatchObject({ ok: false, error: "playlists are down", read: 0, changed: 0, deleted: 0 });
    expect(store.saves).toBe(saves);
    expect(result.seen).toEqual(seen);
    expect(client.calls.filter((c) => c === "getFavoriteTracks")).toHaveLength(1);
  });

  it("holds an empty read back one pass and stores it on a later one", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    client.tracks["spotify:p1"] = [];
    const first = await capture(client, store, EMPTY_SEEN, D2);
    expect(first.outcome.changed).toBe(0);
    expect(store.load(PL1)!.versions).toHaveLength(1);
    expect(first.seen.pendingEmpty).toEqual({ "spotify:playlist:spotify:p1": D2.toISOString() });

    const soon = await capture(client, store, first.seen, hoursAfter(D2, 1));
    expect(store.load(PL1)!.versions).toHaveLength(1);
    expect(soon.seen.pendingEmpty).toEqual(first.seen.pendingEmpty);

    const second = await capture(client, store, first.seen, D3);
    expect(second.outcome.changed).toBe(1);
    expect(store.load(PL1)!.versions.at(-1)!.ids).toEqual([]);
    expect(second.seen.pendingEmpty).toEqual({});
  });

  it("clears the mark when a non-empty read follows", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    client.tracks["spotify:p1"] = [];
    const first = await capture(client, store, EMPTY_SEEN, D2);
    client.tracks["spotify:p1"] = [track("spotify", 1), track("spotify", 2)];
    const back = await capture(client, store, first.seen, D3);
    expect(back.seen.pendingEmpty).toEqual({});
    client.tracks["spotify:p1"] = [];
    const again = await capture(client, store, back.seen, D4);
    expect(store.load(PL1)!.versions).toHaveLength(1);
    expect(again.seen.pendingEmpty).toEqual({ "spotify:playlist:spotify:p1": D4.toISOString() });
  });

  it("stores a list that was always empty, at once", async () => {
    const { client, store } = setup();
    client.tracks["spotify:p1"] = [];
    await capture(client, store, EMPTY_SEEN, D1);
    expect(store.load(PL1)!.versions[0]!.ids).toEqual([]);
  });

  it("does not hold back an empty list whose newest version is already empty", async () => {
    const { client, store } = setup();
    client.tracks["spotify:p1"] = [];
    await capture(client, store, EMPTY_SEEN, D1);
    client.playlists[0] = playlist("spotify", 1, { name: "Renamed" });
    const { outcome } = await capture(client, store, EMPTY_SEEN, D2);
    expect(outcome.changed).toBe(1);
  });

  it("does not call a playlist deleted on one pass, but on two", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    client.playlists = [playlist("spotify", 2)];
    const first = await capture(client, store, EMPTY_SEEN, D2);
    expect(first.outcome.deleted).toBe(0);
    expect(first.seen.seen).toEqual({ "spotify:p1": 1 });
    expect(store.load(PL1)!.versions.at(-1)!.deleted).toBeUndefined();

    const second = await capture(client, store, first.seen, D3);
    expect(second.outcome.deleted).toBe(1);
    expect(second.outcome.touched).toContainEqual(PL1);
    expect(store.load(PL1)!.versions.at(-1)).toMatchObject({ at: D3.toISOString(), deleted: true, ids: [] });
    expect(second.seen.seen).toEqual({});

    const third = await capture(client, store, second.seen, D4);
    expect(third.outcome.deleted).toBe(0);
    expect(store.load(PL1)!.versions).toHaveLength(2);
    expect(third.seen.seen).toEqual({});
  });

  it("clears the count of a playlist that is present again", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    const listed = client.playlists;
    client.playlists = [listed[1]!];
    const first = await capture(client, store, EMPTY_SEEN, D2);
    client.playlists = listed;
    const back = await capture(client, store, first.seen, D3);
    expect(back.seen.seen).toEqual({});
    expect(back.outcome.deleted).toBe(0);
  });

  it("takes a listed playlist that is no longer the user's as present, not deleted", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    client.playlists[0] = playlist("spotify", 1, { ownerId: "spotify:someone" as never });
    const first = await capture(client, store, { seen: { "spotify:p1": 1 }, pendingEmpty: {} }, D2);
    expect(first.outcome.deleted).toBe(0);
    expect(first.seen.seen).toEqual({});
  });

  it("brings a deleted playlist back as a new version", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    store.save(markDeleted(store.load(PL1)!, D2.toISOString()));
    const { outcome } = await capture(client, store, EMPTY_SEEN, D3);
    expect(outcome.changed).toBe(1);
    expect(store.load(PL1)!.versions.map((v) => v.deleted === true)).toEqual([false, true, false]);
  });

  it("thins a history it saves", async () => {
    const { client, store } = setup();
    for (const [n, at] of ["2026-09-10T06:00:00.000Z", "2026-09-10T06:01:00.000Z"].entries()) {
      client.tracks["spotify:p1"] = [track("spotify", n + 10)];
      await capture(client, store, EMPTY_SEEN, new Date(at));
    }
    client.tracks["spotify:p1"] = [track("spotify", 99)];
    await capture(client, store, EMPTY_SEEN, new Date("2026-11-01T06:00:00.000Z"));
    expect(store.load(PL1)!.versions.map((v) => v.at)).toEqual(["2026-09-10T06:01:00.000Z", "2026-11-01T06:00:00.000Z"]);
  });

  it("only reads: no method outside the capture interface is touched", async () => {
    const allowed = new Set(["service", "account", "getUserPlaylists", "getPlaylistTracks", "getFavoriteTracks", "getFavoriteAlbums", "getFavoriteArtists"]);
    const { client, store } = setup();
    const guarded = new Proxy(client, {
      get(target, property, receiver) {
        if (typeof property === "string" && !allowed.has(property) && !["playlists", "tracks", "favTracks", "favAlbums", "favArtists", "failTracksOf", "failPlaylists", "calls", "then"].includes(property)) {
          throw new Error(`touched ${property}`);
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const { outcome } = await captureService(guarded, store, EMPTY_SEEN, D1);
    expect(outcome.ok).toBe(true);
    expect(outcome.failed).toEqual([]);
  });

  it("reports a service that throws everywhere as failed, without throwing", async () => {
    const { client, store } = setup();
    const boom = () => {
      throw new Error("boom: Authorization: Bearer abc");
    };
    const broken = { ...client, account: boom, getUserPlaylists: boom };
    const { outcome } = await captureService(broken, store, EMPTY_SEEN, D1);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).not.toContain("abc");
  });

  it("readOnly hands a capture nothing but the reads of a whole service", async () => {
    const { client, store } = setup();
    const walls = new Proxy(
      {},
      {
        get: (_target, property) => {
          if (["account", "getUserPlaylists", "getPlaylistTracks", "getFavoriteTracks", "getFavoriteAlbums", "getFavoriteArtists"].includes(String(property))) {
            return (client as unknown as Record<string, unknown>)[property as string];
          }
          return () => {
            throw new Error(`a write: ${String(property)}`);
          };
        },
      },
    ) as Parameters<typeof readOnly>[1];
    const limited = readOnly("spotify", walls);
    expect(Object.keys(limited).sort()).toEqual(["account", "getFavoriteAlbums", "getFavoriteArtists", "getFavoriteTracks", "getPlaylistTracks", "getUserPlaylists", "service"]);
    const { outcome } = await captureService(limited, store, EMPTY_SEEN, D1);
    expect(outcome).toMatchObject({ ok: true, failed: [] });
  });
});
