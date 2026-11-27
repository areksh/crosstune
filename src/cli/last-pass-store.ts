/**
 * When a scheduled pass last ran: `last-pass.json`, `{ "at": "<ISO time>" }`,
 * owner-only, written whole. No lock: it is one field, and when two processes
 * write, the last wins and both are right.
 */

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { HeartbeatStore } from "../jobs/heartbeat.js";
import { configDir } from "./config-dir.js";

export function fileLastPass(dir: string = configDir()): HeartbeatStore {
  const path = join(dir, "last-pass.json");
  return {
    read: () => {
      try {
        const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
        const at = typeof raw === "object" && raw !== null ? (raw as { at?: unknown }).at : undefined;
        return typeof at === "string" ? at : undefined;
      } catch {
        return undefined;
      }
    },
    write: (at) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.tmp`;
      try {
        writeFileSync(temporary, `${JSON.stringify({ at })}\n`, { mode: 0o600 });
        renameSync(temporary, path);
      } catch (error) {
        try {
          unlinkSync(temporary);
        } catch {
          // Never written, or already gone.
        }
        throw error;
      }
    },
  };
}
