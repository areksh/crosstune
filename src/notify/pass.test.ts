import { describe, expect, it, vi } from "vitest";

import type { RunResultSummary } from "../jobs/model.js";
import type { RunSummary } from "../jobs/run-due.js";
import type { Message } from "./message.js";
import { DEFAULT_NOTIFY, type Channel, type NotifyConfig, type NotifyState } from "./model.js";
import type { JobInfo, PassFacts } from "./notices.js";
import { REMIND_MS, RETRY_MS } from "./outbox.js";
import { notifyAfterPass, onceWarned, type NotifyDeps } from "./pass.js";
import type { SendResult } from "./send.js";

const ntfy: Channel = { id: "aaaaaaaa", type: "ntfy", url: "https://ntfy.sh/secret-topic" };
const webhook: Channel = { id: "bbbbbbbb", type: "webhook", url: "https://hooks.example.org/x" };
const desktop: Channel = { id: "cccccccc", type: "desktop" };
const NOW = new Date("2026-11-27T10:00:00.000Z");

function result(overrides: Partial<RunResultSummary> = {}): RunResultSummary {
  return { at: NOW.toISOString(), status: "ok", ...overrides } as RunResultSummary;
}

function info(name: string, overrides: Partial<JobInfo> = {}): JobInfo {
  return { name, failures: 0, suggestions: 0, paused: false, ...overrides };
}

function facts(overrides: Partial<PassFacts> = {}): PassFacts {
  return {
    jobs: { status: "nothing-due", reports: [], invalid: [] },
    jobInfo: new Map(),
    links: { reports: [], all: [], blocked: [] },
    flags: {},
    accounts: [],
    ...overrides,
  };
}

function setup(channels: Channel[], state: NotifyState = { sent: {} }) {
  const config: NotifyConfig = { ...DEFAULT_NOTIFY, channels, events: { ...DEFAULT_NOTIFY.events } };
  const deps = {
    config: vi.fn(() => ({ config, problems: [] as string[] })),
    state: { load: vi.fn(() => state), save: vi.fn() },
    send: vi.fn(async (list: readonly Channel[]) => list.map((c) => ({ id: c.id, name: `name ${c.id}`, ok: true }))),
    now: () => NOW,
    warn: vi.fn(),
    platform: "linux" as NodeJS.Platform,
  };
  return { deps: deps as unknown as NotifyDeps & typeof deps };
}

const withChange = (): PassFacts =>
  facts({
    jobs: { status: "ran", invalid: [], reports: [{ jobId: "j1", name: "Fresh", result: result({ added: 3 }) }] },
    jobInfo: new Map([["j1", info("Fresh")]]),
  });

const withConflict = (): PassFacts =>
  facts({ links: { reports: [], all: [{ id: "l1", name: "Mix", failures: 0, inConflict: true }], blocked: [] } });

describe("notifyAfterPass", () => {
  it("does nothing at all without a channel", async () => {
    const { deps } = setup([]);
    expect(await notifyAfterPass(() => withChange(), deps)).toEqual({ sent: 0, results: [] });
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.state.save).not.toHaveBeenCalled();
    expect(deps.state.load).not.toHaveBeenCalled();
  });

  it("does not gather the facts without a channel", async () => {
    const { deps } = setup([]);
    const gather = vi.fn(() => withChange());
    await notifyAfterPass(gather, deps);
    expect(gather).not.toHaveBeenCalled();
  });

  it("warns and resolves when the facts cannot be gathered", async () => {
    const { deps } = setup([ntfy]);
    const gather = vi.fn((): PassFacts => {
      throw new Error("links.json cannot be read");
    });
    await expect(notifyAfterPass(gather, deps)).resolves.toEqual({ sent: 0, results: [] });
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledWith("Notifications skipped: links.json cannot be read");
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.state.save).not.toHaveBeenCalled();
  });

  it("sends one message for a pass with changes", async () => {
    const { deps } = setup([ntfy, webhook]);
    const out = await notifyAfterPass(() => withChange(), deps);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.send.mock.calls[0]![0]).toEqual([ntfy, webhook]);
    expect(deps.send.mock.calls[0]![1].body).toContain("Fresh");
    expect(deps.state.save).not.toHaveBeenCalled();
    expect(out.sent).toBe(2);
  });

  it("remembers a standing notice once a channel took it", async () => {
    const { deps } = setup([ntfy]);
    await notifyAfterPass(() => withConflict(), deps);
    expect(deps.state.save).toHaveBeenCalledTimes(1);
    expect(Object.keys(deps.state.save.mock.calls[0]![0].sent)).toEqual(["conflict:l1"]);
  });

  it("remembers it as due again in an hour when every channel failed, and warns per channel", async () => {
    const { deps } = setup([ntfy]);
    deps.send.mockResolvedValue([{ id: ntfy.id, name: "ntfy at ntfy.sh (1)", ok: false, error: "HTTP 500" }]);
    const out = await notifyAfterPass(() => withConflict(), deps);
    expect(deps.state.save).toHaveBeenCalledWith({
      sent: { "conflict:l1": { at: new Date(NOW.getTime() - REMIND_MS + RETRY_MS).toISOString(), name: "Mix" } },
    });
    expect(deps.warn).toHaveBeenCalledWith("Could not notify ntfy at ntfy.sh (1): HTTP 500");
    expect(out.sent).toBe(0);
  });

  it("remembers it when one of two channels took it", async () => {
    const { deps } = setup([ntfy, webhook]);
    deps.send.mockResolvedValue([
      { id: ntfy.id, name: "n1", ok: false, error: "HTTP 500" },
      { id: webhook.id, name: "n2", ok: true },
    ]);
    const out = await notifyAfterPass(() => withConflict(), deps);
    expect(deps.state.save).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(out.sent).toBe(1);
  });

  it("skips, with one warning, when the configuration cannot be read", async () => {
    const { deps } = setup([ntfy]);
    deps.config.mockImplementation(() => {
      throw new Error("/x/settings.json cannot be read; fix or remove it");
    });
    await expect(notifyAfterPass(() => withChange(), deps)).resolves.toEqual({ sent: 0, results: [] });
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledWith("Notifications skipped: /x/settings.json cannot be read; fix or remove it");
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("never throws, whatever breaks", async () => {
    const { deps } = setup([ntfy]);
    deps.send.mockRejectedValue(new Error("boom"));
    await expect(notifyAfterPass(() => withChange(), deps)).resolves.toBeDefined();
    expect(deps.warn).toHaveBeenCalledWith("Could not notify: boom");

    const second = setup([ntfy]);
    second.deps.state.save.mockImplementation(() => {
      throw new Error("disk full");
    });
    await expect(notifyAfterPass(() => withConflict(), second.deps)).resolves.toBeDefined();
    expect(second.deps.warn).toHaveBeenCalledWith("Could not notify: disk full");
  });

  it("forgets a settled problem even when there is nothing to send", async () => {
    const { deps } = setup([ntfy], { sent: { "conflict:l1": { at: NOW.toISOString() } } });
    await notifyAfterPass(() => facts(), deps);
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.state.save).toHaveBeenCalledWith({ sent: {} });
  });

  it("counts a partial run as having run, so a recovered job is told", async () => {
    const { deps } = setup([ntfy], { sent: { "failing:j1": { at: NOW.toISOString(), name: "Fresh" } } });
    const partial = facts({
      jobs: { status: "ran", invalid: [], reports: [{ jobId: "j1", name: "Fresh", result: result({ status: "partial" }) }] },
      jobInfo: new Map([["j1", info("Fresh")]]),
    });
    await notifyAfterPass(() => partial, deps);
    expect(deps.send.mock.calls[0]![1].body).toContain("Fresh is working again.");
  });

  it("does not count a paused or conflicted run as having run", async () => {
    const { deps } = setup([ntfy], { sent: { "failing:j1": { at: NOW.toISOString(), name: "Fresh" } } });
    const paused = facts({
      jobs: { status: "ran", invalid: [], reports: [{ jobId: "j1", name: "Fresh", result: result({ status: "paused" }) }] },
      jobInfo: new Map([["j1", info("Fresh")]]),
    });
    await notifyAfterPass(() => paused, deps);
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("does nothing at all after a pass that found the jobs busy", async () => {
    const { deps } = setup([ntfy]);
    const gather = vi.fn(() => withConflict());
    expect(await notifyAfterPass(gather, deps, "busy")).toEqual({ sent: 0, results: [] });
    expect(gather).not.toHaveBeenCalled();
    expect(deps.config).not.toHaveBeenCalled();
    expect(deps.state.load).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
    await notifyAfterPass(gather, deps, "ran");
    expect(deps.send).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the jobs file cannot be read", { status: "jobs-file-error", reports: [], invalid: [], message: "bad" }],
    ["a job is invalid", { status: "nothing-due", reports: [], invalid: [{ index: 0, id: "j1", error: "bad" }] }],
  ] as [string, RunSummary][])("keeps a failing job in mind when %s", async (_, jobs) => {
    const sent = { "failing:j1": { at: NOW.toISOString(), name: "Fresh" } };
    const { deps } = setup([ntfy], { sent });
    await notifyAfterPass(() => facts({ jobs }), deps);
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.state.save).not.toHaveBeenCalled();
  });

  it("leaves out a desktop channel that cannot deliver here, before anything else", async () => {
    const alone = setup([desktop]);
    alone.deps.platform = "win32";
    const gather = vi.fn(() => withConflict());
    expect(await notifyAfterPass(gather, alone.deps)).toEqual({ sent: 0, results: [] });
    expect(gather).not.toHaveBeenCalled();
    expect(alone.deps.state.load).not.toHaveBeenCalled();
    expect(alone.deps.state.save).not.toHaveBeenCalled();
    expect(alone.deps.send).not.toHaveBeenCalled();

    const both = setup([desktop, ntfy]);
    both.deps.platform = "win32";
    await notifyAfterPass(() => withConflict(), both.deps);
    expect(both.deps.send.mock.calls[0]![0]).toEqual([ntfy]);

    const linux = setup([desktop]);
    await notifyAfterPass(() => withConflict(), linux.deps);
    expect(linux.deps.send.mock.calls[0]![0]).toEqual([desktop]);
  });
});

describe("onceWarned", () => {
  it("lets an unreadable configuration be warned of once, until it reads again", async () => {
    const { deps } = setup([ntfy]);
    let broken = true;
    const read = deps.config.getMockImplementation()!;
    deps.config = vi.fn(
      onceWarned(() => {
        if (broken) {
          throw new Error("/x/settings.json cannot be read; fix or remove it");
        }
        return read();
      }),
    );
    for (let pass = 0; pass < 5; pass += 1) {
      await notifyAfterPass(() => withChange(), deps);
    }
    expect(deps.warn).toHaveBeenCalledTimes(1);
    expect(deps.warn).toHaveBeenCalledWith("Notifications skipped: /x/settings.json cannot be read; fix or remove it");
    expect(deps.send).not.toHaveBeenCalled();
    broken = false;
    await notifyAfterPass(() => withChange(), deps);
    expect(deps.send).toHaveBeenCalledTimes(1);
    broken = true;
    await notifyAfterPass(() => withChange(), deps);
    await notifyAfterPass(() => withChange(), deps);
    expect(deps.warn).toHaveBeenCalledTimes(2);
  });
});

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Passes in a row, as `serve` or cron makes them: a clock that is moved on, a
 * state kept between passes, a channel that can be made to fail, and every
 * attempt, message and warning counted.
 */
function passes(channels: Channel[] = [ntfy]) {
  let now = NOW.getTime();
  let stored: NotifyState = { sent: {} };
  const world = { failing: false, attempts: 0, messages: [] as Message[], warnings: [] as string[] };
  const deps: NotifyDeps = {
    config: () => ({ config: { ...DEFAULT_NOTIFY, channels, events: { ...DEFAULT_NOTIFY.events } }, problems: [] }),
    state: {
      load: () => structuredClone(stored),
      save: (state) => {
        stored = structuredClone(state);
      },
    },
    send: async (list, message) => {
      world.attempts += 1;
      if (!world.failing) {
        world.messages.push(message);
      }
      return list.map((c): SendResult => ({ id: c.id, name: `name ${c.id}`, ...(world.failing ? { ok: false, error: "HTTP 500" } : { ok: true }) }));
    },
    now: () => new Date(now),
    warn: (line) => world.warnings.push(line),
    platform: "linux",
  };
  return {
    world,
    at: () => new Date(now),
    advance: (ms: number) => {
      now += ms;
    },
    pass: (gather: (at: Date) => PassFacts) => notifyAfterPass(() => gather(new Date(now)), deps),
    state: () => stored,
  };
}

describe("notifyAfterPass, pass after pass", () => {
  it("tells of a sign-in that ends soon once in two days, and again after a week", async () => {
    const run = passes();
    const endsAt = NOW.getTime() + 10 * DAY;
    const ending = () => facts({ accounts: [{ service: "spotify", endsSoon: true, endsAt }] });
    for (let pass = 0; pass < 8; pass += 1) {
      await run.pass(ending);
      run.advance(6 * HOUR);
    }
    expect(run.world.messages).toHaveLength(1);
    expect(run.world.messages[0]!.body).toBe("Your Spotify sign-in ends on 2026-12-07; sign in again before then.");
    run.advance(7 * DAY - 8 * 6 * HOUR);
    await run.pass(ending);
    expect(run.world.messages).toHaveLength(2);
  });

  it("tells of suggestions that stay waiting once over ten runs of the tidy-up", async () => {
    const run = passes();
    const tidied = (at: Date) =>
      facts({
        jobs: { status: "ran", invalid: [], reports: [{ jobId: "j1", name: "Fresh", result: result({ at: at.toISOString(), added: 0, removed: 0, dismissed: 0, notes: [], suggested: 2 }) }] },
        jobInfo: new Map([["j1", info("Fresh", { suggestions: 2 })]]),
      });
    for (let pass = 0; pass < 10; pass += 1) {
      await run.pass(tidied);
      run.advance(HOUR);
    }
    expect(run.world.messages).toEqual([{ title: "crosstune", body: "Fresh has 2 suggestions waiting.", urgent: false }]);
  });

  it("backs off for an hour while every channel fails, then tells once", async () => {
    const run = passes();
    run.world.failing = true;
    for (let pass = 0; pass < 60; pass += 1) {
      await run.pass(() => withConflict());
      run.advance(MINUTE);
    }
    expect(run.world.attempts).toBeLessThanOrEqual(2);
    expect(run.world.warnings.length).toBeLessThanOrEqual(2);
    expect(run.world.warnings[0]).toBe("Could not notify name aaaaaaaa: HTTP 500");
    run.world.failing = false;
    for (let pass = 0; pass < 120; pass += 1) {
      await run.pass(() => withConflict());
      run.advance(MINUTE);
    }
    expect(run.world.messages).toHaveLength(1);
    expect(run.world.messages[0]!.body).toBe("Mix: its copies disagree. Nothing is written until you settle it in crosstune.");
  });

  it("tells that a job works again at its next good run when that message could not be sent", async () => {
    const run = passes();
    const fresh = (failures: number, status?: RunResultSummary["status"]) => (at: Date) =>
      facts({
        jobs: {
          status: status === undefined ? "nothing-due" : "ran",
          invalid: [],
          reports: status === undefined ? [] : [{ jobId: "j1", name: "Fresh", result: result({ at: at.toISOString(), status, added: 0, removed: 0, dismissed: 0, notes: [] }) }],
        },
        jobInfo: new Map([["j1", info("Fresh", { failures })]]),
      });
    await run.pass(fresh(3, "failed"));
    expect(run.world.messages.map((m) => m.body)).toEqual(["Fresh has failed 3 times in a row; see crosstune for why."]);
    run.advance(HOUR);
    run.world.failing = true;
    await run.pass(fresh(0, "ok"));
    expect(run.world.attempts).toBe(2);
    run.world.failing = false;
    for (let pass = 0; pass < 59; pass += 1) {
      run.advance(MINUTE);
      await run.pass(fresh(0));
    }
    expect(run.world.attempts).toBe(2);
    run.advance(MINUTE);
    await run.pass(fresh(0, "ok"));
    expect(run.world.messages.map((m) => m.body)).toEqual([
      "Fresh has failed 3 times in a row; see crosstune for why.",
      "Fresh is working again.",
    ]);
    run.advance(HOUR);
    await run.pass(fresh(0, "ok"));
    expect(run.world.messages).toHaveLength(2);
  });
});
