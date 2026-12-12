import { describe, expect, it } from "vitest";
import { MAX_COMPARE, addToTray, removeFromTray } from "./compare-tray.js";

const t = (n: number) => ({ id: `qobuz:${n}` });

describe("compare tray", () => {
  it("adds songs up to the maximum, then refuses", () => {
    let tray: { id: string }[] = [];
    for (let i = 0; i < MAX_COMPARE; i += 1) tray = addToTray(tray, t(i)).tray;
    expect(tray).toHaveLength(6);
    const refused = addToTray(tray, t(7));
    expect(refused.refused).toBe("full");
    expect(refused.tray).toHaveLength(6);
  });
  it("refuses a duplicate", () => {
    const r = addToTray([t(1)], t(1));
    expect(r.refused).toBe("already");
    expect(r.tray).toHaveLength(1);
  });
  it("removes by id", () => expect(removeFromTray([t(1), t(2)], "qobuz:1")).toEqual([t(2)]));
});
