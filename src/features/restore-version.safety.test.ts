/**
 * What a restore must never do: write over a change made while it ran, make a
 * second copy, read more than it needs, or keep a song that is not the same
 * recording. And that undo puts back what it wrote.
 */

import { describe, expect, it } from "vitest";

import { memoryStore } from "../snapshots/capture.test-support.js";
import type { ListKey, SongInfo } from "../snapshots/model.js";
import { tagId, type PlaylistId, type TrackId } from "../services/ids.js";
import { FakeQobuz } from "../services/qobuz/fake-qobuz.test-support.js";
import { QobuzService } from "../services/qobuz/service.js";
import { SpotifyClient } from "../services/spotify/client.js";
import { FakeSpotify } from "../services/spotify/fake-spotify.test-support.js";
import { SpotifyService } from "../services/spotify/service.js";
import type { MusicService } from "../services/service.js";
import { MemoryStore } from "./fake-account.test-support.js";
import { applyUndo, planUndo } from "./undo.js";
import { Journal, recordingClient } from "./journal.js";
import {
  commitRestore,
  createPlanProblem,
  formatRestorePlan,
  resolveRestore,
  verifyCreatePlan,
  type RestoreClient,
  type RestorePlan,
} from "./restore-version.js";
import { changedAfterAdd, counting, failingOnCall, ids, isrcOf, keep, playlistKey, t, T2, world, wrote } from "./restore-version.test-support.js";

const V1 = "2026-03-01T05:00:00.000Z";
const LETTERS = "abcdefvwxz";
const NUMBER: Record<string, number> = Object.fromEntries([...LETTERS].map((letter, i) => [letter, i + 1]));
const CHANGED_MEANWHILE = { step: "Remove songs", reason: "the playlist changed while it was being restored; nothing was removed" };

/** The same playlist on a service with entry ids of its own and on one without. */
async function scenario(kind: "spotify" | "qobuz") {
  if (kind === "spotify") {
    const w = await world({ p1: "abcdef" }, LETTERS);
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "fevwxa" }, { letters: "abcdef" }]);
    return {
      service: w.service,
      store,
      key: playlistKey("p1"),
      now: () => w.now("p1"),
      addInApp: async (letter: string) => w.fake.editItems("p1", (items) => [...items, `spotify:track:${letter}`]),
      removeInApp: async (letter: string) => w.fake.editItems("p1", (items) => items.filter((entry) => entry.uri !== `spotify:track:${letter}`)),
    };
  }
  const fake = new FakeQobuz();
  const service = new QobuzService(fake as never) as unknown as RestoreClient;
  const id = fake.seedPlaylist("Mix", [...("abcdef")].map((letter) => NUMBER[letter]!));
  const key: ListKey = { service: "qobuz", kind: "playlist", id: tagId<PlaylistId>("qobuz", id) };
  const q = (letters: string): string[] => [...letters].map((letter) => tagId<TrackId>("qobuz", NUMBER[letter]!));
  const store = memoryStore();
  store.save({ key, versions: [{ at: V1, name: "Mix", ids: q("fevwxa") }, { at: T2, name: "Mix", ids: q("abcdef") }], songs: {} });
  const letterOf = (n: number): string => LETTERS[n - 1]!;
  return {
    service,
    store,
    key,
    now: () => fake.trackIds(id).map(letterOf).join(""),
    addInApp: async (letter: string) => fake.addTracksToPlaylist(id, [NUMBER[letter]!]),
    removeInApp: async (letter: string) => fake.removeTracksFromPlaylist(id, [fake.entryIds(id)[fake.trackIds(id).indexOf(NUMBER[letter]!)]!]),
  };
}

describe.each(["spotify", "qobuz"] as const)("a change made while the songs are being added (%s)", (kind) => {
  async function previewed() {
    const s = await scenario(kind);
    const plan = await resolveRestore(s.service, s.store, s.key, V1);
    expect(plan.remove.map((remove) => remove.count)).toEqual([1, 1, 1]);
    return { ...s, plan };
  }

  it("keeps a song the user added meanwhile, which the plan never named, and removes nothing", async () => {
    const s = await previewed();
    const done = await commitRestore(changedAfterAdd(s.service, () => s.addInApp("z")), s.plan);

    expect(s.now()).toBe("abcdefvwxz");
    expect(done.failed).toEqual(CHANGED_MEANWHILE);
    expect(done).toMatchObject({ added: 3, removed: 0 });
  });

  it("keeps a second copy of a song that the plan removes one copy of", async () => {
    const s = await previewed();
    const done = await commitRestore(changedAfterAdd(s.service, () => s.addInApp("b")), s.plan);

    expect(s.now()).toBe("abcdefvwxb");
    expect(done.failed).toEqual(CHANGED_MEANWHILE);
    expect(done.removed).toBe(0);
  });

  it("keeps a song the user took out meanwhile as it is, and removes nothing more", async () => {
    const s = await previewed();
    const done = await commitRestore(changedAfterAdd(s.service, () => s.removeInApp("e")), s.plan);

    expect(s.now()).toBe("abcdfvwx");
    expect(done.failed).toEqual(CHANGED_MEANWHILE);
    expect(done).toMatchObject({ added: 3, removed: 0 });
  });

  it("still writes exactly the plan when nothing changed", async () => {
    const s = await previewed();
    const done = await commitRestore(s.service, s.plan);
    expect(s.now()).toBe("fevwxa");
    expect(done).toMatchObject({ added: 3, removed: 3 });
    expect(done.failed).toBeUndefined();
  });
});

describe("when the writer's own read fails after the adds", () => {
  it("returns what was added instead of throwing", async () => {
    const w = await world({ p1: "abc" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "cadf" }, { letters: "abc" }]);
    const plan = await resolveRestore(w.service, store, playlistKey("p1"), V1);
    // Reads: the playlist now, the check after the adds, the writer's.
    const client = failingOnCall(w.service, "getPlaylistTracks", 3, new Error("read failed"));

    const done = await commitRestore(client, plan);

    expect(done.failed).toEqual({ step: "Remove songs", reason: "read failed" });
    expect(done).toMatchObject({ added: 2, removed: 0 });
    for (const letter of "cadf") {
      expect(w.now("p1")).toContain(letter);
    }
  });
});

describe("a playlist made twice", () => {
  const gone = (name = "Old mix") => [{ letters: "cab", name }, { letters: "cab", name, deleted: true as const }];

  it("is refused the second time, and one playlist is on the service", async () => {
    const { fake, service } = await world({});
    const store = memoryStore();
    keep(store, playlistKey("gone"), gone());
    const plan = await resolveRestore(service, store, playlistKey("gone"), V1);
    expect(plan.already).toBeUndefined();
    await commitRestore(service, plan);
    const made = [...fake.playlists].filter(([, playlist]) => playlist.name === "Old mix");
    expect(made).toHaveLength(1);

    await expect(commitRestore(service, plan)).rejects.toMatchObject({ message: 'A playlist called "Old mix" with exactly these songs already exists.', stale: true });
    expect([...fake.playlists].filter(([, playlist]) => playlist.name === "Old mix")).toHaveLength(1);

    // A preview made now already says so.
    const again = await resolveRestore(service, store, playlistKey("gone"), V1);
    expect(again.already).toEqual({ playlistId: t(made[0]![0]) });
    expect(formatRestorePlan(again)).toContain('A playlist called "Old mix" with exactly these songs already exists.');
  });

  it("is refused for as-new twice", async () => {
    const { fake, service } = await world({ p1: "abc" });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "cab" }]);
    const plan = await resolveRestore(service, store, playlistKey("p1"), V1, { asNew: { name: "Copy" } });
    await commitRestore(service, plan);
    await expect(commitRestore(service, plan)).rejects.toThrow('A playlist called "Copy" with exactly these songs already exists.');
    expect([...fake.playlists.values()].filter((playlist) => playlist.name === "Copy")).toHaveLength(1);
  });

  it("is not stopped by a playlist of the same name with other songs", async () => {
    const { fake, service } = await world({});
    fake.seedPlaylist("other", ["spotify:track:a", "spotify:track:b"], { name: "Old mix" });
    const store = memoryStore();
    keep(store, playlistKey("gone"), gone());
    const plan = await resolveRestore(service, store, playlistKey("gone"), V1);
    expect(plan.already).toBeUndefined();
    await commitRestore(service, plan);
    expect([...fake.playlists.values()].filter((playlist) => playlist.name === "Old mix")).toHaveLength(2);
  });

  it("is not stopped by the same songs in another order, or under another name", async () => {
    const { fake, service } = await world({});
    fake.seedPlaylist("other", ["spotify:track:a", "spotify:track:b", "spotify:track:c"], { name: "Old mix" });
    fake.seedPlaylist("third", ["spotify:track:c", "spotify:track:a", "spotify:track:b"], { name: "Different name" });
    const store = memoryStore();
    keep(store, playlistKey("gone"), gone());
    expect((await resolveRestore(service, store, playlistKey("gone"), V1)).already).toBeUndefined();
  });
});

/** 310 songs on the service; the playlist holds s0..s299. */
async function big() {
  const fake = new FakeSpotify();
  fake.artists.set("ar", "Artist");
  const name = (i: number): string => `s${i}`;
  for (let i = 0; i < 310; i++) {
    fake.addTrack(name(i), { name: `Song ${i}`, artists: ["ar"], isrc: `GBBBB${String(i).padStart(7, "0")}` });
  }
  fake.seedPlaylist("p1", Array.from({ length: 300 }, (_, i) => `spotify:track:${name(i)}`), { name: "Mix" });
  const service = new SpotifyService(new SpotifyClient({ tokens: fake.tokens, fetchImpl: fake.fetchImpl, sleep: async () => {} })) as unknown as RestoreClient;
  const infoOf = (i: number): SongInfo => ({ title: `Song ${i}`, artist: "Artist", isrc: `GBBBB${String(i).padStart(7, "0")}` });
  const songs: Record<string, SongInfo> = {};
  const idOf = (i: number): string => `spotify:${name(i)}`;
  for (let i = 0; i < 310; i++) {
    songs[idOf(i)] = infoOf(i);
  }
  return { fake, service, songs, idOf };
}

describe("what a restore reads", () => {
  it("as-new reads the existing playlist once and asks about only the songs that are not in it", async () => {
    const { service, songs, idOf } = await big();
    const store = memoryStore();
    const key = playlistKey("p1");
    const version = [...Array.from({ length: 290 }, (_, i) => idOf(i + 10)), ...Array.from({ length: 10 }, (_, i) => idOf(300 + i))];
    store.save({ key, versions: [{ at: V1, name: "Mix", ids: version }], songs });
    const { client, calls } = counting(service);

    const plan = await resolveRestore(client, store, key, V1, { asNew: { name: "Copy" } });

    expect(plan.basis).toBe("new");
    expect(plan.result).toEqual(version);
    expect(plan.add.reduce((n, add) => n + add.count, 0)).toBe(300);
    expect(calls.filter((call) => call === "getPlaylistTracks")).toHaveLength(1);
    expect(calls.filter((call) => call === "getTrack").length).toBeLessThanOrEqual(10);
    expect(wrote(calls)).toEqual([]);
  });

  it("as-new still works when the playlist can no longer be read: every song is asked about", async () => {
    const { service, songs, idOf } = await big();
    const store = memoryStore();
    const key = playlistKey("nowhere");
    store.save({ key, versions: [{ at: V1, name: "Mix", ids: [idOf(1), idOf(2)] }], songs });
    const plan = await resolveRestore(service, store, key, V1, { asNew: { name: "Copy" } });
    expect(plan.result).toEqual([idOf(1), idOf(2)]);
  });

  it("making a playlist does not ask about songs again, and checks only what was put in place of one", async () => {
    const { service, songs, idOf } = await big();
    const store = memoryStore();
    const key = playlistKey("gone");
    const version = Array.from({ length: 300 }, (_, i) => idOf(i));
    store.save({ key, versions: [{ at: V1, name: "Old", ids: version }, { at: T2, name: "Old", ids: [], deleted: true }], songs });
    const plan = await resolveRestore(service, store, key, V1);
    expect(plan.basis).toBe("deleted");

    const { client, calls } = counting(service);
    await verifyCreatePlan(client, store, plan);
    const done = await commitRestore(client, plan);

    expect(calls.filter((call) => call === "getTrack")).toEqual([]);
    expect(done).toMatchObject({ added: 300, created: true });
  });

  it("re-asks the matcher for a song put in place of a vanished one, and only for that one", async () => {
    const w = await world({}, "abc");
    w.fake.addTrack("x2", { name: "Song x", artists: ["ar"], isrc: isrcOf("x") });
    const store = memoryStore();
    keep(store, playlistKey("gone"), [{ letters: "abx", name: "Old" }, { letters: "abx", name: "Old", deleted: true }]);
    const plan = await resolveRestore(w.service, store, playlistKey("gone"), V1);
    expect(plan.add.find((add) => add.id === t("x"))?.foundAs).toBe(t("x2"));

    const { client, calls } = counting(w.service);
    await verifyCreatePlan(client, store, plan);
    expect(calls).toContain("findByIsrc");
    expect(calls).not.toContain("getTrack");

    const wrong = { ...plan, add: plan.add.map((add) => (add.foundAs === undefined ? add : { ...add, foundAs: t("a") })), result: plan.result.map((id) => (id === t("x2") ? t("a") : id)) };
    await expect(verifyCreatePlan(w.service, store, wrong)).rejects.toThrow(/preview it again/);
  });
});

describe("createPlanProblem", () => {
  const version = { at: V1, name: "Old", ids: ids("abxx") };
  const plan: RestorePlan = {
    key: playlistKey("gone"),
    version: V1,
    name: "Old",
    basis: "deleted",
    add: [{ id: t("a"), count: 1 }, { id: t("b"), count: 1 }, { id: t("x"), count: 2, foundAs: t("y") }],
    remove: [],
    moved: 0,
    missing: [],
    result: ids("abyy"),
    same: false,
  };

  it("accepts the plan the version gives, with songs put in place of vanished ones, or left out", () => {
    expect(createPlanProblem(version, plan)).toBeUndefined();
    const left = { ...plan, add: plan.add.slice(0, 2), missing: [{ id: t("x") }], result: ids("ab") };
    expect(createPlanProblem(version, left)).toBeUndefined();
  });

  it("refuses an id in the result that is not the version's, another order, a song dropped without being missing, and a song that is both", () => {
    const bad: RestorePlan[] = [
      { ...plan, result: ids("abyg") },
      { ...plan, result: ids("bayy") },
      { ...plan, result: ids("ab"), add: plan.add.slice(0, 2) },
      { ...plan, missing: [{ id: t("x") }] },
      { ...plan, version: T2 },
      { ...plan, name: "Another" },
      { ...plan, remove: [{ id: t("a"), count: 1 }] },
      { ...plan, moved: 1 },
      { ...plan, same: true },
      { ...plan, rename: { from: "Old", to: "New" } },
      { ...plan, add: [...plan.add, { id: t("g"), count: 1 }] },
      { ...plan, add: [{ id: t("a"), count: 2 }, plan.add[1]!, plan.add[2]!] },
      { ...plan, basis: { name: "Old", ids: ids("ab") } },
    ];
    for (const one of bad) {
      expect(createPlanProblem(version, one), JSON.stringify(one)).toEqual(expect.any(String));
    }
  });

  it("lets a new playlist have the name it was asked for", () => {
    expect(createPlanProblem(version, { ...plan, basis: "new", name: "Copy" })).toBeUndefined();
    expect(createPlanProblem(version, { ...plan, basis: "new", name: "" })).toEqual(expect.any(String));
  });
});

describe("what counts as the same song", () => {
  it("keeps a copy of the same recording, and does not take two recordings sharing an ISRC for one song", async () => {
    const { fake, service } = await world({ p1: "abY" }, "abcY");
    fake.tracks.set("Y", { name: "Song c (Live)", artists: ["ar"], isrc: isrcOf("c") });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "abc" }]);

    const plan = await resolveRestore(service, store, playlistKey("p1"), V1);

    expect(plan.add).toMatchObject([{ id: t("c"), count: 1 }]);
    expect(plan.remove).toMatchObject([{ id: t("Y"), count: 1 }]);
    expect(plan.result).toEqual(ids("abc"));
  });

  it("does not take a song by another artist with the same ISRC for the same song", async () => {
    const { fake, service } = await world({ p1: "abY" }, "abcY");
    fake.artists.set("other", "Somebody Else");
    fake.tracks.set("Y", { name: "Song c", artists: ["other"], isrc: isrcOf("c") });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "abc" }]);
    const plan = await resolveRestore(service, store, playlistKey("p1"), V1);
    expect(plan.add).toMatchObject([{ id: t("c") }]);
    expect(plan.remove).toMatchObject([{ id: t("Y") }]);
  });

  it("looks for a vanished song again only as a match the matcher grades exact", async () => {
    const { fake, service } = await world({ p1: "ab" }, "ab");
    // Another recording with the same name and artist: a likely match, never an exact one.
    fake.addTrack("x2", { name: "Song x", artists: ["ar"] });
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "abx" }, { letters: "ab" }]);
    const history = store.load(playlistKey("p1"))!;
    history.songs[t("x")] = { title: "Song x" };
    store.save(history);

    const plan = await resolveRestore(service, store, playlistKey("p1"), V1);

    expect(plan.add).toEqual([]);
    expect(plan.missing).toEqual([{ id: t("x"), info: { title: "Song x" } }]);
  });
});

describe("undo of a restore", () => {
  function recorded(service: RestoreClient) {
    const history = new MemoryStore();
    let n = 0;
    let minute = 0;
    const journal = new Journal({ store: history, source: "cli", now: () => new Date(Date.UTC(2026, 10, 27, 10, minute++)), newId: () => `e${++n}` });
    const client = recordingClient(service as unknown as MusicService, journal);
    const undo = async () => {
      const items = journal.items();
      const item = items[0]!;
      const plan = await planUndo(client, item, items);
      return applyUndo(journal, client, item, plan);
    };
    return { journal, client: client as unknown as RestoreClient, undo };
  }

  it("puts a playlist back, order included, on the service whose entries have no ids", async () => {
    const w = await world({ p1: "abcdef" }, LETTERS);
    const store = memoryStore();
    keep(store, playlistKey("p1"), [{ letters: "fevwxa" }, { letters: "abcdef" }]);
    const { journal, client, undo } = recorded(w.service);
    const plan = await resolveRestore(client, store, playlistKey("p1"), V1);
    await journal.run({ tool: "snapshots" }, () => commitRestore(client, plan));
    expect(w.now("p1")).toBe("fevwxa");

    await undo();

    expect(w.now("p1")).toBe("abcdef");
  });

  it("puts a playlist back, order included, on the service whose entries have ids", async () => {
    const s = await scenario("qobuz");
    const { journal, client, undo } = recorded(s.service);
    const plan = await resolveRestore(client, s.store, s.key, V1);
    await journal.run({ tool: "snapshots" }, () => commitRestore(client, plan));
    expect(s.now()).toBe("fevwxa");

    await undo();

    expect(s.now()).toBe("abcdef");
  });

  it("takes the playlist that was brought back away again", async () => {
    const w = await world({}, "abc");
    const store = memoryStore();
    keep(store, playlistKey("gone"), [{ letters: "cab", name: "Old mix" }, { letters: "cab", name: "Old mix", deleted: true }]);
    const { journal, client, undo } = recorded(w.service);
    const plan = await resolveRestore(client, store, playlistKey("gone"), V1);
    const done = await journal.run({ tool: "snapshots", label: 'Brought back "Old mix"' }, () => commitRestore(client, plan));
    expect(w.fake.shown).toContain(done.playlistId.replace("spotify:", ""));

    await undo();

    expect(w.fake.shown).not.toContain(done.playlistId.replace("spotify:", ""));
  });
});

