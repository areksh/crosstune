import { describe, expect, it } from "vitest";

import type { ListHistory, Version } from "./model.js";
import { countThinned, KEEP, keepOf, thin } from "./thin.js";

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
    const dropped = ago(390);
    const live = ago(380);
    const gone: Version = { at: ago(200).at, name: "Mix", ids: [], deleted: true };
    const newer: Version = { at: ago(10).at, name: "Other", ids: ["qobuz:new"] };
    const h = history([dropped, live, gone, newer]);
    const thinned = thin(h, NOW);
    expect(thinned.versions).toEqual([live, gone, newer]); // live: the content the marker points to
    expect(Object.keys(thinned.songs).sort()).toEqual([live.ids[0], "qobuz:new"].sort());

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

  describe("a deleted list's last content", () => {
    const at = (y: number, m: number, d: number) => new Date(y, m, d, 12).toISOString();
    const real = (when: string, id: string): Version => ({ at: when, name: "Mix", ids: [id] });
    const del = (when: string): Version => ({ at: when, name: "Mix", ids: [], deleted: true });

    it("keeps an old real version while its marker is kept", () => {
      const a = real(at(2024, 0, 6), "qobuz:a");
      const marker = del(at(2026, 0, 6));
      const thinned = thin(history([a, marker]), new Date(2026, 0, 6, 12));
      expect(thinned.versions).toEqual([a, marker]);
      expect(thinned.songs).toEqual({ "qobuz:a": { title: "qobuz:a" } });
    });

    it("keeps content 370 days old under a marker 360 days old, and drops both once the marker is a year old", () => {
      const content = real(new Date(2026, 10, 27 - 370, 12).toISOString(), "qobuz:c");
      const marker = del(new Date(2026, 10, 27 - 360, 12).toISOString());
      const later = real(new Date(2026, 10, 27 - 1, 12).toISOString(), "qobuz:later");
      expect(thin(history([content, marker, later]), NOW).versions).toEqual([content, marker, later]);
      const oldMarker = del(new Date(2026, 10, 27 - 366, 12).toISOString());
      expect(thin(history([content, oldMarker, later]), NOW).versions).toEqual([later]);
    });

    it("keeps a newest marker and the content before it however old", () => {
      const content = real(at(2020, 0, 6), "qobuz:c");
      const marker = del(at(2020, 5, 6));
      expect(thin(history([content, marker]), NOW).versions).toEqual([content, marker]);
    });

    it("deleted, back, deleted again: each marker keeps its own preceding content", () => {
      // Each content and its marker share a week, so the marker alone would be the week's latest.
      const a = real(at(2025, 11, 9), "qobuz:a"); // Tue
      const d1 = del(at(2025, 11, 10)); // Wed
      const b = real(at(2026, 0, 13), "qobuz:b"); // Tue
      const d2 = del(at(2026, 0, 14)); // Wed
      const thinned = thin(history([a, d1, b, d2]), NOW);
      expect(thinned.versions).toEqual([a, d1, b, d2]);
      expect(Object.keys(thinned.songs).sort()).toEqual(["qobuz:a", "qobuz:b"]);
    });
  });
});

describe("thin with a given keep", () => {
  const SHORT = { allDays: 2, dailyDays: 10, weeklyDays: 30 };
  // Oldest first. Under the default keep every one of these stays.
  const versions = [ago(100), ago(50), ago(20), ago(5, 8), ago(5, 12), ago(0)];

  it("a shorter keep drops what the default kept", () => {
    expect(thin(history(versions), NOW).versions).toEqual(versions);
    // 100 and 50 days are past 30; 20 days is the only one of its week; 5 days is two versions of one day, the later stays.
    expect(thin(history(versions), NOW, SHORT).versions).toEqual([versions[2], versions[4], versions[5]]);
  });

  it("a longer keep drops nothing more", () => {
    const longer = { allDays: 30, dailyDays: 90, weeklyDays: 730 };
    expect(thin(history(versions), NOW, longer).versions).toEqual(versions);
  });

  it("maps the preferences onto a keep", () => {
    expect(keepOf({ snapshotAllDays: 1, snapshotDailyDays: 2, snapshotWeeklyDays: 3, runLogDays: 90 })).toEqual({ allDays: 1, dailyDays: 2, weeklyDays: 3 });
  });
});

describe("countThinned", () => {
  const SHORT = { allDays: 2, dailyDays: 10, weeklyDays: 30 };
  const lists = [
    history([ago(100), ago(50), ago(20), ago(5, 8), ago(5, 12), ago(0)]),
    { ...history([ago(1), ago(0)]), key: { ...KEY, id: "qobuz:2" } },
    { ...history([ago(500)]), key: { ...KEY, id: "qobuz:3" } },
  ];

  it("counts exactly the versions thin would drop, across every history", () => {
    const dropped = lists.reduce((n, h) => n + h.versions.length - thin(h, NOW, SHORT).versions.length, 0);
    expect(countThinned(lists, NOW, SHORT)).toBe(dropped);
    expect(dropped).toBe(3);
  });

  it("is zero when nothing goes, and for no histories", () => {
    expect(countThinned(lists, NOW, KEEP)).toBe(0);
    expect(countThinned([], NOW, SHORT)).toBe(0);
  });
});
