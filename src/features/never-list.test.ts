import { describe, expect, it } from "vitest";

import {
  EMPTY_NEVER,
  addToNever,
  artistTerm,
  artistsNotOnNever,
  neverCount,
  neverSpec,
  removedNotOnNever,
  removedTerms,
  removeFromNever,
  type NeverList,
} from "./never-list.js";
import { compileArtistTerm } from "./track-filter.js";

describe("artistTerm", () => {
  it("is the name for an ordinary name", () => expect(artistTerm("  Drake ")).toBe("Drake"));
  it("escapes slashes and regex characters when the name reads as a pattern", () => {
    expect(artistTerm("/weird/")).toBe("/^\\/weird\\/$/");
  });
  it.each(["/weird/", "Sunn O)))", "AC/DC", "!!!", "/"])("matches only %s", (name) => {
    const matches = compileArtistTerm(artistTerm(name));
    expect(matches(name)).toBe(true);
    expect(matches(`${name}x`)).toBe(false);
    expect(matches("weird")).toBe(false);
  });
});

describe("addToNever", () => {
  it("adds trimmed terms, skips blanks and what is already there", () => {
    const start: NeverList = { artists: ["Björk"], tracks: ["Live"], albums: [] };
    const artists = addToNever(start, "artists", [" bjork ", "", "Drake", "DRAKE"]);
    expect(artists.added).toEqual(["Drake"]);
    expect(artists.never.artists).toEqual(["Björk", "Drake"]);
    expect(addToNever(start, "tracks", ["live", "karaoke"]).added).toEqual(["karaoke"]);
  });
  it("does not change the list it was given", () => {
    const start = { ...EMPTY_NEVER, artists: ["A"] };
    addToNever(start, "artists", ["B"]);
    expect(start.artists).toEqual(["A"]);
  });
  it("refuses an invalid pattern", () => {
    expect(() => addToNever(EMPTY_NEVER, "tracks", ["/(/"])).toThrow(/Invalid exclude pattern/);
  });
});

describe("removeFromNever", () => {
  it("removes by the same sameness as adding", () => {
    const out = removeFromNever({ artists: ["Björk", "Drake"], tracks: [], albums: [] }, "artists", ["BJORK", "Nobody"]);
    expect(out.removed).toEqual(["Björk"]);
    expect(out.never.artists).toEqual(["Drake"]);
  });
});

describe("artistsNotOnNever", () => {
  it("leaves out names a plain or pattern term already catches, once each", () => {
    const never = { artists: ["Drake", "/^the /"], tracks: [], albums: [] };
    expect(artistsNotOnNever(never, ["Drake", "Nick Drake", "The Cure", "nick drake"])).toEqual(["Nick Drake"]);
  });
});

it("neverSpec and neverCount", () => {
  const never = { artists: ["A"], tracks: ["b", "c"], albums: ["d"] };
  expect(neverSpec(never)).toEqual({ excludeArtists: ["A"], excludeTracks: ["b", "c"], excludeAlbums: ["d"] });
  expect(neverCount(never)).toBe(4);
});

describe("removed artists and the never-list", () => {
  const never = { artists: ["Drake", "/^the /"], tracks: [], albums: [] };
  it("keeps the names the list does not catch, and the patterns not on it", () => {
    expect(removedNotOnNever(never, { names: ["Drake", "Air", "air", "The Cure"], patterns: ["/^the /", "/^a /"] }))
      .toEqual({ names: ["Air"], patterns: ["/^a /"] });
  });
  it("puts a name on as a term matching only it, and a pattern as it is", () => {
    expect(removedTerms({ names: ["Air", "/x/"], patterns: ["/^the /"] })).toEqual(["Air", "/^\\/x\\/$/", "/^the /"]);
  });
});
