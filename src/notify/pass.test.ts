import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { tryAcquireLock } from "../cli/file-lock.js";
import { fileNotifyState } from "../cli/notify-store.js";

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
  let stored = state;
  const deps = {
    config: vi.fn(() => ({ config, problems: [] as string[] })),
    state: { load: vi.fn(() => stored), update: vi.fn((change: (state: NotifyState) => NotifyState) => (stored = change(stored))) },
    send: vi.fn(async (list: readonly Channel[]) => list.map((c) => ({ id: c.id, name: `name ${c.id}`, ok: true }))),
    now: () => NOW,
    warn: vi.fn(),
    platform: "linux" as NodeJS.Platform,
  };
  return { deps: deps as unknown as NotifyDeps & typeof deps, stored: () => stored };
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
    expect(deps.state.update).not.toHaveBeenCalled();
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
    expect(deps.state.update).not.toHaveBeenCalled();
  });

  it("sends one message for a pass with changes", async () => {
    const { deps } = setup([ntfy, webhook]);
    const out = await notifyAfterPass(() => withChange(), deps);
    expect(deps.send).toHaveBeenCalledTimes(1);
    expect(deps.send.mock.calls[0]![0]).toEqual([ntfy, webhook]);
    expect(deps.send.mock.calls[0]![1].body).toContain("Fresh");
    expect(deps.state.update).not.toHaveBeenCalled();
    expect(out.sent).toBe(2);
  });

  it("remembers a standing notice once a channel took it", async () => {
    const { deps, stored } = setup([ntfy]);
    await notifyAfterPass(() => withConflict(), deps);
    expect(deps.state.update).toHaveBeenCalledTimes(1);
    expect(Object.keys(stored().sent)).toEqual(["conflict:l1"]);
  });

  it("remembers it as due again in an hour when every channel failed, and warns per channel", async () => {
    const { deps, stored } = setup([ntfy]);
    deps.send.mockResolvedValue([{ id: ntfy.id, name: "ntfy at ntfy.sh (1)", ok: false, error: "HTTP 500" }]);
    const out = await notifyAfterPass(() => withConflict(), deps);
    expect(stored()).toEqual({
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
    expect(deps.state.update).toHaveBeenCalledTimes(1);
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
    second.deps.state.update.mockImplementation(() => {
      throw new Error("disk full");
    });
    await expect(notifyAfterPass(() => withConflict(), second.deps)).resolves.toBeDefined();
    expect(second.deps.warn).toHaveBeenCalledWith("Could not notify: disk full");
  });

  it("forgets a settled problem even when there is nothing to send", async () => {
    const { deps, stored } = setup([ntfy], { sent: { "conflict:l1": { at: NOW.toISOString() } } });
    await notifyAfterPass(() => facts(), deps);
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.state.update).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual({ sent: {} });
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
    expect(deps.state.update).not.toHaveBeenCalled();
  });

  it("leaves out a desktop channel that cannot deliver here, before anything else", async () => {
    const alone = setup([desktop]);
    alone.deps.platform = "win32";
    const gather = vi.fn(() => withConflict());
    expect(await notifyAfterPass(gather, alone.deps)).toEqual({ sent: 0, results: [] });
    expect(gather).not.toHaveBeenCalled();
    expect(alone.deps.state.load).not.toHaveBeenCalled();
    expect(alone.deps.state.update).not.toHaveBeenCalled();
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

describe("notifyAfterPass beside another process", () => {
  it("keeps a digest stamp another process made while the pass's own message was being sent", async () => {
    const { deps, stored } = setup([ntfy], { sent: {}, digestAt: "2026-11-23T08:00:00.000Z" });
    deps.send.mockImplementation(async (list: readonly Channel[]) => {
      // Meanwhile, another process sends the weekly summary and stamps it.
      deps.state.update((state) => ({ ...state, digestAt: "2026-11-30T08:00:00.000Z", digestTriedAt: "2026-11-30T08:01:00.000Z" }));
      return list.map((c) => ({ id: c.id, name: `name ${c.id}`, ok: true }));
    });
    await notifyAfterPass(() => withConflict(), deps);
    expect(stored()).toEqual({
      sent: { "conflict:l1": { at: NOW.toISOString(), name: "Mix" } },
      digestAt: "2026-11-30T08:00:00.000Z",
      digestTriedAt: "2026-11-30T08:01:00.000Z",
    });
  });

  it("warns and sends no summary when the state's lock cannot be taken", async () => {
    const dir = mkdtempSync(join(tmpdir(), "crosstune-notify-pass-"));
    try {
      const store = fileNotifyState(dir, { waitMs: 50, pause: () => {} });
      store.update(() => ({ sent: {}, digestAt: "2026-11-23T08:00:00.000Z" }));
      const held = tryAcquireLock(join(dir, "notify-state.json.lock"));
      const { deps } = setup([ntfy]);
      const digest = vi.fn(() => ({ records: [], linked: new Set<string>(), attention: ["Qobuz needs you to sign in again."] }));
      const local = { ...deps, state: store, now: () => new Date(2026, 10, 30, 8, 5), digest };
      deps.config.mockReturnValue({ config: { ...DEFAULT_NOTIFY, channels: [ntfy], events: { ...DEFAULT_NOTIFY.events, digest: true } }, problems: [] });
      await expect(notifyAfterPass(() => facts(), local)).resolves.toEqual({ sent: 0, results: [] });
      expect(deps.send).not.toHaveBeenCalled();
      expect(digest).not.toHaveBeenCalled();
      expect(deps.warn).toHaveBeenCalledTimes(1);
      expect(deps.warn.mock.calls[0]![0]).toMatch(/^The weekly summary was skipped: .*being written by another crosstune process/);
      held?.release();
      expect(store.load()).toEqual({ sent: {}, digestAt: "2026-11-23T08:00:00.000Z" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
      update: (change) => {
        stored = structuredClone(change(structuredClone(stored)));
        return structuredClone(stored);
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

describe("notifyAfterPass: the weekly digest", () => {
  // Local-time constructors, so the walk holds in any zone. Monday is 30 November 2026.
  const at = (month: number, day: number, hour: number, minute: number) => new Date(2026, month - 1, day, hour, minute);

  function rig() {
    let clock = at(11, 24, 10, 0);
    let state: NotifyState = { sent: {} };
    const config: NotifyConfig = { ...DEFAULT_NOTIFY, channels: [ntfy], events: { ...DEFAULT_NOTIFY.events } };
    const control = { channelUp: true, empty: false, digestThrows: false, attention: ["Mix: the copies disagree."] };
    const sentTitles: string[] = [];
    const warn = vi.fn();
    const digest = vi.fn(() => {
      if (control.digestThrows) {
        throw new Error("run log cannot be read");
      }
      const when = new Date(clock.getTime() - 24 * 60 * 60 * 1000).toISOString();
      // A pass long before the period, so the log reaches back over all of it (no "since" in the title).
      const before = new Date(clock.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const old = { at: before, jobId: "j0", jobName: "Old", durationMs: 1, result: { at: before, status: "ok" as const, added: 0, removed: 0, dismissed: 0, notes: [] } };
      return {
        records: control.empty
          ? [old]
          : [old, { at: when, jobId: "j1", jobName: "Fresh", durationMs: 1, result: { at: when, status: "ok" as const, added: 2, removed: 0, dismissed: 0, notes: [] } }],
        linked: new Set<string>(),
        attention: control.attention,
      };
    });
    const send = vi.fn(async (list: readonly Channel[], message: Message) => {
      sentTitles.push(message.title);
      return list.map((c) => ({ id: c.id, name: `name ${c.id}`, ok: control.channelUp, ...(!control.channelUp && { error: "HTTP 500" }) }));
    });
    const deps: NotifyDeps = {
      config: () => ({ config, problems: [] }),
      state: {
        load: () => structuredClone(state),
        update: (change) => {
          state = structuredClone(change(structuredClone(state)));
          return structuredClone(state);
        },
      },
      send,
      now: () => clock,
      warn,
      platform: "linux",
      digest,
    };
    return {
      deps, config, control, sentTitles, warn, digest, send,
      state: () => state,
      pass: (when: Date, gather: () => PassFacts = () => facts(), status?: RunSummary["status"]) => {
        clock = when;
        return notifyAfterPass(gather, deps, status);
      },
    };
  }

  const DIGEST_TITLE = "crosstune: the last 7 days";
  const slot = (month: number, day: number) => at(month, day, 8, 0).toISOString();

  it("walks through the weeks", async () => {
    const t = rig();

    // The event is off: nothing is asked, nothing is stamped.
    await t.pass(at(11, 24, 10, 0));
    expect(t.digest).not.toHaveBeenCalled();
    expect(t.state().digestAt).toBeUndefined();

    // Switched on: the first pass notes the time and sends nothing.
    t.config.events.digest = true;
    await t.pass(at(11, 24, 10, 5));
    expect(t.state().digestAt).toBe(at(11, 24, 10, 5).toISOString());
    expect(t.send).not.toHaveBeenCalled();
    expect(t.digest).not.toHaveBeenCalled();

    // Later the same week: nothing.
    await t.pass(at(11, 25, 10, 0));
    expect(t.send).not.toHaveBeenCalled();

    // Monday 08:05: the pass's own message first, then one digest; the pass's own memory survives the stamp.
    const own = await t.pass(at(11, 30, 8, 5), withConflict);
    expect(own.sent).toBe(1);
    expect(t.sentTitles).toEqual(["crosstune: 1 thing needs you", DIGEST_TITLE]);
    expect(t.state().digestAt).toBe(slot(11, 30));
    expect(Object.keys(t.state().sent)).toEqual(["conflict:l1"]);
    const body = t.send.mock.calls[1]![1].body;
    expect(body).toContain("Fresh: 1 pass, +2 songs");
    expect(body).toContain("- Mix: the copies disagree.");

    // 08:20: nothing more, and the pass's own memory is still there.
    await t.pass(at(11, 30, 8, 20), withConflict);
    expect(t.sentTitles).toHaveLength(2);
    expect(t.state().digestAt).toBe(slot(11, 30));
    expect(Object.keys(t.state().sent)).toEqual(["conflict:l1"]);

    // The next Monday with the channel failing: no stamp, a warning, the try recorded.
    t.control.channelUp = false;
    await t.pass(at(12, 7, 8, 5));
    expect(t.sentTitles).toHaveLength(3);
    expect(t.state().digestAt).toBe(slot(11, 30));
    expect(t.state().digestTriedAt).toBe(at(12, 7, 8, 5).toISOString());
    expect(t.warn).toHaveBeenCalledWith("Could not notify name aaaaaaaa: HTTP 500");

    // 20 minutes later: within the retry interval, not tried.
    await t.pass(at(12, 7, 8, 25));
    expect(t.sentTitles).toHaveLength(3);

    // 61 minutes after the try, the channel is back: sent and stamped.
    t.control.channelUp = true;
    await t.pass(at(12, 7, 9, 6));
    expect(t.sentTitles).toHaveLength(4);
    expect(t.state().digestAt).toBe(slot(12, 7));
    expect(t.state().digestTriedAt).toBeUndefined();

    // An empty week with nothing needing attention: stamped, nothing sent.
    t.control.empty = true;
    t.control.attention = [];
    await t.pass(at(12, 14, 8, 5));
    expect(t.sentTitles).toHaveLength(4);
    expect(t.state().digestAt).toBe(slot(12, 14));
    expect(t.state().digestTriedAt).toBeUndefined();
    t.control.empty = false;
    t.control.attention = ["Mix: the copies disagree."];

    // Switched off: the stamp is cleared. On again mid-week: noted, nothing until Monday.
    t.config.events.digest = false;
    await t.pass(at(12, 15, 9, 0));
    expect(t.state().digestAt).toBeUndefined();
    t.config.events.digest = true;
    await t.pass(at(12, 16, 9, 0));
    expect(t.state().digestAt).toBe(at(12, 16, 9, 0).toISOString());
    await t.pass(at(12, 17, 9, 0));
    expect(t.sentTitles).toHaveLength(4);
    await t.pass(at(12, 21, 8, 5));
    expect(t.sentTitles).toHaveLength(5);
    expect(t.state().digestAt).toBe(slot(12, 21));

    // A busy pass on a Monday: nothing, no stamp.
    await t.pass(at(12, 28, 8, 5), () => facts(), "busy");
    expect(t.sentTitles).toHaveLength(5);
    expect(t.state().digestAt).toBe(slot(12, 21));

    // The pass's own step throwing: the digest is still handled.
    const gather = vi.fn((): PassFacts => {
      throw new Error("links.json cannot be read");
    });
    await expect(t.pass(at(12, 28, 8, 10), gather)).resolves.toEqual({ sent: 0, results: [] });
    expect(t.warn).toHaveBeenCalledWith("Notifications skipped: links.json cannot be read");
    expect(t.sentTitles).toHaveLength(6);
    expect(t.state().digestAt).toBe(slot(12, 28));

    // The digest step throwing: the pass's own result comes back, and a warning is given; the claim stays.
    t.control.digestThrows = true;
    const result = await t.pass(at(1 + 12, 4, 8, 5), () => withChange());
    expect(result.sent).toBe(1);
    expect(t.warn).toHaveBeenCalledWith("The weekly summary was skipped: run log cannot be read");
    expect(t.state().digestAt).toBe(slot(12, 28));
    expect(t.state().digestTriedAt).toBe(at(1 + 12, 4, 8, 5).toISOString());
    t.control.digestThrows = false;

    // An empty week with something needing attention (a sign-in failure writes no run record): sent, saying so.
    t.control.empty = true;
    await t.pass(at(1 + 12, 11, 8, 5));
    expect(t.sentTitles).toHaveLength(8);
    expect(t.send.mock.calls.at(-1)![1]).toEqual({
      title: DIGEST_TITLE,
      body: "No scheduled pass ran in the last 7 days.\nNeeds attention:\n- Mix: the copies disagree.",
      urgent: false,
    });
    expect(t.state().digestAt).toBe(slot(1 + 12, 11));
    expect(t.state().digestTriedAt).toBeUndefined();
  });

  it("sends one digest when two passes overlap, however slow the send", async () => {
    const t = rig();
    t.config.events.digest = true;
    await t.pass(at(11, 24, 10, 0));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    t.send.mockImplementation(async (list: readonly Channel[], message: Message) => {
      t.sentTitles.push(message.title);
      await gate;
      return list.map((c) => ({ id: c.id, name: `name ${c.id}`, ok: true }));
    });
    const first = t.pass(at(11, 30, 8, 5));
    const second = t.pass(at(11, 30, 8, 5));
    await Promise.resolve();
    release();
    await Promise.all([first, second]);
    expect(t.sentTitles).toEqual([DIGEST_TITLE]);
    expect(t.digest).toHaveBeenCalledTimes(1);
    expect(t.state().digestAt).toBe(slot(11, 30));
    expect(t.state().digestTriedAt).toBeUndefined();
  });

  it("warns once when the digest cannot be gathered, and does not try again within the hour", async () => {
    const t = rig();
    t.config.events.digest = true;
    await t.pass(at(11, 24, 10, 0));
    t.control.digestThrows = true;
    for (let minute = 5; minute < 65; minute += 1) {
      await t.pass(new Date(at(11, 30, 8, 0).getTime() + minute * MINUTE));
    }
    expect(t.digest).toHaveBeenCalledTimes(1);
    expect(t.warn.mock.calls.filter(([line]) => String(line).startsWith("The weekly summary"))).toEqual([
      ["The weekly summary was skipped: run log cannot be read"],
    ]);
    await t.pass(at(11, 30, 9, 6));
    expect(t.digest).toHaveBeenCalledTimes(2);
    t.control.digestThrows = false;
    await t.pass(at(11, 30, 10, 7));
    expect(t.sentTitles).toEqual([DIGEST_TITLE]);
    expect(t.state().digestAt).toBe(slot(11, 30));
  });

  it.each([
    ["no channel", [] as Channel[], "linux"],
    ["only a desktop channel where it cannot deliver", [desktop], "win32"],
  ] as [string, Channel[], NodeJS.Platform][])("touches nothing but the settings with %s, whatever the digest event says (ADR-0019)", async (_, channels, platform) => {
    for (const on of [false, true]) {
      const { deps } = setup(channels, { sent: {}, digestAt: "2026-11-23T08:00:00.000Z", digestTriedAt: "2026-11-23T08:05:00.000Z" });
      deps.platform = platform;
      deps.config.mockReturnValue({ config: { ...DEFAULT_NOTIFY, channels, events: { ...DEFAULT_NOTIFY.events, digest: on } }, problems: [] });
      const digest = vi.fn(() => ({ records: [], linked: new Set<string>(), attention: ["x"] }));
      const gather = vi.fn(() => withConflict());
      await expect(notifyAfterPass(gather, { ...deps, digest })).resolves.toEqual({ sent: 0, results: [] });
      expect(deps.config).toHaveBeenCalledTimes(1);
      expect(deps.state.load).not.toHaveBeenCalled();
      expect(deps.state.update).not.toHaveBeenCalled();
      expect(digest).not.toHaveBeenCalled();
      expect(gather).not.toHaveBeenCalled();
      expect(deps.send).not.toHaveBeenCalled();
      expect(deps.warn).not.toHaveBeenCalled();
    }
  });

  it("with the event off and a channel, writes only to clear a left-over stamp, once", async () => {
    const t = rig();
    const update = vi.spyOn(t.deps.state, "update");
    // No stamp: a read, no write.
    await t.pass(at(11, 24, 10, 0));
    await t.pass(at(11, 30, 8, 5));
    expect(update).not.toHaveBeenCalled();
    // A stamp left from when it was on: cleared once, not again at the next pass.
    t.config.events.digest = true;
    await t.pass(at(11, 30, 9, 0));
    expect(t.state().digestAt).toBe(at(11, 30, 9, 0).toISOString());
    update.mockClear();
    t.config.events.digest = false;
    await t.pass(at(11, 30, 9, 5));
    expect(update).toHaveBeenCalledTimes(1);
    expect(t.state()).toEqual({ sent: {} });
    await t.pass(at(11, 30, 9, 10));
    await t.pass(at(12, 7, 8, 5));
    expect(update).toHaveBeenCalledTimes(1);
    expect(t.digest).not.toHaveBeenCalled();
    expect(t.send).not.toHaveBeenCalled();
  });

  it("is never asked for without a digest dependency or a channel", async () => {
    const t = rig();
    t.config.events.digest = true;
    delete (t.deps as { digest?: unknown }).digest;
    await t.pass(at(11, 30, 8, 5));
    expect(t.send).not.toHaveBeenCalled();
    expect(t.state().digestAt).toBeUndefined();
    const none = rig();
    none.config.events.digest = true;
    none.config.channels.length = 0;
    await none.pass(at(11, 30, 8, 5));
    expect(none.digest).not.toHaveBeenCalled();
    expect(none.state().digestAt).toBeUndefined();
  });

  it("an old state with no stamp is noted, and the pass's own message goes as before", async () => {
    const t = rig();
    t.config.events.digest = true;
    await t.pass(at(11, 30, 8, 5), withConflict);
    expect(t.sentTitles).toEqual(["crosstune: 1 thing needs you"]);
    expect(t.state().digestAt).toBe(at(11, 30, 8, 5).toISOString());
  });
});
