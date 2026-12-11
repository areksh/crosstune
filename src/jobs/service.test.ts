import { describe, expect, it } from "vitest";

import { qid } from "../services/ids.test-support.js";
import { emptyJobState, type JobsFile, type JobState } from "./model.js";
import { jobsService, UnknownJobError } from "./service.js";
import type { GlobalFlags, RunRecord } from "./stores.js";

const NOW = new Date("2026-11-02T10:00:00.000Z");

const input = {
  name: "Fresh",
  kind: "playlist",
  schedule: { every: "day" },
  target: { type: "created" },
  source: {
    type: "new-releases",
    artists: { type: "list", artists: [{ id: qid(1), name: "Air" }] },
    similar: { perArtist: 2, refreshDays: 30 },
    window: { type: "last-days", days: 30 },
  },
};

function setup(scheduleDefaults?: () => { at: string; weekday: number }) {
  let file: JobsFile = { version: 2, jobs: [] };
  const states = new Map<string, JobState>();
  const runs: RunRecord[] = [];
  const reads = { count: 0 };
  let flags: GlobalFlags = {};
  let n = 0;
  const service = jobsService({
    jobs: { load: () => ({ file, invalid: [] }), save: (f) => void (file = f) },
    state: {
      load: (id) => {
        const state = states.get(id);
        if ((state as unknown) === "unreadable") {
          throw new Error(`jobs-state/${id}.json cannot be read`);
        }
        return state ?? emptyJobState();
      },
      save: (id, s) => void states.set(id, s),
      remove: (id) => void states.delete(id),
    },
    runs: {
      append: (r) => void runs.push(r),
      read: (id, limit = Infinity) => {
        reads.count += 1;
        return runs.filter((r) => id === undefined || r.jobId === id).reverse().slice(0, limit);
      },
    },
    global: { load: () => flags, save: (f) => void (flags = f) },
    newId: () => `0000000${++n}`,
    ...(scheduleDefaults !== undefined && { scheduleDefaults }),
  });
  return { service, states, file: () => file, runs, reads };
}

describe("jobsService", () => {
  it("creates a job with an id and creation time, validated", () => {
    const { service, file } = setup();
    const job = service.create(input, NOW);
    expect(job).toMatchObject({ id: "00000001", createdAt: NOW.toISOString(), edits: "respect", enabled: true });
    expect(file().jobs).toEqual([job]);
    expect(() => service.create({ ...input, schedule: { every: "fortnight" } }, NOW)).toThrow(/every/);
  });

  it("creates a job without a time at the saved one, and stores it so a later change does not move it", () => {
    let saved = { at: "21:00", weekday: 5 };
    const { service, file } = setup(() => saved);
    const job = service.create(input, NOW);
    expect(job.schedule).toEqual({ every: "day", at: "21:00" });
    saved = { at: "03:00", weekday: 2 };
    expect(file().jobs[0]?.schedule).toEqual({ every: "day", at: "21:00" });
  });

  it("ignores an id or creation time in the input", () => {
    const { service } = setup();
    const job = service.create({ ...input, id: "ffffffff", createdAt: "1999-01-01T00:00:00Z" }, NOW);
    expect(job.id).toBe("00000001");
    expect(job.createdAt).toBe(NOW.toISOString());
  });

  it("lists every job's recent runs from one read of the run log", () => {
    const { service, runs, reads } = setup();
    const [a, b, c] = [service.create(input, NOW), service.create({ ...input, name: "Other" }, NOW), service.create({ ...input, name: "Idle" }, NOW)];
    const run = (jobId: string, n: number): RunRecord => {
      const at = new Date(NOW.getTime() + n * 60_000).toISOString();
      return { at, jobId, jobName: jobId, result: { at, status: "ok", added: n, removed: 0, dismissed: 0, notes: [] }, durationMs: 1 };
    };
    for (let n = 0; n < 12; n += 1) {
      runs.push(run(a!.id, n));
      if (n % 5 === 0) {
        runs.push(run(b!.id, n));
      }
    }
    reads.count = 0;
    const listed = service.list();
    expect(reads.count).toBe(1);
    const recent = (id: string) => listed.jobs.find((view) => view.job.id === id)!.recentRuns.map((r) => r.result.added);
    expect(recent(a!.id)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(recent(b!.id)).toEqual([10, 5, 0]);
    expect(recent(c!.id)).toEqual([]);
  });

  it("lists jobs with their state and recent runs", () => {
    const { service, runs } = setup();
    const job = service.create(input, NOW);
    runs.push({ at: "x", jobId: job.id, jobName: job.name, result: { at: "x", status: "ok", added: 1, removed: 0, dismissed: qid(0), notes: [] }, durationMs: 1 });
    const listed = service.list();
    expect(listed.jobs).toEqual([{ job, state: emptyJobState(), recentRuns: [runs[0]] }]);
    expect(listed.flags).toEqual({});
    expect(service.get(job.id)?.job).toEqual(job);
    expect(service.get("ffffffff")).toBeUndefined();
  });

  it("keeps the state when a job is edited", () => {
    const { service, states } = setup();
    const job = service.create(input, NOW);
    states.set(job.id, { ...emptyJobState(), playlistId: qid(5), owned: [{ playlistTrackId: qid(1), trackId: qid(2) }], dismissed: [qid(3)] });
    const updated = service.update(job.id, { ...input, name: "Renamed", source: { ...input.source, window: { type: "last-days", days: 60 } } });
    expect(updated).toMatchObject({ id: job.id, createdAt: job.createdAt, name: "Renamed" });
    expect(states.get(job.id)).toMatchObject({ playlistId: qid(5), dismissed: [qid(3)] });
  });

  it("forgets dismissed tracks when switching to mirror mode", () => {
    const { service, states } = setup();
    const job = service.create(input, NOW);
    states.set(job.id, { ...emptyJobState(), dismissed: [qid(3)] });
    service.update(job.id, { ...input, edits: "mirror" });
    expect(states.get(job.id)?.dismissed).toEqual([]);
  });

  it("drops the similar-artist snapshot when the artists change", () => {
    const { service, states } = setup();
    const job = service.create(input, NOW);
    const similar = { takenAt: "2026-11-01T00:00:00.000Z", artists: [{ id: qid(9), name: "Zero 7" }] };
    states.set(job.id, { ...emptyJobState(), source: { similar } });
    service.update(job.id, { ...input, name: "Same artists" });
    expect(states.get(job.id)?.source?.similar).toEqual(similar);
    service.update(job.id, {
      ...input,
      source: { ...input.source, artists: { type: "list", artists: [{ id: qid(2), name: "Bonobo" }] } },
    });
    expect(states.get(job.id)?.source).toBeUndefined();
  });

  it("pauses and resumes by enabling", () => {
    const { service } = setup();
    const job = service.create(input, NOW);
    expect(service.setEnabled(job.id, false).enabled).toBe(false);
    expect(service.setEnabled(job.id, true).enabled).toBe(true);
  });

  it("resumes a job whose playlist was deleted, to create a new one", () => {
    const { service, states } = setup();
    const job = service.create(input, NOW);
    states.set(job.id, {
      ...emptyJobState(),
      playlistId: qid(5),
      owned: [{ playlistTrackId: qid(1), trackId: qid(2) }],
      dismissed: [qid(3)],
      paused: { reason: "playlist-deleted", since: "x" },
      nextRunAt: "2026-12-01T00:00:00.000Z",
    });
    const state = service.resume(job.id);
    expect(state.paused).toBeUndefined();
    expect(state.playlistId).toBeUndefined();
    expect(state.owned).toEqual([]);
    expect(state.nextRunAt).toBeUndefined();
    expect(state.dismissed).toEqual([qid(3)]);
  });

  it("resumes a job the user paused without forgetting its playlist", () => {
    const { service, states } = setup();
    const job = service.create(input, NOW);
    const before = { ...emptyJobState(), playlistId: qid(5), owned: [{ playlistTrackId: qid(1), trackId: qid(2) }], nextRunAt: "x" };
    states.set(job.id, before);
    expect(service.resume(job.id)).toEqual(before);
  });

  it("lists a job whose state cannot be read, saying so", () => {
    const { service, states } = setup();
    const job = service.create(input, NOW);
    states.set(job.id, "unreadable" as never);
    const listed = service.list();
    expect(listed.jobs[0]).toMatchObject({ job: { id: job.id }, stateError: expect.stringMatching(/cannot be read/) });
  });

  it("removes a job and its state, saying which playlist it managed", () => {
    const { service, states, file } = setup();
    const job = service.create(input, NOW);
    states.set(job.id, { ...emptyJobState(), playlistId: qid(5) });
    expect(service.remove(job.id)).toEqual({ job, playlistId: qid(5) });
    expect(file().jobs).toEqual([]);
    expect(states.has(job.id)).toBe(false);
  });

  it("refuses a second job on a playlist another job manages", () => {
    const { service, states } = setup();
    const first = service.create(input, NOW);
    states.set(first.id, { ...emptyJobState(), playlistId: qid(5) });
    expect(() =>
      service.create({ ...input, target: { type: "adopted", playlistId: qid(5) }, source: undefined, tidy: { dedupe: {} } }, NOW),
    ).toThrow(/already managed by "Fresh"/);
  });

  it("never offers an adopted playlist for deletion", () => {
    const { service } = setup();
    const job = service.create({ ...input, target: { type: "adopted", playlistId: qid(7) } }, NOW);
    expect(service.remove(job.id)).toEqual({ job });
  });

  it("starts the state afresh when the job moves to another playlist", () => {
    const { service, states } = setup();
    const job = service.create({ ...input, target: { type: "adopted", playlistId: qid(7) } }, NOW);
    states.set(job.id, { ...emptyJobState(), owned: [{ playlistTrackId: qid(1), trackId: qid(2) }], dismissed: [qid(3)] });
    service.update(job.id, { ...input, target: { type: "adopted", playlistId: qid(8) } });
    expect(states.get(job.id)).toMatchObject({ owned: [], dismissed: [] });
  });

  it("drops suggestions of a tidy-up that now applies by itself, and ignores others for good", () => {
    const { service, states } = setup();
    const tidy = { upgrade: { mode: "suggest" }, dedupe: { mode: "suggest" } };
    const job = service.create({ ...input, tidy }, NOW);
    const suggestion = (key: string, kind: "upgrade" | "dedupe") => ({
      key,
      tidy: kind,
      summary: key,
      change: { type: "remove" as const, trackId: qid(1) },
      foundAt: "x",
    });
    states.set(job.id, { ...emptyJobState(), suggestions: [suggestion("u", "upgrade"), suggestion("d", "dedupe"), suggestion("d2", "dedupe")] });
    service.update(job.id, { ...input, tidy: { ...tidy, upgrade: { mode: "apply" } } });
    expect(states.get(job.id)?.suggestions.map((s) => s.key)).toEqual(["d", "d2"]);
    const ignored = service.ignore(job.id, ["d"]);
    expect(ignored.suggestions.map((s) => s.key)).toEqual(["d2"]);
    expect(ignored.ignored).toEqual(["d"]);
  });

  it("throws UnknownJobError for an unknown id", () => {
    const { service } = setup();
    expect(() => service.update("ffffffff", input)).toThrow(UnknownJobError);
    expect(() => service.setEnabled("ffffffff", true)).toThrow(/No job ffffffff/);
    expect(() => service.resume("ffffffff")).toThrow(UnknownJobError);
    expect(() => service.remove("ffffffff")).toThrow(UnknownJobError);
  });
});
