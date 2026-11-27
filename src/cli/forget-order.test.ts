import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { tryAcquireLock } from "./file-lock.js";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "crosstune-forget-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("forget <service> while a capture runs", () => {
  it("is refused before anything else is removed", () => {
    const folder = join(home, "crosstune");
    mkdirSync(folder, { recursive: true });
    const links = JSON.stringify({
      version: 1,
      links: [{ id: "0000abcd", name: "Both ways", createdAt: "2026-11-02T10:00:00.000Z", copies: { qobuz: "qobuz:1", tidal: "tidal:2" }, schedule: { every: "hour" } }],
    });
    writeFileSync(join(folder, "links.json"), links);
    const held = tryAcquireLock(join(folder, "snapshots.lock"));
    try {
      let stderr = "";
      let failed = false;
      try {
        execFileSync(join(process.cwd(), "node_modules", ".bin", "tsx"), ["src/cli.ts", "forget", "qobuz"], {
          env: { ...process.env, XDG_CONFIG_HOME: home },
          stdio: "pipe",
          timeout: 60_000,
        });
      } catch (error) {
        failed = true;
        stderr = String((error as { stderr?: Buffer }).stderr ?? "");
      }
      expect(failed).toBe(true);
      expect(stderr).toContain("A capture is running; try again in a moment.");
      expect(readFileSync(join(folder, "links.json"), "utf8")).toBe(links);
    } finally {
      held?.release();
    }
  }, 90_000);
});
