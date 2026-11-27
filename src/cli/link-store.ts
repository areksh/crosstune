/** Linked playlists on disk: `links.json` and `links-state/<id>.json`, owner-only. */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { emptyLinkState, type LinkState } from "../sync/model.js";
import { parseLinksFile, type Link } from "../sync/runner.js";
import { configDir } from "./config-dir.js";
import { withLockSync, type SyncLockOptions } from "./file-lock.js";

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function writeAtomically(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

export function fileLinkStore(dir: string = configDir(), lockOptions: SyncLockOptions = {}) {
  const path = join(dir, "links.json");
  const read = () => {
    const text = readText(path);
    if (text === undefined) {
      return { raw: [] as unknown[], parsed: { links: [] as Link[], invalid: [] } };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      throw new Error(`${path} cannot be read (${error instanceof Error ? error.message : String(error)}); fix or remove it`);
    }
    // Valid JSON of the wrong shape (`null`, `{"links":5}`) is as unreadable as bad JSON.
    const links = typeof raw === "object" && raw !== null ? (raw as { links?: unknown }).links : undefined;
    if (typeof raw !== "object" || raw === null || (links !== undefined && !Array.isArray(links))) {
      throw new Error(`${path} cannot be read (not a links file); fix or remove it`);
    }
    return { raw: (links as unknown[] | undefined) ?? [], parsed: parseLinksFile(raw) };
  };
  return {
    load: () => read().parsed,
    save: (links: Link[]) => {
      // Never overwrite what cannot be read; keep invalid links for a hand fix.
      // Under a lock, so the invalid ones are those of the file as it is now.
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      withLockSync(`${path}.lock`, () => {
        const { raw, parsed } = read();
        writeAtomically(path, { version: 1, links: [...links, ...parsed.invalid.map(({ index }) => raw[index])] });
      }, lockOptions);
    },
  };
}

/** Whether a parsed link state has the shape the store accepts (what `fileLinkStateStore.load` checks). */
export function isLinkStateShape(value: unknown): value is LinkState {
  return typeof value === "object" && value !== null && Array.isArray((value as { conflicts?: unknown }).conflicts);
}

export function fileLinkStateStore(dir: string = configDir()) {
  const pathOf = (id: string): string => {
    if (!/^[0-9a-f]{8}$/.test(id)) {
      throw new Error(`invalid link id ${id}`);
    }
    return join(dir, "links-state", `${id}.json`);
  };
  return {
    load: (id: string): LinkState => {
      const text = readText(pathOf(id));
      if (text === undefined) {
        return emptyLinkState();
      }
      // A state that cannot be read must not be taken as a first link: that
      // would compare the copies afresh and could undo the user's removals.
      const value: unknown = JSON.parse(text);
      if (!isLinkStateShape(value)) {
        throw new Error(`${pathOf(id)} cannot be read; fix or remove it`);
      }
      return { ...emptyLinkState(), ...value };
    },
    save: (id: string, state: LinkState) => writeAtomically(pathOf(id), state),
    remove: (id: string) => rmSync(pathOf(id), { force: true }),
  };
}
