import { afterEach, describe, expect, it, vi } from "vitest";
import { cacheDir } from "./config-dir.js";

describe("cacheDir", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses XDG_CACHE_HOME when set", () => {
    expect(cacheDir({ XDG_CACHE_HOME: "/c" })).toBe("/c/crosstune");
  });

  it("falls back to ~/.cache with only HOME", () => {
    vi.stubEnv("HOME", "/home/someone");
    expect(cacheDir({})).toBe("/home/someone/.cache/crosstune");
  });

  it("ignores an empty XDG_CACHE_HOME", () => {
    vi.stubEnv("HOME", "/home/someone");
    expect(cacheDir({ XDG_CACHE_HOME: "" })).toBe("/home/someone/.cache/crosstune");
  });
});
