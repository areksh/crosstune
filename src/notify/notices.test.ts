import { describe, expect, it } from "vitest";

import type { JobRunReport } from "../jobs/run-due.js";
import type { RunResultSummary } from "../jobs/model.js";
import { noticesOf, type PassFacts } from "./notices.js";

const T = "2026-11-27T06:00:00.000Z";

function result(overrides: Partial<RunResultSummary> = {}): RunResultSummary {
  return { at: T, status: "ok", added: 0, removed: 0, dismissed: 0, notes: [], ...overrides };
}

function report(jobId: string, name: string, overrides: Partial<RunResultSummary> = {}): JobRunReport {
  return { jobId, name, result: result(overrides) };
}

function facts(overrides: Partial<PassFacts> = {}): PassFacts {
  return {
    jobs: { status: "ran", reports: [], invalid: [] },
    jobInfo: new Map(),
    links: { reports: [], all: [], blocked: [] },
    flags: {},
    accounts: [],
    ...overrides,
  };
}

function ran(reports: JobRunReport[]): PassFacts["jobs"] {
  return { status: "ran", reports, invalid: [] };
}

describe("noticesOf", () => {
  it("says nothing about a pass that changed nothing", () => expect(noticesOf(facts({}))).toEqual([]));

  it("reports a job's changes in the words the CLI uses", () => {
    const r = report("j1", "Fresh", { added: 2, removed: 1, suggested: 1 });
    expect(
      noticesOf(facts({ jobs: ran([r]), jobInfo: new Map([["j1", { name: "Fresh", failures: 0 }]]) })),
    ).toEqual([
      {
        key: `changes:j1:${T}`,
        kind: "changes",
        event: "changes",
        standing: false,
        urgent: false,
        text: "Fresh: +2 tracks, -1 track, 1 suggestion",
        subject: { id: "j1", name: "Fresh" },
      },
    ]);
  });

  it("makes no changes notice for dismissed tracks alone", () => {
    const r = report("j1", "Fresh", { dismissed: 3 });
    expect(noticesOf(facts({ jobs: ran([r]), jobInfo: new Map([["j1", { name: "Fresh", failures: 0 }]]) }))).toEqual([]);
  });

  it("leaves out the changes of a job that asked for failures only, or nothing", () => {
    const r = report("j1", "Fresh", { added: 2 });
    for (const notify of ["failures", "off"] as const) {
      expect(
        noticesOf(facts({ jobs: ran([r]), jobInfo: new Map([["j1", { name: "Fresh", notify, failures: 0 }]]) })),
      ).toEqual([]);
    }
  });

  it("reports a linked playlist's changes", () => {
    const r = report("l1", "Mix", { added: 1, status: "partial" });
    const notices = noticesOf(
      facts({ links: { reports: [r], all: [{ id: "l1", name: "Mix", failures: 0, inConflict: false }], blocked: [] } }),
    );
    expect(notices).toMatchObject([{ key: `changes:l1:${T}`, text: "Mix: +1 track", subject: { id: "l1", name: "Mix" } }]);
  });

  it("tells of a job on its third failure in a row, with the error", () => {
    const failed = report("j1", "Fresh", { status: "failed", error: "boom" });
    const at = (failures: number) =>
      noticesOf(facts({ jobs: ran([failed]), jobInfo: new Map([["j1", { name: "Fresh", failures }]]) }));
    expect(at(3)).toEqual([
      {
        key: "failing:j1",
        kind: "failing",
        event: "failures",
        standing: true,
        urgent: true,
        text: "Fresh has failed 3 times in a row: boom",
        subject: { id: "j1", name: "Fresh" },
      },
    ]);
    expect(at(2)).toEqual([]);
  });

  it("still tells of a failing job that asked for failures only, and not of one that asked for nothing", () => {
    const info = (notify: "failures" | "off") => new Map([["j1", { name: "Fresh", notify, failures: 3 }]]);
    expect(noticesOf(facts({ jobInfo: info("failures") })).map((n) => n.key)).toEqual(["failing:j1"]);
    expect(noticesOf(facts({ jobInfo: info("off") }))).toEqual([]);
  });

  it("tells of a failing job that did not run this pass", () => {
    const notices = noticesOf(facts({ jobInfo: new Map([["j1", { name: "Fresh", failures: 4 }]]) }));
    expect(notices.map((n) => n.text)).toEqual(["Fresh has failed 4 times in a row: see the Jobs page"]);
  });

  it("tells of a failing linked playlist", () => {
    const notices = noticesOf(
      facts({ links: { reports: [], all: [{ id: "l1", name: "Mix", failures: 5, inConflict: false }], blocked: [] } }),
    );
    expect(notices.map((n) => [n.key, n.text])).toEqual([["failing:l1", "Mix has failed 5 times in a row: see the Jobs page"]]);
  });

  it("tells of each service that needs a sign-in, once", () => {
    const flag = { since: T, message: "expired" };
    const notices = noticesOf(
      facts({
        flags: { signIn: { tidal: flag } },
        links: { reports: [], all: [], blocked: [{ service: "tidal", message: "no" }] },
      }),
    );
    expect(notices).toEqual([
      {
        key: "sign-in:tidal",
        kind: "sign-in",
        event: "signIn",
        standing: true,
        urgent: true,
        text: "TIDAL needs you to sign in again.",
      },
    ]);
  });

  it("tells of Qobuz's sign-in and of its changed web player", () => {
    const flag = { since: T, message: "x" };
    const notices = noticesOf(facts({ flags: { needsSignIn: flag, bundleBroken: flag } }));
    expect(notices.map((n) => [n.key, n.kind, n.event, n.standing, n.urgent, n.text])).toEqual([
      ["sign-in:qobuz", "sign-in", "signIn", true, true, "Qobuz needs you to sign in again."],
      [
        "bundle:qobuz",
        "bundle",
        "signIn",
        true,
        true,
        "Qobuz changed its web player; crosstune needs updating before its Qobuz playlists can run.",
      ],
    ]);
  });

  it("tells when a sign-in ends, with the date", () => {
    const notices = noticesOf(
      facts({
        accounts: [
          { service: "spotify", endsSoon: true, endsAt: Date.UTC(2027, 0, 15) },
          { service: "tidal", endsSoon: true },
          { service: "qobuz", endsSoon: false, endsAt: Date.UTC(2027, 0, 15) },
        ],
      }),
    );
    expect(notices).toEqual([
      {
        key: "ends-soon:spotify",
        kind: "ends-soon",
        event: "signIn",
        standing: true,
        urgent: false,
        text: "Your Spotify sign-in ends on 2027-01-15; sign in again before then.",
      },
      {
        key: "ends-soon:tidal",
        kind: "ends-soon",
        event: "signIn",
        standing: true,
        urgent: false,
        text: "Your TIDAL sign-in ends soon; sign in again.",
      },
    ]);
  });

  it("tells of a linked playlist in conflict", () => {
    const notices = noticesOf(
      facts({ links: { reports: [], all: [{ id: "l1", name: "Mix", failures: 0, inConflict: true }], blocked: [] } }),
    );
    expect(notices).toEqual([
      {
        key: "conflict:l1",
        kind: "conflict",
        event: "conflicts",
        standing: true,
        urgent: true,
        text: "Mix: its copies disagree. Nothing is written until you settle it in crosstune.",
        subject: { id: "l1", name: "Mix" },
      },
    ]);
  });

  it("puts what needs the user first", () => {
    const r = report("l1", "Mix", { added: 1 });
    const notices = noticesOf(
      facts({
        links: { reports: [r], all: [{ id: "l1", name: "Mix", failures: 0, inConflict: true }], blocked: [] },
        accounts: [{ service: "spotify", endsSoon: true }],
      }),
    );
    expect(notices.map((n) => n.kind)).toEqual(["conflict", "changes", "ends-soon"]);
  });
});
