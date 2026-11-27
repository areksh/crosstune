import { describe, expect, it, vi } from "vitest";

import { DEFAULT_NOTIFY, publicNotify, type Channel, type NotifyConfig } from "../notify/model.js";
import type { SendResult } from "../notify/send.js";
import { MemoryNotify } from "./notify-store.test-support.js";
import { notifyRoutes, type NotifyDeps } from "./notify-routes.js";
import type { ApiRequest } from "./router.js";

const NTFY: Channel = { id: "aaaa1111", type: "ntfy", url: "https://ntfy.example.org/secret-topic", token: "tk_secret" };
const HOOK: Channel = { id: "bbbb2222", type: "webhook", url: "https://hooks.example.net/secret/path", headers: { Authorization: "Bearer secret" } };

function config(...channels: Channel[]): NotifyConfig {
  return { ...DEFAULT_NOTIFY, channels, events: { ...DEFAULT_NOTIFY.events } };
}

function setup(...channels: Channel[]) {
  const store = new MemoryNotify(config(...channels));
  const results: SendResult[] = [{ id: "aaaa1111", name: "ntfy at ntfy.example.org (aaaa1111)", ok: true }];
  const test = vi.fn(async (_channels: readonly Channel[]) => results);
  const deps: NotifyDeps = { store, newId: () => "cccc3333", test };
  const call = (method: string, path: string, body?: unknown) =>
    notifyRoutes({ method, path, headers: {}, body } as ApiRequest, deps);
  return { store, test, call, results };
}

const SECRETS = ["secret", "tk_secret", "Bearer"];

describe("notify routes", () => {
  it("GET answers the masked view", async () => {
    const { call } = setup(NTFY, HOOK);
    const res = await call("GET", "/api/notify");
    expect(res.status).toBe(200);
    const body = res.body as { notify: unknown; problems: string[] };
    expect(body.notify).toEqual(publicNotify(config(NTFY, HOOK)));
    expect(body.problems).toEqual([]);
    for (const secret of SECRETS) {
      expect(JSON.stringify(res.body)).not.toContain(secret);
    }
    expect(JSON.stringify(res.body)).not.toContain("/path");
  });

  it("POST channels adds one and answers the masked view", async () => {
    const { call, store } = setup();
    const res = await call("POST", "/api/notify/channels", { type: "ntfy", url: "https://ntfy.sh/secret-topic", token: "tk_secret" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ notify: publicNotify(store.config) });
    expect(store.config.channels).toHaveLength(1);
    expect(store.config.channels[0]?.id).toBe("cccc3333");
    expect(JSON.stringify(res.body)).not.toContain("secret");
  });

  it("POST channels refuses a bad channel with the reason, and without its address", async () => {
    const { call, store } = setup();
    const res = await call("POST", "/api/notify/channels", { type: "ntfy", url: "https://ntfy.sh/", token: "secret" });
    expect(res.status).toBe(400);
    expect((res.body as { error: string }).error).toMatch(/an ntfy address ends with its topic/);
    expect(JSON.stringify(res.body)).not.toContain("secret");
    expect(store.config.channels).toEqual([]);
    for (const body of [undefined, null, "x", 5, [], { type: "ntfy", url: "https://ntfy.sh/t", extra: 1 }]) {
      expect((await call("POST", "/api/notify/channels", body)).status).toBe(400);
    }
  });

  it("POST channels/remove removes, and answers 404 for an unknown id", async () => {
    const { call, store } = setup(NTFY, HOOK);
    const res = await call("POST", "/api/notify/channels/remove", { id: "aaaa1111" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ notify: publicNotify(config(HOOK)) });
    expect(store.config.channels).toEqual([HOOK]);
    expect(await call("POST", "/api/notify/channels/remove", { id: "zzzz" })).toEqual({ status: 404, body: { error: "no channel zzzz" } });
    for (const body of [undefined, "x", {}, { id: 5 }]) {
      expect((await call("POST", "/api/notify/channels/remove", body)).status).toBe(400);
    }
  });

  it("PUT events changes the switches named", async () => {
    const { call, store } = setup();
    const res = await call("PUT", "/api/notify/events", { changes: false });
    expect(res.status).toBe(200);
    expect((res.body as { notify: { events: unknown } }).notify.events).toEqual({ changes: false, failures: true, signIn: true, conflicts: true, digest: false, outside: false });
    expect(store.config.events.changes).toBe(false);
    for (const body of [undefined, "x", { nope: true }, { changes: "yes" }]) {
      expect((await call("PUT", "/api/notify/events", body)).status).toBe(400);
    }
  });

  it("POST test sends to every channel, or to the one named, and answers the results", async () => {
    const { call, test, results } = setup(NTFY, HOOK);
    const all = await call("POST", "/api/notify/test");
    expect(all).toEqual({ status: 200, body: { results } });
    expect(test).toHaveBeenLastCalledWith([NTFY, HOOK]);
    const one = await call("POST", "/api/notify/test", { id: "bbbb2222" });
    expect(one).toEqual({ status: 200, body: { results } });
    expect(test).toHaveBeenLastCalledWith([HOOK]);
  });

  it("POST test answers 400 with no channels and 404 for an unknown id", async () => {
    const empty = setup();
    expect(await empty.call("POST", "/api/notify/test")).toEqual({ status: 400, body: { error: "There are no channels to test." } });
    const { call, test } = setup(NTFY);
    expect(await call("POST", "/api/notify/test", { id: "zzzz" })).toEqual({ status: 404, body: { error: "no channel zzzz" } });
    expect((await call("POST", "/api/notify/test", { id: 5 })).status).toBe(400);
    expect((await call("POST", "/api/notify/test", "x")).status).toBe(400);
    expect(test).not.toHaveBeenCalled();
  });

  it("answers 404 for anything else", async () => {
    const { call } = setup();
    expect((await call("DELETE", "/api/notify")).status).toBe(404);
    expect((await call("GET", "/api/notify/other")).status).toBe(404);
    expect((await call("GET", "/api/notify/channels")).status).toBe(404);
  });
});
