import { describe, expect, it } from "vitest";

import { checkReply, labsList, parseLookup, parseSimilarArtists, parseSimilarRecordings, parseValidation } from "./parse.js";

const kindOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (e) {
    return (e as { kind?: string }).kind;
  }
  return "none";
};

describe("checkReply", () => {
  it.each([[401, "bad-credentials"], [403, "bad-credentials"], [429, "rate-limited"], [500, "unavailable"], [503, "unavailable"], [400, "not-found"], [404, "not-found"]])("%i is %s", (status, kind) => {
    expect(kindOf(() => checkReply(status, {}))).toBe(kind);
  });
  it("a good status with no body is unavailable", () => expect(kindOf(() => checkReply(200, undefined))).toBe("unavailable"));
  it("returns the body", () => expect(checkReply(200, [1])).toEqual([1]));
});

describe("labsList", () => {
  it("rejects a non-array", () => expect(kindOf(() => labsList({}))).toBe("unavailable"));
  it("keeps objects only", () => expect(labsList([{ a: 1 }, 3, null])).toEqual([{ a: 1 }]));
});

describe("parseSimilarRecordings", () => {
  it("normalises by the best score and drops the reference", () => {
    const list = [
      { recording_mbid: "ref", recording_name: "Self", artist_credit_name: "A", score: 900 },
      { recording_mbid: "r1", recording_name: "One", artist_credit_name: "A", score: 200 },
      { recording_mbid: "r2", recording_name: "Two", artist_credit_name: "B", score: 100 },
      { recording_mbid: "", recording_name: "No id", artist_credit_name: "B", score: 50 },
    ];
    expect(parseSimilarRecordings(list, "ref")).toEqual([
      { artist: "A", title: "One", match: 1, mbid: "r1" },
      { artist: "B", title: "Two", match: 0.5, mbid: "r2" },
    ]);
  });
});

describe("parseSimilarArtists", () => {
  it("normalises and tolerates zero scores", () => {
    expect(parseSimilarArtists([{ artist_mbid: "a", name: "X", score: 0 }], "ref")).toEqual([{ name: "X", match: 0, mbid: "a" }]);
  });
});

describe("parseLookup / parseValidation", () => {
  it("an empty object is no match", () => expect(parseLookup({})).toBeUndefined());
  it("reads a match", () => expect(parseLookup({ recording_mbid: "m", recording_name: "T", artist_credit_name: "A" })).toEqual({ mbid: "m", title: "T", artist: "A" }));
  it("valid gives the user", () => expect(parseValidation({ valid: true, user_name: "u" })).toEqual({ user: "u" }));
  it("invalid is bad-credentials", () => expect(kindOf(() => parseValidation({ valid: false }))).toBe("bad-credentials"));
});
