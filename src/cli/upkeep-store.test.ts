import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fileUpkeepState } from "./upkeep-store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "crosstune-upkeep-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("fileUpkeepState", () => {
  it("loads empty when missing or broken, and saves atomically and privately", () => {
    const store = fileUpkeepState(dir);
    expect(store.load()).toEqual({});
    writeFileSync(join(dir, "upkeep-state.json"), "{not json");
    expect(store.load()).toEqual({});
    writeFileSync(join(dir, "upkeep-state.json"), "[1]");
    expect(store.load()).toEqual({});

    const state = { backup: { failures: 1, nextRunAt: "2026-11-27T05:00:00.000Z" } };
    store.save(state);
    expect(store.load()).toEqual(state);
    expect(statSync(join(dir, "upkeep-state.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["upkeep-state.json"]);
    expect(readFileSync(join(dir, "upkeep-state.json"), "utf8").endsWith("\n")).toBe(true);
  });

  it("leaves no temp file when the save fails", () => {
    mkdirSync(join(dir, "upkeep-state.json"));
    expect(() => fileUpkeepState(dir).save({ backup: { failures: 0 } })).toThrow();
    expect(readdirSync(dir)).toEqual(["upkeep-state.json"]);
  });
});
