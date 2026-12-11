// Reading ListenBrainz's replies (labs and the main API).

import type { SimilarArtistName, SimilarTrack } from "../sources/capabilities.js";
import { sourceError, type SourceErrorKind } from "../sources/errors.js";

function fail(kind: SourceErrorKind): never {
  throw sourceError("listenbrainz", kind);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The body of a good reply. 401 and 403 are a refused token (never retried);
 * 429 is slow-down and a 5xx unavailable (both retried by the helper); any
 * other 4xx is "not known".
 */
export function checkReply(status: number, body: unknown): unknown {
  if (status === 401 || status === 403) fail("bad-credentials");
  if (status === 429) fail("rate-limited");
  if (status >= 500) fail("unavailable");
  if (status >= 400) fail("not-found");
  if (body === undefined || body === null) fail("unavailable");
  return body;
}

/** A labs reply: a JSON array, anything else is not an answer. */
export function labsList(body: unknown): Record<string, unknown>[] {
  if (!Array.isArray(body)) fail("unavailable");
  return body.filter(isObject);
}

/** match = score / the best score left once `drop` is removed; best first as sent. */
function normalised<T extends { match: number }>(items: { item: T; score: number }[]): T[] {
  const max = Math.max(0, ...items.map((i) => i.score));
  return items.map(({ item, score }) => ({ ...item, match: max > 0 ? Math.min(1, Math.max(0, score / max)) : 0 }));
}

export function parseSimilarRecordings(list: Record<string, unknown>[], reference: string): SimilarTrack[] {
  const items: { item: SimilarTrack; score: number }[] = [];
  for (const r of list) {
    const mbid = text(r["recording_mbid"]);
    const title = text(r["recording_name"]);
    const artist = text(r["artist_credit_name"]);
    if (mbid === "" || title === "" || artist === "") continue;
    if (mbid === reference || text(r["reference_mbid"]) === mbid) continue;
    const score = typeof r["score"] === "number" ? r["score"] : 0;
    items.push({ item: { artist, title, match: 0, mbid }, score });
  }
  return normalised(items);
}

export function parseSimilarArtists(list: Record<string, unknown>[], reference: string): SimilarArtistName[] {
  const items: { item: SimilarArtistName; score: number }[] = [];
  for (const r of list) {
    const mbid = text(r["artist_mbid"]);
    const name = text(r["name"]);
    if (mbid === "" || name === "") continue;
    if (mbid === reference || text(r["reference_mbid"]) === mbid) continue;
    const score = typeof r["score"] === "number" ? r["score"] : 0;
    items.push({ item: { name, match: 0, mbid }, score });
  }
  return normalised(items);
}

/** What `/1/metadata/lookup/` found: the recording and its credited artist, or undefined (an unknown pair may answer `{}`). */
export function parseLookup(body: unknown): { mbid: string; title: string; artist: string } | undefined {
  if (!isObject(body)) return undefined;
  const mbid = text(body["recording_mbid"]);
  if (mbid === "") return undefined;
  return { mbid, title: text(body["recording_name"]), artist: text(body["artist_credit_name"]) };
}

/** Labs `acr-lookup`: the canonical recording for a pair of names, with the names it was found under. */
export function parseAcrLookup(list: Record<string, unknown>[]): { mbid: string; title: string; artist: string } | undefined {
  const first = list[0];
  if (!first) return undefined;
  const mbid = text(first["recording_mbid"]);
  if (mbid === "") return undefined;
  return { mbid, title: text(first["recording_name"]), artist: text(first["artist_credit_name"]) };
}

/** Labs `recording-mbid-lookup`: the canonical id of a recording, or undefined when the reply has none. */
export function parseCanonical(list: Record<string, unknown>[]): string | undefined {
  const mbid = text(list[0]?.["canonical_recording_mbid"]);
  return mbid === "" ? undefined : mbid;
}

/** `/1/validate-token`: the user name of a valid token; a refused one is bad-credentials. */
export function parseValidation(body: unknown): { user?: string } {
  if (!isObject(body)) fail("unavailable");
  if (body["valid"] !== true) fail("bad-credentials");
  const user = text(body["user_name"]);
  return user === "" ? {} : { user };
}
