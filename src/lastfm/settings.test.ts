import { describe, expect, it } from "vitest";

import { SettingsError } from "../settings/model.js";
import { checkLastfm, publicLastfm, readLastfm } from "./settings.js";

describe("lastfm settings", () => {
  it("reads a good section", () =>
    expect(readLastfm({ username: "rj", apiKey: "a".repeat(32) }).config).toEqual({ username: "rj", apiKey: "a".repeat(32) }));
  it("reads a missing section as off", () => expect(readLastfm(undefined)).toEqual({ config: undefined, problems: [] }));
  it("reports a bad key and reads it as off, without its value", () => {
    const read = readLastfm({ username: "rj", apiKey: "short" });
    expect(read.config).toBeUndefined();
    expect(read.problems).toHaveLength(1);
    expect(read.problems[0]).not.toContain("short");
  });
  it("shows only the last four of the key", () =>
    expect(publicLastfm({ username: "rj", apiKey: "0123456789abcdef0123456789abcdef" })).toEqual({ on: true, username: "rj", keyEnds: "cdef" }));
  it("is off with no config", () => expect(publicLastfm(undefined)).toEqual({ on: false }));
  it.each(["r", "1abc", "a".repeat(16), "has space", ""])("refuses the username %j", (username) =>
    expect(() => checkLastfm({ username, apiKey: "a".repeat(32) })).toThrow(SettingsError));
  it.each(["a".repeat(31), "g".repeat(32), 5])("refuses the key %j", (apiKey) =>
    expect(() => checkLastfm({ username: "rj", apiKey })).toThrow(SettingsError));
  it("trims", () => expect(checkLastfm({ username: " rj ", apiKey: ` ${"b".repeat(32)} ` })).toEqual({ username: "rj", apiKey: "b".repeat(32) }));
});
