import { describe, expect, it, vi } from "vitest";

import { album, artist, fakeClient, memoryStore, playlist, track } from "./capture.test-support.js";
import { captureService, EMPTY_SEEN, readOnly, type ServiceSeen } from "./capture.js";
import type { HistoryEntry } from "../features/history.js";
import type { PlaylistId } from "../services/ids.js";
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
    const seen: ServiceSeen = { seen: { "spotify:p1": D1.toISOString() }, pendingEmpty: {} };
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

  it("does not call a playlist deleted when first missing, but when missing again 12 hours later", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    client.playlists = [playlist("spotify", 2)];
    const first = await capture(client, store, EMPTY_SEEN, D2);
    expect(first.outcome.deleted).toBe(0);
    expect(first.seen.seen).toEqual({ "spotify:p1": D2.toISOString() });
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
    const first = await capture(client, store, { seen: { "spotify:p1": D1.toISOString() }, pendingEmpty: {} }, D2);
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

  it("thins with the keep it is given: the older versions go", async () => {
    const { client, store } = setup();
    for (const [n, at] of ["2026-09-10T06:00:00.000Z", "2026-09-10T06:01:00.000Z"].entries()) {
      client.tracks["spotify:p1"] = [track("spotify", n + 10)];
      await capture(client, store, EMPTY_SEEN, new Date(at));
    }
    client.tracks["spotify:p1"] = [track("spotify", 99)];
    const keep = vi.fn(() => ({ allDays: 7, dailyDays: 10, weeklyDays: 30 }));
    await captureService(client, store, EMPTY_SEEN, new Date("2026-11-01T06:00:00.000Z"), { keep });
    expect(keep).toHaveBeenCalled();
    expect(store.load(PL1)!.versions.map((v) => v.at)).toEqual(["2026-11-01T06:00:00.000Z"]);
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

const DAY = 86_400_000;
const at = (base: Date, ms: number): Date => new Date(base.getTime() + ms);
const deletedAnywhere = (store: ReturnType<typeof memoryStore>): number =>
  [...store.histories.values()].filter((h) => h.versions.some((v) => v.deleted === true)).length;

describe("snapshots belong to an account", () => {
  function twoAccounts() {
    const alice = fakeClient("spotify", "spotify:alice");
    alice.playlists = [playlist("spotify", 1, { ownerId: "spotify:alice" as never }), playlist("spotify", 2, { ownerId: "spotify:alice" as never })];
    alice.tracks["spotify:p1"] = [track("spotify", 1)];
    alice.tracks["spotify:p2"] = [track("spotify", 2)];
    alice.favTracks = [track("spotify", 1), track("spotify", 2), track("spotify", 3)];
    const bob = fakeClient("spotify", "spotify:bob");
    bob.playlists = [playlist("spotify", 9, { ownerId: "spotify:bob" as never })];
    bob.tracks["spotify:p9"] = [track("spotify", 9)];
    bob.favTracks = [track("spotify", 7), track("spotify", 8)];
    return { alice, bob, store: memoryStore() };
  }
  const MESSAGE = "These snapshots belong to another Spotify account; sign in as it, or run crosstune forget spotify to start afresh.";

  it("records the account with the lists and the service, and a second day as the same account changes nothing", async () => {
    const { alice, store } = twoAccounts();
    const first = await capture(alice, store, EMPTY_SEEN, D1);
    expect(first.seen.account).toBe("spotify:alice");
    expect(store.load(PL1)!.account).toBe("spotify:alice");
    const saves = store.saves;
    const second = await capture(alice, store, first.seen, D2);
    expect(second.outcome).toMatchObject({ ok: true, changed: 0 });
    expect(store.saves).toBe(saves);
  });

  it("refuses another account on the service: nothing read, stored or marked deleted", async () => {
    const { alice, bob, store } = twoAccounts();
    const first = await capture(alice, store, EMPTY_SEEN, D1);
    const saves = store.saves;
    for (const day of [D2, D3]) {
      const result = await capture(bob, store, first.seen, day);
      expect(result.outcome).toMatchObject({ ok: false, error: MESSAGE, read: 0, changed: 0, deleted: 0, touched: [], outside: [] });
      expect(result.seen).toEqual(first.seen);
    }
    expect(bob.calls).toEqual(["account", "account"]);
    expect(store.saves).toBe(saves);
    expect(store.load(FAV)!.versions).toHaveLength(1);
    expect(deletedAnywhere(store)).toBe(0);
  });

  it("refuses the whole service, whichever account the state names, when the files name another", async () => {
    const { alice, bob, store } = twoAccounts();
    await capture(alice, store, EMPTY_SEEN, D1);
    const files = store.keys().length;
    const day2 = await capture(bob, store, EMPTY_SEEN, D2);
    const day3 = await capture(bob, store, day2.seen, D3);
    for (const result of [day2, day3]) {
      expect(result.outcome).toMatchObject({ ok: false, error: MESSAGE, read: 0, changed: 0, refused: true });
      expect(result.seen.account).toBeUndefined();
    }
    expect(store.keys()).toHaveLength(files);
    expect(store.keys().some((k) => k.id === "spotify:p9")).toBe(false);
    expect(store.load(FAV)!.versions).toHaveLength(1);
    expect(deletedAnywhere(store)).toBe(0);
    expect(bob.calls).not.toContain("getUserPlaylists");
    // Alice, signing in again, resumes as if nothing happened, and the state learns her account.
    const back = await capture(alice, store, EMPTY_SEEN, D4);
    expect(back.outcome.ok).toBe(true);
    expect(back.seen.account).toBe("spotify:alice");
  });

  it("still refuses a list whose own file names another account, when the files disagree among themselves", async () => {
    const { alice, bob, store } = twoAccounts();
    await capture(alice, store, EMPTY_SEEN, D1);
    const orphan = store.load(PL1)!;
    store.save({ ...orphan, key: { ...PL1, id: "spotify:p9" }, account: "spotify:bob" });
    const result = await capture(bob, store, EMPTY_SEEN, D2);
    expect(result.outcome).toMatchObject({ ok: false, error: MESSAGE });
  });

  it("makes no check for a service that names no account", async () => {
    const { alice, store } = twoAccounts();
    alice.accountId = null;
    alice.playlists[0] = playlist("spotify", 1);
    const first = await capture(alice, store, EMPTY_SEEN, D1);
    expect(first.outcome.ok).toBe(true);
    expect(store.load(PL1)).not.toHaveProperty("account");
    expect(first.seen.account).toBeUndefined();
    alice.accountId = "spotify:someone";
    expect((await capture(alice, store, first.seen, D2)).outcome.ok).toBe(true);
  });
});

describe("a deletion is believed only over time", () => {
  function library(n: number) {
    const client = fakeClient("spotify");
    client.playlists = Array.from({ length: n }, (_, i) => playlist("spotify", i + 1));
    client.playlists.forEach((p, i) => (client.tracks[p.id] = [track("spotify", i + 1)]));
    return { client, store: memoryStore(), all: client.playlists };
  }
  const NOTE = "Most of your playlists were not listed; nothing was marked as deleted.";

  it("does not believe a list that lost most of the playlists, day after day, and nothing churns when they are back", async () => {
    const { client, store, all } = library(300);
    let seen = (await capture(client, store, EMPTY_SEEN, D1)).seen;
    client.playlists = all.slice(0, 30);
    const day2 = await capture(client, store, seen, D2);
    expect(day2.outcome).toMatchObject({ ok: true, deleted: 0, notes: [NOTE] });
    expect(day2.seen.seen).toEqual({});
    expect(day2.seen.largeAbsenceSince).toBe(D2.toISOString());
    const day3 = await capture(client, store, day2.seen, D3);
    expect(day3.outcome).toMatchObject({ deleted: 0, notes: [NOTE] });
    expect(day3.seen.largeAbsenceSince).toBe(D2.toISOString());
    expect(deletedAnywhere(store)).toBe(0);
    client.playlists = all;
    const saves = store.saves;
    const back = await capture(client, store, day3.seen, D4);
    expect(back.outcome).toMatchObject({ changed: 0, deleted: 0, notes: [] });
    expect(back.seen.largeAbsenceSince).toBeUndefined();
    expect(store.saves).toBe(saves);
    seen = back.seen;
  });

  it("believes the same large absence once it has lasted seven days, playlist by playlist", async () => {
    const { client, store, all } = library(12);
    const first = await capture(client, store, EMPTY_SEEN, D1);
    client.playlists = all.slice(0, 4);
    const day2 = await capture(client, store, first.seen, D2);
    expect(day2.outcome.notes).toEqual([NOTE]);
    const week = at(D2, 7 * DAY);
    const believed = await capture(client, store, day2.seen, week);
    expect(believed.outcome).toMatchObject({ deleted: 0, notes: [] });
    expect(Object.keys(believed.seen.seen)).toHaveLength(8);
    expect(believed.seen.largeAbsenceSince).toBe(D2.toISOString());
    const gone = await capture(client, store, believed.seen, at(week, DAY));
    expect(gone.outcome.deleted).toBe(8);
  });

  it("does not take half or fewer, or five or fewer, for a large absence", async () => {
    const { client, store, all } = library(10);
    const first = await capture(client, store, EMPTY_SEEN, D1);
    client.playlists = all.filter((p) => p.id !== "spotify:p1" && p.id !== "spotify:p2");
    const day2 = await capture(client, store, first.seen, D2);
    expect(day2.outcome.notes).toEqual([]);
    expect(Object.keys(day2.seen.seen).sort()).toEqual(["spotify:p1", "spotify:p2"]);
    const day3 = await capture(client, store, day2.seen, D3);
    expect(day3.outcome.deleted).toBe(2);
    const six = library(6);
    const one = await capture(six.client, six.store, EMPTY_SEEN, D1);
    six.client.playlists = six.all.slice(0, 2);
    const two = await capture(six.client, six.store, one.seen, D2);
    expect(two.outcome.notes).toEqual([]);
    expect(Object.keys(two.seen.seen)).toHaveLength(4);
  });

  it("does not delete a playlist missing on two captures five minutes apart", async () => {
    const { client, store, all } = library(10);
    const first = await capture(client, store, EMPTY_SEEN, D1);
    client.playlists = all.slice(1);
    const day2 = await capture(client, store, first.seen, D2);
    const soon = await capture(client, store, day2.seen, at(D2, 5 * 60_000));
    expect(soon.outcome.deleted).toBe(0);
    expect(soon.seen.seen).toEqual({ "spotify:p1": D2.toISOString() });
    const later = await capture(client, store, soon.seen, at(D2, 12 * 3_600_000));
    expect(later.outcome.deleted).toBe(1);
  });
});

describe("what is kept of an empty read", () => {
  it("drops a held-back mark whose list is not read this pass", async () => {
    const { client, store } = setup();
    await capture(client, store, EMPTY_SEEN, D1);
    client.tracks["spotify:p1"] = [];
    const held = await capture(client, store, EMPTY_SEEN, D2);
    expect(Object.keys(held.seen.pendingEmpty)).toHaveLength(1);
    client.failTracksOf.add("spotify:p1");
    const failed = await capture(client, store, held.seen, D3);
    expect(failed.seen.pendingEmpty).toEqual({});
    client.failTracksOf.clear();
    client.playlists = client.playlists.filter((p) => p.id !== "spotify:p1");
    const gone = await capture(client, store, held.seen, D3);
    expect(gone.seen.pendingEmpty).toEqual({});
  });
});

describe("a playlist read far short of its count", () => {
  function counted(read: number, count = 40) {
    const { client, store } = setup();
    client.playlists = [playlist("spotify", 1, { trackCount: count }), playlist("spotify", 2)];
    const set = (n: number) => (client.tracks["spotify:p1"] = Array.from({ length: n }, (_, i) => track("spotify", i + 100)));
    set(read);
    return { client, store, set };
  }
  const KEY = "spotify:playlist:spotify:p1#short";

  it("is held back like an empty read, with a note and no failure, and stored when read short again 12 hours on", async () => {
    const { client, store } = counted(19);
    const first = await capture(client, store, EMPTY_SEEN, D1);
    expect(store.load(PL1)).toBeUndefined();
    expect(first.outcome.failed).toEqual([]);
    expect(first.outcome.notes).toEqual(["Playlist 1 was read incompletely (19 of 40); it is held back until a later read agrees."]);
    expect(first.seen.pendingEmpty).toEqual({ [KEY]: D1.toISOString() });
    const soon = await capture(client, store, first.seen, at(D1, 3_600_000));
    expect(store.load(PL1)).toBeUndefined();
    expect(soon.seen.pendingEmpty).toEqual({ [KEY]: D1.toISOString() });
    const second = await capture(client, store, first.seen, D2);
    expect(store.load(PL1)!.versions[0]!.ids).toHaveLength(19);
    expect(second.seen.pendingEmpty).toEqual({});
  });

  it("is stored at once, and the mark cleared, when a later read is not short", async () => {
    const { client, store, set } = counted(19);
    const first = await capture(client, store, EMPTY_SEEN, D1);
    set(40);
    const second = await capture(client, store, first.seen, D2);
    expect(store.load(PL1)!.versions[0]!.ids).toHaveLength(40);
    expect(second.seen.pendingEmpty).toEqual({});
    expect(second.outcome.notes).toEqual([]);
  });

  it("is stored as before with no count, a small count, or half or more read", async () => {
    for (const [read, count] of [[1, undefined], [1, 8], [20, 40], [10, 10]] as const) {
      const { client, store } = counted(read, count as number);
      if (count === undefined) {
        client.playlists[0] = playlist("spotify", 1);
      }
      const result = await capture(client, store, EMPTY_SEEN, D1);
      expect(store.load(PL1)).toBeDefined();
      expect(result.outcome.notes).toEqual([]);
    }
  });
});

describe("judging a change as outside crosstune", () => {
  const entry = (atTime: Date, playlistId: string): HistoryEntry => ({
    id: "aaaa1111",
    at: atTime.toISOString(),
    tool: "x",
    source: "cli",
    label: "x",
    ops: [{ kind: "add-tracks", playlistId: playlistId as PlaylistId, entries: [] }],
  });

  it("marks a version no History entry accounts for, keeps the mark when History is later emptied, and leaves crosstune's own unmarked", async () => {
    const { client, store } = setup();
    let entries: HistoryEntry[] = [];
    const options = { history: () => entries };
    await captureService(client, store, EMPTY_SEEN, D1, options);
    expect(store.load(PL1)!.versions[0]!.outside).toBeUndefined();

    client.tracks["spotify:p1"] = [track("spotify", 1)];
    const second = await captureService(client, store, EMPTY_SEEN, D2, options);
    expect(second.outcome.outside).toEqual([{ key: PL1, name: "Playlist 1" }]);
    expect(store.load(PL1)!.versions[1]!.outside).toBe(true);

    client.tracks["spotify:p1"] = [track("spotify", 1), track("spotify", 4)];
    entries = [entry(at(D2, 3_600_000), "spotify:p1")];
    const third = await captureService(client, store, EMPTY_SEEN, D3, options);
    expect(third.outcome.outside).toEqual([]);
    expect(store.load(PL1)!.versions[2]!.outside).toBeUndefined();

    entries = [];
    client.tracks["spotify:p2"] = [];
    await captureService(client, store, EMPTY_SEEN, D4, options);
    expect(store.load(PL1)!.versions.map((v) => v.outside === true)).toEqual([false, true, false]);
  });

  it("judges by when the list was read: an entry written after the capture began but before the read is crosstune's", async () => {
    const { client, store } = setup();
    const entries: HistoryEntry[] = [];
    const options = { history: () => entries, clock: () => at(D2, 1_000) };
    await captureService(client, store, EMPTY_SEEN, D1, { ...options, clock: () => D1 });
    client.tracks["spotify:p1"] = [track("spotify", 1)];
    const read = client.getPlaylistTracks;
    client.getPlaylistTracks = async (id) => {
      const tracks = await read(id);
      entries.push(entry(at(D2, 500), "spotify:p1"));
      return tracks;
    };
    const { outcome } = await captureService(client, store, EMPTY_SEEN, D2, options);
    expect(outcome.changed).toBe(1);
    expect(outcome.outside).toEqual([]);
  });

  it("marks a deleted version no History entry accounts for", async () => {
    const { client, store } = setup();
    const options = { history: () => [] as HistoryEntry[] };
    await captureService(client, store, EMPTY_SEEN, D1, options);
    client.playlists = [client.playlists[1]!];
    const first = await captureService(client, store, EMPTY_SEEN, D2, options);
    const second = await captureService(client, store, first.seen, D3, options);
    expect(second.outcome.outside).toEqual([{ key: PL1, name: "Playlist 1", deleted: true }]);
    expect(store.load(PL1)!.versions.at(-1)).toMatchObject({ deleted: true, outside: true });
  });

  it("judges nothing when History cannot be read, and says so", async () => {
    const { client, store } = setup();
    await captureService(client, store, EMPTY_SEEN, D1, { history: () => [] });
    client.tracks["spotify:p1"] = [track("spotify", 1)];
    const { outcome } = await captureService(client, store, EMPTY_SEEN, D2, {
      history: () => {
        throw new Error("history unreadable");
      },
    });
    expect(outcome.changed).toBe(1);
    expect(outcome.outside).toEqual([]);
    expect(store.load(PL1)!.versions[1]!.outside).toBeUndefined();
    expect(outcome.notes.join("\n")).toContain("history unreadable");
  });
});

describe("dating and judging", () => {
  const writes = (atTime: Date): HistoryEntry => ({
    id: "aaaa1111",
    at: atTime.toISOString(),
    tool: "x",
    source: "cli",
    label: "x",
    ops: [{ kind: "add-tracks", playlistId: "spotify:p1" as PlaylistId, entries: [] }],
  });

  it("dates a version when its list was read, so one write is never counted in two windows", async () => {
    const { client, store } = setup();
    const entries: HistoryEntry[] = [];
    const run = (now: Date, readAt: Date) => captureService(client, store, EMPTY_SEEN, now, { history: () => entries, clock: () => readAt });
    await run(D1, D1);
    // Day 2: the capture starts 04:30:00, crosstune writes at :10, the list is read at :20.
    client.tracks["spotify:p1"] = [track("spotify", 1)];
    entries.push(writes(at(D2, 10_000)));
    const second = await run(D2, at(D2, 20_000));
    expect(store.load(PL1)!.versions[1]!.at).toBe(at(D2, 20_000).toISOString());
    expect(second.outcome.outside).toEqual([]);
    // The person changes it at noon; day 3's version is judged outside.
    client.tracks["spotify:p1"] = [track("spotify", 1), track("spotify", 5)];
    const third = await run(D3, at(D3, 20_000));
    expect(third.outcome.outside).toEqual([{ key: PL1, name: "Playlist 1" }]);
    expect(store.load(PL1)!.versions[2]!.outside).toBe(true);
  });

  it("reads History once per capture, however many lists changed", async () => {
    const { client, store } = setup();
    let reads = 0;
    const options = { history: () => (reads += 1, [] as HistoryEntry[]) };
    await captureService(client, store, EMPTY_SEEN, D1, options);
    expect(reads).toBe(0);
    client.tracks["spotify:p1"] = [track("spotify", 1)];
    client.tracks["spotify:p2"] = [track("spotify", 2)];
    client.favTracks = [track("spotify", 3)];
    const { outcome } = await captureService(client, store, EMPTY_SEEN, D2, options);
    expect(outcome.outside).toHaveLength(3);
    expect(reads).toBe(1);
  });

  it("does not trust a large-absence time or a first-missing time that is in the future", async () => {
    const lib = fakeClient("spotify");
    lib.playlists = Array.from({ length: 12 }, (_, i) => playlist("spotify", i + 1));
    lib.playlists.forEach((p, i) => (lib.tracks[p.id] = [track("spotify", i + 1)]));
    const store = memoryStore();
    await capture(lib, store, EMPTY_SEEN, D1);
    const all = lib.playlists;
    lib.playlists = all.slice(0, 4);
    const future = at(D2, 3 * DAY).toISOString();
    const large = await capture(lib, store, { seen: {}, pendingEmpty: {}, largeAbsenceSince: future }, D2);
    expect(large.seen.largeAbsenceSince).toBe(D2.toISOString());
    lib.playlists = all.slice(1);
    const missing = await capture(lib, store, { seen: { "spotify:p1": future }, pendingEmpty: {} }, D2);
    expect(missing.seen.seen).toEqual({ "spotify:p1": D2.toISOString() });
    expect(missing.outcome.deleted).toBe(0);
  });
});
