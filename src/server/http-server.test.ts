import * as http from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startServer, type RunningServer } from "./http.js";
import { shared } from "./shared.js";

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
}

/** A raw request, so the Host header and the body can be whatever the test says. */
function send(
  port: number,
  options: { method?: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path, headers: options.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }),
        );
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

describe("the web server", () => {
  let running: RunningServer;

  beforeEach(async () => {
    const staticDir = mkdtempSync(join(tmpdir(), "crosstune-static-"));
    writeFileSync(join(staticDir, "index.html"), '<meta content="__CROSSTUNE_NONCE__">');
    running = await startServer({ staticDir, maxBodyBytes: 100 });
  });

  afterEach(async () => {
    await running.close();
  });

  const local = (): string => `127.0.0.1:${running.port}`;

  it("serves the page to its own host with the security headers", async () => {
    const reply = await send(running.port, { path: "/", headers: { Host: local() } });
    expect(reply.status).toBe(200);
    expect(reply.text).toContain(running.nonce);
    expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    expect(reply.headers["x-frame-options"]).toBe("DENY");
    expect(reply.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  });

  it("does not serve the page (or its nonce) to a foreign host", async () => {
    const reply = await send(running.port, { path: "/", headers: { Host: `attacker.example:${running.port}` } });
    expect(reply.status).toBe(403);
    expect(reply.text).not.toContain(running.nonce);
  });

  it("puts the security headers on API answers too", async () => {
    const reply = await send(running.port, { path: "/api/session", headers: { Host: local() } });
    expect(reply.status).toBe(403);
    expect(reply.headers["x-frame-options"]).toBe("DENY");
  });

  it("refuses a foreign host before reading its body", async () => {
    const reply = await send(running.port, {
      method: "POST",
      path: "/api/anything",
      headers: { Host: `attacker.example:${running.port}`, "Content-Type": "application/json" },
      body: "x".repeat(10_000),
    });
    expect(reply.status).toBe(403);
    expect(JSON.parse(reply.text)).toEqual({ error: "forbidden: host not allowed" });
  });

  it("answers 413 to a body over the limit, however it is sent", async () => {
    const headers = { Host: local(), "X-Crosstune-Nonce": running.nonce, "Content-Type": "application/json" };
    const declared = await send(running.port, { method: "POST", path: "/api/anything", headers, body: "x".repeat(500) });
    expect(declared.status).toBe(413);
    const chunked = await send(running.port, {
      method: "POST",
      path: "/api/anything",
      headers: { ...headers, "Transfer-Encoding": "chunked" },
      body: "x".repeat(500),
    });
    expect(chunked.status).toBe(413);
  });
});

describe("POST /api/doctor over the wire", () => {
  it("runs the checks once for two overlapping requests, and again for a later one", async () => {
    const staticDir = mkdtempSync(join(tmpdir(), "crosstune-static-"));
    writeFileSync(join(staticDir, "index.html"), "<html></html>");
    let release!: () => void;
    let runs = 0;
    const report = { at: "2026-11-27T10:00:00.000Z", results: [], failed: 0, warnings: 0 };
    const running = await startServer({
      staticDir,
      doctor: shared(() => {
        runs += 1;
        return new Promise((resolve) => (release = () => resolve(report)));
      }),
    });
    try {
      const ask = () =>
        send(running.port, {
          method: "POST",
          path: "/api/doctor",
          headers: { Host: `127.0.0.1:${running.port}`, Origin: `http://127.0.0.1:${running.port}`, "X-Crosstune-Nonce": running.nonce, "Content-Type": "application/json" },
          body: "{}",
        });
      const both = Promise.all([ask(), ask()]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      release();
      const [a, b] = await both;
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(JSON.parse(a.text)).toEqual(report);
      expect(runs).toBe(1);
      const later = ask();
      await new Promise((resolve) => setTimeout(resolve, 50));
      release();
      expect((await later).status).toBe(200);
      expect(runs).toBe(2);
    } finally {
      await running.close();
    }
  });
});

describe("startServer port fallback", () => {
  const open: { close(cb?: () => void): unknown }[] = [];
  afterEach(async () => {
    for (const s of open.splice(0)) {
      await new Promise<void>((done) => s.close(() => done()));
    }
  });

  async function hold(): Promise<number> {
    const { createServer } = await import("node:net");
    const blocker = createServer();
    open.push(blocker);
    await new Promise<void>((done) => blocker.listen(0, "127.0.0.1", () => done()));
    return (blocker.address() as { port: number }).port;
  }

  it("listens elsewhere when the port is taken and fallbackPort is set", async () => {
    const taken = await hold();
    const running = await startServer({ port: taken, fallbackPort: true });
    open.push({ close: (cb) => void running.close().then(() => cb?.()) });
    expect(running.fellBack).toBe(true);
    expect(running.port).not.toBe(taken);
  });

  it("fails on a taken port without fallbackPort", async () => {
    const taken = await hold();
    await expect(startServer({ port: taken })).rejects.toMatchObject({ code: "EADDRINUSE" });
  });

  it("does not report a fall back when the port was free", async () => {
    const running = await startServer({ port: 0, fallbackPort: true });
    open.push({ close: (cb) => void running.close().then(() => cb?.()) });
    expect(running.fellBack).toBeUndefined();
  });
});
