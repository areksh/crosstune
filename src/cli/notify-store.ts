/**
 * Notifications on disk: the channels and events in `settings.json` under its
 * `notify` key, and what has been announced in `notify-state.json`, both
 * owner-only. A channel's address and token are in the first; neither is ever
 * shown whole (see `src/notify/model.ts`).
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { readNotify, type NotifyConfig } from "../notify/model.js";
import type { NotifyState, NotifyStateStore, NotifyStore } from "../notify/model.js";
import { configDir } from "./config-dir.js";
import { withLockSync, type SyncLockOptions } from "./file-lock.js";
import { fileSettings } from "./settings-store.js";

export type { NotifyState, NotifyStateStore, NotifyStore };

/**
 * `change` is applied to the configuration the file holds now and the result
 * written; a result that is not valid by the strict rules was refused by the
 * change function that made it. A file that cannot be read is never written
 * (`SettingsFileError`).
 */
export function fileNotify(dir: string = configDir()): NotifyStore {
  const section = fileSettings(dir).section("notify");
  return {
    read: () => readNotify(section.read()),
    update: (change) => {
      let written: NotifyConfig | undefined;
      section.update((raw) => {
        written = change(readNotify(raw).config);
        return { channels: written.channels, events: written.events };
      });
      return written as NotifyConfig;
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The entries of a stored state that can be used: a string `at` and maybe a string `name`; the rest is dropped. */
function readState(raw: unknown): NotifyState {
  const sent: NotifyState["sent"] = {};
  if (!isRecord(raw) || !isRecord(raw["sent"])) {
    return { sent };
  }
  const digest = {
    ...(typeof raw["digestAt"] === "string" && { digestAt: raw["digestAt"] }),
    ...(typeof raw["digestTriedAt"] === "string" && { digestTriedAt: raw["digestTriedAt"] }),
  };
  for (const [key, entry] of Object.entries(raw["sent"])) {
    if (key !== "__proto__" && isRecord(entry) && typeof entry["at"] === "string" && (entry["name"] === undefined || typeof entry["name"] === "string")) {
      sent[key] = { at: entry["at"], ...(entry["name"] !== undefined && { name: entry["name"] }) };
    }
  }
  return { sent, ...digest };
}

/**
 * `update` re-reads the file and writes the change under a lock file, as the
 * settings and the run log do, so two processes (the `serve` ticker beside a
 * cron `run-due`) cannot both act on what they read before the other wrote.
 */
export function fileNotifyState(dir: string = configDir(), lockOptions: SyncLockOptions = {}): NotifyStateStore {
  const path = join(dir, "notify-state.json");
  const load = (): NotifyState => {
    try {
      return readState(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      return { sent: {} };
    }
  };
  return {
    load,
    update: (change) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      return withLockSync(`${path}.lock`, () => {
        const current = load();
        const next = change(current);
        if (JSON.stringify(next) !== JSON.stringify(current)) {
          const temporary = `${path}.${process.pid}.tmp`;
          writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
          renameSync(temporary, path);
        }
        return next;
      }, lockOptions);
    },
  };
}
