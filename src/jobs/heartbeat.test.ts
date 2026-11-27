import { describe, expect, it, vi } from "vitest";

import { heartbeatDue, leaveHeartbeat, type HeartbeatStore } from "./heartbeat.js";

const NOW = new Date("2026-11-27T12:00:00.000Z");
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();

describe("heartbeatDue", () => {
  it("is due when none was left or it cannot be read", () => {
    expect(heartbeatDue(NOW, undefined)).toBe(true);
    expect(heartbeatDue(NOW, "yesterday-ish")).toBe(true);
  });
  it("is not due within 5 minutes, and is after", () => {
    expect(heartbeatDue(NOW, minutesAgo(4))).toBe(false);
    expect(heartbeatDue(NOW, minutesAgo(6))).toBe(true);
  });
  it("is not due when slightly in the future, but is when a day or more", () => {
    expect(heartbeatDue(NOW, minutesAgo(-60))).toBe(false);
    expect(heartbeatDue(NOW, minutesAgo(-24 * 60))).toBe(true);
  });
});

function store(last?: string): HeartbeatStore & { read: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn> } {
  return { read: vi.fn(() => last), write: vi.fn() };
}
const SCHEDULED = { status: "ran", scheduled: true } as const;

describe("leaveHeartbeat", () => {
  it("touches nothing when nothing is scheduled", () => {
    const s = store();
    leaveHeartbeat(s, NOW, { status: "nothing-due", scheduled: false }, vi.fn(), {});
    expect(s.read).not.toHaveBeenCalled();
    expect(s.write).not.toHaveBeenCalled();
  });
  it("touches nothing after a busy pass", () => {
    const s = store();
    leaveHeartbeat(s, NOW, { status: "busy", scheduled: true }, vi.fn(), {});
    expect(s.read).not.toHaveBeenCalled();
    expect(s.write).not.toHaveBeenCalled();
  });
  it("writes when none is recorded", () => {
    const s = store();
    leaveHeartbeat(s, NOW, SCHEDULED, vi.fn(), {});
    expect(s.write).toHaveBeenCalledWith(NOW.toISOString());
  });
  it("reads but does not write when 4 minutes old; writes at 6", () => {
    const young = store(minutesAgo(4));
    leaveHeartbeat(young, NOW, SCHEDULED, vi.fn(), {});
    expect(young.read).toHaveBeenCalledTimes(1);
    expect(young.write).not.toHaveBeenCalled();
    const old = store(minutesAgo(6));
    leaveHeartbeat(old, NOW, SCHEDULED, vi.fn(), {});
    expect(old.write).toHaveBeenCalledWith(NOW.toISOString());
  });
  it.each(["read", "write"] as const)("a throwing %s warns once for the process and never throws", (which) => {
    const s = { read: () => undefined, write: () => undefined, [which]: () => { throw new Error("disk full"); } };
    const warn = vi.fn();
    const memo = {};
    expect(() => leaveHeartbeat(s, NOW, SCHEDULED, warn, memo)).not.toThrow();
    leaveHeartbeat(s, NOW, SCHEDULED, warn, memo);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("disk full");
  });
  it("does not throw when warning itself throws", () => {
    const s = { read: () => { throw new Error("x"); }, write: () => undefined };
    expect(() => leaveHeartbeat(s, NOW, SCHEDULED, () => { throw new Error("y"); }, {})).not.toThrow();
  });
});
