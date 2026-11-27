/** Runs a backup of every service. File access, services and clock are passed in. */

import { buildBackup, serializeBackup, type ExportClient } from "../features/import-export.js";
import type { ServiceName } from "../services/names.js";
import type { BackupConfig, BackupOutcome, ServiceOutcome } from "./model.js";
import { backupFileName, filesToRemove, ownFiles, sameBackup } from "./plan.js";

export interface BackupFiles {
  list(directory: string): string[];
  read(directory: string, name: string): string;
  write(directory: string, name: string, content: string): void;
  remove(directory: string, name: string): void;
}

export interface BackupDeps {
  services(): Promise<{ service: ServiceName; client: ExportClient }[]>;
  files: BackupFiles;
  now(): Date;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function backUp(
  service: ServiceName,
  client: ExportClient,
  config: BackupConfig,
  deps: BackupDeps,
  now: Date,
): Promise<ServiceOutcome> {
  try {
    const content = serializeBackup(await buildBackup(client, () => now));
    const newest = ownFiles(deps.files.list(config.directory), service)[0];
    if (newest !== undefined && sameBackup(deps.files.read(config.directory, newest), content)) {
      return { service, result: "unchanged", removed: 0 };
    }
    const file = backupFileName(service, now);
    deps.files.write(config.directory, file, content);
    let removed = 0;
    for (const name of filesToRemove(deps.files.list(config.directory), service, config.keep)) {
      try {
        deps.files.remove(config.directory, name);
        removed += 1;
      } catch {
        // An old file that stays is not a failed backup.
      }
    }
    return { service, result: "written", file, removed };
  } catch (error) {
    return { service, result: "failed", removed: 0, error: messageOf(error) };
  }
}

/** Back up every service. Never throws. */
export async function runBackup(config: BackupConfig, deps: BackupDeps): Promise<BackupOutcome> {
  let at: Date;
  try {
    at = deps.now();
  } catch {
    at = new Date();
  }
  const failed = (error: string): BackupOutcome => ({ at: at.toISOString(), status: "failed", services: [], error });
  try {
    const services = await deps.services();
    if (services.length === 0) {
      return failed("No music service is connected.");
    }
    const outcomes: ServiceOutcome[] = [];
    for (const { service, client } of services) {
      outcomes.push(await backUp(service, client, config, deps, at));
    }
    const bad = outcomes.filter((entry) => entry.result === "failed").length;
    return {
      at: at.toISOString(),
      status: bad === 0 ? "ok" : bad === outcomes.length ? "failed" : "partial",
      services: outcomes,
    };
  } catch (error) {
    return failed(messageOf(error));
  }
}
