import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fileLastPass } from "./last-pass-store.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "crosstune-lastpass-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("fileLastPass", () => {
  it("round-trips atomically and privately, with no lock", () => {
    const store = fileLastPass(dir);
    expect(store.read()).toBeUndefined();
    store.write("2026-11-27T10:00:00.000Z");
    expect(store.read()).toBe("2026-11-27T10:00:00.000Z");
    expect(JSON.parse(readFileSync(join(dir, "last-pass.json"), "utf8"))).toEqual({ at: "2026-11-27T10:00:00.000Z" });
    expect(statSync(join(dir, "last-pass.json")).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["last-pass.json"]);
  });
  it("creates the folder when missing", () => {
    const nested = join(dir, "a");
    fileLastPass(nested).write("x");
    expect(fileLastPass(nested).read()).toBe("x");
  });
  it.each(["{not json", "[1]", '{"at":5}', "{}", "null"])("reads %s as none", (text) => {
    writeFileSync(join(dir, "last-pass.json"), text);
    expect(fileLastPass(dir).read()).toBeUndefined();
  });
});
