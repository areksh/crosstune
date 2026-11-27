/** A scriptable client and an in-memory store for the capture tests. */

import type { SnapshotStore } from "../cli/snapshot-store.js";
import type { Album, Artist, Playlist, Track } from "../services/model.js";
import type { AlbumId, ArtistId, PlaylistId, TrackId, UserId } from "../services/ids.js";
import type { ServiceName } from "../services/names.js";
import type { CaptureClient } from "./capture.js";
import type { ListHistory, ListKey } from "./model.js";

export const track = (service: ServiceName, n: number, extra: Partial<Track> = {}): Track => ({
  id: `${service}:t${n}` as TrackId,
  title: `Song ${n}`,
  artist: `Artist ${n}`,
  album: `Album ${n}`,
  isrc: `ISRC${n}`,
  ...extra,
});

export const playlist = (service: ServiceName, n: number, extra: Partial<Playlist> = {}): Playlist => ({
  id: `${service}:p${n}` as PlaylistId,
  name: `Playlist ${n}`,
  ownerId: `${service}:me` as UserId,
  ...extra,
});

export interface FakeClient extends CaptureClient {
  playlists: Playlist[];
  tracks: Record<string, Track[]>;
  favTracks: Track[];
  favAlbums: Album[];
  favArtists: Artist[];
  /** Playlist ids whose tracks cannot be read. */
  failTracksOf: Set<string>;
  failPlaylists: boolean;
  /** Who is signed in, as `account()` says; null for a service that names nobody. */
  accountId: string | null;
  /** Every method name called, in order. */
  calls: string[];
}

export function fakeClient(service: ServiceName, account: string | null = `${service}:me`): FakeClient {
  const client: FakeClient = {
    service,
    playlists: [],
    tracks: {},
    favTracks: [],
    favAlbums: [],
    favArtists: [],
    failTracksOf: new Set(),
    failPlaylists: false,
    accountId: account,
    calls: [],
    account: () => {
      client.calls.push("account");
      return client.accountId === null ? undefined : { id: client.accountId as UserId };
    },
    getUserPlaylists: async () => {
      client.calls.push("getUserPlaylists");
      if (client.failPlaylists) {
        throw new Error("playlists are down");
      }
      return client.playlists;
    },
    getPlaylistTracks: async (id: PlaylistId) => {
      client.calls.push("getPlaylistTracks");
      if (client.failTracksOf.has(id)) {
        throw new Error(`cannot read ${id}`);
      }
      return client.tracks[id] ?? [];
    },
    getFavoriteTracks: async () => {
      client.calls.push("getFavoriteTracks");
      return client.favTracks;
    },
    getFavoriteAlbums: async () => {
      client.calls.push("getFavoriteAlbums");
      return client.favAlbums;
    },
    getFavoriteArtists: async () => {
      client.calls.push("getFavoriteArtists");
      return client.favArtists;
    },
  };
  return client;
}

export const album = (service: ServiceName, n: number): Album => ({ id: `${service}:a${n}` as AlbumId, title: `Album ${n}`, artist: `Artist ${n}` });
export const artist = (service: ServiceName, n: number): Artist => ({ id: `${service}:r${n}` as ArtistId, name: `Artist ${n}` });

export interface MemoryStore extends SnapshotStore {
  saves: number;
  loads: number;
  histories: Map<string, ListHistory>;
}

const textOf = (key: ListKey): string => `${key.service}|${key.kind}|${key.id}`;

export function memoryStore(): MemoryStore {
  const store: MemoryStore = {
    saves: 0,
    loads: 0,
    histories: new Map(),
    load: (key) => {
      store.loads += 1;
      const history = store.histories.get(textOf(key));
      return history === undefined ? undefined : structuredClone(history);
    },
    save: (history) => {
      store.saves += 1;
      store.histories.set(textOf(history.key), structuredClone(history));
    },
    keys: (service) => [...store.histories.values()].map((h) => h.key).filter((key) => service === undefined || key.service === service),
    remove: (key) => void store.histories.delete(textOf(key)),
    removeService: (service) => {
      for (const [text, history] of store.histories) {
        if (history.key.service === service) {
          store.histories.delete(text);
        }
      }
    },
  };
  return store;
}
