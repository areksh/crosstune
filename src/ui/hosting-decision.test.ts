import { describe, expect, it } from "vitest";
import { hostingDecision, newToolService } from "./hosting-decision.js";

const base = { connected: ["qobuz", "tidal"] as const, hash: "#/p/1/repeats" };

describe("hostingDecision", () => {
  it("shows a tool on the page's service, filling it the first time", () => {
    expect(hostingDecision({ ...base, target: "qobuz", remembered: "qobuz" })).toEqual({ kind: "show", fill: true });
  });

  it("does not fill again when coming back to the same address", () => {
    expect(hostingDecision({ ...base, target: "qobuz", remembered: "qobuz", lastHere: "#/p/1/repeats" })).toEqual({
      kind: "show",
      fill: false,
    });
  });

  it("switches to the tool's service when the page is on another, or on all", () => {
    expect(hostingDecision({ ...base, target: "tidal", remembered: "qobuz" })).toEqual({ kind: "switch", to: "tidal" });
    expect(hostingDecision({ ...base, target: "qobuz", remembered: "all" })).toEqual({ kind: "switch", to: "qobuz" });
  });

  it("takes an unremembered page to be on the first connected service", () => {
    expect(hostingDecision({ ...base, target: "qobuz" })).toEqual({ kind: "show", fill: true });
    expect(hostingDecision({ ...base, target: "tidal" })).toEqual({ kind: "switch", to: "tidal" });
  });

  it("never switches to a service that is not connected", () => {
    expect(hostingDecision({ ...base, target: "spotify", remembered: "qobuz" })).toEqual({
      kind: "not-connected",
      service: "spotify",
    });
    expect(hostingDecision({ connected: [], hash: "#/p/1/repeats", target: "qobuz" })).toEqual({
      kind: "not-connected",
      service: "qobuz",
    });
  });

  it("loads afresh for another source of the same tool", () => {
    expect(hostingDecision({ ...base, target: "qobuz", remembered: "qobuz", lastHere: "#/p/2/repeats" })).toEqual({
      kind: "fresh",
    });
  });

  it("can ask for the page to be on all services (Combine under All)", () => {
    expect(hostingDecision({ ...base, target: "all", remembered: "qobuz" })).toEqual({ kind: "switch", to: "all" });
    expect(hostingDecision({ ...base, target: "all", remembered: "all" })).toEqual({ kind: "show", fill: true });
  });

  it("does not switch to all with fewer than two services", () => {
    expect(hostingDecision({ connected: ["qobuz"], hash: "#/new/combine", target: "all", remembered: "qobuz" })).toEqual({
      kind: "show",
      fill: true,
    });
  });

  it("leaves the page's service alone when the tool names none", () => {
    expect(hostingDecision({ ...base, remembered: "all" })).toEqual({ kind: "show", fill: true });
  });

  describe("with a preferred service", () => {
    it("shows a one-service tool on the preferred service when nothing is remembered, without a reload", () => {
      expect(hostingDecision({ ...base, target: "tidal", preferred: "tidal" })).toEqual({ kind: "show", fill: true });
      // The page that results remembers it: still shown, no loop.
      expect(hostingDecision({ ...base, target: "tidal", remembered: "tidal", preferred: "tidal" })).toEqual({ kind: "show", fill: true });
    });

    it("is as today when the preferred service is not connected", () => {
      expect(hostingDecision({ ...base, target: "qobuz", preferred: "spotify" })).toEqual({ kind: "show", fill: true });
      expect(hostingDecision({ ...base, target: "tidal", preferred: "spotify" })).toEqual({ kind: "switch", to: "tidal" });
    });

    it("lets a remembered service win over the preferred one", () => {
      expect(hostingDecision({ ...base, target: "qobuz", remembered: "qobuz", preferred: "tidal" })).toEqual({ kind: "show", fill: true });
      expect(hostingDecision({ ...base, target: "tidal", remembered: "qobuz", preferred: "tidal" })).toEqual({ kind: "switch", to: "tidal" });
    });

    it("on all services, a route naming a service still goes to it", () => {
      expect(hostingDecision({ ...base, target: "qobuz", remembered: "all", preferred: "tidal" })).toEqual({ kind: "switch", to: "qobuz" });
    });
  });
});

describe("newToolService", () => {
  const both = ["qobuz", "tidal"] as const;
  it("is the tab's service when it is one", () => {
    expect(newToolService({ tab: "qobuz", tool: "artists", connected: both, remembered: "all", preferred: "tidal" })).toBe("qobuz");
  });
  it("is every service for Combine under All", () => {
    expect(newToolService({ tab: "all", tool: "combine", connected: both, preferred: "tidal" })).toBe("all");
    expect(newToolService({ tab: "all", tool: "compare", connected: both, preferred: "tidal" })).toBe("all");
  });
  it("is the preferred service for a one-service tool when the page is on all of them", () => {
    expect(newToolService({ tab: "all", tool: "artists", connected: both, remembered: "all", preferred: "tidal" })).toBe("tidal");
  });
  it("leaves the page's service alone otherwise", () => {
    expect(newToolService({ tab: "all", tool: "artists", connected: both, remembered: "all" })).toBeUndefined();
    expect(newToolService({ tab: "all", tool: "artists", connected: both, remembered: "all", preferred: "spotify" })).toBeUndefined();
    expect(newToolService({ tab: "all", tool: "artists", connected: both, remembered: "qobuz", preferred: "tidal" })).toBeUndefined();
    expect(newToolService({ tab: "all", tool: "artists", connected: ["qobuz"], remembered: "all", preferred: "qobuz" })).toBeUndefined();
  });
});
