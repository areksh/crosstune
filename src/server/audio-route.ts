/**
 * `GET /audio/<ticket>`: the decision (status, headers, which bytes) for the
 * page's <audio> element. `http.ts` only writes it. The page names a ticket,
 * never a song or a Qobuz address.
 */

import { PlaybackError, type QobuzAudio } from "../services/qobuz/audio/qobuz-audio.js";
import { parseRange } from "./byte-range.js";
import type { AudioTickets } from "./audio-tickets.js";
import { hostAllowed } from "./security.js";

export const AUDIO_PREFIX = "/audio/";

export interface PlayerDeps {
  audio(): QobuzAudio | undefined;
  tickets: AudioTickets;
}

export type AudioResponse = {
  status: number;
  headers: Record<string, string>;
  body?: AsyncIterable<Uint8Array>;
};

export interface AudioRequest {
  path: string;
  method: string;
  host?: string;
  range?: string;
  port: number;
}

function plain(status: number, message: string, withBody = true): AudioResponse {
  const bytes = new TextEncoder().encode(message);
  return {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "no-store",
    },
    ...(withBody && {
      body: (async function* () {
        yield bytes;
      })(),
    }),
  };
}

export async function audioResponse(input: AudioRequest, deps: PlayerDeps): Promise<AudioResponse> {
  if (!hostAllowed(input.host, input.port)) return plain(403, "Forbidden");
  if (input.method !== "GET" && input.method !== "HEAD") {
    return { ...plain(405, "Method not allowed"), headers: { Allow: "GET, HEAD" } };
  }
  const head = input.method === "HEAD";
  const entry = deps.tickets.redeem(input.path.slice(AUDIO_PREFIX.length));
  if (entry === undefined) return plain(404, "Not found", !head);
  const audio = deps.audio();
  if (audio === undefined) return plain(503, "Qobuz is not connected", !head);

  let opened;
  try {
    opened = await audio.open(entry.trackId, entry.highest, { legacyOnly: entry.legacyOnly });
  } catch (error) {
    if (error instanceof PlaybackError) {
      return plain(error.kind === "failed" ? 502 : 422, error.message, !head);
    }
    return plain(502, "Qobuz could not be read", !head);
  }

  const range = parseRange(input.range, opened.size);
  const base = {
    "Accept-Ranges": "bytes",
    "Content-Type": opened.contentType,
    "Cache-Control": "no-store",
    "X-Audio-Format": opened.label,
  };
  if (range === "unsatisfiable") {
    return { status: 416, headers: { ...base, "Content-Range": `bytes */${opened.size}` } };
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? opened.size - 1;
  const headers: Record<string, string> = {
    ...base,
    "Content-Length": String(opened.size === 0 ? 0 : end - start + 1),
    ...(range !== undefined && { "Content-Range": `bytes ${start}-${end}/${opened.size}` }),
  };
  const status = range === undefined ? 200 : 206;
  if (head || opened.size === 0) return { status, headers };
  return { status, headers, body: audio.read(opened, start, end) };
}
