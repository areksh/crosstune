/**
 * The versions of each list, one file a list: `snapshots/<service>/<file>.json`
 * under the config folder (folders 0700, files 0600, written by temp file and
 * rename, compact JSON). A file that cannot be read makes `load` throw: it is
 * never taken for "no history", which would start the list afresh. A version
 * carrying anything but `at`, `name`, `ids`, `deleted` is refused, so no entry
 * id is ever stored (ADR-0016, ADR-0017).
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isServiceName, SERVICES, type ServiceName } from "../services/names.js";
import type { ListHistory, ListKey, ListKind } from "../snapshots/model.js";
import { configDir } from "./config-dir.js";

export interface SnapshotStore {
  load(key: ListKey): ListHistory | undefined;
  save(history: ListHistory): void;
  keys(service?: ServiceName): ListKey[];
  remove(key: ListKey): void;
  removeService(service: ServiceName): void;
}

const KINDS: readonly ListKind[] = ["playlist", "favourite-tracks", "favourite-albums", "favourite-artists"];
const VERSION_PROPERTIES = ["at", "name", "ids", "deleted", "outside"];

/** FNV-1a, 32 bits, in hex: enough to keep two ids' files apart. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** `<kind>` for favourites; for a playlist `playlist-<safe id>-<hash of the id>`. */
export function snapshotFileName(key: ListKey): string {
  if (key.kind !== "playlist") {
    return key.kind;
  }
  // The hash is always there: ids that differ only by case must not share a file on a case-folding file system.
  return `playlist-${key.id.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 100)}-${hash(key.id)}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sameKey = (a: ListKey, b: ListKey): boolean => a.service === b.service && a.kind === b.kind && a.id === b.id;

function readKey(value: unknown): ListKey {
  if (
    !isRecord(value) ||
    !isServiceName(value["service"]) ||
    !KINDS.includes(value["kind"] as ListKind) ||
    typeof value["id"] !== "string"
  ) {
    throw new Error("the key is not valid");
  }
  return { service: value["service"], kind: value["kind"] as ListKind, id: value["id"] };
}

function parseHistory(raw: unknown): ListHistory {
  if (!isRecord(raw) || !Array.isArray(raw["versions"]) || !isRecord(raw["songs"])) {
    throw new Error("not a list's history");
  }
  const key = readKey(raw["key"]);
  for (const version of raw["versions"] as unknown[]) {
    if (!isRecord(version)) {
      throw new Error("a version is not an object");
    }
    const extra = Object.keys(version).find((property) => !VERSION_PROPERTIES.includes(property));
    if (extra !== undefined) {
      throw new Error(`a version carries "${extra}": an entry id is never stored`);
    }
    if (
      typeof version["at"] !== "string" ||
      typeof version["name"] !== "string" ||
      !Array.isArray(version["ids"]) ||
      !version["ids"].every((id) => typeof id === "string") ||
      (version["deleted"] !== undefined && version["deleted"] !== true) ||
      (version["outside"] !== undefined && version["outside"] !== true)
    ) {
      throw new Error("a version has the wrong shape");
    }
  }
  if (raw["account"] !== undefined && typeof raw["account"] !== "string") {
    throw new Error("the account has the wrong shape");
  }
  return {
    key,
    versions: raw["versions"] as ListHistory["versions"],
    songs: raw["songs"] as ListHistory["songs"],
    ...(raw["account"] !== undefined && { account: raw["account"] }),
  };
}

/** Whether `value` is what a list's file holds, by the check `load` makes. */
export function isHistoryShape(value: unknown): boolean {
  try {
    parseHistory(value);
    return true;
  } catch {
    return false;
  }
}

function checkService(service: unknown): asserts service is ServiceName {
  if (!isServiceName(service)) {
    throw new Error(`Not a music service: ${String(service)}`);
  }
}

export function fileSnapshotStore(dir: string = configDir()): SnapshotStore {
  const root = join(dir, "snapshots");
  const folderOf = (service: ServiceName): string => (checkService(service), join(root, service));
  const pathOf = (key: ListKey): string => (checkService(key.service), join(folderOf(key.service), `${snapshotFileName(key)}.json`));
  const relative = (path: string): string => path.slice(dir.length + 1);
  const read = (path: string): ListHistory | undefined => {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw new Error(`${relative(path)} cannot be read (${(error as Error).message})`);
    }
    try {
      return parseHistory(JSON.parse(text));
    } catch (error) {
      throw new Error(`${relative(path)} cannot be read (${(error as Error).message})`);
    }
  };
  return {
    load: (key) => {
      checkService(key.service);
      const path = pathOf(key);
      const history = read(path);
      if (history !== undefined && !sameKey(history.key, key)) {
        throw new Error(`${relative(path)} cannot be read (it holds another list's history)`);
      }
      return history;
    },
    save: (history) => {
      checkService(history.key.service);
      parseHistory(JSON.parse(JSON.stringify(history)));
      const path = pathOf(history.key);
      mkdirSync(folderOf(history.key.service), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.tmp`;
      try {
        writeFileSync(temporary, `${JSON.stringify(history)}\n`, { mode: 0o600 });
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
    keys: (service) => {
      if (service !== undefined) {
        checkService(service);
      }
      const keys: ListKey[] = [];
      for (const name of service === undefined ? SERVICES : [service]) {
        let files: string[];
        try {
          files = readdirSync(folderOf(name));
        } catch {
          continue;
        }
        for (const file of files.filter((f) => f.endsWith(".json"))) {
          try {
            const history = read(join(folderOf(name), file));
            if (history !== undefined && history.key.service === name && file === `${snapshotFileName(history.key)}.json`) {
              keys.push(history.key);
            }
          } catch {
            // A file that cannot be read is not listed; `load` says why.
          }
        }
      }
      return keys;
    },
    remove: (key) => rmSync(pathOf(key), { force: true }),
    removeService: (service) => rmSync(folderOf(service), { recursive: true, force: true }),
  };
}
