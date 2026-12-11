import { describe, expect, it } from "vitest";

import { usesSavedPlaylists, wantsFreshSongs, withFreshSongs, withSavedPlaylists } from "./read-context.js";

describe("read contexts", () => {
  it("are off unless asked for, and last through awaits", async () => {
    expect(usesSavedPlaylists()).toBe(false);
    expect(wantsFreshSongs()).toBe(false);
    const seen = await withSavedPlaylists(async () => {
      await Promise.resolve();
      return [usesSavedPlaylists(), wantsFreshSongs()];
    });
    expect(seen).toEqual([true, false]);
    expect(usesSavedPlaylists()).toBe(false);
  });

  it("nest, keeping the outer one", async () => {
    const seen = await withSavedPlaylists(() => withFreshSongs(async () => [usesSavedPlaylists(), wantsFreshSongs()]));
    expect(seen).toEqual([true, true]);
  });
});
