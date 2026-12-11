// Reading Last.fm's JSON replies. Its shapes are loose: a one-item list comes
// back as an object, an empty one as "" or a missing key, numbers as strings,
// and an error as { error, message } with HTTP 200.

export interface SimilarTrack { artist: string; title: string; match: number; mbid?: string }
export interface SimilarArtistName { name: string; match: number; mbid?: string }
export interface LastfmUser { username: string; playcount: number }

export type LastfmErrorKind = "bad-key" | "pro-required" | "no-user" | "not-found" | "rate-limited" | "unavailable";

/** Messages are our own fixed sentences: never Last.fm's text, never a URL. */
export class LastfmError extends Error {
  readonly kind: LastfmErrorKind;
  constructor(kind: LastfmErrorKind, message: string) {
    super(message);
    this.name = "LastfmError";
    this.kind = kind;
  }
}

const MESSAGES: Record<LastfmErrorKind, string> = {
  "bad-key": "Last.fm refused the API key.",
  "pro-required": "Last.fm answers this API key only if the account that owns it has Last.fm Pro.",
  "no-user": "Last.fm does not know this user.",
  "not-found": "Last.fm does not know this.",
  "rate-limited": "Last.fm asked us to slow down.",
  unavailable: "Last.fm is not answering just now.",
};

function fail(kind: LastfmErrorKind): never {
  throw new LastfmError(kind, MESSAGES[kind]);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Throws LastfmError for a Last.fm error body; otherwise returns the body. */
export function checkReply(status: number, body: unknown): Record<string, unknown> {
  if (status === 429) fail("rate-limited");
  if (status >= 500) fail("unavailable");
  if (!isObject(body)) fail("unavailable");
  if (body.error !== undefined) {
    switch (Number(body.error)) {
      case 10:
      case 26:
        return fail("bad-key");
      case 33:
        return fail("pro-required");
      case 6:
        return fail("not-found");
      case 29:
        return fail("rate-limited");
      default:
        return fail("unavailable");
    }
  }
  if (status >= 400) fail("unavailable");
  return body;
}

/** An object, an array, "" or nothing, as an array. */
function listOf(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isObject(value)) return [value];
  return [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function matchOf(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function withMbid<T extends object>(item: T, mbid: unknown): T & { mbid?: string } {
  const id = text(mbid);
  return id ? { ...item, mbid: id } : item;
}

export function parseSimilarTracks(body: Record<string, unknown>): SimilarTrack[] {
  const root = body.similartracks;
  const out: SimilarTrack[] = [];
  for (const item of listOf(isObject(root) ? root.track : undefined)) {
    if (!isObject(item)) continue;
    const title = text(item.name);
    const artist = isObject(item.artist) ? text(item.artist.name) : text(item.artist);
    if (!title || !artist) continue;
    out.push(withMbid({ artist, title, match: matchOf(item.match) }, item.mbid));
  }
  return out;
}

export function parseSimilarArtists(body: Record<string, unknown>): SimilarArtistName[] {
  const root = body.similarartists;
  const out: SimilarArtistName[] = [];
  for (const item of listOf(isObject(root) ? root.artist : undefined)) {
    if (!isObject(item)) continue;
    const name = text(item.name);
    if (!name) continue;
    out.push(withMbid({ name, match: matchOf(item.match) }, item.mbid));
  }
  return out;
}

export function parseUser(body: Record<string, unknown>): LastfmUser {
  const user = body.user;
  const username = isObject(user) ? text(user.name) : "";
  if (!isObject(user) || !username) return fail("unavailable");
  const count = Number(user.playcount);
  return { username, playcount: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0 };
}
