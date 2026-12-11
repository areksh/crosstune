/**
 * Where a service's similar artists come from (settings: "Similar artists
 * from"): the service itself, another connected one, or Last.fm. The chosen
 * source answers alone: when it fails or is not there, that is the error --
 * nothing falls back to another (what is written unseen must not change
 * source silently). Artists of another source are found back on this service
 * by exact name, and not at all when several share it (ADR-0012).
 */

import type { SimilarArtists } from "../sources/capabilities.js";
import type { SimilarFrom } from "../settings/model.js";
import { labelOf, ServiceError } from "./errors.js";
import { mapWithConcurrency } from "../features/concurrency.js";
import type { MatchMemory } from "../features/match.js";
import { fillGaps, onlyNamed } from "./gap-filler.js";
import type { ArtistId } from "./ids.js";
import type { ServiceName } from "./names.js";
import type { Artist } from "./model.js";
import type { Capabilities, MusicService } from "./service.js";

export interface SimilarSources {
  /** The connected, gap-filled services. */
  donors(): readonly MusicService[];
  /** undefined: Last.fm is off. */
  lastfm(): SimilarArtists | undefined;
}

/** The most names asked of another source: a walk asks for hundreds, and each is a search here. */
export const SIMILAR_NAMES_MAX = 50;
/** Searches here at a time when finding those names. */
const SEARCHES_AT_ONCE = 4;

const LASTFM_OFF = "Last.fm is off. Turn it on in Settings to take similar artists from it.";
const LISTENBRAINZ_OFF = "ListenBrainz is off. Turn it on in Settings to take similar artists from it.";

/** `service` with getSimilarArtists answered from `from()`; "service" leaves it as it is. */
export function withSimilarSource(service: MusicService, from: () => SimilarFrom, sources: SimilarSources): MusicService {
  const donorNamed = (name: "qobuz" | "tidal"): MusicService | undefined => sources.donors().find((donor) => donor.name === name);
  const notConnected = (name: "qobuz" | "tidal"): ServiceError =>
    new ServiceError(service.name, "not-connected", `Connect ${labelOf(name)} to take similar artists from it.`);

  /** Each name found back on this service: exactly one artist called that; each once, never the seed itself. */
  const foundHere = async (names: readonly string[], seed: ArtistId): Promise<Artist[]> => {
    const found = await mapWithConcurrency(names, SEARCHES_AT_ONCE, async (name) => onlyNamed(await service.searchArtists(name, 10), name));
    const unique = new Map<ArtistId, Artist>();
    for (const artist of found) {
      if (artist !== undefined && artist.id !== seed && !unique.has(artist.id)) {
        unique.set(artist.id, artist);
      }
    }
    return [...unique.values()];
  };

  const getSimilarArtists = async (artistId: ArtistId, limit: number): Promise<Artist[]> => {
    const source = from();
    if (source === "service" || source === service.name) {
      return service.getSimilarArtists(artistId, limit);
    }
    if (source === "listenbrainz") {
      // Wired in a later task: until then an off source, ending a walk at once.
      throw new ServiceError(service.name, "not-connected", LISTENBRAINZ_OFF);
    }
    if (source === "lastfm") {
      const lastfm = sources.lastfm();
      if (lastfm === undefined) {
        // Not connected, as a donor that is not: it ends a walk at once, not artist by artist.
        throw new ServiceError(service.name, "not-connected", LASTFM_OFF);
      }
      const { name } = await service.getArtist(artistId);
      const similar = await lastfm.similarArtists(name, Math.min(limit, SIMILAR_NAMES_MAX));
      return similar === undefined ? [] : foundHere(similar.map((one) => one.name), artistId);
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
    const theirs = await donor.getSimilarArtists(there.id, Math.min(limit, SIMILAR_NAMES_MAX));
    return foundHere(theirs.map((one) => one.name), artistId);
  };

  const capabilities = (): Capabilities => {
    const source = from();
    if (source === "service" || source === service.name) {
      return service.capabilities;
    }
    if (source === "listenbrainz") {
      return { ...service.capabilities, similarArtists: { ok: false, reason: LISTENBRAINZ_OFF } };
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

/**
 * A per-request choice of source over `service` (what a page's service is: a
 * routed view of the hub, whose similar artists already follow the saved
 * default). Similar artists and their capability come from `base(service)`, the
 * same service below the saved-default wrapper, so the request's `from` is
 * never overridden by the saved one; everything else is `service`'s own.
 */
export function similarVia(
  base: (service: MusicService) => MusicService,
  sources: SimilarSources,
): (service: MusicService, from: SimilarFrom) => MusicService {
  return (service, from) => {
    const chosen = withSimilarSource(base(service), () => from, sources);
    return new Proxy(service, {
      get(target, property, receiver) {
        if (property === "capabilities" || property === "getSimilarArtists") {
          return Reflect.get(chosen, property);
        }
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    });
  };
}

export interface SimilarLayers {
  /** A newly connected service, gap-filled and under the saved default: what the hub holds (before recording). */
  wrap(service: MusicService): MusicService;
  /** A request's own choice of source over a page's service: see {@link similarVia}. */
  similarVia: (service: MusicService, from: SimilarFrom) => MusicService;
}

/**
 * The layers each connected service is wrapped in for similar artists, as the
 * connections build them. Below: the service with its gaps filled from the
 * other connected services as they are below the saved default (so a
 * gap-filled service's own answer, and a request's choice, never turn into
 * the saved default's). Above: the saved default, read on every call.
 */
export function similarLayers(options: {
  connected: () => readonly ServiceName[];
  savedFrom: () => SimilarFrom;
  lastfm: () => SimilarArtists | undefined;
  matches: MatchMemory;
}): SimilarLayers {
  /** Each service with its gaps filled, below the saved similar-artist source. */
  const inner = new Map<ServiceName, MusicService>();
  const sources: SimilarSources = {
    donors: () => options.connected().flatMap((name) => inner.get(name) ?? []),
    lastfm: options.lastfm,
  };
  return {
    wrap(service) {
      const filled = fillGaps(service, sources.donors, options.matches);
      inner.set(service.name, filled);
      return withSimilarSource(filled, options.savedFrom, sources);
    },
    similarVia: similarVia((page) => inner.get(page.name) ?? page, sources),
  };
}

/**
 * `read` made safe to call anywhere a service's capabilities are read: an
 * unreadable settings file means "service" (today's behaviour), said once.
 */
export function readableSimilarFrom(read: () => SimilarFrom, warn: (message: string) => void): () => SimilarFrom {
  let said = false;
  return () => {
    try {
      return read();
    } catch {
      if (!said) {
        said = true;
        warn("settings.json could not be read; similar artists come from the service itself.");
      }
      return "service";
    }
  };
}
