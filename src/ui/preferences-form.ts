/**
 * The Settings page's preference areas (Web UI, Schedules, What is kept,
 * Advanced) and the saved tool defaults added to Defaults: which fields each
 * area has, how a form becomes a change for the server, and the small words
 * the page shows. DOM-free; the page (src/web/views/preferences-settings.ts)
 * only reads and writes the controls. The server names whatever is wrong with
 * a value, so text that is no number is sent as typed.
 */

import type { PreferenceGroup } from "../settings/preferences.js";

export type FieldKind = "number" | "bool" | "time" | "weekday" | "ceiling" | "quality";

export interface FieldSpec {
  name: string;
  kind: FieldKind;
}

export interface Area {
  group: PreferenceGroup;
  fields: readonly FieldSpec[];
}

/** Sunday is 0, as the server has it; listed from Monday, as the job form does. */
export const WEEKDAYS: ReadonlyArray<{ value: number; name: string }> = [
  { value: 1, name: "Monday" },
  { value: 2, name: "Tuesday" },
  { value: 3, name: "Wednesday" },
  { value: 4, name: "Thursday" },
  { value: 5, name: "Friday" },
  { value: 6, name: "Saturday" },
  { value: 0, name: "Sunday" },
];

export const CEILINGS: readonly string[] = ["16/44.1", "24/48", "24/96", "24/192"];

export const PLAYER_QUALITIES: readonly string[] = ["mp3", "16/44.1", "24/96", "24/192"];

export const AREAS: readonly Area[] = [
  {
    group: "ui",
    fields: [
      { name: "port", kind: "number" },
      { name: "openBrowser", kind: "bool" },
    ],
  },
  {
    group: "schedule",
    fields: [
      { name: "jobAt", kind: "time" },
      { name: "jobWeekday", kind: "weekday" },
      { name: "digestWeekday", kind: "weekday" },
      { name: "digestHour", kind: "number" },
      { name: "remindDays", kind: "number" },
      { name: "failuresBeforeNotice", kind: "number" },
      { name: "signInWarnDays", kind: "number" },
    ],
  },
  {
    group: "kept",
    fields: [
      { name: "snapshotAllDays", kind: "number" },
      { name: "snapshotDailyDays", kind: "number" },
      { name: "snapshotWeeklyDays", kind: "number" },
      { name: "runLogDays", kind: "number" },
    ],
  },
  {
    group: "advanced",
    fields: [
      { name: "upgradeCeiling", kind: "ceiling" },
      { name: "lengthSlackSeconds", kind: "number" },
      { name: "readsAtOnce", kind: "number" },
    ],
  },
  {
    group: "player",
    fields: [
      { name: "highestQuality", kind: "quality" },
      { name: "previewStartSeconds", kind: "number" },
      { name: "previewLengthSeconds", kind: "number" },
      { name: "previewCount", kind: "number" },
      { name: "previewEverySeconds", kind: "number" },
      { name: "memoryCacheMb", kind: "number" },
      { name: "legacyStream", kind: "bool" },
    ],
  },
];

export const PORT_NOTE = "The saved port is not the one in use; it applies the next time crosstune starts.";

/** A field's whole number, or the text as typed (the server names what is wrong with it). */
function numberIn(text: string): number | string {
  return /^\s*\d+\s*$/.test(text) ? Number(text) : text;
}

/** The change for one area, from what its controls hold (text as typed, ticks as booleans). */
export function changeFromForm(group: PreferenceGroup, raw: Readonly<Record<string, string | boolean>>): Record<string, Record<string, unknown>> {
  const kinds = new Map(AREAS.find((area) => area.group === group)?.fields.map((field) => [field.name, field.kind]));
  const fields: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(raw)) {
    const kind = kinds.get(name);
    fields[name] = typeof value === "string" && (kind === "number" || kind === "weekday") ? numberIn(value) : value;
  }
  return { [group]: fields };
}

/** A default in the form's words, for the hint beside a field. */
export function defaultText(kind: FieldKind, value: unknown): string {
  if (kind === "weekday") {
    return WEEKDAYS.find((day) => day.value === value)?.name ?? String(value);
  }
  if (kind === "bool") {
    return value === true ? "on" : "off";
  }
  return String(value);
}

/** A new job's time and weekday fields, from the saved schedule; undefined when it could not be read. */
export function scheduleFill(schedule: { jobAt: string; jobWeekday: number } | undefined): { at: string; weekday: string } | undefined {
  return schedule === undefined ? undefined : { at: schedule.jobAt, weekday: String(schedule.jobWeekday) };
}

/** The note beside the port, when the saved one is not the one in use. */
export function restartNote(restartNeeded: readonly string[] | undefined): string | undefined {
  return restartNeeded?.includes("ui.port") === true ? PORT_NOTE : undefined;
}

export interface DefaultsForm {
  tracksPerArtist: string;
  suggestCount: string;
  suggestSeeds: string;
  newReleasesDays: string;
  discoveryArtists: string;
  discoveryTracksPerArtist: string;
  /** The release kinds ticked; none ticked is not saved. */
  include: readonly string[];
}

/** A blank number is "not saved" (null); other text is as typed for the server to judge. */
function numberOrNull(text: string): number | string | null {
  return text.trim() === "" ? null : numberIn(text);
}

/** The seven new tool defaults, as the `defaults` part of a settings save. */
export function defaultsChange(form: DefaultsForm): Record<string, unknown> {
  const seeds = form.suggestSeeds.trim();
  return {
    tracksPerArtist: numberOrNull(form.tracksPerArtist),
    suggestCount: numberOrNull(form.suggestCount),
    suggestSeeds: seeds === "" ? null : numberIn(seeds),
    newReleasesDays: numberOrNull(form.newReleasesDays),
    newReleasesInclude: form.include.length === 0 ? null : [...form.include],
    discoveryArtists: numberOrNull(form.discoveryArtists),
    discoveryTracksPerArtist: numberOrNull(form.discoveryTracksPerArtist),
  };
}

export interface ScheduleChoice {
  editing: boolean;
  /** The new job's fields were filled from the saved schedule. */
  filled: boolean;
  /** Whether the person changed the time or the weekday themselves. */
  touched: { at: boolean; weekday: boolean };
  every: string;
  at: string;
  weekday: string;
}

/**
 * The schedule a job form sends. A value the person chose always goes; so does
 * every value of an existing job or of a filled form. Only an untouched new
 * job whose fill failed sends no time or weekday, so the server's saved ones apply.
 */
export function scheduleToSend(choice: ScheduleChoice): Record<string, unknown> {
  const all = choice.editing || choice.filled;
  const schedule: Record<string, unknown> = { every: choice.every };
  if (choice.every === "week" && (all || choice.touched.weekday)) {
    schedule["weekday"] = Number(choice.weekday);
  }
  if (choice.every !== "hour" && choice.at !== "" && (all || choice.touched.at)) {
    schedule["at"] = choice.at;
  }
  return schedule;
}
