import { describe, expect, it } from "vitest";

import type { PlaylistId } from "../services/ids.js";
import { versionLines, pickVersion, resolveList, rowLine, rowsOf } from "./list.js";
import { addVersion, markDeleted, type ListHistory, type ListKey } from "./model.js";

const P1: ListKey = { service: "spotify", kind: "playlist", id: "spotify:p1" };
const FAV: ListKey = { service: "tidal", kind: "favourite-tracks", id: "" };

function make(key: ListKey, name: string, reads: [string, string[]][]): ListHistory {
  let history: ListHistory | undefined;
  for (const [at, ids] of reads) {
    history = addVersion(history, key, { at, name, ids, songs: {} }).history;
  }
  return history!;
}

const p1 = make(P1, "Road", [
  ["2026-03-01T05:00:00.000Z", ["a"]],
  ["2026-03-02T05:00:00.000Z", ["a", "b"]],
  ["2026-03-03T05:00:00.000Z", ["b"]],
]);
// The third version was judged outside crosstune when it was captured; the second was crosstune's own.
const marked: ListHistory = { ...p1, versions: p1.versions.map((v, i) => (i === 2 ? { ...v, outside: true as const } : v)) };

describe("pickVersion", () => {
  it("counts back from the newest: 0 is the newest, 1 the one before", () => {
    expect(pickVersion(p1, "0")).toBe(2);
    expect(pickVersion(p1, "1")).toBe(1);
    expect(pickVersion(p1, "2")).toBe(0);
  });

  it("takes a date-time, whole or its start, when one version has it", () => {
    expect(pickVersion(p1, "2026-03-02T05:00:00.000Z")).toBe(1);
    expect(pickVersion(p1, "2026-03-02")).toBe(1);
    expect(pickVersion(p1, "2026-03-03 05:00")).toBe(2);
  });

  it("refuses what no version has, a number past the oldest, and an ambiguous start", () => {
    expect(() => pickVersion(p1, "3")).toThrow(/only has 3 versions/);
    expect(() => pickVersion(p1, "2026-04-01")).toThrow(/no version/);
    expect(() => pickVersion(p1, "2026-03")).toThrow(/More than one/);
    expect(() => pickVersion(p1, "soon")).toThrow(/number or a date/);
  });
});

describe("the lists", () => {
  it("marks a list whose newest version was judged outside crosstune when it was captured, and never looks at History", () => {
    const rows = rowsOf([marked, make(FAV, "Favourite tracks", [["2026-03-01T05:00:00.000Z", ["t"]]])]);
    expect(rows.map((r) => [r.key.id || r.key.kind, r.versions, r.outside])).toEqual([
      ["spotify:p1", 3, true],
      ["favourite-tracks", 1, false],
    ]);
    expect(rowsOf([p1])[0]!.outside).toBe(false);
    // An older version's mark does not mark the list.
    expect(rowsOf([{ ...p1, versions: p1.versions.map((v, i) => (i === 1 ? { ...v, outside: true as const } : v)) }])[0]!.outside).toBe(false);
  });

  it("says a list's name, versions, newest time and, when it applies, that it changed outside crosstune", () => {
    const [row] = rowsOf([marked]);
    expect(rowLine(row!)).toBe("Road (Spotify playlist spotify:p1): 3 versions, newest 2026-03-03 05:00 UTC (changed outside crosstune)");
    const [fav] = rowsOf([make(FAV, "Favourite tracks", [["2026-03-01T05:00:00.000Z", ["t"]]])]);
    expect(rowLine(fav!)).toBe("Favourite tracks (TIDAL): 1 version, newest 2026-03-01 05:00 UTC");
  });

  it("says a deleted playlist is deleted", () => {
    const [row] = rowsOf([markDeleted(p1, "2026-03-04T05:00:00.000Z")]);
    expect(rowLine(row!)).toContain("deleted");
  });

  it("lists a list's versions, newest first, marking those judged outside when captured", () => {
    expect(versionLines(marked)).toEqual([
      "0  2026-03-03 05:00 UTC  1 song  (changed outside crosstune)",
      "1  2026-03-02 05:00 UTC  2 songs",
      "2  2026-03-01 05:00 UTC  1 song",
    ]);
    expect(versionLines(p1)[0]).not.toContain("outside");
  });
});

describe("resolveList", () => {
  const keys: ListKey[] = [P1, FAV, { service: "spotify", kind: "favourite-tracks", id: "" }, { service: "tidal", kind: "favourite-albums", id: "" }];

  it("takes a playlist by its id", () => {
    expect(resolveList({ kind: "playlist", id: "spotify:p1" as PlaylistId }, keys)).toEqual(P1);
  });

  it("refuses a playlist nothing was kept of", () => {
    expect(() => resolveList({ kind: "playlist", id: "spotify:nope" as PlaylistId }, keys)).toThrow(/No versions of that list are kept/);
  });

  it("takes a favourites list from the one service that has it, or the one named", () => {
    expect(resolveList({ kind: "favourite-albums" }, keys)).toEqual(keys[3]);
    expect(resolveList({ kind: "favourite-tracks", service: "tidal" }, keys)).toEqual(FAV);
  });

  it("asks which service when more than one has the list, and says when none does", () => {
    expect(() => resolveList({ kind: "favourite-tracks" }, keys)).toThrow(/--service/);
    expect(() => resolveList({ kind: "favourite-artists" }, keys)).toThrow(/No versions of that list are kept/);
    expect(() => resolveList({ kind: "favourite-tracks", service: "qobuz" }, keys)).toThrow(/No versions of that list are kept/);
  });
});
