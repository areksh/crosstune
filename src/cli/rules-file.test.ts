import { describe, expect, it } from "vitest";
import { readRulesFile } from "./rules-file.js";

describe("readRulesFile", () => {
  it("reads and validates a list of rules", () => {
    const text = JSON.stringify([{ type: "not", rule: { type: "title", terms: ["live"] } }, { type: "explicit", explicit: "none" }]);
    expect(readRulesFile("r.json", () => text)).toEqual([
      { type: "not", rule: { type: "title", terms: ["live"] } },
      { type: "explicit", explicit: "none" },
    ]);
  });

  it("names the file when it cannot be read", () => {
    expect(() =>
      readRulesFile("gone.json", () => {
        throw new Error("ENOENT: no such file");
      }),
    ).toThrow("Could not read the rules in gone.json: ENOENT: no such file");
  });

  it("names the file when it is not JSON", () => {
    expect(() => readRulesFile("r.json", () => "[{")).toThrow(/^Could not read the rules in r\.json: /);
  });

  it("names the file and the place when a rule is invalid", () => {
    expect(() => readRulesFile("r.json", () => '[{"type":"any","rules":[{"type":"nope"}]}]')).toThrow(
      "Could not read the rules in r.json: rules[0].rules[0]: unknown rule type: nope",
    );
    expect(() => readRulesFile("r.json", () => "{}")).toThrow("Could not read the rules in r.json: rules must be a list");
  });

  it("names the place of an old rule at the top of the file too", () => {
    expect(() => readRulesFile("r.json", () => '[{"type":"quality","quality":"cd"},{"type":"decades","decades":["90s"]}]')).toThrow(
      'Could not read the rules in r.json: rules[1]: rule decades must list decades written like "1990s"',
    );
  });
});
