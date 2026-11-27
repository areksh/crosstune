import { describe, expect, it, vi } from "vitest";

import { heartbeatDue, leaveHeartbeat, type HeartbeatStore } from "./heartbeat.js";
import type { UpkeepState } from "./model.js";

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

function memoryStore(initial: UpkeepState): HeartbeatStore & { state: UpkeepState; changes: number } {
  const store = {
    state: initial,
    changes: 0,
    update(change: (state: UpkeepState) => UpkeepState): UpkeepState {
      const next = change(store.state);
      if (next !== store.state) {
        store.changes += 1;
      }
      store.state = next;
      return next;
    },
  };
  return store;
}

describe("leaveHeartbeat", () => {
  it("writes lastPassAt, keeping the rest of the state", () => {
    const store = memoryStore({ backup: { failures: 2 } });
    leaveHeartbeat(store, NOW, "ran", vi.fn(), {});
    expect(store.state).toEqual({ backup: { failures: 2 }, lastPassAt: NOW.toISOString() });
  });

  it("writes nothing when one was left within 5 minutes", () => {
    const store = memoryStore({ lastPassAt: minutesAgo(4) });
    leaveHeartbeat(store, NOW, "nothing-due", vi.fn(), {});
    expect(store.changes).toBe(0);
  });

  it("writes nothing after a busy pass", () => {
    const store = memoryStore({});
    leaveHeartbeat(store, NOW, "busy", vi.fn(), {});
    expect(store.changes).toBe(0);
    expect(store.state).toEqual({});
  });

  it("never throws, and warns at most once per memo", () => {
    const failing: HeartbeatStore = {
      update: () => {
        throw new Error("disk full");
      },
    };
    const warn = vi.fn();
    const memo = {};
    expect(() => leaveHeartbeat(failing, NOW, "ran", warn, memo)).not.toThrow();
    leaveHeartbeat(failing, NOW, "ran", warn, memo);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("disk full");
  });

  it("does not throw when warning itself throws", () => {
    const failing: HeartbeatStore = {
      update: () => {
        throw new Error("x");
      },
    };
    expect(() =>
      leaveHeartbeat(failing, NOW, "ran", () => {
        throw new Error("y");
      }, {}),
    ).not.toThrow();
  });
});
