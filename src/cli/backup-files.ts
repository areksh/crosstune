/** The folder a backup is written to: private files, whole or not at all. */

import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { BackupFiles } from "../backup/run.js";

export function fileBackupFiles(): BackupFiles {
  return {
    list: (directory) => {
      try {
        return readdirSync(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return [];
        }
        throw error;
      }
    },
    read: (directory, name) => readFileSync(join(directory, name), "utf8"),
    write: (directory, name, content) => {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const path = join(directory, name);
      const temporary = `${path}.${process.pid}.tmp`;
      try {
        writeFileSync(temporary, content, { mode: 0o600 });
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
    remove: (directory, name) => unlinkSync(join(directory, name)),
  };
}
