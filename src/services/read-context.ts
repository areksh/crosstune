/**
 * What a read may take from the cache, carried through every layer a service
 * is wrapped in without changing a signature (ADR-0023). By default a
 * playlist's songs are read whole and song details may come from the cache:
 *
 *  - `withSavedPlaylists`: a view that only shows a playlist (opening it,
 *    comparing two) may take its songs from a saved copy the service says is
 *    unchanged. Nothing that writes runs in it, so a write never acts on a copy.
 *  - `withFreshSongs`: a tool that judges whether songs still play (Upgrade,
 *    Library health) reads song details and ISRC lookups fresh.
 */

import { AsyncLocalStorage } from "node:async_hooks";

interface ReadContext {
  savedPlaylists: boolean;
  freshSongs: boolean;
}

const context = new AsyncLocalStorage<ReadContext>();
const current = (): ReadContext => context.getStore() ?? { savedPlaylists: false, freshSongs: false };

export function withSavedPlaylists<T>(fn: () => Promise<T>): Promise<T> {
  return context.run({ ...current(), savedPlaylists: true }, fn);
}

export function withFreshSongs<T>(fn: () => Promise<T>): Promise<T> {
  return context.run({ ...current(), freshSongs: true }, fn);
}

export function usesSavedPlaylists(): boolean {
  return current().savedPlaylists;
}

export function wantsFreshSongs(): boolean {
  return current().freshSongs;
}
