// Reading MusicBrainz's ws/2 JSON replies (fmt=json).

import { sourceError, type SourceErrorKind } from "../sources/errors.js";

export interface MbRecording { id: string; title: string; artist: string }
export interface MbArtist { id: string; name: string }

function fail(kind: SourceErrorKind): never {
  throw sourceError("musicbrainz", kind);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The body of a good reply. a 4xx other than 401, 403 and 429 is "not known"; busy and slow-down are retried by the helper; a 5xx is unavailable. */
export function checkReply(status: number, body: unknown): Record<string, unknown> {
  if (status === 429 || status === 503) fail("rate-limited");
  if (status === 401 || status === 403) fail("bad-credentials"); // not retried
  if (status >= 500) fail("unavailable");
  if (status >= 400) fail("not-found"); // 404, and a 400 for a query it cannot read: not known, never retried
  if (!isObject(body)) fail("unavailable");
  return body;
}

/** The credited artist as printed: each credit's name followed by its join phrase. */
export function creditPhrase(credits: unknown): string {
  if (!Array.isArray(credits)) return "";
  return credits
    .map((c) => (isObject(c) ? text(c["name"]) + (typeof c["joinphrase"] === "string" ? c["joinphrase"] : "") : ""))
    .join("")
    .trim();
}

function recordings(value: unknown): MbRecording[] {
  if (!Array.isArray(value)) return [];
  const out: MbRecording[] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    const id = text(item["id"]);
    const title = text(item["title"]);
    if (id === "" || title === "") continue;
    out.push({ id, title, artist: creditPhrase(item["artist-credit"]) });
  }
  return out;
}

/** `/isrc/<ISRC>` and `/recording?query=` both answer a `recordings` list. */
export function parseRecordings(body: Record<string, unknown>): MbRecording[] {
  return recordings(body["recordings"]);
}

export function parseArtists(body: Record<string, unknown>): MbArtist[] {
  const list = body["artists"];
  if (!Array.isArray(list)) return [];
  const out: MbArtist[] = [];
  for (const item of list) {
    if (!isObject(item)) continue;
    const id = text(item["id"]);
    const name = text(item["name"]);
    if (id !== "" && name !== "") out.push({ id, name });
  }
  return out;
}
