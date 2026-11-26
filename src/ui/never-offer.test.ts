import { describe, expect, it } from "vitest";
import type { Settings } from "../settings/model.js";
import { managedNeverLabel, neverOffer, offerLines } from "./never-offer.js";

const on: Settings = { never: { artists: ["Drake", "/^the /"], tracks: [], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false };
const names = (list: string[]) => ({ names: list, patterns: [] });

describe("never-offer", () => {
  it("offers the removed artists that are not on the list yet", () =>
    expect(neverOffer(on, names(["Drake", "Air", "air", "The Cure"]))).toEqual(names(["Air"])));
  it("offers the patterns that are not on the list yet, as they are", () =>
    expect(neverOffer(on, { names: [], patterns: ["/^the /", "/^a /"] })).toEqual({ names: [], patterns: ["/^a /"] }));
  it("offers nothing when the offer is off, or the settings are unknown", () => {
    const removed = { names: ["Air"], patterns: ["/^a /"] };
    expect(neverOffer({ ...on, offerNeverAfterRemove: false }, removed)).toEqual(names([]));
    expect(neverOffer(undefined, removed)).toEqual(names([]));
  });
  it("words the managed form's default choice from the setting", () => {
    expect(managedNeverLabel(true)).toBe("As in Settings (applied)");
    expect(managedNeverLabel(false)).toBe("As in Settings (not applied)");
  });
  it("lists at most ten names", () =>
    expect(offerLines(names(Array.from({ length: 13 }, (_, i) => `A${i}`)))).toEqual([...Array.from({ length: 10 }, (_, i) => `A${i}`), "and 3 more"]));
  it("lists ten names without a tail", () =>
    expect(offerLines(names(Array.from({ length: 10 }, (_, i) => `A${i}`)))).toHaveLength(10));
  it("lists the patterns after the names, each marked as a pattern, ten lines in all", () => {
    expect(offerLines({ names: ["Air"], patterns: ["/^the /"] })).toEqual(["Air", "/^the / (pattern)"]);
    const lines = offerLines({ names: Array.from({ length: 9 }, (_, i) => `A${i}`), patterns: ["/a/", "/b/", "/c/"] });
    expect(lines.slice(8)).toEqual(["A8", "/a/ (pattern)", "and 2 more"]);
  });
});
