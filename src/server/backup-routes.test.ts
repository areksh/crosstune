import { describe, expect, it, vi } from "vitest";

import { BackupError, type BackupConfig, type BackupOutcome, type BackupState } from "../backup/model.js";
import { BackupBusy, backupRoutes, type BackupDeps } from "./backup-routes.js";
import type { ApiRequest } from "./router.js";

const CONFIG: BackupConfig = { directory: "/home/me/Backups", keep: 14, schedule: { every: "day", at: "04:00" } };
const OUTCOME: BackupOutcome = { at: "2026-11-27T04:00:00.000Z", status: "ok", services: [{ service: "qobuz", result: "unchanged", removed: 0 }] };
const STATE: BackupState = { lastRunAt: OUTCOME.at, nextRunAt: "2026-11-28T04:00:00.000Z", failures: 0, last: OUTCOME };

function setup(initial: { config?: BackupConfig; state?: BackupState; problems?: string[] } = {}) {
  let config = initial.config;
  let state = initial.state;
  const deps = {
    read: vi.fn(() => ({ ...(config !== undefined && { config }), problems: initial.problems ?? [] })),
    set: vi.fn((raw: unknown): BackupConfig => {
      if (typeof raw !== "object" || raw === null || (raw as { directory?: unknown }).directory === "relative") {
        throw new BackupError("the folder must be an absolute path");
      }
      config = { ...CONFIG, ...(raw as Partial<BackupConfig>) };
      return config;
    }),
    off: vi.fn(() => {
      config = undefined;
      state = undefined;
    }),
    state: vi.fn(() => state),
    run: vi.fn(async () => {
      state = STATE;
      return OUTCOME;
    }),
  } satisfies BackupDeps;
  const call = (method: string, path: string, body?: unknown) => backupRoutes({ method, path, headers: {}, body } as ApiRequest, deps);
  return { deps, call };
}

describe("backup routes", () => {
  it("GET answers the settings, the state and the problems, with nulls for what is not there", async () => {
    expect((await setup().call("GET", "/api/backup")).body).toEqual({ backup: null, state: null, problems: [] });
    const { call } = setup({ config: CONFIG, state: STATE, problems: ["x"] });
    expect(await call("GET", "/api/backup")).toEqual({ status: 200, body: { backup: CONFIG, state: STATE, problems: ["x"] } });
  });

  it("PUT sets a whole configuration and answers it", async () => {
    const { call, deps } = setup();
    const res = await call("PUT", "/api/backup", { directory: "/data", keep: 5 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ backup: { ...CONFIG, directory: "/data", keep: 5 } });
    expect(deps.set).toHaveBeenCalledWith({ directory: "/data", keep: 5 });
  });

  it("PUT answers 400 with the reason for a setting that is refused, and never 500 for a bad body", async () => {
    const { call } = setup();
    expect(await call("PUT", "/api/backup", { directory: "relative" })).toEqual({
      status: 400,
      body: { error: "the folder must be an absolute path" },
    });
    for (const body of [undefined, null, "x", 5]) {
      expect((await call("PUT", "/api/backup", body)).status).toBe(400);
    }
  });

  it("POST off turns it off", async () => {
    const { call, deps } = setup({ config: CONFIG });
    expect(await call("POST", "/api/backup/off")).toEqual({ status: 200, body: { backup: null } });
    expect(deps.off).toHaveBeenCalled();
  });

  it("POST run runs a backup and answers the outcome and the state", async () => {
    const { call, deps } = setup({ config: CONFIG });
    expect(await call("POST", "/api/backup/run")).toEqual({ status: 200, body: { outcome: OUTCOME, state: STATE } });
    expect(deps.run).toHaveBeenCalledTimes(1);
  });

  it("POST run answers 400 without a configuration, and runs nothing", async () => {
    const { call, deps } = setup();
    expect(await call("POST", "/api/backup/run")).toEqual({ status: 400, body: { error: "Set up a scheduled backup first." } });
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("POST run answers 409 while a backup is already running", async () => {
    const { call, deps } = setup({ config: CONFIG });
    deps.run.mockRejectedValueOnce(new BackupBusy());
    expect(await call("POST", "/api/backup/run")).toEqual({ status: 409, body: { error: "A backup is already running." } });
  });

  it("is not reachable by a GET to the run or off path, or by an unknown path", async () => {
    const { call, deps } = setup({ config: CONFIG });
    for (const [method, path] of [["GET", "/api/backup/run"], ["GET", "/api/backup/off"], ["DELETE", "/api/backup"], ["POST", "/api/backup/x"]]) {
      expect((await call(method as string, path as string)).status).toBe(404);
    }
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.off).not.toHaveBeenCalled();
  });
});
