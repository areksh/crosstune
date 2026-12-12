import { describe, expect, it } from "vitest";

import { AudioTickets } from "./audio-tickets.js";

describe("AudioTickets", () => {
  it("redeems an issued ticket as often as asked", () => {
    const tickets = new AudioTickets();
    const t = tickets.issue({ trackId: 7, highest: "24/96", legacyOnly: true });
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(tickets.redeem(t)).toEqual({ trackId: 7, highest: "24/96", legacyOnly: true });
    expect(tickets.redeem(t)).toEqual({ trackId: 7, highest: "24/96", legacyOnly: true });
    expect(tickets.redeem("nope")).toBeUndefined();
  });
  it("expires after 12 hours", () => {
    let now = 1_000;
    const tickets = new AudioTickets(() => now);
    const t = tickets.issue({ trackId: 1, highest: "mp3", legacyOnly: false });
    now += 12 * 3600_000 - 1;
    expect(tickets.redeem(t)).toBeDefined();
    now += 1;
    expect(tickets.redeem(t)).toBeUndefined();
  });
  it("keeps at most 1000, dropping the oldest", () => {
    const tickets = new AudioTickets();
    const first = tickets.issue({ trackId: 0, highest: "mp3", legacyOnly: false });
    const rest = Array.from({ length: 1000 }, (_, i) => tickets.issue({ trackId: i + 1, highest: "mp3", legacyOnly: false }));
    expect(tickets.redeem(first)).toBeUndefined();
    expect(tickets.redeem(rest[0] as string)).toBeDefined();
    expect(tickets.redeem(rest[999] as string)).toBeDefined();
  });
});
