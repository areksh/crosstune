import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { USER_AGENT } from "./version.js";

describe("USER_AGENT", () => {
  it("names crosstune, its package version and its home", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
    expect(USER_AGENT).toBe(`crosstune/${pkg.version} ( https://github.com/areksh/crosstune )`);
  });
});
