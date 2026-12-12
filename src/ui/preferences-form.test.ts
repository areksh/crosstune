import { describe, expect, it } from "vitest";
import {
  AREAS,
  changeFromForm,
  defaultsChange,
  defaultText,
  PORT_NOTE,
  restartNote,
  scheduleFill,
  scheduleToSend,
  WEEKDAYS,
} from "./preferences-form.js";

describe("preferences-form", () => {
  it("names the weekdays from Sunday = 0, listed from Monday", () => {
    expect(WEEKDAYS.find((day) => day.value === 0)?.name).toBe("Sunday");
    expect(WEEKDAYS[0]).toEqual({ value: 1, name: "Monday" });
    expect(WEEKDAYS).toHaveLength(7);
  });

  it("builds the player change, the quality as chosen and the seconds as numbers", () => {
    expect(AREAS.find((a) => a.group === "player")?.fields[0]).toEqual({ name: "highestQuality", kind: "quality" });
    expect(changeFromForm("player", { highestQuality: "24/96", previewStartSeconds: "20", previewLengthSeconds: "x", previewCount: "3", previewEverySeconds: "20", memoryCacheMb: "512", legacyStream: true })).toEqual({
      player: { highestQuality: "24/96", previewStartSeconds: 20, previewLengthSeconds: "x", previewCount: 3, previewEverySeconds: 20, memoryCacheMb: 512, legacyStream: true },
    });
  });

  it("builds a change for one area from what the form holds", () => {
    expect(changeFromForm("ui", { port: " 5000 ", openBrowser: false })).toEqual({ ui: { port: 5000, openBrowser: false } });
    expect(changeFromForm("schedule", { jobAt: "07:30", jobWeekday: "0", digestWeekday: "6", digestHour: "9", remindDays: "7", failuresBeforeNotice: "3", signInWarnDays: "14" })).toEqual({
      schedule: { jobAt: "07:30", jobWeekday: 0, digestWeekday: 6, digestHour: 9, remindDays: 7, failuresBeforeNotice: 3, signInWarnDays: 14 },
    });
    expect(changeFromForm("advanced", { upgradeCeiling: "24/96", lengthSlackSeconds: "5", readsAtOnce: "x" })).toEqual({
      advanced: { upgradeCeiling: "24/96", lengthSlackSeconds: 5, readsAtOnce: "x" },
    });
  });

  it("leaves a time as typed and sends text that is no number for the server to name", () => {
    expect(changeFromForm("schedule", { jobAt: "7:5" }).schedule).toEqual({ jobAt: "7:5" });
    expect(changeFromForm("kept", { runLogDays: "" }).kept).toEqual({ runLogDays: "" });
  });

  it("says what a default is, in the form's words", () => {
    expect(defaultText("weekday", 1)).toBe("Monday");
    expect(defaultText("weekday", 0)).toBe("Sunday");
    expect(defaultText("bool", true)).toBe("on");
    expect(defaultText("bool", false)).toBe("off");
    expect(defaultText("number", 4567)).toBe("4567");
    expect(defaultText("time", "06:00")).toBe("06:00");
  });

  it("fills a new job's schedule from the saved one", () => {
    expect(scheduleFill({ jobAt: "21:15", jobWeekday: 0 })).toEqual({ at: "21:15", weekday: "0" });
    expect(scheduleFill(undefined)).toBeUndefined();
  });

  it("notes a saved port that is not in use", () => {
    expect(restartNote(["ui.port"])).toBe(PORT_NOTE);
    expect(PORT_NOTE).toBe("The saved port is not the one in use; it applies the next time crosstune starts.");
    expect(restartNote([])).toBeUndefined();
    expect(restartNote(undefined)).toBeUndefined();
  });

  it("has an area for each group", () => {
    expect(AREAS.map((area) => area.group)).toEqual(["ui", "schedule", "kept", "advanced", "player"]);
    expect(AREAS.find((area) => area.group === "kept")?.fields.map((field) => field.name)).toEqual(["snapshotAllDays", "snapshotDailyDays", "snapshotWeeklyDays", "runLogDays"]);
  });

  describe("tool defaults", () => {
    it("saves a blank number as not saved and any other text as typed", () => {
      expect(
        defaultsChange({ tracksPerArtist: "", suggestCount: " 30 ", suggestSeeds: "all", newReleasesDays: "14", discoveryArtists: "x", discoveryTracksPerArtist: "" , include: [] }),
      ).toEqual({
        tracksPerArtist: null,
        suggestCount: 30,
        suggestSeeds: "all",
        newReleasesDays: 14,
        newReleasesInclude: null,
        discoveryArtists: "x",
        discoveryTracksPerArtist: null,
      });
    });
    it("saves seeds as a number when it is one, and the kinds ticked", () => {
      const change = defaultsChange({ tracksPerArtist: "", suggestCount: "", suggestSeeds: "250", newReleasesDays: "", discoveryArtists: "", discoveryTracksPerArtist: "", include: ["album", "live"] });
      expect(change["suggestSeeds"]).toBe(250);
      expect(change["newReleasesInclude"]).toEqual(["album", "live"]);
      expect(defaultsChange({ tracksPerArtist: "", suggestCount: "", suggestSeeds: "", newReleasesDays: "", discoveryArtists: "", discoveryTracksPerArtist: "", include: [] })["suggestSeeds"]).toBeNull();
    });
  });

  describe("scheduleToSend", () => {
    const base = { editing: false, filled: false, touched: { at: false, weekday: false }, at: "", weekday: "3" };
    it("sends nothing for an untouched new job whose fill failed", () => {
      expect(scheduleToSend({ ...base, every: "week" })).toEqual({ every: "week" });
      expect(scheduleToSend({ ...base, every: "day" })).toEqual({ every: "day" });
    });
    it("sends what was typed when the fill failed", () => {
      expect(scheduleToSend({ ...base, every: "week", at: "09:10", weekday: "5", touched: { at: true, weekday: true } })).toEqual({ every: "week", weekday: 5, at: "09:10" });
      expect(scheduleToSend({ ...base, every: "week", at: "09:10", touched: { at: true, weekday: false } })).toEqual({ every: "week", at: "09:10" });
    });
    it("sends the filled values, and an existing job's own", () => {
      expect(scheduleToSend({ ...base, filled: true, every: "week", at: "07:45", weekday: "0" })).toEqual({ every: "week", weekday: 0, at: "07:45" });
      expect(scheduleToSend({ ...base, editing: true, every: "day", at: "06:00" })).toEqual({ every: "day", at: "06:00" });
    });
    it("sends no time for hourly, and none that is blank", () => {
      expect(scheduleToSend({ ...base, editing: true, every: "hour", at: "06:00" })).toEqual({ every: "hour" });
      expect(scheduleToSend({ ...base, filled: true, every: "day", at: "" })).toEqual({ every: "day" });
    });
  });
});
