import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { emptyJobState, validateJob } from "../jobs/model.js";
import { fileJobStateStore, fileJobStore } from "./job-store.js";
import { passFacts, standingAttention } from "./pass-facts.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const accounts = { signInEnds: () => [] };
const links = { list: () => ({ links: [] }) };

function setup(similarStale: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "crosstune-facts-"));
  dirs.push(dir);
  const job = validateJob({
    id: "a1b2c3d4",
    name: "Discover",
    createdAt: "2026-11-01T00:00:00.000Z",
    kind: "managed-playlist",
    schedule: { every: "day" },
    recipe: { type: "new-releases", artists: { type: "list", artists: [{ id: "qobuz:1", name: "A" }] }, window: { type: "last-days", days: 30 } },
  });
  fileJobStore(dir).save({ version: 3, jobs: [job] });
  const lastResult = { at: "2026-11-28T06:00:00.000Z", status: "partial" as const, added: 0, removed: 0, dismissed: 0, notes: [], ...(similarStale && { similarStale: true as const }) };
  fileJobStateStore(dir).save("a1b2c3d4", { ...emptyJobState(), lastResult });
  return dir;
}

describe("passFacts and standingAttention, stale similar artists", () => {
  it("carries the flag from the saved last result, and lists it as standing", () => {
    const dir = setup(true);
    const idle = { status: "nothing-due" as const, reports: [], invalid: [] };
    expect(passFacts(dir, idle, { reports: [], blocked: [] }, links, accounts).jobInfo.get("a1b2c3d4")?.similarStale).toBe(true);
    expect(standingAttention(dir, accounts, links).join("\n")).toContain("similar artists could not be refreshed");
  });

  it("carries nothing once the last run refreshed", () => {
    const dir = setup(false);
    const idle = { status: "nothing-due" as const, reports: [], invalid: [] };
    expect(passFacts(dir, idle, { reports: [], blocked: [] }, links, accounts).jobInfo.get("a1b2c3d4")?.similarStale).toBeUndefined();
    expect(standingAttention(dir, accounts, links)).toEqual([]);
  });
});
