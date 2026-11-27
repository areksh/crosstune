import { describe, expect, it, vi } from "vitest";
import type { Message } from "./message.js";
import type { Channel } from "./model.js";
import { send } from "./send.js";

const message: Message = { title: "crosstune: 1 playlist updated", body: "a", urgent: false };
const ntfy: Channel = { id: "aaaaaaaa", type: "ntfy", url: "https://ntfy.example/my-topic", token: "tk_secret" };
const gotify: Channel = { id: "bbbbbbbb", type: "gotify", url: "https://example.org/secret-path", token: "tk_g" };
const webhook: Channel = { id: "cccccccc", type: "webhook", url: "https://hooks.example.org/x", headers: { "X-Key": "tk_h" } };
const desktop: Channel = { id: "dddddddd", type: "desktop" };
const ok = { ok: true, status: 200 };

describe("send", () => {
  it("sends to every channel and reports each", async () => {
    const fetch = vi.fn().mockResolvedValue(ok);
    const run = vi.fn().mockResolvedValue(undefined);
    const results = await send([ntfy, webhook, desktop], message, { fetch, run, platform: "linux" });
    expect(results).toEqual([
      { id: "aaaaaaaa", name: "ntfy at ntfy.example (aaaaaaaa)", ok: true },
      { id: "cccccccc", name: "webhook at hooks.example.org (cccccccc)", ok: true },
      { id: "dddddddd", name: "Desktop notifications (dddddddd)", ok: true },
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]![0]).toBe("https://ntfy.example/");
    expect(fetch.mock.calls[0]![1]).toMatchObject({ method: "POST", headers: { Authorization: "Bearer tk_secret" } });
    expect(fetch.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("notify-send", ["--app-name=crosstune", "--urgency=normal", "--", message.title, message.body]);
  });

  it("goes on when one channel fails, and says how without its address", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 403 })
      .mockRejectedValueOnce(new TypeError("fetch failed: https://example.org/secret-path"))
      .mockResolvedValueOnce(ok);
    const results = await send([ntfy, gotify, webhook], message, { fetch, run: vi.fn(), platform: "linux" });
    expect(results.map((r) => [r.ok, r.error])).toEqual([
      [false, "HTTP 403"],
      [false, "could not be reached"],
      [true, undefined],
    ]);
    expect(JSON.stringify(results)).not.toMatch(/secret|tk_|example\.org\/|my-topic/);
  });

  it("gives up on a channel that hangs, after the timeout, and still sends to the others", async () => {
    const fetch = vi.fn((url: string, init: { signal: AbortSignal }) =>
      url.includes("ntfy")
        ? new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)))
        : Promise.resolve(ok),
    );
    const results = await send([ntfy, webhook], message, { fetch, run: vi.fn(), platform: "linux", timeoutMs: 20 });
    expect(results[0]).toMatchObject({ ok: false, error: "timed out" });
    expect(results[1]).toMatchObject({ ok: true });
  });

  it("calls a plain abort a timeout too", async () => {
    const fetch = vi.fn().mockRejectedValue(Object.assign(new Error("https://x/secret"), { name: "AbortError" }));
    const results = await send([ntfy], message, { fetch, run: vi.fn(), platform: "linux" });
    expect(results[0]).toMatchObject({ ok: false, error: "timed out" });
    expect(JSON.stringify(results)).not.toContain("secret");
  });

  it("skips desktop where there is no command, and reports a command that fails", async () => {
    const skipped = await send([desktop], message, { fetch: vi.fn(), run: vi.fn(), platform: "win32" });
    expect(skipped[0]).toMatchObject({ ok: true, skipped: true });
    const run = vi.fn().mockRejectedValue(new Error("spawn notify-send /home/someone ENOENT"));
    const failed = await send([desktop], message, { fetch: vi.fn(), run, platform: "linux" });
    expect(failed[0]).toMatchObject({ ok: false, error: "the desktop notification command failed" });
    expect(JSON.stringify(failed)).not.toContain("someone");
  });

  it("never rejects", async () => {
    const fetch = vi.fn(() => {
      throw new Error("sync failure https://example.org/secret-path");
    });
    const results = await send([ntfy], message, { fetch, run: vi.fn(), platform: "linux" });
    expect(results[0]).toMatchObject({ ok: false, error: "could not be reached" });
    expect(JSON.stringify(results)).not.toContain("secret");
  });

  it("does not let a failing run throw synchronously", async () => {
    const run = vi.fn(() => {
      throw new Error("boom");
    });
    const results = await send([desktop], message, { fetch: vi.fn(), run, platform: "linux" });
    expect(results[0]).toMatchObject({ ok: false, error: "the desktop notification command failed" });
  });

  it("does not let an unusable address reject the whole send", async () => {
    const broken = { id: "eeeeeeee", type: "webhook", url: "not a url" } as Channel;
    const fetch = vi.fn().mockResolvedValue(ok);
    const results = await send([broken, ntfy], message, { fetch, run: vi.fn(), platform: "linux" });
    expect(results).toEqual([
      { id: "eeeeeeee", name: "webhook (eeeeeeee)", ok: false, error: "could not be reached" },
      { id: "aaaaaaaa", name: "ntfy at ntfy.example (aaaaaaaa)", ok: true },
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
