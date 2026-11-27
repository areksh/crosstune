/**
 * The scheduled backup: `GET /api/backup` reads its settings and what it last
 * did, `PUT /api/backup` sets it, `POST /api/backup/off` turns it off and
 * `POST /api/backup/run` makes a backup now. The folder is the user's own and
 * is shown as is. A backup only reads the services, so running one takes no
 * jobs lock. An unusable `settings.json` is a `SettingsFileError`, which the
 * router answers with 409.
 */

import { BackupError, type BackupConfig, type BackupOutcome, type BackupState } from "../backup/model.js";
import type { ApiRequest, ApiResponse } from "./router.js";

export const BACKUP_PREFIX = "/api/backup";

/** A backup is already running; thrown by `run`. */
export class BackupBusy extends Error {
  constructor() {
    super("A backup is already running.");
  }
}

export interface BackupDeps {
  read(): { config?: BackupConfig; problems: string[] };
  /** @throws {BackupError} for a setting that is not acceptable. */
  set(raw: unknown): BackupConfig;
  off(): void;
  state(): BackupState | undefined;
  /** Back up now and keep the state. @throws {BackupBusy} while one runs. */
  run(): Promise<BackupOutcome>;
}

const fail = (status: number, error: string): ApiResponse => ({ status, body: { error } });

export async function backupRoutes(req: ApiRequest, deps: BackupDeps): Promise<ApiResponse> {
  if (req.path === BACKUP_PREFIX && req.method === "GET") {
    const { config, problems } = deps.read();
    return { status: 200, body: { backup: config ?? null, state: deps.state() ?? null, problems } };
  }
  if (req.path === BACKUP_PREFIX && req.method === "PUT") {
    try {
      return { status: 200, body: { backup: deps.set(req.body) } };
    } catch (error) {
      if (error instanceof BackupError) {
        return fail(400, error.message);
      }
      throw error;
    }
  }
  if (req.path === `${BACKUP_PREFIX}/off` && req.method === "POST") {
    deps.off();
    return { status: 200, body: { backup: null } };
  }
  if (req.path === `${BACKUP_PREFIX}/run` && req.method === "POST") {
    if (deps.read().config === undefined) {
      return fail(400, "Set up a scheduled backup first.");
    }
    try {
      const outcome = await deps.run();
      return { status: 200, body: { outcome, state: deps.state() ?? null } };
    } catch (error) {
      if (error instanceof BackupBusy) {
        return fail(409, error.message);
      }
      throw error;
    }
  }
  return fail(404, "not found");
}
