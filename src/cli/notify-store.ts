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

function isState(value: unknown): value is NotifyState {
  return (
    typeof value === "object" && value !== null && typeof (value as { sent?: unknown }).sent === "object" &&
    (value as { sent: unknown }).sent !== null && !Array.isArray((value as { sent: unknown }).sent)
  );
}

export function fileNotifyState(dir: string = configDir()): NotifyStateStore {
  const path = join(dir, "notify-state.json");
  return {
    load: () => {
      try {
        const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
        return isState(raw) ? { sent: raw.sent } : { sent: {} };
      } catch {
        return { sent: {} };
      }
    },
    save: (state) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify({ sent: state.sent }, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, path);
    },
  };
}
