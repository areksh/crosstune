import { describe, expect, it } from "vitest";

import { unflag, type GlobalFlags } from "./stores.js";

const flag = { since: "2026-11-27T00:00:00.000Z", message: "m" };
const all: GlobalFlags = { needsSignIn: flag, bundleBroken: flag, signIn: { tidal: flag, spotify: flag } };

describe("unflag", () => {
  it("clears everything a forgotten service had flagged, and keeps the others' flags", () => {
    expect(unflag(all, ["qobuz"])).toEqual({ signIn: { tidal: flag, spotify: flag } });
    expect(unflag(all, ["tidal"])).toEqual({ needsSignIn: flag, bundleBroken: flag, signIn: { spotify: flag } });
    expect(unflag({ signIn: { spotify: flag } }, ["spotify"])).toEqual({});
  });
});
