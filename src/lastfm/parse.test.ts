import { describe, expect, it } from "vitest";
import { SourceError } from "../sources/errors.js";
import { checkReply, parseSimilarArtists, parseSimilarTracks, parseUser } from "./parse.js";

describe("parseSimilarTracks", () => {
  it("reads a list", () => {
    expect(
      parseSimilarTracks({
        similartracks: {
          track: [{ name: "Teardrop", match: "0.83", mbid: "", artist: { name: "Massive Attack", mbid: "x" } }],
        },
      }),
    ).toEqual([{ artist: "Massive Attack", title: "Teardrop", match: 0.83 }]);
  });
  it("reads a single item given as an object", () => {
    expect(parseSimilarTracks({ similartracks: { track: { name: "A", match: 1, artist: { name: "B" } } } })).toEqual([
      { artist: "B", title: "A", match: 1 },
    ]);
  });
  it.each([{ similartracks: { track: "" } }, { similartracks: {} }, { similartracks: { "#text": "\n" } }, {}])(
    "reads an empty answer %j as no songs",
    (body) => expect(parseSimilarTracks(body)).toEqual([]),
  );
  it("drops items without a name or artist and clamps match to 0..1", () => {
    expect(
      parseSimilarTracks({
        similartracks: {
          track: [
            { name: "", match: 1, artist: { name: "B" } },
            { name: "A", match: 1, artist: {} },
            { name: "A", match: 1 },
            null,
            { name: "High", match: "1.7", artist: { name: "X" } },
            { name: "Bad", match: "x", artist: { name: "X" } },
            { name: "Neg", match: -2, artist: { name: "X" } },
          ],
        },
      }),
    ).toEqual([
      { artist: "X", title: "High", match: 1 },
      { artist: "X", title: "Bad", match: 0 },
      { artist: "X", title: "Neg", match: 0 },
    ]);
  });
  it("keeps a non-empty mbid", () => {
    expect(
      parseSimilarTracks({
        similartracks: {
          track: [
            { name: "A", match: 1, mbid: "abc", artist: { name: "B" } },
            { name: "C", match: 1, mbid: "", artist: { name: "D" } },
          ],
        },
      }),
    ).toEqual([
      { artist: "B", title: "A", match: 1, mbid: "abc" },
      { artist: "D", title: "C", match: 1 },
    ]);
  });
});

describe("parseSimilarArtists", () => {
  it("reads a list", () => {
    expect(
      parseSimilarArtists({ similarartists: { artist: [{ name: "Portishead", match: "0.9", mbid: "" }] } }),
    ).toEqual([{ name: "Portishead", match: 0.9 }]);
  });
  it("reads a single item given as an object", () => {
    expect(parseSimilarArtists({ similarartists: { artist: { name: "A", match: 1 } } })).toEqual([
      { name: "A", match: 1 },
    ]);
  });
  it.each([{ similarartists: { artist: "" } }, { similarartists: {} }, { similarartists: { "#text": "\n" } }])(
    "reads an empty answer %j as no artists",
    (body) => expect(parseSimilarArtists(body)).toEqual([]),
  );
  it("drops items without a name and clamps match to 0..1", () => {
    expect(
      parseSimilarArtists({
        similarartists: {
          artist: [{ match: 1 }, { name: "", match: 1 }, { name: "H", match: "1.7" }, { name: "B", match: "x" }],
        },
      }),
    ).toEqual([
      { name: "H", match: 1 },
      { name: "B", match: 0 },
    ]);
  });
  it("keeps a non-empty mbid", () => {
    expect(
      parseSimilarArtists({
        similarartists: {
          artist: [
            { name: "A", match: 1, mbid: "abc" },
            { name: "B", match: 1, mbid: "" },
          ],
        },
      }),
    ).toEqual([
      { name: "A", match: 1, mbid: "abc" },
      { name: "B", match: 1 },
    ]);
  });
});

describe("parseUser", () => {
  it("reads the name and play count", () => {
    expect(parseUser({ user: { name: "rj", playcount: "1234" } })).toEqual({ username: "rj", playcount: 1234 });
  });
  it("reads a missing play count as 0", () => {
    expect(parseUser({ user: { name: "rj" } })).toEqual({ username: "rj", playcount: 0 });
  });
  it("throws when there is no user", () => {
    expect(() => parseUser({})).toThrow(expect.objectContaining({ kind: "unavailable" }));
  });
});

describe("checkReply", () => {
  it("returns a good body", () => {
    const body = { user: { name: "rj" } };
    expect(checkReply(200, body)).toBe(body);
  });
  it.each([
    [10, "bad-credentials"],
    [26, "bad-credentials"],
    [33, "pro-required"],
    [6, "not-found"],
    [29, "rate-limited"],
    [11, "unavailable"],
    [16, "unavailable"],
  ])("maps Last.fm error %i to %s", (code, kind) => {
    expect(() =>
      checkReply(200, { error: code, message: "Invalid API key - You must be granted a valid key by last.fm" }),
    ).toThrow(expect.objectContaining({ kind }));
  });
  it("maps HTTP 429 and 503 without a body", () => {
    expect(() => checkReply(429, null)).toThrow(expect.objectContaining({ kind: "rate-limited" }));
    expect(() => checkReply(503, undefined)).toThrow(expect.objectContaining({ kind: "unavailable" }));
  });
  it.each([null, "x", 5, [1]])("maps a body that is not an object (%j) to unavailable", (body) => {
    expect(() => checkReply(200, body)).toThrow(expect.objectContaining({ kind: "unavailable" }));
  });
  it("maps an unknown error code to unavailable", () => {
    expect(() => checkReply(200, { error: 99, message: "?" })).toThrow(expect.objectContaining({ kind: "unavailable" }));
  });
  it("maps a 4xx status with a clean body to unavailable, but a 4xx Last.fm error body still wins", () => {
    expect(() => checkReply(403, { message: "Forbidden" })).toThrow(expect.objectContaining({ kind: "unavailable" }));
    expect(() => checkReply(403, { error: 10 })).toThrow(expect.objectContaining({ kind: "bad-credentials" }));
    // Since 2026-12-01 Last.fm answers a key whose owner lacks Pro with HTTP 403 and error 33.
    expect(() => checkReply(403, { error: 33, message: "Pro Required - The owner of this API key must have an active Pro subscription to call this method" }))
      .toThrow(expect.objectContaining({ kind: "pro-required" }));
  });
  it("throws a SourceError", () => {
    expect(() => checkReply(200, { error: 10 })).toThrow(SourceError);
  });
  it("never carries Last.fm's own message", () => {
    for (const code of [10, 6, 29, 11]) {
      try {
        checkReply(200, { error: code, message: "api_key=SECRET http://x/?api_key=SECRET" });
        expect.unreachable();
      } catch (e) {
        expect(String(e)).not.toContain("SECRET");
        expect(String(e)).not.toContain("http");
      }
    }
  });
});
