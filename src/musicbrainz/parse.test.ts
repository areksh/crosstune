import { describe, expect, it } from "vitest";

import { SourceError } from "../sources/errors.js";
import { checkReply, creditPhrase, parseArtists, parseRecordings } from "./parse.js";

const isrcBody = {
  isrc: "GBAYE9200070",
  recordings: [
    { id: "r1", title: "Creep", "artist-credit": [{ name: "Radiohead", joinphrase: "", artist: { id: "a1", name: "Radiohead" } }] },
    { id: "r2", title: "Creep", "artist-credit": [{ name: "A", joinphrase: " & ", artist: {} }, { name: "B", joinphrase: "", artist: {} }] },
    { title: "no id" },
  ],
};

describe("musicbrainz parse", () => {
  it("reads recordings with their credit phrase, skipping malformed ones", () =>
    expect(parseRecordings(isrcBody)).toEqual([
      { id: "r1", title: "Creep", artist: "Radiohead" },
      { id: "r2", title: "Creep", artist: "A & B" },
    ]));
  it("reads artists", () => expect(parseArtists({ artists: [{ id: "a", name: "Sigur Rós", score: 100 }, { name: "x" }] })).toEqual([{ id: "a", name: "Sigur Rós" }]));
  it("reads a missing list as empty", () => {
    expect(parseRecordings({})).toEqual([]);
    expect(parseArtists({})).toEqual([]);
  });
  it("makes a phrase of nothing for no credits", () => expect(creditPhrase(undefined)).toBe(""));
  it.each([
    [404, "not-found"],
    [400, "not-found"],
    [401, "bad-credentials"],
    [403, "bad-credentials"],
    [503, "rate-limited"],
    [429, "rate-limited"],
    [500, "unavailable"],
  ])("judges status %i as %s", (status, kind) => {
    try {
      checkReply(status, {});
      expect.unreachable();
    } catch (e) {
      expect((e as SourceError).kind).toBe(kind);
    }
  });
  it("treats a body that is not an object as unavailable", () => expect(() => checkReply(200, undefined)).toThrow(SourceError));
  it("returns a good body", () => expect(checkReply(200, { a: 1 })).toEqual({ a: 1 }));
});
