import { describe, expect, it } from "vitest";
import type { Exclusion } from "../features/track-filter.js";
import { exclusionLabel } from "./exclusion-label.js";

describe("exclusionLabel", () => {
  it.each([
    [{ kind: "artist", term: "Drake" }, 'excluded: artist matches "Drake"'],
    [{ kind: "artist", term: "Drake", standing: true }, 'on your never-list: artist "Drake"'],
    [{ kind: "track", term: "karaoke", standing: true }, 'on your never-list: title matches "karaoke"'],
    [{ kind: "album", term: "hits", standing: true }, 'on your never-list: album matches "hits"'],
    [{ kind: "disc", disc: 2 }, "excluded: disc 2"],
    [{ kind: "favourite" }, "Already in your Favourites"],
    [{ kind: "repeat", of: "Song" }, "Same song as Song above"],
  ])("%j", (exclusion, label) => expect(exclusionLabel(exclusion as Exclusion)).toBe(label));
});
