/**
 * A backup over each real adapter (on its fake API): a playlist the signed-in
 * user owns is the user's, so its songs are backed up and nothing is listed
 * as only followed. A guard on how each adapter fills `ownerId`.
 */

import { describe, expect, it } from "vitest";

import type { MusicService } from "../services/service.js";
import { FakeQobuz } from "../services/qobuz/fake-qobuz.test-support.js";
import { QobuzService } from "../services/qobuz/service.js";
import { SpotifyClient } from "../services/spotify/client.js";
import { FakeSpotify } from "../services/spotify/fake-spotify.test-support.js";
import { SpotifyService } from "../services/spotify/service.js";
import { TidalClient } from "../services/tidal/client.js";
import { FakeTidal } from "../services/tidal/fake-tidal.test-support.js";
import { TidalService } from "../services/tidal/service.js";
import { buildBackup } from "./import-export.js";

async function qobuz(): Promise<MusicService> {
  const fake = new FakeQobuz();
  fake.seedPlaylist("Mine", [1, 2]);
  Object.assign(fake, { session: { userId: 5, displayName: "Me", subscriptionLabel: "Studio" } });
  return new QobuzService(fake as never);
}

async function tidal(): Promise<MusicService> {
  const fake = new FakeTidal();
  fake.add("artists", "7", { name: "Portishead" });
  fake.addTrack("1");
  fake.addTrack("2");
  fake.seedPlaylist("Mine", [{ type: "tracks", id: "1" }, { type: "tracks", id: "2" }]);
  const service = new TidalService(new TidalClient({ tokens: fake.tokens(), fetchImpl: fake.fetch, sleep: async () => {} }));
  await service.load();
  return service;
}

async function spotify(): Promise<MusicService> {
  const fake = new FakeSpotify();
  fake.artists.set("a1", "Portishead");
  const uris = ["t1", "t2"].map((id) => fake.addTrack(id, { name: `Song ${id}`, artists: ["a1"] }));
  fake.seedPlaylist("p1", uris, { name: "Mine" });
  const service = new SpotifyService(new SpotifyClient({ tokens: fake.tokens, fetchImpl: fake.fetchImpl, sleep: async () => {} }));
  await service.load();
  return service;
}

describe("a backup over each adapter", () => {
  it.each([
    ["qobuz", qobuz],
    ["tidal", tidal],
    ["spotify", spotify],
  ] as const)("backs up a playlist the signed-in %s user owns, with its songs, and follows none", async (_name, make) => {
    const service = await make();
    const owner = service.account()?.id;
    expect(owner).toBeDefined();
    const backup = await buildBackup(service, { owner: owner! });
    expect(backup.playlists.map((playlist) => [playlist.name, playlist.tracks.length])).toEqual([["Mine", 2]]);
    expect(backup.followed ?? []).toEqual([]);
    expect(backup.account).toEqual({ id: String(owner) });
  });
});
