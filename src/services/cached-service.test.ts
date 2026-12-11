import { describe, expect, it, vi } from "vitest";

import { createSourceCache, type CacheFiles } from "../sources/cache.js";
import { applyCacheChange, readCacheSettings, type CacheSettings } from "../settings/cache.js";
import { cachedService, type SavedPlaylist, type ServiceCacheStore } from "./cached-service.js";
import type { PlaylistId, TrackId } from "./ids.js";
import type { Playlist, Track } from "./model.js";
import type { MusicService } from "./service.js";
import { withFreshSongs, withSavedPlaylists } from "./read-context.js";

const DAY = 86_400_000;
const PL = "qobuz:1" as PlaylistId;
const song = (n: number): Track => ({ id: `qobuz:${n}` as TrackId, title: `Song ${n}`, artist: "A", playlistTrackId: `e${n}` } as Track);

function memoryStore(): ServiceCacheStore & { saved: Map<string, unknown>; writes(): number } {
  const shards = new Map<string, string>();
  let writes = 0;
  const files: CacheFiles = {
    read: (s) => shards.get(s),
    stamp: (s) => shards.get(s),
    write: (s, t) => {
      writes++;
      shards.set(s, t);
    },
    removeAll: () => shards.clear(),
  };
  const saved = new Map<string, unknown>();
  return {
    saved,
    writes: () => writes,
    entries: (keptFor, now) => createSourceCache(files, { keptFor, now }),
    playlists: {
      read: (id) => saved.get(id) as SavedPlaylist | undefined,
      write: (id, value) => void saved.set(id, JSON.parse(JSON.stringify(value))),
      remove: (id) => void saved.delete(id),
    },
  };
}

function setup(options: { service?: "qobuz" | "spotify"; settings?: CacheSettings } = {}) {
  let t = 1_000_000;
  let updatedAt = "2026-12-01T00:00:00.000Z";
  let tracks = [song(1), song(2)];
  const fake = {
    name: options.service ?? "qobuz",
    getPlaylist: vi.fn(async (): Promise<Playlist> => ({ id: PL, name: "P", updatedAt, trackCount: tracks.length })),
    getPlaylistTracks: vi.fn(async () => tracks),
    getTrack: vi.fn(async (id: TrackId) => ({ ...song(1), id })),
    findByIsrc: vi.fn(async (isrcs: readonly string[]) => new Map(isrcs.filter((i) => i.startsWith("GB")).map((i) => [i, [song(9)]]))),
    getFavoriteTracks: vi.fn(async () => [song(5)]),
    searchTracks: vi.fn(async () => [song(6)]),
    addTracksToPlaylist: vi.fn(async () => {}),
    removeTracksFromPlaylist: vi.fn(async () => {
      throw new Error("refused");
    }),
  };
  let settings = options.settings ?? readCacheSettings(undefined);
  const store = memoryStore();
  const service = cachedService(fake as unknown as MusicService, store, () => settings, () => t);
  return {
    fake,
    store,
    service,
    advance: (ms: number) => (t += ms),
    edit: (next: Track[]) => {
      tracks = next;
      updatedAt = "2026-12-02T00:00:00.000Z";
    },
    set: (change: unknown) => (settings = applyCacheChange(settings, change)),
  };
}

const open = (service: MusicService) => withSavedPlaylists(() => service.getPlaylistTracks(PL));

describe("a playlist's songs", () => {
  it("are read in full once while the playlist is unchanged", async () => {
    const { fake, service } = setup();
    expect(await open(service)).toHaveLength(2);
    expect(await open(service)).toHaveLength(2);
    expect(fake.getPlaylistTracks).toHaveBeenCalledTimes(1);
    expect(fake.getPlaylist).toHaveBeenCalledTimes(2);
  });

  it("are read again once the playlist changed", async () => {
    const { fake, service, edit } = setup();
    await open(service);
    edit([song(3)]);
    expect((await open(service)).map((t) => t.title)).toEqual(["Song 3"]);
    expect(fake.getPlaylistTracks).toHaveBeenCalledTimes(2);
  });

  it("are always read outside a view that asked for saved playlists", async () => {
    const { fake, service } = setup();
    await open(service);
    await service.getPlaylistTracks(PL);
    expect(fake.getPlaylistTracks).toHaveBeenCalledTimes(2);
  });

  it("are read again after a write to the playlist, even one that failed", async () => {
    const { fake, service } = setup();
    await open(service);
    await service.addTracksToPlaylist(PL, [song(3).id]);
    await open(service);
    await expect(service.removeTracksFromPlaylist(PL, ["e1" as never])).rejects.toThrow("refused");
    await open(service);
    expect(fake.getPlaylistTracks).toHaveBeenCalledTimes(3);
  });

  it("are always read on a service whose marks cannot be trusted", async () => {
    const { fake, service } = setup({ service: "spotify" });
    await open(service);
    await open(service);
    expect(fake.getPlaylistTracks).toHaveBeenCalledTimes(2);
    expect(fake.getPlaylist).not.toHaveBeenCalled();
  });

  it("are always read with playlists turned off", async () => {
    const { fake, service, set } = setup();
    set({ playlists: false });
    await open(service);
    await open(service);
    expect(fake.getPlaylistTracks).toHaveBeenCalledTimes(2);
  });

  it("are read again when not opened for 90 days", async () => {
    const { fake, service, advance } = setup();
    await open(service);
    advance(89 * DAY);
    await open(service);
    advance(91 * DAY);
    await open(service);
    expect(fake.getPlaylistTracks).toHaveBeenCalledTimes(2);
  });

  it("saved in another format are read again", async () => {
    const { fake, service, store } = setup();
    await open(service);
    store.saved.set(PL, { version: 0, stamp: "x", tracks: "nope" });
    await open(service);
    expect(fake.getPlaylistTracks).toHaveBeenCalledTimes(2);
  });
});

describe("song details", () => {
  it("are kept for the song details time", async () => {
    const { fake, service, advance } = setup();
    await service.getTrack("qobuz:7" as TrackId);
    advance(29 * DAY);
    await service.getTrack("qobuz:7" as TrackId);
    advance(2 * DAY);
    await service.getTrack("qobuz:7" as TrackId);
    expect(fake.getTrack).toHaveBeenCalledTimes(2);
  });

  it("are never kept with that time at 0", async () => {
    const { fake, service, set } = setup();
    set({ days: { track: 0 } });
    await service.getTrack("qobuz:7" as TrackId);
    await service.getTrack("qobuz:7" as TrackId);
    expect(fake.getTrack).toHaveBeenCalledTimes(2);
  });

  it("are read fresh where a tool judges whether songs play", async () => {
    const { fake, service } = setup();
    await service.getTrack("qobuz:7" as TrackId);
    await withFreshSongs(() => service.getTrack("qobuz:7" as TrackId));
    await withFreshSongs(() => service.findByIsrc(["GBAAA0000001"]));
    await withFreshSongs(() => service.findByIsrc(["GBAAA0000001"]));
    expect(fake.getTrack).toHaveBeenCalledTimes(2);
    expect(fake.findByIsrc).toHaveBeenCalledTimes(2);
  });
});

describe("ISRC lookups", () => {
  it("ask only for what is not kept, and keep nothing-found for its own time", async () => {
    const { fake, service, advance } = setup();
    const first = await service.findByIsrc(["GBAAA0000001", "USAAA0000002"]);
    expect([...first.keys()]).toEqual(["GBAAA0000001"]);
    const second = await service.findByIsrc(["GBAAA0000001", "USAAA0000002", "GBAAA0000003"]);
    expect(fake.findByIsrc).toHaveBeenLastCalledWith(["GBAAA0000003"]);
    expect([...second.keys()].sort()).toEqual(["GBAAA0000001", "GBAAA0000003"]);
    advance(2 * DAY);
    await service.findByIsrc(["GBAAA0000001", "USAAA0000002"]);
    expect(fake.findByIsrc).toHaveBeenLastCalledWith(["USAAA0000002"]);
  });
});

describe("what is never kept", () => {
  it("is the playlist itself and the favourites", async () => {
    const { fake, service } = setup();
    await service.getPlaylist(PL);
    await service.getPlaylist(PL);
    await service.getFavoriteTracks();
    await service.getFavoriteTracks();
    expect(fake.getPlaylist).toHaveBeenCalledTimes(2);
    expect(fake.getFavoriteTracks).toHaveBeenCalledTimes(2);
    expect(service.name).toBe("qobuz");
  });
});

describe("withFreshSongs", () => {
  it("reads every kind fresh, searches too", async () => {
    const { fake, service } = setup();
    await service.searchTracks("x", 5);
    await service.searchTracks("x", 5);
    expect(fake.searchTracks).toHaveBeenCalledTimes(1);
    await withFreshSongs(() => service.searchTracks("x", 5));
    expect(fake.searchTracks).toHaveBeenCalledTimes(2);
  });
});

describe("many ISRCs not kept", () => {
  it("are written with one write per shard", async () => {
    const { fake, service, store } = setup();
    const isrcs = Array.from({ length: 300 }, (_, i) => `GBAAA${String(i).padStart(7, "0")}`);
    fake.findByIsrc.mockClear();
    await service.findByIsrc(isrcs);
    expect(store.writes()).toBeLessThanOrEqual(256);
    expect((await service.findByIsrc(isrcs)).size).toBe(300);
    expect(fake.findByIsrc).toHaveBeenCalledTimes(1);
  });
});
