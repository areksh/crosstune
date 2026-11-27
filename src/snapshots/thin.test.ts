import { describe, expect, it } from "vitest";

import type { ListHistory, Version } from "./model.js";
import { KEEP, thin } from "./thin.js";

const KEY = { service: "qobuz", kind: "playlist", id: "qobuz:1" } as const;
// Local-time constructors, so the tests hold in any zone.
const NOW = new Date(2026, 10, 27, 12, 0, 0); // Fri 27 Nov 2026, local noon
const ago = (days: number, hour = 12): Version & { n?: never } => ({
  at: new Date(2026, 10, 27 - days, hour, 0, 0).toISOString(),
  name: "Mix",
  ids: [`qobuz:${days}-${hour}`],
});
const history = (versions: Version[]): ListHistory => {
  const songs: ListHistory["songs"] = {};
  for (const v of versions) for (const id of v.ids) songs[id] = { title: id };
  return { key: KEY, versions, songs };
};

describe("thin", () => {
  it("keeps everything for 7 days, one a day to 60, one a week to a year, nothing older; always the newest", () => {
    expect(KEEP).toEqual({ allDays: 7, dailyDays: 60, weeklyDays: 365 });
    // 3 versions on each of three days within a week: all stay.
    const recent = [ago(5, 8), ago(5, 12), ago(5, 20), ago(2, 9), ago(0, 1)];
    expect(thin(history(recent), NOW).versions).toEqual(recent);

    // Two days in the daily band, 20 days ago: the later one stays.
    const daily = [ago(20, 8), ago(20, 18), ago(19, 9)];
    expect(thin(history(daily), NOW).versions).toEqual([daily[1], daily[2]]);

    // Two in one local week in the weekly band, 100 days ago (Sat 19 Aug 2026 -> Sun/Mon neighbours):
    // pick two days certainly in one week: the Tuesday and Thursday of a week.
    const tue = new Date(2026, 7, 18, 12).toISOString(); // Tue 18 Aug 2026
    const thu = new Date(2026, 7, 20, 12).toISOString(); // Thu 20 Aug 2026
    const nextMon = new Date(2026, 7, 24, 12).toISOString();
    const weekly = [tue, thu, nextMon].map((at, i) => ({ at, name: "Mix", ids: [`qobuz:w${i}`] }));
    expect(thin(history(weekly), NOW).versions).toEqual([weekly[1], weekly[2]]);

    // Older than a year goes; the newest never does.
    const old = [ago(400), ago(380), ago(10)];
    expect(thin(history(old), NOW).versions).toEqual([old[2]]);
    const onlyOld = [ago(500)];
    expect(thin(history(onlyOld), NOW).versions).toEqual(onlyOld);
  });

  it("a week starts on Monday in local time", () => {
    // Sun 16 Aug and Mon 17 Aug 2026 are different weeks; both stay.
    const sun = new Date(2026, 7, 16, 12).toISOString();
    const mon = new Date(2026, 7, 17, 12).toISOString();
    const versions = [sun, mon].map((at, i) => ({ at, name: "Mix", ids: [`qobuz:m${i}`] }));
    expect(thin(history(versions), NOW).versions).toEqual(versions);
  });

  it("keeps the last version of a deleted list for a year, and drops songs no version names", () => {
    const live = ago(380);
    const gone: Version = { at: ago(200).at, name: "Mix", ids: [], deleted: true };
    const newer: Version = { at: ago(10).at, name: "Other", ids: ["qobuz:new"] };
    const h = history([live, gone, newer]);
    const thinned = thin(h, NOW);
    expect(thinned.versions).toEqual([gone, newer]);
    expect(Object.keys(thinned.songs)).toEqual(["qobuz:new"]);

    const ancientGone: Version = { at: ago(400).at, name: "Mix", ids: [], deleted: true };
    expect(thin(history([ancientGone, newer]), NOW).versions).toEqual([newer]);
  });

  it("365 daily versions thin to at most 7 + 53 + 44", () => {
    // The weekly band's 305 days touch 44 or 45 weeks by the weekday it starts on;
    // from a Monday (364 days is whole weeks) it is 44.
    const now = new Date(2026, 10, 30, 12, 0, 0); // Mon 30 Nov 2026
    const versions = Array.from({ length: 365 }, (_, i) => ({
      at: new Date(2026, 10, 30 - (364 - i), 12, 0, 0).toISOString(),
      name: "Mix",
      ids: [`qobuz:d${i}`],
    }));
    const thinned = thin(history(versions), now);
    expect(thinned.versions.length).toBeLessThanOrEqual(7 + 53 + 44);
    expect(thinned.versions.length).toBeGreaterThan(7 + 53);
    expect(thinned.versions.at(-1)).toEqual(versions.at(-1));
  });

  it("returns the same object when nothing was dropped", () => {
    const h = history([ago(3), ago(1)]);
    expect(thin(h, NOW)).toBe(h);
  });
});
