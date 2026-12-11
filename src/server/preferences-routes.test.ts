import { describe, expect, it, vi } from "vitest";

import { applyPreferencesChange, readPreferences, resetPreferences, type Preferences } from "../settings/preferences.js";
import { handleApi } from "./router.js";
import { preferencesRoutes, type PreferencesDeps } from "./preferences-routes.js";

function setup(counts = { versions: 3, logEntries: 4, logDays: 1 }) {
  let saved: Preferences = readPreferences(undefined);
  const writes: unknown[] = [];
  const deps: PreferencesDeps = {
    store: {
      read: () => saved,
      update: (change) => {
        writes.push(change);
        return (saved = applyPreferencesChange(saved, change));
      },
      reset: (group) => (saved = resetPreferences(saved, group)),
    },
    counts: vi.fn(() => counts),
    onChanged: vi.fn(),
  };
  const call = (method: string, path: string, body?: unknown, port = 4567) =>
    preferencesRoutes({ method, path, headers: {}, body } as never, deps, port);
  return { deps, call, writes, saved: () => saved };
}

describe("preferences routes", () => {
  it("show the values, the defaults and the labels", async () => {
    const { call } = setup();
    const res = await call("GET", "/api/preferences");
    expect(res?.status).toBe(200);
    const body = res?.body as { values: Preferences; defaults: Preferences; labels: { ui: { port: string } } };
    expect(body.values.ui.port).toBe(4567);
    expect(body.defaults.kept.runLogDays).toBe(90);
    expect(body.labels.ui.port).toBe("Port");
  });

  it("says a changed port needs a restart", async () => {
    const { call } = setup();
    await call("PUT", "/api/preferences", { change: { ui: { port: 5000 } } });
    const res = await call("GET", "/api/preferences");
    expect((res?.body as { restartNeeded: string[] }).restartNeeded).toEqual(["ui.port"]);
  });

  it("change a value and tell the process", async () => {
    const { call, deps } = setup();
    const res = await call("PUT", "/api/preferences", { change: { advanced: { readsAtOnce: 2 } } });
    expect(res?.status).toBe(200);
    expect((res?.body as { values: Preferences }).values.advanced.readsAtOnce).toBe(2);
    expect(deps.onChanged).toHaveBeenCalledWith(expect.objectContaining({ advanced: expect.objectContaining({ readsAtOnce: 2 }) }));
    expect(deps.counts).not.toHaveBeenCalled();
  });

  it("answers 400 with the message of a refused change", async () => {
    const { call, writes } = setup();
    const res = await call("PUT", "/api/preferences", { change: { ui: { port: 80 } } });
    expect(res?.status).toBe(400);
    expect((res?.body as { error: string }).error).toMatch(/^Port: /);
    expect(writes).toEqual([]);
  });

  it("writes without asking when a shortening would remove nothing", async () => {
    const { call, saved } = setup({ versions: 0, logEntries: 0, logDays: 1 });
    const res = await call("PUT", "/api/preferences", { change: { kept: { runLogDays: 30 } } });
    expect(res?.status).toBe(200);
    expect(saved().kept.runLogDays).toBe(30);
  });

  it("asks before shortening, writes nothing, then goes ahead with confirm", async () => {
    const { call, writes, deps } = setup();
    const res = await call("PUT", "/api/preferences", { change: { kept: { snapshotDailyDays: 30 } } });
    expect(res).toEqual({
      status: 409,
      body: {
        error: "This removes 3 snapshot versions (as each list next changes) and 4 job log entries. They cannot be brought back.",
        shortening: { versions: 3, logEntries: 4 },
      },
    });
    expect(writes).toEqual([]);
    const ok = await call("PUT", "/api/preferences", { change: { kept: { snapshotDailyDays: 30 } }, confirm: true });
    expect(ok?.status).toBe(200);
    expect(writes).toHaveLength(1);
    expect(deps.onChanged).toHaveBeenCalledTimes(1);
  });

  it("answers 500 and writes nothing when the counting fails", async () => {
    const { call, writes, deps } = setup();
    vi.mocked(deps.counts).mockImplementation(() => {
      throw new Error("no folder");
    });
    const res = await call("PUT", "/api/preferences", { change: { kept: { runLogDays: 30 } } });
    expect(res).toEqual({ status: 500, body: { error: "Could not count what would be removed: no folder" } });
    expect(writes).toEqual([]);
  });

  it("go back to the defaults, for a group or for all", async () => {
    const { call, saved } = setup();
    await call("PUT", "/api/preferences", { change: { advanced: { readsAtOnce: 2 }, ui: { openBrowser: false } } });
    await call("POST", "/api/preferences/reset", { group: "advanced" });
    expect(saved().advanced.readsAtOnce).toBe(5);
    expect(saved().ui.openBrowser).toBe(false);
    const res = await call("POST", "/api/preferences/reset", {});
    expect(res?.status).toBe(200);
    expect(saved().ui.openBrowser).toBe(true);
    expect((await call("POST", "/api/preferences/reset", { group: "nope" }))?.status).toBe(400);
  });

  it("asks before a reset that shortens", async () => {
    const { call, saved } = setup();
    await call("PUT", "/api/preferences", { change: { kept: { runLogDays: 365 } } });
    const res = await call("POST", "/api/preferences/reset", { group: "kept" });
    expect(res?.status).toBe(409);
    expect(saved().kept.runLogDays).toBe(365);
    expect((await call("POST", "/api/preferences/reset", { group: "kept", confirm: true }))?.status).toBe(200);
    expect(saved().kept.runLogDays).toBe(90);
  });
});

describe("the preferences routes in the router", () => {
  it("answer the Settings page, which names every service", async () => {
    const { deps } = setup();
    const res = await handleApi(
      {
        method: "GET",
        path: "/api/preferences",
        headers: { host: "127.0.0.1:4321", origin: "http://127.0.0.1:4321", nonce: "n", service: "all" },
        body: undefined,
      },
      { service: {} as never, session: { displayName: "A", subscriptionLabel: "S" }, nonce: "n", port: 4321, preferencesApi: deps },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ values: { ui: { port: 4567 } } });
  });
});
