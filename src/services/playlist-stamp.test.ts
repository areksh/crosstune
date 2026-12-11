import { describe, expect, it } from "vitest";

import type { PlaylistId } from "./ids.js";
import type { Playlist } from "./model.js";
import { stampOf } from "./playlist-stamp.js";

const playlist = (extra: Partial<Playlist>): Playlist => ({ id: "qobuz:1" as PlaylistId, name: "P", ...extra });

describe("stampOf", () => {
  it("joins when it changed with how many songs it has", () => {
    expect(stampOf(playlist({ updatedAt: "2026-12-01T00:00:00.000Z", trackCount: 10 }))).toBe("2026-12-01T00:00:00.000Z#10");
  });

  it("prefers the version, which every edit changes", () => {
    expect(stampOf(playlist({ version: "abc", updatedAt: "2026-12-01T00:00:00.000Z", trackCount: 3 }))).toBe("abc#3");
  });

  it("is unknown without either", () => {
    expect(stampOf(playlist({ trackCount: 3 }))).toBeUndefined();
  });
});
