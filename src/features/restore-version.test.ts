/**
 * Putting a list back as one of its versions. The fake Spotify behind the real
 * service stands for a service whose entries have no ids (ADR-0016, ADR-0017),
 * and the fake Qobuz for one whose entries do. A playlist is written as its
 * songs' letters, "abac".
 */

import { describe, expect, it } from "vitest";

import type { ListKey } from "../snapshots/model.js";
import { wantsFreshSongs } from "../services/read-context.js";
import { memoryStore } from "../snapshots/capture.test-support.js";
import { tagId, type PlaylistId, type TrackId } from "../services/ids.js";
import { QobuzService } from "../services/qobuz/service.js";
import { FakeQobuz } from "../services/qobuz/fake-qobuz.test-support.js";
import type { FakeSpotify } from "../services/spotify/fake-spotify.test-support.js";
import {
  commitRestore,
  formatRestorePlan,
  MAX_RESTORE_SONGS,
  restoreLabel,
  resultLine,
  resolveRestore,
  RestoreError,
  samePlan,
  type RestoreClient,
  type RestorePlan,
} from "./restore-version.js";
import { counting, ids, infoOf, isrcOf, keep, playlistKey, t, T1, T2, world, wrote } from "./restore-version.test-support.js";

describe("resolveRestore", () => {
  it("plans [a,b,c] to the version [c,a,x]: x gone from the service is found again by ISRC", async () => {
    const { fake, service } = await world({ p1: "abc" });
    // x no longer exists under its id; the service has the same recording as x2.
    fake.addTrack("x2", { name: "Song x", artists: ["ar"], isrc: isrcOf("x") });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "cax" }, { letters: "abc" }]);

    const plan = await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");

    expect(plan.basis).toEqual({ name: "Mix", ids: ids("abc") });
    expect(plan.add).toEqual([{ id: t("x"), info: infoOf("x"), count: 1, foundAs: t("x2") }]);
    expect(plan.remove).toEqual([{ id: t("b"), info: infoOf("b"), count: 1 }]);
    expect(plan.missing).toEqual([]);
    expect(plan.result).toEqual([t("c"), t("a"), t("x2")]);
    // After the adds and the removal the playlist is a, c, x2; c and a swap places.
    expect(plan.moved).toBe(1);
    expect(plan.same).toBe(false);
    expect(plan.rename).toBeUndefined();
  });

  it("leaves a song out of the result when the service no longer has it and nothing like it", async () => {
    const { service } = await world({ p1: "abc" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "cax" }, { letters: "abc" }]);

    const plan = await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");

    expect(plan.add).toEqual([]);
    expect(plan.missing).toEqual([{ id: t("x"), info: infoOf("x") }]);
    expect(plan.result).toEqual([t("c"), t("a")]);
    expect(plan.remove).toEqual([{ id: t("b"), info: infoOf("b"), count: 1 }]);
  });

  it("leaves out a vanished song that is found only by its title: that is a likely match, not the same recording", async () => {
    const { fake, service } = await world({ p1: "ab" });
    fake.addTrack("x2", { name: "Song x", artists: ["ar"] });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "abx" }, { letters: "ab" }]);
    const history = store.load(playlistKey("p1"))!;
    // The fake's search is by title only.
    history.songs[t("x")] = { title: "Song x" };
    store.save(history);

    const plan = await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");

    expect(plan.add).toEqual([]);
    expect(plan.missing).toEqual([{ id: t("x"), info: { title: "Song x" } }]);
  });

  it("counts copies: the version holds a once, the playlist three times: remove 2", async () => {
    const { service } = await world({ p1: "aaab" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "ab" }, { letters: "aaab" }]);

    const plan = await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");

    expect(plan.remove).toEqual([{ id: t("a"), info: infoOf("a"), count: 2 }]);
    expect(plan.add).toEqual([]);
    expect(plan.result).toEqual(ids("ab"));
    expect(plan.moved).toBe(0);
  });

  it("is `same` for the newest version of an unchanged playlist, and the commit refuses it", async () => {
    const { fake, service } = await world({ p1: "abc" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "abc" }]);
    const plan = await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");
    expect(plan).toMatchObject({ same: true, add: [], remove: [], moved: 0 });

    const { client, calls } = counting(service);
    await expect(commitRestore(client, plan)).rejects.toThrow("Nothing to restore: the playlist is already as it was then.");
    expect(wrote(calls)).toEqual([]);
    expect(fake.uris("p1")).toHaveLength(3);
  });

  it("keeps a song the service swapped for another copy of the same recording", async () => {
    const { fake, service } = await world({ p1: "abY" }, "abcY");
    // The version holds c; the playlist now holds Y, which has c's ISRC.
    fake.tracks.set("Y", { name: "Song c", artists: ["ar"], isrc: isrcOf("c") });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "abc" }]);

    const plan = await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");

    expect(plan.add).toEqual([]);
    expect(plan.remove).toEqual([]);
    expect(plan.result).toEqual([t("a"), t("b"), t("Y")]);
    expect(plan.same).toBe(true);
  });

  it("renames to the version's name", async () => {
    const { fake, service } = await world({ p1: "ab" });
    fake.playlists.get("p1")!.name = "Renamed";
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "ab", name: "Mix" }]);

    const plan = await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");

    expect(plan.rename).toEqual({ from: "Renamed", to: "Mix" });
    expect(plan.same).toBe(false);
    expect(plan.basis).toEqual({ name: "Renamed", ids: ids("ab") });
  });

  it("finds a playlist that is gone from the list of playlists, and plans to make it again", async () => {
    const { service } = await world({});
    const store = memoryStore();
    const key = playlistKey("gone");
    keep(store, key, [{ letters: "abc", name: "Old mix" }, { letters: "abc", name: "Old mix", deleted: true }]);

    const plan = await resolveRestore(service, store, key, "2026-03-01T05:00:00.000Z");

    expect(plan.basis).toBe("deleted");
    expect(plan.name).toBe("Old mix");
    expect(plan.add.map((add) => add.id)).toEqual(ids("abc"));
    expect(plan.remove).toEqual([]);
    expect(plan.result).toEqual(ids("abc"));
    expect(plan.same).toBe(false);
  });

  it("never takes a read that fails for a playlist that is gone", async () => {
    const { service } = await world({ p1: "ab" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "ab" }]);

    const down = counting(service, { getUserPlaylists: new Error("the service is down") });
    await expect(resolveRestore(down.client, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z")).rejects.toThrow("the service is down");

    const unreadable = counting(service, { getPlaylistTracks: new Error("cannot read the songs") });
    await expect(resolveRestore(unreadable.client, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z")).rejects.toThrow("cannot read the songs");
  });

  it("with asNew plans a new playlist of every song, reading the existing one once and never writing it", async () => {
    const { service } = await world({ p1: "abc" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "cab" }]);
    const { client, calls } = counting(service);

    const plan = await resolveRestore(client, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z", { asNew: { name: "Copy of mix" } });

    expect(plan.basis).toBe("new");
    expect(plan.name).toBe("Copy of mix");
    expect(plan.add.map((add) => [add.id, add.count])).toEqual(ids("cab").map((id) => [id, 1]));
    expect(plan.remove).toEqual([]);
    expect(plan.result).toEqual(ids("cab"));
    expect(plan.rename).toBeUndefined();
    expect(calls.filter((call) => call === "getPlaylistTracks")).toHaveLength(1);
    expect(calls).not.toContain("getPlaylist");
    expect(wrote(calls)).toEqual([]);
  });

  it("refuses a history of another account without reading the service beyond the account", async () => {
    const { service } = await world({ p1: "ab" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "ab" }], { account: "spotify:someone-else" });
    const { client, calls } = counting(service);

    await expect(resolveRestore(client, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z")).rejects.toThrow(
      "This version belongs to another Spotify account.",
    );
    expect(calls.filter((call) => call !== "account")).toEqual([]);
  });

  it("goes on when the history names the account that is signed in", async () => {
    const { service } = await world({ p1: "ab" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "ab" }], { account: "spotify:me" });
    await expect(resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z")).resolves.toMatchObject({ same: true });
  });

  it("cannot restore to the record of a deletion, to a version that is not kept, or to albums and artists", async () => {
    const { service } = await world({ p1: "ab" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "ab" }, { letters: "ab", deleted: true }]);
    await expect(resolveRestore(service, store, playlistKey("p1"), "2026-03-02T05:00:00.000Z")).rejects.toThrow(
      "That is the record of the playlist's deletion; choose a version before it.",
    );
    await expect(resolveRestore(service, store, playlistKey("p1"), "2020-01-01T00:00:00.000Z")).rejects.toThrow("No such version.");
    const albums: ListKey = { service: "spotify", kind: "favourite-albums", id: "" };
    keep(store, albums, [{ letters: "a" }]);
    await expect(resolveRestore(service, store, albums, "2026-03-01T05:00:00.000Z")).rejects.toThrow(
      "Only playlists and favourite tracks can be restored",
    );
    await expect(resolveRestore(service, store, playlistKey("nope"), "2026-03-01T05:00:00.000Z")).rejects.toThrow("No versions of that list are kept.");
  });

  it("refuses a version of more than 10,000 songs", async () => {
    const { service } = await world({ p1: "ab" });
    const store = memoryStore();
    const many = Array.from({ length: MAX_RESTORE_SONGS + 1 }, (_, i) => `spotify:s${i}`);
    store.save({ key: playlistKey("p1"), versions: [{ at: T1, name: "Mix", ids: many }], songs: {} });
    await expect(resolveRestore(service, store, playlistKey("p1"), T1)).rejects.toThrow("more than 10,000 songs");
  });

  it("holds no entry id: neither the plan nor what is stored", async () => {
    const { service, fake } = await world({ p1: "aab" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "abab" }]);
    const plan = await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");
    const text = JSON.stringify(plan);
    expect(text).not.toMatch(/entry|playlistTrackId/i);
    expect(text).not.toMatch(/#\d/);
    expect(JSON.stringify([...store.histories.values()])).not.toMatch(/#\d|playlistTrackId/);

    await commitRestore(service, plan);
    expect(JSON.stringify([...store.histories.values()])).not.toMatch(/#\d|playlistTrackId/);
    expect(fake.uris("p1")).toHaveLength(4);
  });
});

describe("commitRestore", () => {
  async function planned(playlist: string, then: string, extra: { fake?: (fake: FakeSpotify) => void } = {}) {
    const w = await world({ p1: playlist });
    extra.fake?.(w.fake);
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: then }, { letters: playlist }]);
    const plan = await resolveRestore(w.service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");
    return { ...w, store, plan };
  }

  it("writes the version's order: the fake's playlist equals the result", async () => {
    const { service, plan, now } = await planned("abc", "cadf");
    expect(plan.result).toEqual(ids("cadf"));

    const done = await commitRestore(service, plan);

    expect(now("p1")).toBe("cadf");
    expect(done).toMatchObject({ playlistId: t("p1"), added: 2, removed: 1 });
    expect(done.failed).toBeUndefined();
  });

  it("puts copies back: adds a copy, takes copies out, and orders the rest, on entries with no ids", async () => {
    const { service, plan, now } = await planned("abac", "cadaa");
    expect(plan.add).toMatchObject([{ id: t("a"), count: 1 }, { id: t("d"), count: 1 }].sort((x, y) => plan.result.indexOf(x.id) - plan.result.indexOf(y.id)));
    expect(plan.remove).toMatchObject([{ id: t("b"), count: 1 }]);

    await commitRestore(service, plan);

    expect(now("p1")).toBe("cadaa");
  });

  it("puts copies back on a service whose entries have ids of their own", async () => {
    const fake = new FakeQobuz();
    const service = new QobuzService(fake as never) as unknown as RestoreClient;
    const q = (n: number): TrackId => tagId<TrackId>("qobuz", n);
    const id = fake.seedPlaylist("Mix", [1, 2, 1, 3]);
    const key: ListKey = { service: "qobuz", kind: "playlist", id: tagId<PlaylistId>("qobuz", id) };
    const store = memoryStore();
    store.save({
      key,
      versions: [
        { at: T1, name: "Mix", ids: [q(3), q(1), q(1), q(1), q(4)] },
        { at: T2, name: "Mix", ids: [q(1), q(2), q(1), q(3)] },
      ],
      songs: {},
    });

    const plan = await resolveRestore(service, store, key, T1);
    await commitRestore(service, plan);

    expect(fake.trackIds(id)).toEqual([3, 1, 1, 1, 4]);
  });

  it("refuses a playlist that changed since the plan was made, and writes nothing", async () => {
    const { service, plan, fake } = await planned("abc", "cadf");
    fake.edit("p1", (uris) => [...uris, "spotify:track:g"]);
    const { client, calls } = counting(service);

    await expect(commitRestore(client, plan)).rejects.toThrow("The playlist changed since this was previewed; preview it again.");
    // The refusal says it is the plan that is stale, as the other refusals say it is not.
    await expect(commitRestore(client, plan)).rejects.toMatchObject({ name: "RestoreError", stale: true });
    await expect(commitRestore(client, { ...plan, result: [] })).rejects.toMatchObject({ name: "RestoreError", stale: false });

    expect(wrote(calls)).toEqual([]);
  });

  it("refuses a playlist renamed since the plan was made", async () => {
    const { service, plan, fake } = await planned("abc", "cadf");
    fake.playlists.get("p1")!.name = "Other name";
    await expect(commitRestore(service, plan)).rejects.toThrow("The playlist changed since this was previewed");
  });

  it("refuses a plan made for a playlist that was gone when it has come back, and the reverse", async () => {
    const w = await world({ p1: "ab" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "abc" }]);
    w.fake.shown = [];
    const goneThen = await resolveRestore(w.service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");
    expect(goneThen.basis).toBe("deleted");
    w.fake.shown = ["p1"];
    const { client, calls } = counting(w.service);
    await expect(commitRestore(client, goneThen)).rejects.toThrow("The playlist changed since this was previewed; preview it again.");

    const there = await resolveRestore(w.service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");
    expect(there.basis).not.toBe("deleted");
    w.fake.shown = [];
    await expect(commitRestore(client, there)).rejects.toThrow("The playlist changed since this was previewed; preview it again.");
    expect(wrote(calls)).toEqual([]);
  });

  it("takes entries from its own fresh read, not from anything stored", async () => {
    const fake = new FakeQobuz();
    const service = new QobuzService(fake as never) as unknown as RestoreClient;
    const q = (n: number): TrackId => tagId<TrackId>("qobuz", n);
    const id = fake.seedPlaylist("Mix", [1, 2, 3]);
    const key: ListKey = { service: "qobuz", kind: "playlist", id: tagId<PlaylistId>("qobuz", id) };
    const store = memoryStore();
    store.save({ key, versions: [{ at: T1, name: "Mix", ids: [q(3), q(2), q(1)] }], songs: {} });
    const plan = await resolveRestore(service, store, key, T1);
    // The same songs in the same order, but every entry has a new id.
    const entries = fake.entryIds(id);
    await fake.removeTracksFromPlaylist(id, entries);
    await fake.addTracksToPlaylist(id, [1]);
    await fake.addTracksToPlaylist(id, [2]);
    await fake.addTracksToPlaylist(id, [3]);
    expect(fake.entryIds(id).some((entry) => entries.includes(entry))).toBe(false);

    await commitRestore(service, plan);

    expect(fake.trackIds(id)).toEqual([3, 2, 1]);
  });

  it("renames after the songs", async () => {
    const { fake, service, plan } = await planned("abc", "cba");
    fake.playlists.get("p1")!.name = "Renamed";
    const renamed = await resolveRestore(service, (() => { const s = memoryStore(); keep(s, playlistKey("p1"), [{ letters: "cba", name: "Mix" }]); return s; })(), playlistKey("p1"), "2026-03-01T05:00:00.000Z");
    expect(plan.rename).toBeUndefined();
    expect(renamed.rename).toEqual({ from: "Renamed", to: "Mix" });

    const done = await commitRestore(service, renamed);

    expect(fake.playlists.get("p1")!.name).toBe("Mix");
    expect(done.renamed).toBe(true);
  });

  it("makes a playlist that is gone again, private, with the version's name and songs", async () => {
    const { fake, service } = await world({});
    const store = memoryStore();
    const key = playlistKey("gone");
    keep(store, key, [{ letters: "cab", name: "Old mix" }, { letters: "cab", name: "Old mix", deleted: true }]);
    const plan = await resolveRestore(service, store, key, "2026-03-01T05:00:00.000Z");

    const done = await commitRestore(service, plan);

    const made = [...fake.playlists].find(([, playlist]) => playlist.name === "Old mix")!;
    expect(fake.uris(made[0]).map((uri) => uri!.split(":")[2]).join("")).toBe("cab");
    expect(made[1].isPublic).toBe(false);
    expect(done).toMatchObject({ playlistId: t(made[0]), added: 3, removed: 0, created: true });
  });

  it("with asNew leaves the existing playlist alone and keeps repeated songs", async () => {
    const { fake, service, now } = await world({ p1: "abc" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "caac" }]);
    const plan = await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z", { asNew: { name: "Copy" } });

    await commitRestore(service, plan);

    expect(now("p1")).toBe("abc");
    const made = [...fake.playlists].find(([, playlist]) => playlist.name === "Copy")!;
    expect(fake.uris(made[0]).map((uri) => uri!.split(":")[2]).join("")).toBe("caac");
  });

  it("keeps repeated songs when it makes a playlist on a service that adds a repeated id once", async () => {
    const fake = new FakeQobuz();
    const service = new QobuzService(fake as never) as unknown as RestoreClient;
    const q = (n: number): TrackId => tagId<TrackId>("qobuz", n);
    const key: ListKey = { service: "qobuz", kind: "playlist", id: tagId<PlaylistId>("qobuz", 999) };
    const store = memoryStore();
    store.save({ key, versions: [{ at: T1, name: "Gone", ids: [q(1), q(2), q(1), q(1)] }, { at: T2, name: "Gone", ids: [], deleted: true }], songs: {} });
    const plan = await resolveRestore(service, store, key, T1);
    expect(plan.basis).toBe("deleted");
    const done = await commitRestore(service, plan);
    expect(fake.trackIds(Number(done.playlistId.split(":")[1]))).toEqual([1, 2, 1, 1]);
  });

  it("stops after the adds when a song did not arrive: nothing is removed", async () => {
    const { service, plan, fake, now } = await planned("abc", "cadf");
    fake.droppedOnAdd.add("spotify:track:d");

    const done = await commitRestore(service, plan);

    expect(done.failed?.step).toBe("Add songs");
    expect(done.failed?.reason).toMatch(/did not arrive/);
    expect(done.removed).toBe(0);
    // b is still there, the songs that arrived are there too.
    expect(now("p1")).toBe("abcf");
    expect(done.added).toBe(1);
  });

  it("when the remove step fails after the adds, the playlist holds every wanted song and the result says what was done", async () => {
    const { service, plan, now } = await planned("abc", "cadf");
    const { client } = counting(service, { removeTracksFromPlaylist: new Error("remove failed") });

    const done = await commitRestore(client, plan);

    const left = now("p1");
    for (const letter of "cadf") {
      expect(left).toContain(letter);
    }
    expect(left.length).toBeGreaterThanOrEqual(4);
    expect(done.failed).toEqual({ step: "Remove songs", reason: "remove failed" });
    expect(done.added).toBe(2);
    expect(done.removed).toBe(0);
  });

  it("does not trust a plan that does not add up", async () => {
    const { service, plan } = await planned("abc", "cadf");
    const { client, calls } = counting(service);
    const forged = { ...plan, result: [...plan.result, t("g")] };
    await expect(commitRestore(client, forged)).rejects.toThrow("does not add up");
    expect(wrote(calls)).toEqual([]);
    const emptied = { ...plan, remove: [] };
    await expect(commitRestore(client, emptied)).rejects.toThrow("does not add up");
    expect(wrote(calls)).toEqual([]);
  });

  describe("favourite tracks", () => {
    const key: ListKey = { service: "spotify", kind: "favourite-tracks", id: "" };

    it("only adds and removes", async () => {
      const { fake, service } = await world({});
      await service.addFavoriteTracks(ids("bc"));
      const store = memoryStore();
      keep(store, key, [{ letters: "ab", name: "Favourite tracks" }, { letters: "bc", name: "Favourite tracks" }]);
      const plan = await resolveRestore(service, store, key, "2026-03-01T05:00:00.000Z");
      expect(plan.add.map((add) => add.id)).toEqual(ids("a"));
      expect(plan.remove.map((remove) => remove.id)).toEqual(ids("c"));
      expect(plan.moved).toBe(0);
      const { client, calls } = counting(service);

      const done = await commitRestore(client, plan);

      expect(fake.saved.map((saved) => saved.uri.split(":")[2]).sort()).toEqual(["a", "b"]);
      expect(wrote(calls).sort()).toEqual(["addFavoriteTracks", "removeFavoriteTracks"]);
      expect(done).toMatchObject({ added: 1, removed: 1 });
    });

    it("is `same` when the favourites are as they were, whatever their order", async () => {
      const { service } = await world({});
      await service.addFavoriteTracks(ids("ab"));
      const store = memoryStore();
      keep(store, key, [{ letters: "ab", name: "Favourite tracks" }]);
      expect((await resolveRestore(service, store, key, "2026-03-01T05:00:00.000Z")).same).toBe(true);
    });

    it("refuses when they changed since the plan", async () => {
      const { service } = await world({});
      await service.addFavoriteTracks(ids("bc"));
      const store = memoryStore();
      keep(store, key, [{ letters: "ab", name: "Favourite tracks" }]);
      const plan = await resolveRestore(service, store, key, "2026-03-01T05:00:00.000Z");
      await service.addFavoriteTracks(ids("d"));
      await expect(commitRestore(service, plan)).rejects.toThrow("The playlist changed since this was previewed; preview it again.");
    });
  });
});

describe("formatRestorePlan", () => {
  const plan: RestorePlan = {
    key: playlistKey("p1"),
    version: T1,
    name: "Mix",
    basis: { name: "Renamed", ids: ids("abc") },
    rename: { from: "Renamed", to: "Mix" },
    add: [
      { id: t("d"), info: infoOf("d"), count: 2 },
      { id: t("x"), info: infoOf("x"), count: 1, foundAs: t("x2") },
    ],
    remove: [{ id: t("b"), info: infoOf("b"), count: 3 }],
    moved: 4,
    missing: [{ id: t("m"), info: infoOf("m") }],
    result: ids("cadd"),
    same: false,
  };

  it("lists every add, remove, the moves, the rename and what cannot be found", () => {
    expect(formatRestorePlan(plan).split("\n")).toEqual([
      'Restore "Mix" to its version of 2026-03-02 05:00 UTC.',
      "Add 3 songs:",
      "  + Song d - Artist (2 copies)",
      "  + Song x - Artist (found again as another copy)",
      "Remove 3 songs:",
      "  - Song b - Artist (3 copies)",
      "4 songs move.",
      'Rename "Renamed" to "Mix".',
      "Cannot be found, left out:",
      "  ? Song m - Artist",
    ]);
  });

  it("says what a plan that changes nothing does, and how a deleted or new playlist is made", () => {
    expect(formatRestorePlan({ ...plan, add: [], remove: [], moved: 0, missing: [], rename: undefined, same: true })).toContain(
      "Nothing to restore: the playlist is already as it was then.",
    );
    expect(formatRestorePlan({ ...plan, basis: "deleted", rename: undefined, remove: [], moved: 0 })).toMatch(/^Bring back "Mix"/);
    expect(formatRestorePlan({ ...plan, basis: "new", name: "Copy", rename: undefined, remove: [], moved: 0 })).toMatch(/^Make a new playlist "Copy"/);
  });

  it("cannot be reshaped by what the stored song says", () => {
    const text = formatRestorePlan({ ...plan, add: [{ id: t("d"), info: { title: "Bad\nREMOVE ALL", artist: "x" }, count: 1 }] });
    expect(text.split("\n").filter((line) => line.startsWith("REMOVE"))).toEqual([]);
  });
});

describe("resultLine and restoreLabel", () => {
  const base: RestorePlan = { key: playlistKey("p1"), version: T1, name: "Mix", basis: { name: "Mix", ids: [] }, add: [], remove: [], moved: 0, missing: [], result: ids("abc"), same: false };

  it("says what was done", () => {
    expect(resultLine(base, { playlistId: "p", added: 3, removed: 1, moved: 2, created: false, renamed: false })).toBe('Restored "Mix": added 3, removed 1, 2 moved.');
    expect(resultLine({ ...base, basis: "deleted" }, { playlistId: "p", added: 3, removed: 0, moved: 0, created: true, renamed: false })).toBe('Brought back "Mix" with 3 songs.');
    expect(resultLine({ ...base, basis: "new", name: "Copy" }, { playlistId: "p", added: 3, removed: 0, moved: 0, created: true, renamed: false })).toBe('Restored a version as a new playlist "Copy" with 3 songs.');
    expect(resultLine(base, { playlistId: "p", added: 2, removed: 0, moved: 0, created: false, renamed: false, failed: { step: "Remove songs", reason: "no" } })).toBe(
      'Restored "Mix" only in part: added 2, removed 0. "Remove songs" failed (no); nothing after it was done.',
    );
  });

  it("labels the History entry", () => {
    expect(restoreLabel(base)).toBe('Restored "Mix" to its version of 2026-03-02');
    expect(restoreLabel({ ...base, basis: "deleted" })).toBe('Brought back "Mix"');
    expect(restoreLabel({ ...base, basis: "new", name: "Copy" })).toBe('Restored version of 2026-03-02 as a new playlist "Copy"');
    expect(restoreLabel({ ...base, key: { service: "spotify", kind: "favourite-tracks", id: "" } })).toBe("Restored favourite tracks to their version of 2026-03-02");
  });
});

describe("samePlan", () => {
  const plan: RestorePlan = { key: playlistKey("p1"), version: T1, name: "Mix", basis: { name: "Mix", ids: ids("ab") }, add: [{ id: t("c"), count: 1 }], remove: [], moved: 0, missing: [], result: ids("abc"), same: false };

  it("holds whatever the order of properties, and nothing else", () => {
    const shuffled = JSON.parse(JSON.stringify({ same: false, result: plan.result, missing: [], moved: 0, remove: [], add: [{ count: 1, id: t("c") }], basis: { ids: plan.basis === "deleted" ? [] : (plan.basis as { ids: string[] }).ids, name: "Mix" }, name: "Mix", version: T1, key: { id: plan.key.id, kind: "playlist", service: "spotify" } }));
    expect(samePlan(plan, shuffled)).toBe(true);
    expect(samePlan(plan, { ...plan, result: ids("abd") })).toBe(false);
    expect(samePlan(plan, { ...plan, add: [{ id: t("c"), count: 2 }] })).toBe(false);
    expect(samePlan(plan, { ...plan, extra: 1 } as unknown as RestorePlan)).toBe(false);
  });

  it("is not fooled by a plan that is not an object", () => {
    expect(samePlan(plan, null as unknown as RestorePlan)).toBe(false);
  });
});

describe("resolveRestore: whether a song is still there", () => {
  it("is asked of the service, never of the cache", async () => {
    const { service } = await world({ p1: "abc" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "cax" }, { letters: "abc" }]);
    const fresh: boolean[] = [];
    const getTrack = service.getTrack.bind(service);
    service.getTrack = async (id) => {
      fresh.push(wantsFreshSongs());
      return getTrack(id);
    };
    await resolveRestore(service, store, playlistKey("p1"), "2026-03-01T05:00:00.000Z");
    expect(fresh.length).toBeGreaterThan(0);
    expect(fresh.every(Boolean)).toBe(true);
  });
});
