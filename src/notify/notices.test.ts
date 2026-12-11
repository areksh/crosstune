import { describe, expect, it } from "vitest";

import type { JobRunReport } from "../jobs/run-due.js";
import type { RunResultSummary } from "../jobs/model.js";
import { noticesOf, signInFacts, type JobInfo, type PassFacts } from "./notices.js";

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

function info(name: string, overrides: Partial<JobInfo> = {}): JobInfo {
  return { name, failures: 0, suggestions: 0, paused: false, ...overrides };
}

function ran(reports: JobRunReport[]): PassFacts["jobs"] {
  return { status: "ran", reports, invalid: [] };
}

describe("noticesOf", () => {
  it("says nothing about a pass that changed nothing", () => expect(noticesOf(facts({}))).toEqual([]));

  it("reports a job's changes in the words the CLI uses, leaving out its suggestions", () => {
    const r = report("j1", "Fresh", { added: 2, removed: 1, suggested: 1 });
    expect(
      noticesOf(facts({ jobs: ran([r]), jobInfo: new Map([["j1", info("Fresh")]]) })),
    ).toEqual([
      {
        key: `changes:j1:${T}`,
        kind: "changes",
        event: "changes",
        standing: false,
        urgent: false,
        text: "Fresh: +2 tracks, -1 track",
        subject: { id: "j1", name: "Fresh" },
      },
    ]);
  });

  it("makes no changes notice for a run that only found suggestions", () => {
    const r = report("j1", "Fresh", { suggested: 2 });
    expect(noticesOf(facts({ jobs: ran([r]), jobInfo: new Map([["j1", info("Fresh")]]) }))).toEqual([]);
  });

  it("makes no changes notice for dismissed tracks alone", () => {
    const r = report("j1", "Fresh", { dismissed: 3 });
    expect(noticesOf(facts({ jobs: ran([r]), jobInfo: new Map([["j1", info("Fresh")]]) }))).toEqual([]);
  });

  it("leaves out the changes of a job that asked for failures only, or nothing", () => {
    const r = report("j1", "Fresh", { added: 2 });
    for (const notify of ["failures", "off"] as const) {
      expect(
        noticesOf(facts({ jobs: ran([r]), jobInfo: new Map([["j1", info("Fresh", { notify })]]) })),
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

  it("tells of a job on its third failure in a row, without the error's text", () => {
    const failed = report("j1", "Fresh", { status: "failed", error: "boom" });
    const at = (failures: number) =>
      noticesOf(facts({ jobs: ran([failed]), jobInfo: new Map([["j1", info("Fresh", { failures })]]) }));
    expect(at(3)).toEqual([
      {
        key: "failing:j1",
        kind: "failing",
        event: "failures",
        standing: true,
        urgent: true,
        text: "Fresh has failed 3 times in a row; see crosstune for why.",
        subject: { id: "j1", name: "Fresh" },
      },
    ]);
    expect(at(2)).toEqual([]);
  });

  it("still tells of a failing job that asked for failures only, and not of one that asked for nothing", () => {
    const asking = (notify: "failures" | "off") => new Map([["j1", info("Fresh", { notify, failures: 3 })]]);
    expect(noticesOf(facts({ jobInfo: asking("failures") })).map((n) => n.key)).toEqual(["failing:j1"]);
    expect(noticesOf(facts({ jobInfo: asking("off") }))).toEqual([]);
  });

  it("tells of stale similar artists as a standing notice, even in a pass that did not run the job", () => {
    const notices = noticesOf(facts({ jobInfo: new Map([["j1", info("Discover", { similarStale: true })]]) }));
    expect(notices).toEqual([
      {
        key: "similar:j1",
        kind: "similar",
        event: "failures",
        standing: true,
        urgent: false,
        text: "Discover: similar artists could not be refreshed, so it is using the list it had.",
        subject: { id: "j1", name: "Discover" },
      },
    ]);
  });

  it("leaves the stale similar artists notice out for a job with notify off, and keeps it for failures only", () => {
    const keys = (notify: "off" | "failures") =>
      noticesOf(facts({ jobInfo: new Map([["j1", info("Discover", { notify, similarStale: true })]]) })).map((n) => n.key);
    expect(keys("off")).toEqual([]);
    expect(keys("failures")).toEqual(["similar:j1"]);
  });

  it("tells of a failing job that did not run this pass", () => {
    const notices = noticesOf(facts({ jobInfo: new Map([["j1", info("Fresh", { failures: 4 })]]) }));
    expect(notices.map((n) => n.text)).toEqual(["Fresh has failed 4 times in a row; see crosstune for why."]);
  });

  it("tells of a failing linked playlist", () => {
    const notices = noticesOf(
      facts({ links: { reports: [], all: [{ id: "l1", name: "Mix", failures: 5, inConflict: false }], blocked: [] } }),
    );
    expect(notices.map((n) => [n.key, n.text])).toEqual([["failing:l1", "Mix has failed 5 times in a row; see crosstune for why."]]);
  });

  it("tells of each service that needs a sign-in, once", () => {
    const flag = { since: T, message: "expired" };
    const notices = noticesOf(
      facts({
        flags: { signIn: { tidal: flag } },
        links: { reports: [], all: [], blocked: [{ service: "tidal", reason: "needs-sign-in", message: "no" }] },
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

  it("tells of a link blocked by Qobuz's changed web player as that, not as a sign-in", () => {
    const notices = noticesOf(
      facts({ links: { reports: [], all: [], blocked: [{ service: "qobuz", reason: "bundle-broken", message: "no secret" }] } }),
    );
    expect(notices.map((n) => n.key)).toEqual(["bundle:qobuz"]);
  });

  it("tells of Qobuz's changed web player once, from a flag and a blocked link", () => {
    const flag = { since: T, message: "x" };
    const notices = noticesOf(
      facts({
        flags: { bundleBroken: flag },
        links: { reports: [], all: [], blocked: [{ service: "qobuz", reason: "bundle-broken", message: "no secret" }] },
      }),
    );
    expect(notices.map((n) => n.key)).toEqual(["bundle:qobuz"]);
  });

  it("tells of a sign-in only for a link blocked because it needs one", () => {
    const blocked = (reason: string) =>
      noticesOf(facts({ links: { reports: [], all: [], blocked: [{ service: "spotify", reason, message: "m" } as never] } }));
    expect(blocked("needs-sign-in").map((n) => n.key)).toEqual(["sign-in:spotify"]);
    expect(blocked("something-else")).toEqual([]);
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

  it("tells that a sign-in has ended", () => {
    const notices = noticesOf(facts({ accounts: [{ service: "tidal", endsSoon: true, endsAt: Date.UTC(2026, 10, 1), ended: true }] }));
    expect(notices).toEqual([
      {
        key: "ends-soon:tidal",
        kind: "ends-soon",
        event: "signIn",
        standing: true,
        urgent: true,
        text: "Your TIDAL sign-in has ended; sign in again.",
      },
    ]);
  });

  it("tells of a managed playlist's waiting suggestions as a standing notice", () => {
    const one = noticesOf(facts({ jobInfo: new Map([["j1", info("Fresh", { suggestions: 1 })]]) }));
    expect(one).toEqual([
      {
        key: "suggestions:j1",
        kind: "suggestions",
        event: "changes",
        standing: true,
        urgent: false,
        text: "Fresh has 1 suggestion waiting.",
        subject: { id: "j1", name: "Fresh" },
      },
    ]);
    const many = noticesOf(facts({ jobInfo: new Map([["j1", info("Fresh", { suggestions: 4 })]]) }));
    expect(many.map((n) => n.text)).toEqual(["Fresh has 4 suggestions waiting."]);
    expect(noticesOf(facts({ jobInfo: new Map([["j1", info("Fresh")]]) }))).toEqual([]);
  });

  it("does not tell of the suggestions of a job that asked for failures only, or nothing", () => {
    for (const notify of ["failures", "off"] as const) {
      expect(noticesOf(facts({ jobInfo: new Map([["j1", info("Fresh", { notify, suggestions: 2 })]]) }))).toEqual([]);
    }
  });

  it("tells of a managed playlist paused because its playlist was deleted", () => {
    const notices = noticesOf(facts({ jobInfo: new Map([["j1", info("Fresh", { paused: true })]]) }));
    expect(notices).toEqual([
      {
        key: "paused:j1",
        kind: "paused",
        event: "failures",
        standing: true,
        urgent: true,
        text: "Fresh is paused: its playlist was deleted or cannot be read. Resume or remove it in crosstune.",
        subject: { id: "j1", name: "Fresh" },
      },
    ]);
    const failuresOnly = noticesOf(facts({ jobInfo: new Map([["j1", info("Fresh", { paused: true, notify: "failures" })]]) }));
    expect(failuresOnly.map((n) => n.key)).toEqual(["paused:j1"]);
    expect(noticesOf(facts({ jobInfo: new Map([["j1", info("Fresh", { paused: true, notify: "off" })]]) }))).toEqual([]);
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

describe("signInFacts", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.UTC(2026, 10, 27);

  it("says which sign-ins end within 14 days, and which have ended", () => {
    expect(
      signInFacts(
        [
          { service: "qobuz", endsAt: now + 20 * DAY },
          { service: "tidal", endsAt: now + 13 * DAY },
          { service: "spotify", endsAt: now - DAY },
        ],
        now,
      ),
    ).toEqual([
      { service: "qobuz", endsAt: now + 20 * DAY, endsSoon: false },
      { service: "tidal", endsAt: now + 13 * DAY, endsSoon: true },
      { service: "spotify", endsAt: now - DAY, endsSoon: true, ended: true },
    ]);
  });
});

describe("backup notice", () => {
  const notice = (text: string) => [{ key: "backup", kind: "backup", event: "failures", standing: true, urgent: true, text }];

  it("tells of a failed backup once it has failed twice running, not after one blip", () => {
    expect(noticesOf(facts({ backup: { failures: 1, failedServices: [] } }))).toEqual([]);
    expect(noticesOf(facts({ backup: { failures: 2, failedServices: [] } }))).toEqual(
      notice("The scheduled backup has failed; see crosstune for why."),
    );
    expect(noticesOf(facts({ backup: { failures: 0, failedServices: [] } }))).toEqual([]);
    expect(noticesOf(facts())).toEqual([]);
  });

  it("names a service whose backup has failed twice running while the others work", () => {
    expect(noticesOf(facts({ backup: { failures: 0, failedServices: ["tidal"] } }))).toEqual(
      notice("The scheduled backup of TIDAL failed; see crosstune for why."),
    );
    expect(noticesOf(facts({ backup: { failures: 0, failedServices: ["qobuz", "tidal"] } }))).toEqual(
      notice("The scheduled backup of Qobuz and TIDAL failed; see crosstune for why."),
    );
    expect(noticesOf(facts({ backup: { failures: 0, failedServices: ["qobuz", "tidal", "spotify"] } }))).toEqual(
      notice("The scheduled backup of Qobuz, TIDAL and Spotify failed; see crosstune for why."),
    );
  });

  it("tells of the whole backup failing rather than of its services", () => {
    expect(noticesOf(facts({ backup: { failures: 3, failedServices: ["qobuz", "tidal"] } }))).toEqual(
      notice("The scheduled backup has failed; see crosstune for why."),
    );
  });

  describe("snapshots", () => {
    const at = "2026-11-27T04:30:00.000Z";
    const list = (id: string, name: string, deleted?: true) => ({
      key: { service: "spotify" as const, kind: "playlist" as const, id },
      name,
      ...(deleted && { deleted }),
    });
    const outside = (...lists: ReturnType<typeof list>[]) => noticesOf(facts({ snapshots: { at, outside: lists } }));

    it("says nothing when nothing changed outside crosstune", () => {
      expect(outside()).toEqual([]);
      expect(noticesOf(facts())).toEqual([]);
    });

    it("names one playlist", () => {
      expect(outside(list("spotify:1", "Road Trip"))).toEqual([
        { key: `outside:${at}`, kind: "outside", event: "outside", standing: false, urgent: false, text: "Road Trip changed outside crosstune." },
      ]);
    });

    it("names up to three, then how many more", () => {
      expect(outside(list("spotify:1", "A"), list("spotify:2", "B"))[0]!.text).toBe("A and B changed outside crosstune.");
      expect(outside(list("spotify:1", "A"), list("spotify:2", "B"), list("spotify:3", "C"))[0]!.text).toBe("A, B and C changed outside crosstune.");
      expect(outside(...["A", "B", "C", "D", "E"].map((n, i) => list(`spotify:${i}`, n)))).toHaveLength(1);
      expect(outside(...["A", "B", "C", "D", "E"].map((n, i) => list(`spotify:${i}`, n)))[0]!.text).toBe("A, B, C and 2 more changed outside crosstune.");
    });

    it("says a playlist was deleted when it is the only one", () => {
      expect(outside(list("spotify:1", "Road Trip", true))[0]!.text).toBe("Road Trip was deleted outside crosstune.");
      expect(outside(list("spotify:1", "Road Trip", true), list("spotify:2", "B"))[0]!.text).toBe("Road Trip and B changed outside crosstune.");
    });

    it("cleans the names it was given: control characters become spaces, one line", () => {
      expect(outside(list("spotify:1", "Road\nTrip\u0007  now"), list("spotify:2", "B\r\nInjected: line"))[0]!.text).toBe("Road Trip now and B Injected: line changed outside crosstune.");
    });

    it("names a favourites list with its service", () => {
      const fav = { key: { service: "tidal" as const, kind: "favourite-tracks" as const, id: "" }, name: "Favourite tracks" };
      expect(noticesOf(facts({ snapshots: { at, outside: [fav] } }))[0]!.text).toBe("Favourite tracks on TIDAL changed outside crosstune.");
    });

    it("has a key that is the same for the same pass and new for the next", () => {
      const a = outside(list("spotify:1", "A"))[0]!.key;
      expect(outside(list("spotify:1", "A"))[0]!.key).toBe(a);
      expect(noticesOf(facts({ snapshots: { at: "2026-11-28T04:30:00.000Z", outside: [list("spotify:1", "A")] } }))[0]!.key).not.toBe(a);
    });
  });
});

describe("noticesOf with its own failure count", () => {
  const failed = (failures: number, options?: { failuresBeforeTelling: number }) =>
    noticesOf(
      facts({ jobs: ran([report("j1", "Fresh", { status: "failed", error: "boom" })]), jobInfo: new Map([["j1", info("Fresh", { failures })]]) }),
      options,
    );
  it("tells of a job after 1 failed pass when set so", () => {
    expect(failed(1, { failuresBeforeTelling: 1 })).toHaveLength(1);
    expect(failed(1)).toEqual([]);
    expect(failed(4, { failuresBeforeTelling: 5 })).toEqual([]);
  });
  it("counts a link's failures the same way", () => {
    const links = { reports: [], all: [{ id: "l1", name: "Mix", failures: 1, inConflict: false }], blocked: [] };
    expect(noticesOf(facts({ links }), { failuresBeforeTelling: 1 })).toHaveLength(1);
    expect(noticesOf(facts({ links }))).toEqual([]);
  });
});

describe("signInFacts with its own window", () => {
  it("warns 30 days ahead when set so", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const now = Date.UTC(2026, 10, 27);
    const ends = [{ service: "qobuz" as const, endsAt: now + 20 * DAY }];
    expect(signInFacts(ends, now, 30 * DAY)[0]?.endsSoon).toBe(true);
    expect(signInFacts(ends, now)[0]?.endsSoon).toBe(false);
  });
});
