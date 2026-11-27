/**
 * What the scheduled capture remembers between passes (`snapshots-state.json`):
 * when it last ran, how each service went, and the two counts that keep a read
 * that failed or came back empty from being taken for a change. Pure.
 */

import { nextRunAt } from "../jobs/schedule.js";
import { isServiceName, type ServiceName } from "../services/names.js";
import type { SnapshotsConfig } from "./settings.js";

/** How one service's last capture went. */
export interface ServiceRun {
  at: string;
  ok: boolean;
  read: number;
  changed: number;
  deleted: number;
  failed: number;
  error?: string;
  /** The service account the lists were captured as, from the first successful capture. */
  account?: string;
  /** When most of the playlists were first found missing from its list, while that lasts. */
  largeAbsenceSince?: string;
}

export interface SnapshotsState {
  lastRunAt?: string;
  services: Partial<Record<ServiceName, ServiceRun>>;
  /** Per playlist id: when a full list of playlists was first found without it. */
  seen: Record<string, string>;
  /** Per list: when a read of it as empty was first held back. */
  pendingEmpty: Record<string, string>;
  /** When a capture in which no service answered may be tried again, and how many such captures ran in a row. */
  retryAt?: string;
  failures?: number;
}

export const emptyState = (): SnapshotsState => ({ services: {}, seen: {}, pendingEmpty: {} });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const count = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

const isTime = (value: unknown): value is string => typeof value === "string" && !Number.isNaN(Date.parse(value));

function readRun(raw: unknown): ServiceRun | undefined {
  if (
    !isRecord(raw) ||
    typeof raw["at"] !== "string" ||
    typeof raw["ok"] !== "boolean" ||
    !count(raw["read"]) ||
    !count(raw["changed"]) ||
    !count(raw["deleted"]) ||
    !count(raw["failed"])
  ) {
    return undefined;
  }
  return {
    at: raw["at"],
    ok: raw["ok"],
    read: raw["read"],
    changed: raw["changed"],
    deleted: raw["deleted"],
    failed: raw["failed"],
    ...(typeof raw["error"] === "string" && { error: raw["error"] }),
    ...(typeof raw["account"] === "string" && { account: raw["account"] }),
    ...(isTime(raw["largeAbsenceSince"]) && { largeAbsenceSince: raw["largeAbsenceSince"] }),
  };
}

/** The usable part of what the file holds; anything else is dropped. */
export function readSnapshotsState(raw: unknown): SnapshotsState {
  const state = emptyState();
  if (!isRecord(raw)) {
    return state;
  }
  if (typeof raw["lastRunAt"] === "string") {
    state.lastRunAt = raw["lastRunAt"];
  }
  if (isTime(raw["retryAt"])) {
    state.retryAt = raw["retryAt"];
  }
  if (count(raw["failures"]) && raw["failures"] > 0) {
    state.failures = raw["failures"];
  }
  if (isRecord(raw["services"])) {
    for (const [name, entry] of Object.entries(raw["services"])) {
      const run = isServiceName(name) ? readRun(entry) : undefined;
      if (run !== undefined) {
        state.services[name as ServiceName] = run;
      }
    }
  }
  if (isRecord(raw["seen"])) {
    for (const [id, since] of Object.entries(raw["seen"])) {
      if (id !== "__proto__" && isTime(since)) {
        state.seen[id] = since;
      }
    }
  }
  if (isRecord(raw["pendingEmpty"])) {
    for (const [key, at] of Object.entries(raw["pendingEmpty"])) {
      if (key !== "__proto__" && typeof at === "string") {
        state.pendingEmpty[key] = at;
      }
    }
  }
  return state;
}

/** Whether a key of `seen` or `pendingEmpty` is one of `service`'s: each starts with its service's name. */
export const belongsTo = (key: string, service: ServiceName): boolean => key.startsWith(`${service}:`);

/** The state without anything of `service` (forgotten): its last run, its counts. */
export function withoutService(state: SnapshotsState, service: ServiceName): SnapshotsState {
  const keep = <T>(map: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(map).filter(([key]) => !belongsTo(key, service)));
  const { [service]: _gone, ...services } = state.services;
  return { ...state, services, seen: keep(state.seen), pendingEmpty: keep(state.pendingEmpty) };
}

/**
 * Whether a capture is due: never run, a last run that cannot be read or lies
 * ahead of the clock, or a slot of the schedule has come since. A pass missed
 * while the computer was off runs once when it is back.
 */
export function isDue(lastRunAt: string | undefined, schedule: SnapshotsConfig["schedule"], now: Date): boolean {
  const last = lastRunAt === undefined ? NaN : Date.parse(lastRunAt);
  if (Number.isNaN(last) || last > now.getTime()) {
    return true;
  }
  return nextRunAt(schedule, new Date(last)).getTime() <= now.getTime();
}
