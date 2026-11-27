import { describe, expect, it } from "vitest";
import type { SmartRule } from "../jobs/model.js";
import { advancedPlace, advancedText, joinRules, splitRules } from "./smart-form.js";

const same = (a: readonly SmartRule[], b: readonly SmartRule[]) => {
  const key = (rule: SmartRule) => JSON.stringify(rule);
  expect(a.map(key).sort()).toEqual(b.map(key).sort());
};

const artists: SmartRule = {
  type: "artists",
  include: [{ id: "qobuz:1", name: "Air" }],
  exclude: [{ id: "qobuz:2", name: "Phoenix" }],
};

describe("splitRules", () => {
  it("shows one rule of each flat kind in the fields", () => {
    const rules: SmartRule[] = [
      { type: "quality", quality: "hires" },
      { type: "favourited-within", days: 30 },
      { type: "decades", decades: ["1990s"] },
      { type: "genres", genres: ["Jazz"] },
      { type: "duration", minSeconds: 60, maxSeconds: 300 },
      { type: "explicit", explicit: "none" },
      { type: "released-within", days: 90 },
      { type: "added-within", days: 7 },
      { type: "title", terms: ["live"] },
      { type: "album", terms: ["demo"] },
    ];
    const { flat, advanced } = splitRules(rules);
    expect(advanced).toEqual([]);
    expect(flat).toMatchObject({
      quality: "hires",
      favouritedWithin: 30,
      decades: ["1990s"],
      genres: ["Jazz"],
      minSeconds: 60,
      maxSeconds: 300,
      explicit: "none",
      releasedWithin: 90,
      addedWithin: 7,
      titleTerms: ["live"],
      albumTerms: ["demo"],
    });
    same(joinRules(flat, advancedText(advanced)), rules);
  });

  it("keeps groups, in and not-in, and artists rules in advanced, in their order", () => {
    const group: SmartRule = { type: "any", rules: [{ type: "quality", quality: "cd" }, { type: "explicit", explicit: "only" }] };
    const not: SmartRule = { type: "not", rule: { type: "title", terms: ["live"] } };
    const inRule: SmartRule = { type: "in", inputs: [{ type: "favourites" }] };
    const notIn: SmartRule = { type: "not-in", inputs: [{ type: "playlist", playlistId: "qobuz:9" }] };
    const { flat, advanced } = splitRules([group, { type: "quality", quality: "hires" }, not, inRule, artists, notIn]);
    expect(flat.quality).toBe("hires");
    expect(advanced).toEqual([group, not, inRule, artists, notIn]);
  });

  it("keeps a second rule of a kind the fields already show in advanced", () => {
    const first: SmartRule = { type: "title", terms: ["live"] };
    const second: SmartRule = { type: "title", terms: ["remix"] };
    const { flat, advanced } = splitRules([first, { type: "genres", genres: ["Soul"] }, second]);
    expect(flat.titleTerms).toEqual(["live"]);
    expect(advanced).toEqual([second]);
  });

  it("joins back the same rules, with the flat ones first (the order may change)", () => {
    const rules: SmartRule[] = [{ type: "not", rule: { type: "explicit", explicit: "only" } }, { type: "quality", quality: "cd" }];
    const { flat, advanced } = splitRules(rules);
    const joined = joinRules(flat, advancedText(advanced));
    same(joined, rules);
    expect(joined[0]).toEqual({ type: "quality", quality: "cd" });
  });

  it("does not lose a job's artists rule across a split and join", () => {
    const rules: SmartRule[] = [{ type: "quality", quality: "hires" }, artists];
    const { flat, advanced } = splitRules(rules);
    expect(advanced).toEqual([artists]);
    expect(joinRules(flat, advancedText(advanced))).toContainEqual(artists);
    same(joinRules(flat, advancedText(advanced)), rules);
  });
});

describe("advancedText", () => {
  it("is empty for no rules and indented JSON otherwise", () => {
    expect(advancedText([])).toBe("");
    expect(advancedText([{ type: "not", rule: { type: "title", terms: ["live"] } }])).toBe(
      JSON.stringify([{ type: "not", rule: { type: "title", terms: ["live"] } }], null, 2),
    );
  });
});

describe("joinRules", () => {
  const empty = splitRules([]).flat;

  it("reads the advanced box as a list of rules; blank is none", () => {
    expect(joinRules(empty, "")).toEqual([]);
    expect(joinRules(empty, "  \n ")).toEqual([]);
    expect(joinRules(empty, '[{"type":"not","rule":{"type":"title","terms":["live"]}}]')).toEqual([
      { type: "not", rule: { type: "title", terms: ["live"] } },
    ]);
  });

  it("says so when the box is not a list of rules, as JSON", () => {
    const message = "Advanced rules must be a list of rules, as JSON.";
    expect(() => joinRules(empty, "[{")).toThrow(message);
    expect(() => joinRules(empty, "not json")).toThrow(message);
    expect(() => joinRules(empty, '{"type":"any"}')).toThrow(message);
    expect(() => joinRules(empty, '[1, "x"]')).toThrow(message);
  });

  it("leaves unknown types to the server", () => {
    expect(joinRules(empty, '[{"type":"nope"}]')).toEqual([{ type: "nope" }]);
  });
});

describe("the exclude-only artists rule", () => {
  const leaveOut: SmartRule = { type: "artists", exclude: [{ id: "qobuz:2", name: "Phoenix" }, { id: "qobuz:3", name: "Daft Punk" }] };

  it("is a flat rule, shown in the field and joined back as one rule", () => {
    const { flat, advanced } = splitRules([{ type: "quality", quality: "cd" }, leaveOut]);
    expect(advanced).toEqual([]);
    expect(flat.excludeArtists).toEqual(leaveOut.type === "artists" ? leaveOut.exclude : []);
    expect(joinRules(flat, advancedText(advanced))).toContainEqual(leaveOut);
    expect(joinRules(flat, "").filter((rule) => rule.type === "artists")).toHaveLength(1);
  });

  it("leaves an artists rule with include in advanced", () => {
    const { flat, advanced } = splitRules([artists]);
    expect(flat.excludeArtists).toEqual([]);
    expect(advanced).toEqual([artists]);
    expect(joinRules(flat, advancedText(advanced))).toEqual([artists]);
  });

  it("shows the first exclude-only rule flat and keeps the second in advanced", () => {
    const second: SmartRule = { type: "artists", exclude: [{ id: "qobuz:9", name: "Moby" }] };
    const { flat, advanced } = splitRules([leaveOut, second]);
    expect(flat.excludeArtists).toHaveLength(2);
    expect(advanced).toEqual([second]);
    same(joinRules(flat, advancedText(advanced)), [leaveOut, second]);
  });

  it("round-trips unchanged", () => {
    const rules: SmartRule[] = [{ type: "genres", genres: ["Jazz"] }, leaveOut, artists];
    const { flat, advanced } = splitRules(rules);
    same(joinRules(flat, advancedText(advanced)), rules);
  });

  it("replaces the flat rule when edited, never adds a second, and drops it when emptied", () => {
    const { flat, advanced } = splitRules([leaveOut]);
    const edited = joinRules({ ...flat, excludeArtists: [...flat.excludeArtists, { id: "qobuz:4", name: "Air" }] }, advancedText(advanced));
    expect(edited).toEqual([{ type: "artists", exclude: [...flat.excludeArtists, { id: "qobuz:4", name: "Air" }] }]);
    expect(joinRules({ ...flat, excludeArtists: [] }, "")).toEqual([]);
  });
});

describe("advancedPlace", () => {
  it("renames a place after the flat rules to the Advanced box's own", () => {
    expect(advancedPlace("rules[2]: unknown rule type: mood", 2)).toBe("Advanced rules[0]: unknown rule type: mood");
    expect(advancedPlace("rules[4].rules[1]: bad", 3)).toBe("Advanced rules[1].rules[1]: bad");
  });

  it("leaves other messages, and places inside the flat rules, alone", () => {
    expect(advancedPlace("rules[1]: bad", 2)).toBe("rules[1]: bad");
    expect(advancedPlace("source.rules must list from 1 to 10 rules", 2)).toBe("source.rules must list from 1 to 10 rules");
    expect(advancedPlace("name is required", 0)).toBe("name is required");
  });
});
