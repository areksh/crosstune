import { describe, expect, it, vi } from "vitest";

import type { RunResultSummary } from "../jobs/model.js";
import { DEFAULT_NOTIFY, type Channel, type NotifyConfig, type NotifyState } from "./model.js";
import type { PassFacts } from "./notices.js";
import { notifyAfterPass, type NotifyDeps } from "./pass.js";

const ntfy: Channel = { id: "aaaaaaaa", type: "ntfy", url: "https://ntfy.sh/secret-topic" };
const webhook: Channel = { id: "bbbbbbbb", type: "webhook", url: "https://hooks.example.org/x" };
const NOW = new Date("2026-11-27T10:00:00.000Z");

function result(overrides: Partial<RunResultSummary> = {}): RunResultSummary {
  return { at: NOW.toISOString(), status: "ok", ...overrides } as RunResultSummary;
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
  };
  return { deps: deps as unknown as NotifyDeps & typeof deps };
}

const withChange = (): PassFacts =>
  facts({
    jobs: { status: "ran", invalid: [], reports: [{ jobId: "j1", name: "Fresh", result: result({ added: 3 }) }] },
    jobInfo: new Map([["j1", { name: "Fresh", failures: 0 }]]),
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

  it("does not remember it when every channel failed, and warns per channel", async () => {
    const { deps } = setup([ntfy]);
    deps.send.mockResolvedValue([{ id: ntfy.id, name: "ntfy at ntfy.sh (1)", ok: false, error: "HTTP 500" }]);
    const out = await notifyAfterPass(() => withConflict(), deps);
    expect(deps.state.save).not.toHaveBeenCalled();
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
      jobInfo: new Map([["j1", { name: "Fresh", failures: 0 }]]),
    });
    await notifyAfterPass(() => partial, deps);
    expect(deps.send.mock.calls[0]![1].body).toContain("Fresh is working again.");
  });

  it("does not count a paused or conflicted run as having run", async () => {
    const { deps } = setup([ntfy], { sent: { "failing:j1": { at: NOW.toISOString(), name: "Fresh" } } });
    const paused = facts({
      jobs: { status: "ran", invalid: [], reports: [{ jobId: "j1", name: "Fresh", result: result({ status: "paused" }) }] },
      jobInfo: new Map([["j1", { name: "Fresh", failures: 0 }]]),
    });
    await notifyAfterPass(() => paused, deps);
    expect(deps.send).not.toHaveBeenCalled();
  });
});
