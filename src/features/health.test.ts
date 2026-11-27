import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { AlbumId, ArtistId, PlaylistId, TrackId, UserId } from "../services/ids.js";
import type { Album, Artist, Playlist, Track } from "../services/model.js";
import { seededRandom } from "./combine.js";
import {
  ALBUM_READS,
  LIST_LIMIT,
  commitHealth,
  commitHealthAll,
  formatFinding,
  formatFixPlan,
  formatFixResult,
  formatHealth,
  healthOf,
  resolveHealth,
  type HealthClient,
  type HealthFixClient,
  type HealthLibrary,
} from "./health.js";
import { HEALTH_TITLES } from "./health-titles.js";

const tid = (n: number | string) => `qobuz:${n}` as TrackId;
const aid = (n: number | string) => `qobuz:a${n}` as AlbumId;
const rid = (n: number | string) => `qobuz:r${n}` as ArtistId;
const pid = (n: number | string) => `qobuz:p${n}` as PlaylistId;
const uid = (n: string) => `qobuz:u${n}` as UserId;

function track(n: number | string, extra: Partial<Track> = {}): Track {
  return { id: tid(n), title: `Song ${n}`, artist: `Artist ${n}`, ...extra };
}
function album(n: number | string, extra: Partial<Album> = {}): Album {
  return { id: aid(n), title: `Album ${n}`, artist: `Artist ${n}`, ...extra };
}
function artist(n: number | string, name = `Artist ${n}`): Artist {
  return { id: rid(n), name };
}
function playlist(n: number | string, tracks: Track[], extra: Partial<Playlist> = {}) {
  return { playlist: { id: pid(n), name: `List ${n}`, ...extra } as Playlist, tracks };
}
function lib(overrides: Partial<HealthLibrary> = {}): HealthLibrary {
  return {
    favouriteTracks: [],
    favouriteAlbums: [],
    favouriteArtists: [],
    playlists: [],
    unread: [],
    followed: [],
    albumLengths: new Map(),
    ...overrides,
  };
}
const songs = (from: number, to: number, prefix = "s") =>
  Array.from({ length: to - from }, (_, i) => track(`${prefix}${from + i}`, { artist: "X", title: `${prefix} ${from + i}` }));

describe("orphans", () => {
  it("finds favourite songs that are in no playlist, counting another release of a song as the same", () => {
    const favouriteTracks = [
      track(1, { artist: "Miles", title: "So What", album: "Kind of Blue" }),
      track(2, { artist: "Coltrane", title: "Naima" }),
      track(3, { artist: "Monk", title: "Round Midnight" }),
    ];
    const playlists = [
      playlist(1, [
        track(9, { artist: "Miles", title: "So What", version: "2009 Remaster" }),
        track(3, { artist: "Monk", title: "Round Midnight" }),
      ]),
    ];
    const report = healthOf(lib({ favouriteTracks, playlists }));
    expect(report.orphans.total).toBe(1);
    expect(report.orphans.items).toEqual([{ id: tid(2), title: "Naima", artist: "Coltrane" }]);
    expect(report.orphans.trackIds).toEqual([tid(2)]);
  });

  it("does not call a song an orphan when only its id differs but its ISRC is in a playlist", () => {
    const favouriteTracks = [track(1, { title: "A", artist: "B", isrc: "US-ABC-12-34567" })];
    const playlists = [playlist(1, [track(2, { title: "Other title", artist: "Other", isrc: "usabc1234567" })])];
    expect(healthOf(lib({ favouriteTracks, playlists })).orphans.total).toBe(0);
  });

  it("leaves episodes, videos and local files out of the orphans", () => {
    const favouriteTracks = [
      track(1, { other: "episode" }),
      track(2, { other: "video" }),
      track(3, { other: "local" }),
      track(4),
    ];
    expect(healthOf(lib({ favouriteTracks })).orphans.trackIds).toEqual([tid(4)]);
  });
});

describe("part albums", () => {
  const three = (albumId: AlbumId, name: string) =>
    [1, 2, 3].map((n) => track(`${name}${n}`, { albumId, album: name, artist: "Coltrane", title: `${name} ${n}` }));

  it("finds albums with three or more favourite songs that are not favourite albums, most saved first, with the length when known", () => {
    const favouriteTracks = [
      ...three(aid(1), "Giant Steps"),
      ...[1, 2, 3, 4, 5].map((n) => track(`b${n}`, { albumId: aid(2), album: "Blue Train", artist: "Coltrane", title: `Blue ${n}` })),
      ...[1, 2].map((n) => track(`c${n}`, { albumId: aid(3), album: "Few", artist: "Coltrane", title: `Few ${n}` })),
    ];
    const report = healthOf(lib({ favouriteTracks, albumLengths: new Map([[aid(2), 7]]) }));
    expect(report.partAlbums.items).toEqual([
      { albumId: aid(2), title: "Blue Train", artist: "Coltrane", saved: 5, of: 7 },
      { albumId: aid(1), title: "Giant Steps", artist: "Coltrane", saved: 3 },
    ]);
    expect(report.partAlbums.albumIds).toEqual([aid(2), aid(1)]);
  });

  it("lists an album whose every song is a favourite but which is not itself a favourite", () => {
    const favouriteTracks = three(aid(1), "Giant Steps");
    const report = healthOf(lib({ favouriteTracks, albumLengths: new Map([[aid(1), 3]]) }));
    expect(report.partAlbums.items[0]).toMatchObject({ saved: 3, of: 3 });
  });

  it("does not list an album that is a favourite under another edition's id", () => {
    const favouriteTracks = three(aid(1), "Giant Steps");
    const favouriteAlbums = [album(99, { title: "Giant Steps (Remastered 2012)", artist: "Coltrane" })];
    expect(healthOf(lib({ favouriteTracks, favouriteAlbums })).partAlbums.total).toBe(0);
  });

  it("does not list a compilation whose other edition is a favourite album by Various Artists", () => {
    const favouriteTracks = [1, 2, 3].map((n) => track(`v${n}`, { albumId: aid(1), album: "Now 50", artist: `Band ${n}`, title: `V ${n}` }));
    const favouriteAlbums = [album(99, { title: "Now 50", artist: "Various Artists" })];
    expect(healthOf(lib({ favouriteTracks, favouriteAlbums })).partAlbums.total).toBe(0);
  });

  it("knows a favourite album by any saved track's artist, not only the first", () => {
    const favouriteTracks = [
      track("g1", { albumId: aid(1), album: "Duets", artist: "Guest", title: "G 1" }),
      track("g2", { albumId: aid(1), album: "Duets", artist: "Host", title: "G 2" }),
      track("g3", { albumId: aid(1), album: "Duets", artist: "Host", title: "G 3" }),
    ];
    const favouriteAlbums = [album(99, { title: "Duets", artist: "Host" })];
    expect(healthOf(lib({ favouriteTracks, favouriteAlbums })).partAlbums.total).toBe(0);
  });

  it("lists a compilation that is not a favourite under Various Artists, marked as such and left out of the ids for the fix", () => {
    const favouriteTracks = [
      ...[1, 2, 3].map((n) => track(`w${n}`, { albumId: aid(1), album: "Now 51", artist: `Band ${n}`, title: `W ${n}` })),
      ...three(aid(2), "Giant Steps"),
    ];
    const { partAlbums } = healthOf(lib({ favouriteTracks }));
    expect(partAlbums.items).toEqual([
      { albumId: aid(1), title: "Now 51", artist: "Various Artists", saved: 3, various: true },
      { albumId: aid(2), title: "Giant Steps", artist: "Coltrane", saved: 3 },
    ]);
    expect(partAlbums.albumIds).toEqual([aid(2)]);
  });

  it("keeps the id of every album that is not a compilation for the fix, beyond the 200 shown", () => {
    const favouriteTracks = Array.from({ length: 250 }, (_, a) =>
      [1, 2, 3].map((n) =>
        track(`${a}-${n}`, { albumId: aid(a), album: `Album ${a}`, artist: a % 2 === 0 ? "Coltrane" : `Band ${n}`, title: `T ${a} ${n}` }),
      ),
    ).flat();
    const { partAlbums } = healthOf(lib({ favouriteTracks }));
    expect(partAlbums.total).toBe(250);
    expect(partAlbums.items).toHaveLength(LIST_LIMIT);
    expect(partAlbums.albumIds).toHaveLength(125);
    expect(partAlbums.albumIds).toContain(aid(248));
    expect(partAlbums.albumIds).not.toContain(aid(1));
  });

  it("does not let a favourite album titled only Remastered hide a part album titled Deluxe", () => {
    const favouriteTracks = three(aid(1), "Deluxe");
    const favouriteAlbums = [album(99, { title: "Remastered", artist: "Coltrane" })];
    expect(healthOf(lib({ favouriteTracks, favouriteAlbums })).partAlbums.items).toMatchObject([{ title: "Deluxe" }]);
  });

  it("does not let a same-titled favourite album by an unrelated artist hide this one", () => {
    const favouriteTracks = three(aid(1), "Greatest Hits");
    const favouriteAlbums = [album(99, { title: "Greatest Hits", artist: "Someone Else" })];
    expect(healthOf(lib({ favouriteTracks, favouriteAlbums })).partAlbums.total).toBe(1);
  });
});

describe("artists", () => {
  it("finds favourite artists with nothing saved, by id and by name", () => {
    const favouriteArtists = [artist(1), artist(2, "Nina Simone"), artist(3, "Silent One")];
    const favouriteTracks = [track(1, { artistId: rid(1) }), track(2, { artist: "nina  SIMONE" })];
    const report = healthOf(lib({ favouriteArtists, favouriteTracks }));
    expect(report.quietArtists.items).toEqual([{ id: rid(3), name: "Silent One" }]);
  });

  it("orders quiet artists alphabetically", () => {
    const report = healthOf(lib({ favouriteArtists: [artist(1, "Zed"), artist(2, "Abe")] }));
    expect(report.quietArtists.items.map((a) => a.name)).toEqual(["Abe", "Zed"]);
  });

  it("finds artists with five or more songs who are not followed, and skips Various Artists and blank names", () => {
    const by = (name: string | undefined, n: number, extra: Partial<Track> = {}) =>
      Array.from({ length: n }, (_, i) => track(`${name}${i}`, { artist: name ?? "", title: `${name} ${i}`, ...extra }));
    const favouriteTracks = [
      ...by("Miles", 5, { artistId: rid(7) }),
      ...by("Four", 4),
      ...by("Various Artists", 6),
      ...by("various", 6),
      ...by("VA", 6),
      ...by("", 6),
      ...by("Followed", 6),
      ...by("Plenty", 8),
    ];
    const report = healthOf(lib({ favouriteTracks, favouriteArtists: [artist(1, "followed")] }));
    expect(report.unfollowedArtists.items).toEqual([
      { name: "Plenty", saved: 8 },
      { id: rid(7), name: "Miles", saved: 5 },
    ]);
    expect(report.unfollowedArtists.artistIds).toEqual([rid(7)]);
  });

  it("keeps two artists of one name apart when their tracks carry different ids", () => {
    const by = (id: number, n: number) =>
      Array.from({ length: n }, (_, i) => track(`n${id}-${i}`, { artist: "Nirvana", artistId: rid(id), title: `N${id} ${i}` }));
    const few = healthOf(lib({ favouriteTracks: [...by(1, 3), ...by(2, 2)] }));
    expect(few.unfollowedArtists.total).toBe(0);
    const many = healthOf(lib({ favouriteTracks: [...by(1, 5), ...by(2, 5)] }));
    expect(many.unfollowedArtists.items).toEqual([
      { id: rid(1), name: "Nirvana", saved: 5 },
      { id: rid(2), name: "Nirvana", saved: 5 },
    ]);
    expect(many.unfollowedArtists.artistIds).toEqual([rid(1), rid(2)]);
  });

  it("does not list an artist followed by id, and still lists another of the same name", () => {
    const by = (id: number) =>
      Array.from({ length: 5 }, (_, i) => track(`m${id}-${i}`, { artist: "Nirvana", artistId: rid(id), title: `M${id} ${i}` }));
    const report = healthOf(lib({ favouriteTracks: [...by(1), ...by(2)], favouriteArtists: [artist(1, "Someone")] }));
    expect(report.unfollowedArtists.items).toEqual([{ id: rid(2), name: "Nirvana", saved: 5 }]);
  });

  it("folds an artist's songs that lack an id into the one artist of that name that has an id", () => {
    const favouriteTracks = [
      ...[0, 1, 2].map((i) => track(`f${i}`, { artist: "Nirvana", artistId: rid(1), title: `F ${i}` })),
      ...[3, 4].map((i) => track(`f${i}`, { artist: "nirvana", title: `F ${i}` })),
    ];
    const report = healthOf(lib({ favouriteTracks }));
    expect(report.unfollowedArtists.items).toEqual([{ id: rid(1), name: "Nirvana", saved: 5 }]);
    expect(report.unfollowedArtists.artistIds).toEqual([rid(1)]);
  });

  it("keeps songs that lack an id apart when two artists of that name have ids", () => {
    const by = (id: number | undefined, n: number) =>
      Array.from({ length: n }, (_, i) =>
        track(`k${id ?? "x"}-${i}`, { artist: "Nirvana", ...(id !== undefined && { artistId: rid(id) }), title: `K${id ?? "x"} ${i}` }),
      );
    const report = healthOf(lib({ favouriteTracks: [...by(1, 5), ...by(2, 5), ...by(undefined, 5)] }));
    expect(report.unfollowedArtists.items).toEqual([
      { id: rid(1), name: "Nirvana", saved: 5 },
      { id: rid(2), name: "Nirvana", saved: 5 },
      { name: "Nirvana", saved: 5 },
    ]);
  });

  it("counts an artist's songs across favourites and playlists once each", () => {
    const five = songs(1, 6).map((t) => ({ ...t, artist: "Duo" }));
    const report = healthOf(lib({ favouriteTracks: five, playlists: [playlist(1, five), playlist(2, five.slice(0, 2))] }));
    expect(report.unfollowedArtists.items).toEqual([{ name: "Duo", saved: 5 }]);
    const four = five.slice(0, 4);
    expect(healthOf(lib({ favouriteTracks: four, playlists: [playlist(1, four)] })).unfollowedArtists.total).toBe(0);
  });
});

describe("double albums and empty playlists", () => {
  it("finds an album favourited in two editions", () => {
    const favouriteAlbums = [
      album(1, { title: "Blue Train", artist: "Coltrane", releaseDate: "1958-01-01" }),
      album(2, { title: "Blue Train (Remastered 2012)", artist: "Coltrane", version: "Remastered", releaseDate: "2012-01-01" }),
      album(3, { title: "Other", artist: "Coltrane" }),
    ];
    const report = healthOf(lib({ favouriteAlbums }));
    expect(report.doubleAlbums.items).toEqual([
      {
        title: "Blue Train",
        artist: "Coltrane",
        editions: [
          { albumId: aid(1), releaseDate: "1958-01-01" },
          { albumId: aid(2), version: "Remastered", releaseDate: "2012-01-01" },
        ],
      },
    ]);
  });

  it("does not take two albums of one artist titled only Deluxe and Remastered for two editions", () => {
    const favouriteAlbums = [album(1, { title: "Deluxe", artist: "Coltrane" }), album(2, { title: "Remastered", artist: "Coltrane" })];
    expect(healthOf(lib({ favouriteAlbums })).doubleAlbums.total).toBe(0);
  });

  it("leaves favourite albums without an artist out of the editions", () => {
    const favouriteAlbums = [
      album(1, { title: "Unavailable album", artist: "" }),
      album(2, { title: "Unavailable album", artist: " " }),
    ];
    expect(healthOf(lib({ favouriteAlbums })).doubleAlbums.total).toBe(0);
  });

  it("finds empty playlists", () => {
    const report = healthOf(lib({ playlists: [playlist(1, []), playlist(2, [track(1)])] }));
    expect(report.emptyPlaylists.items).toEqual([{ id: pid(1), name: "List 1" }]);
  });
});

describe("twin playlists", () => {
  it("finds identical and nearly identical playlists, and not ones that merely overlap", () => {
    const base = songs(0, 10);
    const playlists = [
      playlist("a", base),
      playlist("b", base),
      playlist("c", [...base.slice(0, 9), ...songs(100, 101)]),
      playlist("d", [...base.slice(0, 5), ...songs(200, 205)]),
      playlist("e", base.slice(0, 4)),
    ];
    const { twinPlaylists } = healthOf(lib({ playlists }));
    const pairs = twinPlaylists.items.map((p) => [p.a.id, p.b.id, p.shared, p.identical]);
    expect(pairs).toEqual([
      [pid("a"), pid("b"), 10, true],
      [pid("a"), pid("c"), 9, false],
      [pid("b"), pid("c"), 9, false],
    ]);
    expect(twinPlaylists.items[0]!.a.count).toBe(10);
  });

  it("pairs 300 playlists of 30 songs quickly", () => {
    const random = seededRandom(7);
    const pool = songs(0, 3000);
    const playlists = Array.from({ length: 300 }, (_, i) =>
      playlist(i, Array.from({ length: 30 }, () => pool[Math.floor(random() * pool.length)]!)),
    );
    // a handful of twins: playlist 300+k copies playlist k
    for (let k = 0; k < 4; k++) playlists.push(playlist(300 + k, playlists[k]!.tracks));
    const start = performance.now();
    const report = healthOf(lib({ playlists }));
    expect(performance.now() - start).toBeLessThan(500);
    const identical = report.twinPlaylists.items.filter((p) => p.identical);
    expect(identical.length).toBeGreaterThanOrEqual(4);
  });

  it("still finds twins whose songs are in more than 50 playlists", () => {
    const popular = songs(0, 6);
    const playlists = Array.from({ length: 60 }, (_, i) => playlist(i, popular));
    const twins = healthOf(lib({ playlists })).twinPlaylists;
    expect(twins.total).toBe((60 * 59) / 2);
    expect(twins.items[0]).toMatchObject({ shared: 6, identical: true });
  });
});

describe("limits", () => {
  it("caps each list at 200 and keeps the total", () => {
    const playlists = Array.from({ length: 250 }, (_, i) => playlist(i, []));
    const { emptyPlaylists } = healthOf(lib({ playlists }));
    expect(emptyPlaylists.total).toBe(250);
    expect(emptyPlaylists.items).toHaveLength(LIST_LIMIT);
  });

  it("names the followed playlists, at most 200, with their total", () => {
    const followed = Array.from({ length: 250 }, (_, i) => ({ id: pid(i), name: `Theirs ${i}` }));
    const report = healthOf(lib({ followed }));
    expect(report.followed.total).toBe(250);
    expect(report.followed.items).toHaveLength(LIST_LIMIT);
    expect(report.followed.items[0]).toEqual({ id: pid(0), name: "Theirs 0" });
  });

  it("keeps every orphan's id for the fix, beyond the 200 shown", () => {
    const favouriteTracks = songs(0, 250);
    const { orphans } = healthOf(lib({ favouriteTracks }));
    expect(orphans.total).toBe(250);
    expect(orphans.items).toHaveLength(200);
    expect(orphans.trackIds).toHaveLength(250);
  });
});

describe("resolveHealth", () => {
  function client(overrides: Partial<HealthClient> = {}): HealthClient {
    return {
      getFavoriteTracks: vi.fn(async () => []),
      getFavoriteAlbums: vi.fn(async () => []),
      getFavoriteArtists: vi.fn(async () => []),
      getUserPlaylists: vi.fn(async () => []),
      getPlaylistTracks: vi.fn(async () => []),
      getAlbum: vi.fn(async (id: AlbumId) => album(String(id), { id })),
      ...overrides,
    };
  }

  it("reads own playlists only, and names the followed ones", async () => {
    const getPlaylistTracks = vi.fn(async () => [track(1)]);
    const c = client({
      getPlaylistTracks,
      getUserPlaylists: vi.fn(async () => [
        { id: pid(1), name: "Mine", ownerId: uid("me") },
        { id: pid(2), name: "Theirs", ownerId: uid("you") },
        { id: pid(3), name: "Shared", ownerId: uid("you"), isCollaborative: true },
        { id: pid(4), name: "No owner" },
      ]),
    });
    const report = await resolveHealth(c, { owner: uid("me") });
    expect(getPlaylistTracks).toHaveBeenCalledTimes(3);
    expect(getPlaylistTracks).not.toHaveBeenCalledWith(pid(2));
    expect(report.counts).toMatchObject({ playlists: 3, followed: 1 });
    expect(report.followed).toEqual({ total: 1, items: [{ id: pid(2), name: "Theirs" }] });
  });

  it("reads every listed playlist without an owner", async () => {
    const getPlaylistTracks = vi.fn(async () => []);
    await resolveHealth(client({ getPlaylistTracks, getUserPlaylists: async () => [{ id: pid(1), name: "A", ownerId: uid("x") }] }));
    expect(getPlaylistTracks).toHaveBeenCalledTimes(1);
  });

  it("reports a playlist that cannot be read and goes on", async () => {
    const c = client({
      getUserPlaylists: async () => [
        { id: pid(1), name: "Broken" },
        { id: pid(2), name: "Fine" },
      ],
      getPlaylistTracks: async (id) => {
        if (id === pid(1)) throw new Error("boom");
        return [];
      },
    });
    const report = await resolveHealth(c);
    expect(report.unread).toEqual([{ id: pid(1), name: "Broken", error: "boom" }]);
    expect(report.emptyPlaylists.items).toEqual([{ id: pid(2), name: "Fine" }]);
  });

  it("lets a failed favourites read propagate", async () => {
    await expect(resolveHealth(client({ getFavoriteTracks: async () => { throw new Error("down"); } }))).rejects.toThrow("down");
  });

  const manyParts = (count: number) =>
    Array.from({ length: count }, (_, a) =>
      // album a has 3 + (count - a) saved songs, so lower numbers are more saved
      Array.from({ length: 3 + (count - a) }, (_, s) =>
        track(`${a}-${s}`, { albumId: aid(a), album: `Album ${a}`, artist: `Art ${a}`, title: `T ${a}-${s}` }),
      ),
    ).flat();

  it("reads album lengths for the most-saved part albums only, at most 50", async () => {
    const getAlbum = vi.fn(async (id: AlbumId) => album(String(id), { id, trackCount: 20 }));
    const report = await resolveHealth(client({ getAlbum, getFavoriteTracks: async () => manyParts(60) }));
    expect(getAlbum).toHaveBeenCalledTimes(ALBUM_READS);
    expect(getAlbum).toHaveBeenCalledWith(aid(0));
    expect(getAlbum).not.toHaveBeenCalledWith(aid(59));
    expect(report.partAlbums.items[0]!.of).toBe(20);
    expect(report.partAlbums.items[59]!.of).toBeUndefined();
  });

  it("reads a compilation's length too, though the command line does not add it", async () => {
    const getAlbum = vi.fn(async (id: AlbumId) => album(String(id), { id, trackCount: 20 }));
    const favouriteTracks = [1, 2, 3].map((n) => track(`w${n}`, { albumId: aid(1), album: "Now 51", artist: `Band ${n}`, title: `W ${n}` }));
    const report = await resolveHealth(client({ getAlbum, getFavoriteTracks: async () => favouriteTracks }));
    expect(getAlbum).toHaveBeenCalledWith(aid(1));
    expect(report.partAlbums.items[0]).toMatchObject({ various: true, of: 20 });
  });

  it("goes on when an album cannot be read", async () => {
    const getAlbum = vi.fn(async () => {
      throw new Error("gone");
    });
    const report = await resolveHealth(client({ getAlbum, getFavoriteTracks: async () => manyParts(2) }));
    expect(report.partAlbums.total).toBe(2);
    expect(report.partAlbums.items[0]!.of).toBeUndefined();
  });
});

describe("formatHealth", () => {
  it("says what could not be read first, and 'Nothing to tidy here.' where a finding is empty", () => {
    const report = healthOf(lib({ unread: [{ id: pid(1), name: "Broken", error: "boom" }] }));
    const text = formatHealth(report);
    expect(text.split("\n")[0]).toBe("1 playlists could not be read; songs only in them may be listed as in no playlist.");
    expect(text).toContain("Nothing to tidy here.");
    expect(formatHealth(healthOf(lib())).split("\n")[0]).not.toContain("could not be read");
  });

  it("says before the orphans that followed playlists were not read", () => {
    const one = healthOf(lib({ followed: [{ id: pid(1), name: "Theirs" }], favouriteTracks: [track(1)] }));
    const text = formatHealth(one);
    const line = "1 playlist you follow was not read; songs only in it are listed as in no playlist.";
    expect(text).toContain(line);
    expect(text.indexOf(line)).toBeLessThan(text.indexOf(HEALTH_TITLES.orphans));
    expect(formatFinding(one, "orphans").split("\n")[0]).toBe(line);
    const two = healthOf(lib({ followed: [{ id: pid(1), name: "A" }, { id: pid(2), name: "B" }] }));
    expect(formatFinding(two, "orphans").split("\n")[0]).toBe(
      "2 playlists you follow were not read; songs only in them are listed as in no playlist.",
    );
    expect(formatHealth(healthOf(lib()))).not.toContain("not read");
  });

  it("heads each finding with the title the page uses", () => {
    const text = formatHealth(healthOf(lib()));
    for (const title of Object.values(HEALTH_TITLES)) expect(text).toContain(`${title} (0)`);
    expect(HEALTH_TITLES).toEqual({
      orphans: "Favourite songs in no playlist",
      partAlbums: "Albums with 3 or more favourite songs, not favourited",
      quietArtists: "Artists you follow with nothing saved",
      unfollowedArtists: "Artists you save a lot but do not follow",
      doubleAlbums: "Albums favourited in two editions",
      emptyPlaylists: "Empty playlists",
      twinPlaylists: "Playlists that are nearly the same",
    });
  });

  it("keeps the titles in a module that imports nothing, so the page may import it", () => {
    const source = readFileSync(new URL("./health-titles.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^\s*(import|export .* from)\b/m);
  });

  it("shows ten lines of a long finding and says how many more", () => {
    const text = formatHealth(healthOf(lib({ favouriteTracks: songs(0, 25) })));
    expect(text).toContain("... and 15 more");
  });
});

describe("commitHealth", () => {
  function fixClient(have: { albums?: AlbumId[]; artists?: ArtistId[] } = {}, name: "qobuz" | "tidal" = "qobuz") {
    return {
      name,
      getFavoriteAlbums: vi.fn(async () => (have.albums ?? []).map((id) => ({ id }))),
      getFavoriteArtists: vi.fn(async () => (have.artists ?? []).map((id) => ({ id }))),
      addFavoriteAlbums: vi.fn(async (_ids: readonly AlbumId[]) => {}),
      addFavoriteArtists: vi.fn(async (_ids: readonly ArtistId[]) => {}),
    } satisfies HealthFixClient;
  }

  it("adds only the albums that are not already favourite, in one call", async () => {
    const client = fixClient({ albums: [aid(2)] });
    const out = await commitHealth(client, { type: "favourite-albums", albumIds: [aid(1), aid(2), aid(3), aid(1)] });
    expect(out).toEqual({ added: 2 });
    expect(client.addFavoriteAlbums).toHaveBeenCalledTimes(1);
    expect(client.addFavoriteAlbums).toHaveBeenCalledWith([aid(1), aid(3)]);
  });

  it("follows only the artists not already followed", async () => {
    const client = fixClient({ artists: [rid(1)] });
    const out = await commitHealth(client, { type: "follow-artists", artistIds: [rid(1), rid(2)] });
    expect(out).toEqual({ added: 1 });
    expect(client.addFavoriteArtists).toHaveBeenCalledWith([rid(2)]);
  });

  it("makes no write when everything is already there", async () => {
    const client = fixClient({ albums: [aid(1)] });
    expect(await commitHealth(client, { type: "favourite-albums", albumIds: [aid(1)] })).toEqual({ added: 0 });
    expect(client.addFavoriteAlbums).not.toHaveBeenCalled();
  });

  it("refuses an empty list, 501 ids, and an id of another service, before any read or write", async () => {
    const client = fixClient();
    await expect(commitHealth(client, { type: "favourite-albums", albumIds: [] })).rejects.toThrow("Nothing to add.");
    const many = Array.from({ length: 501 }, (_, i) => aid(i));
    await expect(commitHealth(client, { type: "favourite-albums", albumIds: many })).rejects.toThrow(
      "Too many at once (the most is 500).",
    );
    await expect(
      commitHealth(client, { type: "follow-artists", artistIds: [rid(1), "tidal:5" as ArtistId] }),
    ).rejects.toThrow("tidal:5 is not on Qobuz");
    expect(client.getFavoriteAlbums).not.toHaveBeenCalled();
    expect(client.getFavoriteArtists).not.toHaveBeenCalled();
    expect(client.addFavoriteAlbums).not.toHaveBeenCalled();
    expect(client.addFavoriteArtists).not.toHaveBeenCalled();
  });

  it("accepts exactly 500 ids", async () => {
    const client = fixClient();
    const ids = Array.from({ length: 500 }, (_, i) => aid(i));
    expect(await commitHealth(client, { type: "favourite-albums", albumIds: ids })).toEqual({ added: 500 });
  });
});

describe("formatFinding", () => {
  it("prints one finding's heading with its total and its lines", () => {
    const report = healthOf(
      lib({
        playlists: [playlist(1, [])],
        favouriteTracks: [track(1), track(2)],
      }),
    );
    const text = formatFinding(report, "orphans");
    expect(text).toContain("Favourite songs in no playlist (2)");
    expect(text).toContain("Artist 1 - Song 1");
    expect(text).not.toContain("Empty playlists");
    expect(formatHealth(report)).toContain(text);
  });

  it("says there is nothing to tidy for an empty finding", () => {
    expect(formatFinding(healthOf(lib()), "partAlbums")).toBe(
      "Albums with 3 or more favourite songs, not favourited (0)\n  Nothing to tidy here.",
    );
  });
});

describe("commitHealthAll", () => {
  function fixClient(failOnCall?: number) {
    let calls = 0;
    return {
      name: "qobuz" as const,
      getFavoriteAlbums: vi.fn(async () => [] as { id: AlbumId }[]),
      getFavoriteArtists: vi.fn(async () => [] as { id: ArtistId }[]),
      addFavoriteAlbums: vi.fn(async (_ids: readonly AlbumId[]) => {
        calls += 1;
        if (calls === failOnCall) throw new Error("boom");
      }),
      addFavoriteArtists: vi.fn(async (_ids: readonly ArtistId[]) => {}),
    } satisfies HealthFixClient;
  }
  const ids = (n: number) => Array.from({ length: n }, (_, i) => aid(i));

  it("refuses an empty list", async () => {
    const client = fixClient();
    await expect(commitHealthAll(client, { type: "favourite-albums", albumIds: [] })).rejects.toThrow("Nothing to add.");
    expect(client.addFavoriteAlbums).not.toHaveBeenCalled();
  });

  it.each([
    [1, [1]],
    [500, [500]],
    [501, [500, 1]],
    [1200, [500, 500, 200]],
  ])("sends %i ids in batches of 500 and adds up what each added", async (n, batches) => {
    const client = fixClient();
    expect(await commitHealthAll(client, { type: "favourite-albums", albumIds: ids(n) })).toEqual({ added: n });
    expect(client.addFavoriteAlbums.mock.calls.map(([sent]) => sent.length)).toEqual(batches);
    expect(client.addFavoriteAlbums.mock.calls.flatMap(([sent]) => sent)).toEqual(ids(n));
  });

  it("follows artists in batches too", async () => {
    const client = fixClient();
    const artistIds = Array.from({ length: 501 }, (_, i) => rid(i));
    expect(await commitHealthAll(client, { type: "follow-artists", artistIds })).toEqual({ added: 501 });
    expect(client.addFavoriteArtists).toHaveBeenCalledTimes(2);
  });

  it("stops at a batch that fails and says how many were added before it", async () => {
    const client = fixClient(2);
    await expect(commitHealthAll(client, { type: "favourite-albums", albumIds: ids(1200) })).rejects.toThrow(
      "Added 500 before this failed: boom",
    );
    expect(client.addFavoriteAlbums).toHaveBeenCalledTimes(2);
  });

  it("refuses an id of another service before any write, wherever it is in the list", async () => {
    const client = fixClient();
    const albumIds = [...ids(600), "tidal:5" as AlbumId];
    await expect(commitHealthAll(client, { type: "favourite-albums", albumIds })).rejects.toThrow("tidal:5 is not on Qobuz");
    expect(client.addFavoriteAlbums).not.toHaveBeenCalled();
  });
});

describe("formatFixPlan and formatFixResult", () => {
  const unread = [{ id: pid(9), name: "Locked", error: "403" }];
  const unreadText = "1 playlists could not be read; songs only in them may be listed as in no playlist.";
  const compilation = [1, 2, 3].map((n) => track(`w${n}`, { albumId: aid(1), album: "Now 51", artist: `Band ${n}`, title: `W ${n}` }));
  const another = [1, 2, 3].map((n) => track(`y${n}`, { albumId: aid(3), album: "Now 52", artist: `Band ${n}`, title: `Y ${n}` }));
  const own = [1, 2, 3].map((n) => track(`g${n}`, { albumId: aid(2), album: "Giant Steps", artist: "Coltrane", title: `G ${n}` }));

  it("says in the dry run of the orphans playlist that nothing would be created while a playlist cannot be read", () => {
    const report = healthOf(lib({ favouriteTracks: [track(1)], unread }));
    const text = formatFixPlan(report, "orphans-playlist", false);
    expect(text.split("\n")[0]).toBe(unreadText);
    expect(text).toContain(formatFinding(report, "orphans"));
    expect(text).toContain("(dry run -- pass --apply to create the playlist)");
    expect(text).toContain("With --apply nothing would be created until every playlist can be read.");
    expect(formatFixPlan(healthOf(lib({ favouriteTracks: [track(1)] })), "orphans-playlist", false)).not.toContain("could not be read");
  });

  it("names the unread playlists' count in the dry run of the other fixes too", () => {
    const report = healthOf(lib({ favouriteTracks: own, unread }));
    const text = formatFixPlan(report, "favourite-albums", false);
    expect(text.split("\n")[0]).toBe(unreadText);
    expect(text).toContain("(dry run -- pass --apply to add these albums to your favourites)");
    expect(text).not.toContain("With --apply nothing would be created");
    expect(formatFixPlan(report, "follow-artists", false).split("\n")[0]).toBe(unreadText);
  });

  it("says nothing to add when the fix has no ids", () => {
    expect(formatFixPlan(healthOf(lib()), "follow-artists", false).endsWith("Nothing to add.")).toBe(true);
    expect(formatFixPlan(healthOf(lib()), "follow-artists", false)).not.toContain("dry run");
  });

  it("says the compilations are left out, in the dry run and in the result", () => {
    const one = healthOf(lib({ favouriteTracks: [...compilation, ...own] }));
    const singular = "1 compilation is listed but not added from the command line.";
    expect(formatFixPlan(one, "favourite-albums", false)).toContain(singular);
    expect(formatFixPlan(one, "favourite-albums", true)).not.toContain(singular);
    expect(formatFixPlan(one, "favourite-albums", true)).not.toContain("dry run");
    expect(formatFixResult(one, "favourite-albums", 1)).toBe(`Added 1 album to your favourites.\n\n${singular}`);
    const two = healthOf(lib({ favouriteTracks: [...compilation, ...another, ...own] }));
    expect(formatFixPlan(two, "favourite-albums", false)).toContain(
      "2 compilations are listed but not added from the command line.",
    );
    const none = healthOf(lib({ favouriteTracks: own }));
    expect(formatFixPlan(none, "favourite-albums", false)).not.toContain("compilation");
    expect(formatFixResult(none, "favourite-albums", 1)).toBe("Added 1 album to your favourites.");
  });

  it("words the result of each fix", () => {
    const report = healthOf(lib());
    expect(formatFixResult(report, "favourite-albums", 0)).toBe("Nothing to add.");
    expect(formatFixResult(report, "favourite-albums", 1200)).toBe("Added 1,200 albums to your favourites.");
    expect(formatFixResult(report, "follow-artists", 1)).toBe("Now following 1 artist.");
    expect(formatFixResult(report, "follow-artists", 3)).toBe("Now following 3 artists.");
  });
});
