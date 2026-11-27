import { describe, expect, it, vi } from "vitest";

import type { BackupConfig, BackupOutcome, UpkeepState } from "./model.js";
import { withUnconnected } from "./unconnected.js";
import { runUpkeep, SAVE_RETRY_MS, type UpkeepDeps, type UpkeepMemo } from "./upkeep.js";

const NOW = new Date("2026-11-27T06:00:00.000Z");
const CONFIG: BackupConfig = { directory: "/b", keep: 14, schedule: { every: "day", at: "04:00" } };
const OK: BackupOutcome = { at: NOW.toISOString(), status: "ok", services: [{ service: "qobuz", result: "written", file: "f.json", removed: 0 }] };
const FAILED: BackupOutcome = { at: NOW.toISOString(), status: "failed", services: [], error: "No music service is connected." };

function setup(overrides: Partial<UpkeepDeps> = {}, stored: UpkeepState = {}) {
  const deps = {
    config: vi.fn(() => ({ config: CONFIG, problems: [] })),
    state: { load: vi.fn(() => stored), save: vi.fn() },
    run: vi.fn(async () => OK),
    now: () => NOW,
    log: vi.fn(),
    warn: vi.fn(),
    ...overrides,
  } satisfies UpkeepDeps;
  return deps;
}

describe("runUpkeep", () => {
  it("does nothing without a configuration", async () => {
    const deps = setup({ config: vi.fn(() => ({ problems: [] })) });
    await runUpkeep(deps);
    expect(deps.state.load).not.toHaveBeenCalled();
    expect(deps.state.save).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("does nothing when it is not due", async () => {
    const deps = setup({}, { backup: { failures: 0, nextRunAt: "2026-11-28T04:00:00.000Z" } });
    await runUpkeep(deps);
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.state.save).not.toHaveBeenCalled();
  });

  it("runs when due, logs each line, and saves the next time", async () => {
    const deps = setup();
    await runUpkeep(deps);
    expect(deps.run).toHaveBeenCalledWith(CONFIG);
    expect(deps.log).toHaveBeenCalledWith("Backup: Qobuz: backed up to f.json");
    const saved = deps.state.save.mock.calls[0]?.[0] as UpkeepState;
    expect(saved.backup).toMatchObject({ failures: 0, lastRunAt: NOW.toISOString(), nextRunAt: "2026-11-28T04:00:00.000Z" });
  });

  it("keeps other keys of the state when saving", async () => {
    const deps = setup({}, { other: 1 } as UpkeepState);
    await runUpkeep(deps);
    expect(deps.state.save.mock.calls[0]?.[0]).toMatchObject({ other: 1 });
  });

  it("does not run in a busy pass", async () => {
    const deps = setup();
    await runUpkeep(deps, "busy");
    expect(deps.config).not.toHaveBeenCalled();
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("skips, with one warning, when the configuration cannot be read", async () => {
    const deps = setup({
      config: vi.fn(() => {
        throw new Error("settings.json cannot be read");
      }),
    });
    await runUpkeep(deps);
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledWith("Backup skipped: settings.json cannot be read");
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("never throws, whatever breaks", async () => {
    const rejecting = setup({ run: vi.fn(async () => Promise.reject(new Error("boom"))) });
    await expect(runUpkeep(rejecting)).resolves.toBeUndefined();
    expect(rejecting.warn).toHaveBeenCalledWith("Backup skipped: boom");
    const saving = setup();
    saving.state.save.mockImplementation(() => {
      throw new Error("disk full");
    });
    await expect(runUpkeep(saving)).resolves.toBeUndefined();
    expect(saving.warn).toHaveBeenCalledWith("Backup skipped: disk full");
    const logging = setup({ log: vi.fn(() => { throw "odd"; }) });
    await expect(runUpkeep(logging)).resolves.toBeUndefined();
  });

  it("retries later after a failure, and counts it", async () => {
    const deps = setup({ run: vi.fn(async () => FAILED) });
    await runUpkeep(deps);
    const saved = (deps.state.save.mock.calls[0]?.[0] as UpkeepState).backup;
    expect(saved?.failures).toBe(1);
    expect(new Date(saved?.nextRunAt ?? "").getTime()).toBeLessThan(new Date("2026-11-28T04:00:00.000Z").getTime());
    expect(new Date(saved?.nextRunAt ?? "").getTime()).toBeGreaterThan(NOW.getTime());
  });
});

describe("runUpkeep after a failed save", () => {
  it("saves before logging, so a throwing log prevents nothing", async () => {
    const deps = setup({ log: vi.fn(() => { throw new Error("log broke"); }) });
    await expect(runUpkeep(deps)).resolves.toBeUndefined();
    expect(deps.state.save).toHaveBeenCalledTimes(1);
    expect(deps.state.save.mock.calls[0]?.[0]).toMatchObject({ backup: { failures: 0, nextRunAt: "2026-11-28T04:00:00.000Z" } });
  });

  it("with a memo, does not try again for 15 minutes, and warns once", async () => {
    let clock = NOW.getTime();
    const deps = setup({ now: () => new Date(clock) });
    deps.state.save.mockImplementation(() => {
      throw new Error("read-only");
    });
    const memo: UpkeepMemo = {};
    for (let i = 0; i < 3; i += 1) {
      await runUpkeep(deps, undefined, memo);
      clock += 60_000;
    }
    expect(deps.run).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledWith("Backup: its state could not be saved (read-only); not trying again for 15 minutes.");
    clock = NOW.getTime() + SAVE_RETRY_MS + 60_000;
    await runUpkeep(deps, undefined, memo);
    expect(deps.run).toHaveBeenCalledTimes(2);
  });

  it("a successful save clears the memo", async () => {
    const deps = setup();
    const memo: UpkeepMemo = { notBefore: NOW.getTime() - 1 };
    await runUpkeep(deps, undefined, memo);
    expect(memo.notBefore).toBeUndefined();
  });

  it("without a memo, a failing save is retried at every call", async () => {
    const deps = setup();
    deps.state.save.mockImplementation(() => {
      throw new Error("read-only");
    });
    await runUpkeep(deps);
    await runUpkeep(deps);
    expect(deps.run).toHaveBeenCalledTimes(2);
  });
});

describe("withUnconnected", () => {
  const written = { service: "qobuz" as const, result: "written" as const, file: "f", removed: 0 };
  const at = NOW.toISOString();

  it("adds a failed entry for each service that did not connect, and recomputes the status", () => {
    const outcome = withUnconnected({ at, status: "ok", services: [written] }, [{ service: "tidal", error: "needs you to sign in again" }]);
    expect(outcome.status).toBe("partial");
    expect(outcome.services).toEqual([written, { service: "tidal", result: "failed", removed: 0, error: "needs you to sign in again" }]);
  });

  it("is failed when nothing was backed up", () => {
    const outcome = withUnconnected({ at, status: "failed", services: [], error: "No music service is connected." }, [{ service: "tidal", error: "x" }]);
    expect(outcome.status).toBe("failed");
    expect(outcome.services).toHaveLength(1);
    expect(outcome.error).toBeUndefined();
  });

  it("changes nothing when all connected", () => {
    const base = { at, status: "ok" as const, services: [written] };
    expect(withUnconnected(base, [])).toEqual(base);
  });

  it("keeps the run's own error when nothing is saved and nothing else failed", () => {
    const base = { at, status: "failed" as const, services: [], error: "No music service is connected." };
    expect(withUnconnected(base, [])).toEqual(base);
  });
});
