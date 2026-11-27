/** The folder a backup is written to: private files, whole or not at all. */

import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

import type { BackupFiles } from "../backup/run.js";

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

/**
 * Make the folder itself, private, but never its parents: with the folder on a
 * disk that is not mounted, backups would otherwise go under the mount point.
 */
function makeFolder(directory: string): void {
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if (codeOf(error) === "EEXIST") {
      return;
    }
    if (codeOf(error) === "ENOENT") {
      throw new Error("The folder's parent does not exist (is the disk connected?).");
    }
    throw error;
  }
}

/** Write `content` to a new file, private from its creation, and on the disk before it is closed. */
function writeDurably(path: string, content: string): void {
  const fd = openSync(path, "w", 0o600);
  try {
    const bytes = Buffer.from(content, "utf8");
    for (let written = 0; written < bytes.length; ) {
      written += writeSync(fd, bytes, written, bytes.length - written);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Best effort: the rename itself on the disk. Some systems cannot sync a folder. */
function syncFolder(directory: string): void {
  try {
    const fd = openSync(directory, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Not every system can.
  }
}

export function fileBackupFiles(): BackupFiles {
  return {
    list: (directory) => {
      try {
        return readdirSync(directory);
      } catch (error) {
        if (codeOf(error) === "ENOENT") {
          return [];
        }
        throw error;
      }
    },
    read: (directory, name) => readFileSync(join(directory, name), "utf8"),
    write: (directory, name, content) => {
      makeFolder(directory);
      const path = join(directory, name);
      const temporary = `${path}.${process.pid}.tmp`;
      try {
        writeDurably(temporary, content);
        renameSync(temporary, path);
      } catch (error) {
        try {
          unlinkSync(temporary);
        } catch {
          // Never written, or already gone.
        }
        throw error;
      }
      syncFolder(directory);
    },
    remove: (directory, name) => unlinkSync(join(directory, name)),
  };
}
