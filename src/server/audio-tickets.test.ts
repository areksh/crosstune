import { describe, expect, it } from "vitest";

import type { OpenedAudio } from "../services/qobuz/audio/qobuz-audio.js";
import { AudioTickets } from "./audio-tickets.js";

const opened = (trackId: number): { opened: OpenedAudio } => ({
  opened: { key: `${trackId}:7`, trackId, formatId: 7, path: "legacy", contentType: "audio/flac", size: 100, label: "FLAC 24/96" },
});

describe("AudioTickets", () => {
  it("redeems an issued ticket as often as asked, naming the file it was issued for", () => {
    const tickets = new AudioTickets();
    const entry = opened(7);
    const t = tickets.issue(entry);
    entry.opened.size = 1;
    expect(t).toMatch(/^[0-9a-f]{64}$/);
    expect(tickets.redeem(t)).toEqual(opened(7));
    expect(tickets.redeem(t)).toEqual(opened(7));
    expect(tickets.redeem("nope")).toBeUndefined();
  });
  it("expires after 12 hours", () => {
    let now = 1_000;
    const tickets = new AudioTickets(() => now);
    const t = tickets.issue(opened(1));
    now += 12 * 3600_000 - 1;
    expect(tickets.redeem(t)).toBeDefined();
    now += 1;
    expect(tickets.redeem(t)).toBeUndefined();
  });
  it("keeps at most 1000, dropping the oldest", () => {
    const tickets = new AudioTickets();
    const first = tickets.issue(opened(0));
    const rest = Array.from({ length: 1000 }, (_, i) => tickets.issue(opened(i + 1)));
    expect(tickets.redeem(first)).toBeUndefined();
    expect(tickets.redeem(rest[0] as string)).toBeDefined();
    expect(tickets.redeem(rest[999] as string)).toBeDefined();
  });
});
