import { describe, expect, it } from "vitest";
import type { Settings } from "../settings/model.js";
import { managedNeverLabel, neverOffer, offerLines } from "./never-offer.js";

const on: Settings = { never: { artists: ["Drake"], tracks: [], albums: [] }, offerNeverAfterRemove: true, neverInManaged: false };

describe("never-offer", () => {
  it("offers the removed artists that are not on the list yet", () =>
    expect(neverOffer(on, ["Drake", "Air", "air"])).toEqual(["Air"]));
  it("offers nothing when the offer is off, or the settings are unknown", () => {
    expect(neverOffer({ ...on, offerNeverAfterRemove: false }, ["Air"])).toEqual([]);
    expect(neverOffer(undefined, ["Air"])).toEqual([]);
  });
  it("words the managed form's default choice from the setting", () => {
    expect(managedNeverLabel(true)).toBe("As in Settings (applied)");
    expect(managedNeverLabel(false)).toBe("As in Settings (not applied)");
  });
  it("lists at most ten names", () =>
    expect(offerLines(Array.from({ length: 13 }, (_, i) => `A${i}`))).toEqual([...Array.from({ length: 10 }, (_, i) => `A${i}`), "and 3 more"]));
  it("lists ten names without a tail", () =>
    expect(offerLines(Array.from({ length: 10 }, (_, i) => `A${i}`))).toHaveLength(10));
});
