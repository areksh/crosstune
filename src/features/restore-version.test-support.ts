/**
 * Test support (not shipped): a Spotify account in memory behind the real
 * service, a store of versions, and a client that counts what it is asked.
 * A playlist is written as its songs' letters, "abac".
 */

import { tagId, type PlaylistId, type TrackId } from "../services/ids.js";
import { SpotifyClient } from "../services/spotify/client.js";
import { FakeSpotify } from "../services/spotify/fake-spotify.test-support.js";
import { SpotifyService } from "../services/spotify/service.js";
import { type MemoryStore } from "../snapshots/capture.test-support.js";
import type { ListHistory, ListKey, SongInfo, Version } from "../snapshots/model.js";
import type { RestoreClient } from "./restore-version.js";

export const T1 = "2026-03-02T05:00:00.000Z";
export const T2 = "2026-03-03T05:00:00.000Z";
export const t = (letter: string): TrackId => tagId<TrackId>("spotify", letter);
export const ids = (letters: string): string[] => [...letters].map((letter) => t(letter));
export const infoOf = (letter: string): SongInfo => ({ title: `Song ${letter}`, artist: "Artist", isrc: isrcOf(letter) });
export const isrcOf = (letter: string): string => `GBAAA00000${letter.charCodeAt(0).toString().padStart(2, "0")}`;

export async function world(playlists: Record<string, string> = {}, letters = "abcdefg") {
  const fake = new FakeSpotify();
  fake.artists.set("ar", "Artist");
  for (const letter of letters) {
    fake.addTrack(letter, { name: `Song ${letter}`, artists: ["ar"], isrc: isrcOf(letter) });
  }
  for (const [name, songs] of Object.entries(playlists)) {
    fake.seedPlaylist(name, [...songs].map((letter) => `spotify:track:${letter}`), { name: "Mix" });
  }
  const service = new SpotifyService(new SpotifyClient({ tokens: fake.tokens, fetchImpl: fake.fetchImpl, sleep: async () => {} }));
  await service.load();
  const now = (name: string): string => fake.uris(name).map((uri) => uri!.split(":")[2]).join("");
  return { fake, service: service as RestoreClient, now };
}

export const playlistKey = (name: string): ListKey => ({ service: "spotify", kind: "playlist", id: tagId<PlaylistId>("spotify", name) });

export function keep(store: MemoryStore, key: ListKey, versions: { at?: string; name?: string; letters?: string; deleted?: true }[], more: Partial<ListHistory> = {}): void {
  const songs: Record<string, SongInfo> = {};
  const kept: Version[] = versions.map((version, i) => {
    for (const letter of version.letters ?? "") {
      songs[t(letter)] = infoOf(letter);
    }
    return {
      at: version.at ?? `2026-03-0${i + 1}T05:00:00.000Z`,
      name: version.name ?? "Mix",
      ids: ids(version.letters ?? ""),
      ...(version.deleted === true && { deleted: true as const }),
    };
  });
  store.save({ key, versions: kept, songs, ...more });
}

/** The service with the writes that were asked of it counted. */
export function counting(service: RestoreClient, fail: Partial<Record<keyof RestoreClient, Error>> = {}) {
  const calls: string[] = [];
  const proxy = new Proxy(service, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]) => {
        calls.push(String(property));
        const error = fail[property as keyof RestoreClient];
        if (error !== undefined) {
          throw error;
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as RestoreClient;
  return { client: proxy, calls };
}

export const WRITES = ["createPlaylist", "updatePlaylist", "deletePlaylist", "addTracksToPlaylist", "removeTracksFromPlaylist", "movePlaylistTracks", "addFavoriteTracks", "removeFavoriteTracks"];
export const wrote = (calls: string[]): string[] => calls.filter((call) => WRITES.includes(call));

/** The service, with `change` made once, right after the first songs are added to a playlist: somebody else editing meanwhile. */
export function changedAfterAdd(service: RestoreClient, change: () => void | Promise<void>): RestoreClient {
  let done = false;
  return new Proxy(service, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== "function") {
        return value;
      }
      if (property !== "addTracksToPlaylist") {
        return (value as (...a: unknown[]) => unknown).bind(target);
      }
      return async (...args: unknown[]) => {
        await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        if (!done) {
          done = true;
          await change();
        }
      };
    },
  }) as RestoreClient;
}

/** The service, whose `method` fails on its `nth` call (1-based) and on no other. */
export function failingOnCall(service: RestoreClient, method: keyof RestoreClient, nth: number, error = new Error(`${String(method)} failed`)): RestoreClient {
  let calls = 0;
  return new Proxy(service, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== "function") {
        return value;
      }
      if (property !== method) {
        return (value as (...a: unknown[]) => unknown).bind(target);
      }
      return (...args: unknown[]) => {
        calls += 1;
        if (calls === nth) {
          throw error;
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as RestoreClient;
}
