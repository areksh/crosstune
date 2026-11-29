/**
 * Where a service's similar artists come from (settings: "Similar artists
 * from"): the service itself, another connected one, or Last.fm. The chosen
 * source answers alone: when it fails or is not there, that is the error --
 * nothing falls back to another (what is written unseen must not change
 * source silently). Artists of another source are found back on this service
 * by exact name, and not at all when several share it (ADR-0012).
 */

import type { LastfmSimilar } from "../lastfm/client.js";
import type { SimilarFrom } from "../settings/model.js";
import { labelOf, ServiceError } from "./errors.js";
import { onlyNamed } from "./gap-filler.js";
import type { ArtistId } from "./ids.js";
import type { Artist } from "./model.js";
import type { Capabilities, MusicService } from "./service.js";

export interface SimilarSources {
  /** The connected, gap-filled services. */
  donors(): readonly MusicService[];
  /** undefined: Last.fm is off. */
  lastfm(): LastfmSimilar | undefined;
}

const LASTFM_OFF = "Last.fm is off. Turn it on in Settings to take similar artists from it.";

/** `service` with getSimilarArtists answered from `from()`; "service" leaves it as it is. */
export function withSimilarSource(service: MusicService, from: () => SimilarFrom, sources: SimilarSources): MusicService {
  const donorNamed = (name: "qobuz" | "tidal"): MusicService | undefined => sources.donors().find((donor) => donor.name === name);
  const notConnected = (name: "qobuz" | "tidal"): ServiceError =>
    new ServiceError(service.name, "not-connected", `Connect ${labelOf(name)} to take similar artists from it.`);

  /** Each name found back on this service: exactly one artist called that. */
  const foundHere = async (names: readonly string[]): Promise<Artist[]> => {
    const found: Artist[] = [];
    for (const name of names) {
      const here = onlyNamed(await service.searchArtists(name, 10), name);
      if (here !== undefined) {
        found.push(here);
      }
    }
    return found;
  };

  const getSimilarArtists = async (artistId: ArtistId, limit: number): Promise<Artist[]> => {
    const source = from();
    if (source === "service" || source === service.name) {
      return service.getSimilarArtists(artistId, limit);
    }
    if (source === "lastfm") {
      const lastfm = sources.lastfm();
      if (lastfm === undefined) {
        throw new ServiceError(service.name, "unsupported", LASTFM_OFF);
      }
      const { name } = await service.getArtist(artistId);
      const similar = await lastfm.similarArtists(name, limit);
      return similar === undefined ? [] : foundHere(similar.map((one) => one.name));
    }
    const donor = donorNamed(source);
    if (donor === undefined) {
      throw notConnected(source);
    }
    const { name } = await service.getArtist(artistId);
    const there = onlyNamed(await donor.searchArtists(name, 10), name);
    if (there === undefined) {
      return [];
    }
    const theirs = await donor.getSimilarArtists(there.id, limit);
    return foundHere(theirs.map((one) => one.name));
  };

  const capabilities = (): Capabilities => {
    const source = from();
    if (source === "service" || source === service.name) {
      return service.capabilities;
    }
    if (source === "lastfm") {
      return { ...service.capabilities, similarArtists: sources.lastfm() === undefined ? { ok: false, reason: LASTFM_OFF } : { ok: true } };
    }
    const donor = donorNamed(source);
    return {
      ...service.capabilities,
      similarArtists: donor === undefined ? { ok: false, reason: notConnected(source).message } : { ok: true, from: donor.name },
    };
  };

  return new Proxy(service, {
    get(target, property, receiver) {
      if (property === "capabilities") {
        return capabilities();
      }
      if (property === "getSimilarArtists") {
        return getSimilarArtists;
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}
