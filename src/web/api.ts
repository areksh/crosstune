/**
 * Shared API client for the frontend.
 *
 * Every call goes to the local server (never to Qobuz directly) and carries the
 * per-run nonce injected into the page, which the server requires. This is the
 * one place that knows the transport; views deal in typed requests/responses.
 *
 * A call that names no service waits until the page knows its own (the
 * settings and the accounts read at start, src/web/service.ts), so that a view
 * loading at start asks for the service the page settles on.
 */

import type { AlbumId, ArtistId, EntryId, PlaylistId, TrackId } from "../services/ids.js";
import { waitsForService } from "../ui/working-service.js";
import { isWriteRequest } from "../ui/writes.js";
import { chosenService, servicesKnown, type Choice } from "./service.js";

export interface Artist {
  id: ArtistId;
  name: string;
}

export interface Track {
  id: TrackId;
  title: string;
  version?: string;
  discNumber?: number;
  artist?: string;
  album?: string;
  albumId?: AlbumId;
  artistId?: ArtistId;
  /** False when the service says the song cannot be streamed. */
  streamable?: boolean;
  isrc?: string;
  playlistTrackId?: EntryId;
  bitDepth?: number;
  samplingRate?: number;
  releaseDate?: string;
  /** Album cover URL on Qobuz's image server; loaded only if artwork is on. */
  image?: string;
  /** Length in seconds, when known. */
  duration?: number;
}

/**
 * Why the server excluded a track: a filter, or a plan option (already a
 * favourite, or a later copy of a song) -- see src/features/track-filter.ts.
 */
export type Exclusion =
  | { kind: "track"; term: string; standing?: true }
  | { kind: "album"; term: string; standing?: true }
  | { kind: "artist"; term: string; standing?: true }
  | { kind: "disc"; disc: number }
  | { kind: "favourite" }
  | { kind: "repeat"; of: string };

/**
 * A track the filter excluded from an artist's top tracks, with `position`: its
 * index among the listed tracks (kept and excluded, most popular first).
 */
export interface ExcludedTrack {
  track: Track;
  exclusion: Exclusion;
  position: number;
}

/** The filter sent with playlist requests; the server validates it. */
export interface FilterInput {
  excludeTracks: string[];
  excludeAlbums: string[];
  excludeArtists: string[];
  discs?: string;
  /** Set the never-list aside for this request. */
  ignoreNever?: boolean;
}

export interface Album {
  id: AlbumId;
  title: string;
  artist: string;
  version?: string;
  releaseDate?: string;
  bitDepth?: number;
  samplingRate?: number;
  hires?: boolean;
  trackCount?: number;
  /** Cover URL on Qobuz's image server; loaded only if artwork is on. */
  image?: string;
}

export interface Playlist {
  id: PlaylistId;
  name: string;
  trackCount?: number;
}

const nonce =
  document.querySelector('meta[name="crosstune-nonce"]')?.getAttribute("content") ??
  "";

/** What every request carries: the page's nonce, and the service it is on. */
function baseHeaders(on: Choice | undefined = chosenService()): Record<string, string> {
  const service = on;
  return { "X-Crosstune-Nonce": nonce, ...(service !== undefined && { "X-Music-Service": service }) };
}

/** Changes sent and not yet answered (see src/ui/writes.ts). */
let inFlight = 0;

/** How many changes are being written now: a reload would hide how they end. */
export function writesInFlight(): number {
  return inFlight;
}

/** Call a local API route, returning the parsed JSON or throwing on error. */
export async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  /** The service to work on, when it is not the one the page is on. */
  on?: Choice,
): Promise<T> {
  if (waitsForService(method, path, on)) {
    await servicesKnown();
  }
  const headers = baseHeaders(on);
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const writing = isWriteRequest(method, path, body);
  if (writing) {
    inFlight += 1;
    // Sent: what was read before it may be stale from now on.
    for (const listener of writeListeners) {
      listener();
    }
  }
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } finally {
    if (writing) {
      inFlight -= 1;
      for (const listener of writeListeners) {
        listener();
      }
    }
  }
  const data: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      isRecord(data) && typeof data["error"] === "string"
        ? data["error"]
        : `HTTP ${response.status}`;
    const code = isRecord(data) && typeof data["code"] === "string" ? data["code"] : undefined;
    throw Object.assign(new Error(message), { status: response.status }, code === undefined ? {} : { code });
  }
  return data as T;
}

const writeListeners: Array<() => void> = [];

/** Calls `listener` after every write the page sends, whether or not it went through. */
export function onWrite(listener: () => void): void {
  writeListeners.push(listener);
}

/**
 * Call a local API route that answers with a file (such as a zip), returning
 * its bytes and the filename from the attachment header; an error response is
 * JSON as usual and throws.
 */
export async function apiDownload(
  method: string,
  path: string,
  body: unknown,
  fallbackName: string,
): Promise<{ filename: string; blob: Blob }> {
  if (waitsForService(method, path, undefined)) {
    await servicesKnown();
  }
  const response = await fetch(path, {
    method,
    headers: { ...baseHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => ({}));
    throw new Error(
      isRecord(data) && typeof data["error"] === "string"
        ? data["error"]
        : `HTTP ${response.status}`,
    );
  }
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? fallbackName;
  return { filename, blob: await response.blob() };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export interface PlayerConfig {
  available: boolean;
  previewStartSeconds: number;
  previewLengthSeconds: number;
  previewCount: number;
  previewEverySeconds: number;
}

export interface PlayerTicket {
  /** `/audio/<ticket>`: the only address the page ever gets for a song. */
  url: string;
  format: {
    label: string;
    contentType: string;
    bitDepth?: number;
    samplingRate?: number;
    path: string;
  };
}

/** Playback is Qobuz's whatever tab the page is on, so these never wait for the page's service. */
export function playerConfig(): Promise<PlayerConfig> {
  return api<PlayerConfig>("GET", "/api/player/config", undefined, "qobuz");
}

export function playerTicket(trackId: TrackId, best?: boolean): Promise<PlayerTicket> {
  return api<PlayerTicket>("POST", "/api/player/ticket", { trackId, ...(best === true && { best: true }) }, "qobuz");
}

/**
 * A ticket's whole song, for Compare: `onProgress` gets the bytes so far and
 * the total (0 when the server did not say). Into one buffer of the announced
 * size when there is one, so the song is not held twice while it arrives.
 */
export async function fetchAudio(
  url: string,
  onProgress: (received: number, total: number) => void,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const response = await fetch(url, { headers: baseHeaders("qobuz"), signal });
  if (!response.ok || response.body === null) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`The song could not be downloaded (HTTP ${response.status})`);
  }
  const total = Number(response.headers.get("Content-Length") ?? 0) || 0;
  const reader = response.body.getReader();
  let whole = new Uint8Array(total);
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > whole.length) {
      const grown = new Uint8Array(Math.max(whole.length * 2, received + value.length));
      grown.set(whole.subarray(0, received));
      whole = grown;
    }
    whole.set(value, received);
    received += value.length;
    onProgress(received, total);
  }
  return received === whole.length ? whole : whole.slice(0, received);
}
