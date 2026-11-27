import { describe, expect, it, vi } from "vitest";

import type { BackupConfig, BackupOutcome, UpkeepState } from "./model.js";
import { withUnconnected } from "./unconnected.js";
import { backUpNow, keepOutcome, onceWarnedConfig, runUpkeep, SAVE_RETRY_MS, type UpkeepDeps, type UpkeepMemo } from "./upkeep.js";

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
    expect(saving.warn).toHaveBeenCalledWith("Backup: its state could not be saved (disk full); not trying again for 15 minutes.");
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

describe("runUpkeep, one backup at a time", () => {
  it("skips this tick while a backup is running in this process", async () => {
    const deps = setup();
    const memo: UpkeepMemo = { running: true };
    await runUpkeep(deps, undefined, memo);
    expect(deps.run).not.toHaveBeenCalled();
    expect(deps.state.save).not.toHaveBeenCalled();
    expect(memo.running).toBe(true);
  });

  it("is running while it runs, and not after, even when the run throws", async () => {
    const memo: UpkeepMemo = {};
    const seen: (boolean | undefined)[] = [];
    const deps = setup({ run: vi.fn(async () => (seen.push(memo.running), OK)) });
    await runUpkeep(deps, undefined, memo);
    const throwing = setup({ run: vi.fn(async () => (seen.push(memo.running), Promise.reject(new Error("boom")))) });
    await runUpkeep(throwing, undefined, memo);
    expect(seen).toEqual([true, true]);
    expect(memo.running).toBeFalsy();
  });
});

describe("runUpkeep saves what is there when the run ends", () => {
  it("re-reads the state just before saving, keeping what was saved while it ran", async () => {
    const deps = setup();
    deps.state.load.mockReturnValueOnce({}).mockReturnValueOnce({ other: 2, backup: { failures: 4 } } as UpkeepState);
    await runUpkeep(deps);
    const saved = deps.state.save.mock.calls[0]?.[0] as UpkeepState & { other?: number };
    expect(saved.other).toBe(2);
    expect(saved.backup?.failures).toBe(0);
  });

  it("saves nothing when the backup was turned off while it ran", async () => {
    const deps = setup();
    deps.config.mockReturnValueOnce({ config: CONFIG, problems: [] }).mockReturnValueOnce({ problems: [] });
    await runUpkeep(deps);
    expect(deps.run).toHaveBeenCalledTimes(1);
    expect(deps.state.save).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith("Backup: Qobuz: backed up to f.json");
  });

  it("schedules by the settings as they are when it ends", async () => {
    const deps = setup();
    const weekly: BackupConfig = { ...CONFIG, schedule: { every: "week", weekday: 1, at: "04:00" } };
    deps.config.mockReturnValueOnce({ config: CONFIG, problems: [] }).mockReturnValueOnce({ config: weekly, problems: [] });
    await runUpkeep(deps);
    expect((deps.state.save.mock.calls[0]?.[0] as UpkeepState).backup?.nextRunAt).toBe("2026-11-30T04:00:00.000Z");
  });
});

describe("runUpkeep's warnings", () => {
  it("a failed save waits 15 minutes from when the run ended", async () => {
    let clock = NOW.getTime();
    const deps = setup({
      now: () => new Date(clock),
      run: vi.fn(async () => {
        clock += 10 * 60_000;
        return OK;
      }),
    });
    deps.state.save.mockImplementation(() => {
      throw new Error("read-only");
    });
    const memo: UpkeepMemo = {};
    await runUpkeep(deps, undefined, memo);
    expect(memo.notBefore).toBe(NOW.getTime() + 10 * 60_000 + SAVE_RETRY_MS);
  });

  it("a run that throws is not tried again for 15 minutes", async () => {
    let clock = NOW.getTime();
    const deps = setup({ now: () => new Date(clock), run: vi.fn(async () => Promise.reject(new Error("boom"))) });
    const memo: UpkeepMemo = {};
    await runUpkeep(deps, undefined, memo);
    expect(memo.notBefore).toBe(NOW.getTime() + SAVE_RETRY_MS);
    clock += 60_000;
    await runUpkeep(deps, undefined, memo);
    expect(deps.run).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledWith("Backup skipped: boom");
  });

  it("a line that cannot be logged does not stop the next", async () => {
    const two: BackupOutcome = { ...OK, services: [...OK.services, { service: "tidal", result: "unchanged", removed: 0 }] };
    const deps = setup({ run: vi.fn(async () => two) });
    deps.log.mockImplementationOnce(() => {
      throw new Error("log broke");
    });
    await runUpkeep(deps);
    expect(deps.log).toHaveBeenCalledTimes(2);
    expect(deps.log).toHaveBeenLastCalledWith("Backup: TIDAL: nothing changed since the last backup");
    expect(deps.warn).not.toHaveBeenCalled();
  });

  it("says the backup ran when what fails comes after the run", async () => {
    const now = vi.fn(() => NOW);
    const deps = setup({ now });
    deps.run.mockImplementation(async () => {
      now.mockImplementation(() => {
        throw new Error("clock broke");
      });
      return OK;
    });
    deps.state.save.mockImplementation(() => {
      throw new Error("read-only");
    });
    await expect(runUpkeep(deps)).resolves.toBeUndefined();
    expect(deps.warn).toHaveBeenCalledWith("Backup ran, but clock broke");
    expect(deps.warn).not.toHaveBeenCalledWith(expect.stringMatching(/^Backup skipped/));
  });
});

describe("onceWarnedConfig", () => {
  it("lets an unreadable settings.json be warned of once a breakage, as if no backup were set up meanwhile", async () => {
    let broken = true;
    const deps = setup({
      config: vi.fn(
        onceWarnedConfig(() => {
          if (broken) throw new Error("settings.json cannot be read");
          return { config: CONFIG, problems: [] };
        }),
      ),
    });
    for (let pass = 0; pass < 5; pass += 1) {
      await runUpkeep(deps, undefined, {});
    }
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledWith("Backup skipped: settings.json cannot be read");
    expect(deps.run).not.toHaveBeenCalled();
    broken = false;
    await runUpkeep(deps, undefined, {});
    expect(deps.run).toHaveBeenCalledTimes(1);
    broken = true;
    await runUpkeep(deps, undefined, {});
    await runUpkeep(deps, undefined, {});
    expect(deps.warn).toHaveBeenCalledTimes(2);
  });
});

describe("keepOutcome", () => {
  it("saves the state as it is now, with the run laid over it", () => {
    const deps = setup({}, { other: 1, backup: { failures: 2 } } as UpkeepState);
    expect(keepOutcome(deps, FAILED, NOW)).toBe(true);
    expect(deps.state.save.mock.calls[0]?.[0]).toMatchObject({ other: 1, backup: { failures: 3, lastRunAt: NOW.toISOString() } });
  });

  it("keeps the heartbeat a pass left while the backup ran", () => {
    const deps = setup({}, { lastPassAt: "2026-11-27T11:59:00.000Z", backup: { failures: 0 } });
    keepOutcome(deps, OK, NOW);
    expect(deps.state.save.mock.calls[0]?.[0]).toMatchObject({ lastPassAt: "2026-11-27T11:59:00.000Z" });
  });

  it("saves nothing once no backup is set up", () => {
    const deps = setup({ config: vi.fn(() => ({ problems: [] })) });
    expect(keepOutcome(deps, OK, NOW)).toBe(false);
    expect(deps.state.load).not.toHaveBeenCalled();
    expect(deps.state.save).not.toHaveBeenCalled();
  });
});

describe("backUpNow", () => {
  it("runs, keeps the state and answers the outcome", async () => {
    const deps = setup();
    const memo: UpkeepMemo = {};
    expect(await backUpNow(deps, CONFIG, memo)).toEqual(OK);
    expect(deps.run).toHaveBeenCalledWith(CONFIG);
    expect(deps.state.save).toHaveBeenCalledTimes(1);
    expect(memo.running).toBeFalsy();
  });

  it("answers nothing, and runs nothing, while a backup is running in this process", async () => {
    const deps = setup();
    expect(await backUpNow(deps, CONFIG, { running: true })).toBeUndefined();
    expect(deps.run).not.toHaveBeenCalled();
  });

  it("shares the flag with the scheduled run", async () => {
    const memo: UpkeepMemo = {};
    let release: () => void = () => {};
    const slow = setup({ run: vi.fn(() => new Promise<BackupOutcome>((resolve) => (release = () => resolve(OK)))) });
    const scheduled = runUpkeep(slow, undefined, memo);
    await vi.waitFor(() => expect(slow.run).toHaveBeenCalled());
    const now = setup();
    expect(await backUpNow(now, CONFIG, memo)).toBeUndefined();
    release();
    await scheduled;
    expect(await backUpNow(now, CONFIG, memo)).toEqual(OK);
    const ticker = setup();
    const page = backUpNow(slow, CONFIG, memo);
    await runUpkeep(ticker, undefined, memo);
    expect(ticker.run).not.toHaveBeenCalled();
    release();
    await page;
  });

  it("is not running after a run that throws, and saves nothing once turned off", async () => {
    const memo: UpkeepMemo = {};
    const throwing = setup({ run: vi.fn(async () => Promise.reject(new Error("boom"))) });
    await expect(backUpNow(throwing, CONFIG, memo)).rejects.toThrow("boom");
    expect(memo.running).toBeFalsy();
    const off = setup();
    off.config.mockReturnValue({ problems: [] });
    expect(await backUpNow(off, CONFIG, memo)).toEqual(OK);
    expect(off.state.save).not.toHaveBeenCalled();
  });
});
