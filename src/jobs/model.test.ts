import { describe, expect, it } from "vitest";

import { qid } from "../services/ids.test-support.js";
import {
  capList,
  emptyJobState,
  newJobId,
  parseJobsFile,
  parseJobState,
  playlistIdOf,
  ruleInputs,
  smartRules,
  sourceReads,
  validateJob,
  type JobState,
} from "./model.js";

const FEED = {
  type: "new-releases",
  artists: { type: "list", artists: [{ id: qid(1), name: "Röyksopp" }] },
  window: { type: "last-days", days: 30 },
};

/** A minimal valid job as a user (or the UI) would write it. */
function rawJob(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "a1b2c3d4",
    name: "Fresh",
    createdAt: "2026-11-02T10:00:00.000Z",
    kind: "playlist",
    schedule: { every: "day" },
    target: { type: "created" },
    source: FEED,
    ...overrides,
  };
}

/** A version 1 job, as phase 1 wrote it. */
function v1Job(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "a1b2c3d4",
    name: "Fresh",
    createdAt: "2026-11-02T10:00:00.000Z",
    kind: "managed-playlist",
    schedule: { every: "day" },
    recipe: FEED,
    ...overrides,
  };
}

function sourceWith(overrides: Record<string, unknown>): Record<string, unknown> {
  return rawJob({ source: { ...FEED, ...overrides } });
}

describe("validateJob", () => {
  it("fills the defaults", () => {
    expect(validateJob(rawJob())).toEqual({
      id: "a1b2c3d4",
      name: "Fresh",
      createdAt: "2026-11-02T10:00:00.000Z",
      enabled: true,
      kind: "playlist",
      target: { type: "created", isPublic: false },
      edits: "respect",
      schedule: { every: "day", at: "06:00" },
      source: {
        type: "new-releases",
        artists: { type: "list", artists: [{ id: qid(1), name: "Röyksopp" }] },
        window: { type: "last-days", days: 30 },
        include: ["album", "ep-single"],
        hideFavourites: false,
      },
      tidy: {},
    });
  });

  it("keeps a notify choice of failures or off, and leaves out changes and absence", () => {
    expect(validateJob(rawJob({ notify: "failures" })).notify).toBe("failures");
    expect(validateJob(rawJob({ notify: "off" })).notify).toBe("off");
    expect(validateJob(rawJob({ notify: "changes" }))).not.toHaveProperty("notify");
    expect(validateJob(rawJob())).not.toHaveProperty("notify");
  });

  it("round-trips a notify choice through its own output", () => {
    const job = validateJob(rawJob({ notify: "off" }));
    expect(validateJob(JSON.parse(JSON.stringify(job)))).toEqual(job);
  });

  it("refuses a notify choice it does not know", () => {
    expect(() => validateJob(rawJob({ notify: "always" }))).toThrow("notify must be one of: changes, failures, off");
  });

  it("reads a version 1 job as a created playlist with that source", () => {
    const job = validateJob(v1Job({ isPublic: true, edits: "mirror", shape: { maxTracks: 5 } }));
    expect(job).toMatchObject({
      kind: "playlist",
      target: { type: "created", isPublic: true },
      edits: "mirror",
      shape: { maxTracks: 5 },
      source: { type: "new-releases", window: { type: "last-days", days: 30 } },
      tidy: {},
    });
    expect(job).not.toHaveProperty("recipe");
    expect(job).not.toHaveProperty("isPublic");
  });

  it("fills a weekly schedule's weekday (Monday) and time", () => {
    expect(validateJob(rawJob({ schedule: { every: "week" } })).schedule).toEqual({
      every: "week",
      weekday: 1,
      at: "06:00",
    });
  });

  it("keeps the optional parts of a new releases source", () => {
    const job = validateJob(
      sourceWith({
        artists: { type: "favourites" },
        similar: { perArtist: 3 },
        window: { type: "since", date: "2026-01-01" },
        include: ["album"],
        hideFavourites: true,
        exclude: { excludeTracks: ["live"] },
      }),
    );
    expect(job.source).toMatchObject({
      similar: { perArtist: 3, refreshDays: 30 },
      exclude: { excludeTracks: ["live"] },
      hideFavourites: true,
    });
  });

  describe("never", () => {
    const SOURCES: Record<string, Record<string, unknown>> = {
      "new-releases": FEED,
      smart: { type: "smart", from: [{ type: "favourites" }], rules: [{ type: "quality", quality: "hires" }] },
      discovery: { type: "discovery", seeds: { type: "favourites" } },
    };
    const jobWith = (source: Record<string, unknown>) => validateJob(rawJob({ source }));

    it.each(Object.keys(SOURCES))("keeps never on a %s source", (type) => {
      for (const never of ["apply", "ignore"]) {
        expect(jobWith({ ...SOURCES[type], never }).source).toMatchObject({ never });
      }
    });

    it.each(Object.keys(SOURCES))("leaves never out of a %s source when it is not given", (type) => {
      expect(jobWith(SOURCES[type] as Record<string, unknown>).source).not.toHaveProperty("never");
    });

    it.each(["combined", "follow"])("refuses never on a %s source", (type) => {
      const source =
        type === "combined"
          ? { type, inputs: [{ type: "playlist", playlistId: qid(5) }, { type: "favourites" }] }
          : { type, playlistId: qid(5) };
      expect(() => jobWith({ ...source, never: "apply" })).toThrow(/never does not apply to a (combined|follow) source/);
    });

    it("refuses a never that is not apply or ignore", () => {
      expect(() => jobWith({ ...FEED, never: "sometimes" })).toThrow(/source\.never must be one of: apply, ignore/);
    });
  });

  it("fills a combined source's defaults", () => {
    const job = validateJob(
      rawJob({
        source: { type: "combined", inputs: [{ type: "playlist", playlistId: qid(5) }, { type: "favourites" }] },
      }),
    );
    expect(job.source).toEqual({
      type: "combined",
      inputs: [{ type: "playlist", playlistId: qid(5) }, { type: "favourites" }],
      mode: "merge",
      keep: "highest-quality",
      order: "sequential",
      matchSongs: true,
    });
  });

  it("accepts order spread on a combined and on a smart source", () => {
    const combined = validateJob(
      rawJob({
        source: { type: "combined", inputs: [{ type: "playlist", playlistId: qid(5) }, { type: "favourites" }], order: "spread" },
      }),
    );
    expect(combined.source).toMatchObject({ order: "spread" });
    const smart = validateJob(
      rawJob({ source: { type: "smart", from: [{ type: "favourites" }], rules: [{ type: "quality", quality: "hires" }], order: "spread" } }),
    );
    expect(smart.source).toMatchObject({ order: "spread" });
  });

  it("fills follow, smart and discovery defaults", () => {
    expect(validateJob(rawJob({ source: { type: "follow", playlistId: qid(9) } })).source).toEqual({
      type: "follow",
      playlistId: qid(9),
      keepRemoved: false,
    });
    expect(
      validateJob(
        rawJob({
          source: {
            type: "smart",
            from: [{ type: "favourites" }],
            rules: [{ type: "quality", quality: "hires" }, { type: "favourited-within", days: 30 }],
          },
        }),
      ).source,
    ).toEqual({
      type: "smart",
      from: [{ type: "favourites" }],
      rules: [{ type: "quality", quality: "hires" }, { type: "favourited-within", days: 30 }],
      order: "as-listed",
    });
    expect(validateJob(rawJob({ source: { type: "discovery", seeds: { type: "favourites" } } })).source).toEqual({
      type: "discovery",
      seeds: { type: "favourites" },
      similar: { perArtist: 10, refreshDays: 30 },
      artistsPerRotation: 10,
      tracksPerArtist: 3,
      rotation: "week",
      avoidRepeatsFor: 8,
      skipFavouriteTracks: true,
    });
  });

  it("fills each tidy-up's defaults", () => {
    const job = validateJob(
      rawJob({ target: { type: "adopted", playlistId: qid(3) }, source: undefined, tidy: { dedupe: {}, upgrade: {}, repair: {} } }),
    );
    expect(job.tidy).toEqual({
      dedupe: { cadence: "every-pass", mode: "apply", keep: ["highest-quality", "first-added"] },
      upgrade: { cadence: "monthly", mode: "apply", allowSignatureMatch: false, maxSearches: 200 },
      repair: { cadence: "weekly", mode: "apply", action: "replace" },
    });
    expect(job.source).toBeUndefined();
  });

  it("accepts the favourites with tidy-ups only", () => {
    const job = validateJob(
      rawJob({ target: { type: "favourites" }, source: undefined, tidy: { dedupe: { mode: "suggest" } } }),
    );
    expect(job.target).toEqual({ type: "favourites" });
    expect(job.tidy.dedupe?.mode).toBe("suggest");
  });

  it.each([
    ["a bad window", sourceWith({ window: { type: "last-days", days: 0 } }), /days/],
    ["a bad date", sourceWith({ window: { type: "since", date: "2026-02-30" } }), /date/],
    ["a bad count", sourceWith({ window: { type: "latest-per-artist", count: 51 } }), /count/],
    ["an unknown window", sourceWith({ window: { type: "forever" } }), /window/],
    ["a bad time", rawJob({ schedule: { every: "day", at: "25:00" } }), /at/],
    ["a bad weekday", rawJob({ schedule: { every: "week", weekday: 7 } }), /weekday/],
    ["an unknown kind of release", sourceWith({ include: ["bootleg"] }), /include/],
    ["no kinds of release", sourceWith({ include: [] }), /include/],
    ["no artists", sourceWith({ artists: { type: "list", artists: [] } }), /artists/],
    ["a bad similar count", sourceWith({ similar: { perArtist: 21 } }), /perArtist/],
    ["a blank name", rawJob({ name: "  " }), /name/],
    ["a bad id", rawJob({ id: "nope" }), /id/],
    ["an unknown job kind", rawJob({ kind: "laundry" }), /kind/],
    ["a bad edit mode", rawJob({ edits: "sometimes" }), /edits/],
    ["a non-integer cap", rawJob({ shape: { maxTracks: 1.5 } }), /maxTracks/],
    ["an unknown source", rawJob({ source: { type: "radio" } }), /source type/],
    ["a combined source of one", rawJob({ source: { type: "combined", inputs: [{ type: "favourites" }] } }), /inputs/],
    [
      "a combined source repeating a playlist",
      rawJob({
        source: { type: "combined", inputs: [{ type: "playlist", playlistId: qid(1) }, { type: "playlist", playlistId: qid(1) }] },
      }),
      /twice/,
    ],
    ["a smart source without rules", rawJob({ source: { type: "smart", from: [{ type: "favourites" }], rules: [] } }), /rules/],
    [
      "a bad decade",
      rawJob({ source: { type: "smart", from: [{ type: "favourites" }], rules: [{ type: "decades", decades: ["90s"] }] } }),
      /decades/,
    ],
    [
      "favourited-within without the favourites",
      rawJob({
        source: { type: "smart", from: [{ type: "playlist", playlistId: qid(2) }], rules: [{ type: "favourited-within", days: 7 }] },
      }),
      /favourites/,
    ],
    [
      "a duration rule backwards",
      rawJob({
        source: { type: "smart", from: [{ type: "favourites" }], rules: [{ type: "duration", minSeconds: 300, maxSeconds: 100 }] },
      }),
      /shortest/,
    ],
    ["a bad cadence", rawJob({ tidy: { dedupe: { cadence: "hourly" } } }), /cadence/],
    ["a bad keep", rawJob({ tidy: { dedupe: { keep: ["loudest"] } } }), /keep/],
    ["neither source nor tidy-up", rawJob({ target: { type: "adopted", playlistId: qid(3) }, source: undefined }), /source, a tidy-up/],
    ["a new playlist without a source", rawJob({ source: undefined, tidy: { dedupe: {} } }), /needs a source/],
    ["a source on the favourites", rawJob({ target: { type: "favourites" }, tidy: { dedupe: {} } }), /favourites/],
    ["mirror on an adopted playlist", rawJob({ target: { type: "adopted", playlistId: qid(3) }, edits: "mirror" }), /mirror/],
    ["maxReleases on another source", rawJob({ source: { type: "follow", playlistId: qid(2) }, shape: { maxReleases: 2 } }), /maxReleases/],
    [
      "a source reading its own playlist",
      rawJob({ target: { type: "adopted", playlistId: qid(3) }, source: { type: "follow", playlistId: qid(3) } }),
      /itself/,
    ],
  ])("rejects %s with a readable message", (_label, raw, message) => {
    expect(() => validateJob(raw)).toThrow(message);
  });
});

describe("parseJobsFile", () => {
  it("keeps valid jobs and reports invalid ones by index", () => {
    const { file, invalid } = parseJobsFile({
      version: 2,
      jobs: [rawJob(), rawJob({ id: "bbbbbbbb", schedule: { every: "fortnight" } })],
    });
    expect(file.jobs.map((job) => job.id)).toEqual(["a1b2c3d4"]);
    expect(invalid).toEqual([{ index: 1, id: "bbbbbbbb", error: expect.stringMatching(/every/) }]);
  });

  it("reads a version 1 file as version 3", () => {
    const { file, invalid } = parseJobsFile({ version: 1, jobs: [v1Job()] });
    expect(invalid).toEqual([]);
    expect(file.version).toBe(3);
    expect(file.jobs[0]?.target).toEqual({ type: "created", isPublic: false });
  });

  it("treats a repeated id as invalid after the first", () => {
    const { file, invalid } = parseJobsFile({ version: 2, jobs: [rawJob(), rawJob({ name: "Twin" })] });
    expect(file.jobs).toHaveLength(1);
    expect(invalid[0]).toMatchObject({ index: 1, error: expect.stringMatching(/repeated/) });
  });

  it("rejects another version", () => {
    expect(() => parseJobsFile({ version: 4, jobs: [] })).toThrow(/version/);
  });

  it("rejects something that is not a jobs file", () => {
    expect(() => parseJobsFile([])).toThrow();
  });
});

describe("job state", () => {
  it("round-trips the empty state", () => {
    expect(parseJobState(JSON.parse(JSON.stringify(emptyJobState())))).toEqual(emptyJobState());
  });

  it("round-trips a full state", () => {
    const state: JobState = {
      ...emptyJobState(),
      playlistId: qid(7),
      lastRunAt: "2026-11-02T06:00:00.000Z",
      nextRunAt: "2026-11-03T06:00:00.000Z",
      consecutiveFailures: 2,
      paused: { reason: "playlist-deleted", since: "2026-11-02T06:00:00.000Z" },
      owned: [{ playlistTrackId: qid(10), trackId: qid(1) }],
      dismissed: [qid(5)],
      pending: { removed: [qid(11)], added: [qid(3), qid(4)] },
      substitutions: [{ from: qid(1), to: qid(2), key: "upgrade:1>2" }, { from: qid(3), key: "repair:3" }],
      tidy: {
        dedupe: { lastRunAt: "2026-11-02T06:00:00.000Z" },
        upgrade: { lastRunAt: "2026-11-01T06:00:00.000Z", checked: [{ trackId: qid(4), at: "2026-11-01T06:00:00.000Z" }] },
      },
      applied: ["dedupe:4,4"],
      suggestions: [
        {
          key: "upgrade:5>6",
          tidy: "upgrade",
          summary: "Song: 16/44.1 -> 24/96",
          change: { type: "replace", trackId: qid(5), newTrackId: qid(6), playlistTrackId: qid(12) },
          foundAt: "2026-11-02T06:00:00.000Z",
        },
        {
          key: "dedupe:7,8",
          tidy: "dedupe",
          summary: "Two copies",
          change: { type: "dedupe", keepTrackId: qid(7), remove: [{ trackId: qid(8), playlistTrackId: qid(13) }] },
          foundAt: "2026-11-02T06:00:00.000Z",
        },
      ],
      ignored: ["repair:9"],
      favouriteDates: [{ trackId: qid(6), at: "2020-01-01T00:00:00.000Z" }],
      source: {
        similar: { takenAt: "2026-11-01T00:00:00.000Z", artists: [{ id: qid(2), name: "Air" }] },
        seen: [qid(1), qid(2)],
        rotation: { number: 3, artistIds: [qid(2)], tracks: [{ trackId: qid(1), source: "artist:2", durationSeconds: 200 }] },
        served: [{ rotation: 2, trackIds: [qid(9)] }],
      },
      lastResult: {
        at: "2026-11-02T06:00:00.000Z",
        status: "ok",
        added: 1,
        removed: 0,
        dismissed: 0,
        replaced: 1,
        tidyRemoved: 2,
        suggested: 3,
        notes: [],
      },
    };
    expect(parseJobState(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });

  it("reads similarStale back only when true, and leaves it absent otherwise", () => {
    const base = { at: "2026-11-02T06:00:00.000Z", status: "partial", added: 0, removed: 0, dismissed: 0, notes: [] };
    const read = (lastResult: object) => parseJobState({ ...emptyJobState(), lastResult }).lastResult;
    expect(read({ ...base, similarStale: true })?.similarStale).toBe(true);
    expect("similarStale" in (read(base) ?? {})).toBe(false);
    expect("similarStale" in (read({ ...base, similarStale: false }) ?? {})).toBe(false);
  });

  it("reads a version 1 state, moving the similar snapshot into the source state", () => {
    const state = parseJobState({
      version: 1,
      consecutiveFailures: 0,
      playlistId: qid(4),
      owned: [],
      dismissed: [qid(2)],
      similar: { takenAt: "x", artists: [{ id: qid(1), name: "" }, { id: qid(2), name: "Air" }, "junk"] },
    });
    expect(state.version).toBe(3);
    expect(state.dismissed).toEqual([qid(2)]);
    expect(state.source?.similar).toEqual({ takenAt: "x", artists: [{ id: qid(2), name: "Air" }] });
    expect(state.substitutions).toEqual([]);
  });

  it("skips unusable suggestions rather than rejecting the state", () => {
    const state = parseJobState({ ...emptyJobState(), suggestions: [{ key: "x", tidy: "laundry" }, "junk"] });
    expect(state.suggestions).toEqual([]);
  });

  it("rejects a state of another version", () => {
    expect(() => parseJobState({ version: 9 })).toThrow(/version/);
  });
});

describe("helpers", () => {
  it("newJobId is 8 hex characters", () => {
    expect(newJobId()).toMatch(/^[0-9a-f]{8}$/);
  });

  it("playlistIdOf reads the target, then the state", () => {
    const created = validateJob(rawJob());
    const adopted = validateJob(rawJob({ target: { type: "adopted", playlistId: qid(3) } }));
    expect(playlistIdOf(created, {})).toBeUndefined();
    expect(playlistIdOf(created, { playlistId: qid(8) })).toBe(qid(8));
    expect(playlistIdOf(adopted, { playlistId: qid(8) })).toBe(qid(3));
  });

  it("sourceReads lists the playlists and favourites a source reads", () => {
    const combined = validateJob(
      rawJob({ source: { type: "combined", inputs: [{ type: "playlist", playlistId: qid(5) }, { type: "favourites" }] } }),
    );
    expect(sourceReads(combined.source)).toEqual({ playlists: [qid(5)], favourites: true });
    expect(sourceReads(validateJob(rawJob()).source)).toEqual({ playlists: [], favourites: false });
  });

  it("capList keeps the newest", () => {
    expect(capList([1, 2, 3, 4], 2)).toEqual([3, 4]);
    expect(capList([1], 2)).toEqual([1]);
  });
});

describe("ids in job files", () => {
  it("reads a version 2 file's bare ids as Qobuz's, and writes version 3", () => {
    const { file, invalid } = parseJobsFile({
      version: 2,
      jobs: [
        rawJob({
          target: { type: "adopted", playlistId: 3 },
          source: {
            type: "combined",
            inputs: [{ type: "playlist", playlistId: 5 }, { type: "favourites" }],
            mode: "merge",
            keep: "first",
            order: "sequential",
          },
        }),
        rawJob({ id: "b1b2c3d4" }),
      ],
    });
    expect(invalid).toEqual([]);
    expect(file.version).toBe(3);
    expect(file.jobs[0]).toMatchObject({
      target: { type: "adopted", playlistId: "qobuz:3" },
      source: { inputs: [{ type: "playlist", playlistId: "qobuz:5" }, { type: "favourites" }] },
    });
    expect(file.jobs[1]?.source).toMatchObject({ artists: { artists: [{ id: "qobuz:1", name: "Röyksopp" }] } });
    expect(parseJobsFile(JSON.parse(JSON.stringify(file))).file).toEqual(file);
  });

  it("takes another service's ids", () => {
    const job = validateJob(rawJob({ target: { type: "adopted", playlistId: "tidal:a-b" } }));
    expect(job.target).toEqual({ type: "adopted", playlistId: "tidal:a-b" });
  });

  it.each([0, -1, 1.5, "", "qobuz:", "nope:1", null])("rejects the playlist id %j", (playlistId) => {
    expect(() => validateJob(rawJob({ target: { type: "adopted", playlistId } }))).toThrow(/target\.playlistId/);
  });

  it("reads a version 2 state's bare ids as Qobuz's, keeping its keys", () => {
    const state = parseJobState({
      ...JSON.parse(JSON.stringify(emptyJobState())),
      version: 2,
      playlistId: 4,
      owned: [{ playlistTrackId: 90, trackId: 1 }],
      dismissed: [2],
      pending: { removed: [91], added: [3] },
      substitutions: [{ from: 5, to: 6, key: "upgrade:5>6" }],
      tidy: { upgrade: { lastRunAt: "x", checked: [{ trackId: 5, at: "y" }] } },
      suggestions: [
        {
          key: "dedupe:7,8",
          tidy: "dedupe",
          summary: "Two copies",
          change: { type: "dedupe", keepTrackId: 7, remove: [{ trackId: 8, playlistTrackId: 13 }] },
          foundAt: "",
        },
      ],
      ignored: ["repair:9"],
      favouriteDates: [{ trackId: 6, at: "2020-01-01T00:00:00.000Z" }],
      source: {
        seen: [1],
        rotation: { number: 3, artistIds: [2], tracks: [{ trackId: 1, source: "artist:2" }] },
        served: [{ rotation: 2, trackIds: [9] }],
      },
    });
    expect(state).toMatchObject({
      version: 3,
      playlistId: "qobuz:4",
      owned: [{ playlistTrackId: "qobuz:90", trackId: "qobuz:1" }],
      dismissed: ["qobuz:2"],
      pending: { removed: ["qobuz:91"], added: ["qobuz:3"] },
      substitutions: [{ from: "qobuz:5", to: "qobuz:6", key: "upgrade:5>6" }],
      tidy: { upgrade: { checked: [{ trackId: "qobuz:5", at: "y" }] } },
      ignored: ["repair:9"],
      favouriteDates: [{ trackId: "qobuz:6" }],
      source: {
        seen: ["qobuz:1"],
        rotation: { artistIds: ["qobuz:2"], tracks: [{ trackId: "qobuz:1", source: "artist:2" }] },
        served: [{ trackIds: ["qobuz:9"] }],
      },
    });
    expect(state.suggestions[0]).toMatchObject({
      key: "dedupe:7,8",
      change: { keepTrackId: "qobuz:7", remove: [{ trackId: "qobuz:8", playlistTrackId: "qobuz:13" }] },
    });
  });
});

describe("smart rules", () => {
  const smartJob = (rules: unknown, overrides: Record<string, unknown> = {}, from: unknown = [{ type: "favourites" }]) =>
    rawJob({ source: { type: "smart", from, rules }, ...overrides });
  const deep = (levels: number): unknown => {
    let rule: unknown = { type: "quality", quality: "hires" };
    for (let i = 0; i < levels; i++) {
      rule = { type: "any", rules: [rule] };
    }
    return rule;
  };

  it("reads a job stored before these rules exactly as before", () => {
    const rules = [
      { type: "quality", quality: "hires" },
      { type: "decades", decades: ["1990s"] },
      { type: "genres", genres: ["Jazz"] },
      { type: "favourited-within", days: 30 },
      { type: "artists", include: [{ id: qid(1), name: "Air" }] },
      { type: "duration", minSeconds: 60, maxSeconds: 300 },
    ];
    expect(validateJob(smartJob(rules)).source).toEqual({
      type: "smart",
      from: [{ type: "favourites" }],
      rules,
      order: "as-listed",
    });
  });

  const examples = [
    { type: "explicit", explicit: "only" },
    { type: "explicit", explicit: "none" },
    { type: "released-within", days: 30 },
    { type: "added-within", days: 36500 },
    { type: "in", inputs: [{ type: "playlist", playlistId: qid(2) }, { type: "favourites" }] },
    { type: "not-in", inputs: [{ type: "playlist", playlistId: qid(2) }] },
    { type: "title", terms: ["live", "/demo/"] },
    { type: "album", terms: ["greatest hits"] },
    { type: "any", rules: [{ type: "explicit", explicit: "only" }, { type: "not", rule: { type: "title", terms: ["live"] } }] },
    { type: "not", rule: { type: "any", rules: [{ type: "released-within", days: 7 }] } },
  ];
  it.each(examples)("accepts %j", (rule) => {
    expect(smartRules([rule])).toEqual([rule]);
  });

  it.each([
    [[{ type: "explicit", explicit: "yes" }], /rules\[0\]: explicit must be one of: only, none/],
    [[{ type: "released-within", days: 0 }], /rules\[0\]: days must be a whole number from 1 to 36500/],
    [[{ type: "in", inputs: [] }], /rules\[0\]: inputs must name 1 to 10 playlists/],
    [[{ type: "title", terms: ["/(/"] }], /rules\[0\]: Invalid exclude pattern/],
    [[{ type: "any", rules: [] }], /rules\[0\]: a group needs 1 to 20 rules/],
    [[{ type: "not" }], /rules\[0\]: not needs a rule/],
    [[{ type: "any", rules: [{ type: "mood" }] }], /rules\[0\]\.rules\[0\]: unknown rule type: mood/],
    [[{ type: "not", rule: { type: "quality", quality: "x" } }], /rules\[0\]\.rule: rule quality must be one of/],
    [[deep(4)], /nested more than 3 deep/],
    ["text", /rules must be a list/],
  ])("refuses %j", (raw, message) => {
    expect(() => smartRules(raw)).toThrow(message);
  });

  it("keeps the messages of the old rules as they were", () => {
    expect(() => smartRules([{ type: "decades", decades: ["90s"] }])).toThrow('rule decades must list decades written like "1990s"');
    expect(() => smartRules([{ type: "favourited-within", days: 0 }])).toThrow("rule days must be a whole number from 1 to 3650");
  });

  it("accepts groups three deep", () => {
    expect(smartRules([deep(3)])).toEqual([deep(3)]);
  });

  it("needs the favourites among the inputs for a favourited-within rule at any depth", () => {
    expect(() =>
      validateJob(smartJob([{ type: "not", rule: { type: "favourited-within", days: 7 } }], {}, [{ type: "playlist", playlistId: qid(2) }])),
    ).toThrow(/favourited-within/);
  });

  it("lists every playlist the rules read, at any depth, once", () => {
    const rules = smartRules([
      { type: "in", inputs: [{ type: "playlist", playlistId: qid(2) }] },
      { type: "any", rules: [{ type: "not", rule: { type: "not-in", inputs: [{ type: "favourites" }, { type: "playlist", playlistId: qid(2) }] } }] },
      { type: "not-in", inputs: [{ type: "playlist", playlistId: qid(3) }] },
    ]);
    expect(ruleInputs(rules)).toEqual([
      { type: "playlist", playlistId: qid(2) },
      { type: "favourites" },
      { type: "playlist", playlistId: qid(3) },
    ]);
  });

  it("counts a rule's playlists among what the source reads", () => {
    const job = validateJob(
      smartJob([{ type: "in", inputs: [{ type: "playlist", playlistId: qid(5) }] }], {}, [{ type: "playlist", playlistId: qid(4) }, { type: "playlist", playlistId: qid(5) }]),
    );
    expect(sourceReads(job.source)).toEqual({ playlists: [qid(4), qid(5)], favourites: false });
    const viaRule = validateJob(
      smartJob([{ type: "not-in", inputs: [{ type: "playlist", playlistId: qid(6) }, { type: "favourites" }] }]),
    );
    expect(sourceReads(viaRule.source)).toEqual({ playlists: [qid(6)], favourites: true });
  });

  it("names the rule, not a general refusal, when a rule names the playlist the job fills", () => {
    const message = "A rule cannot name the playlist it fills: every pass would read back what the last one put there.";
    for (const type of ["not-in", "in"]) {
      expect(() =>
        validateJob(smartJob([{ type, inputs: [{ type: "playlist", playlistId: qid(3) }] }], { target: { type: "adopted", playlistId: qid(3) } })),
      ).toThrow(message);
    }
    expect(() =>
      validateJob(
        smartJob([{ type: "not", rule: { type: "in", inputs: [{ type: "playlist", playlistId: qid(3) }] } }], { target: { type: "adopted", playlistId: qid(3) } }),
      ),
    ).toThrow(message);
    // The playlist as one of the source's own inputs keeps the general message.
    expect(() =>
      validateJob(smartJob([{ type: "quality", quality: "cd" }], { target: { type: "adopted", playlistId: qid(3) } }, [{ type: "playlist", playlistId: qid(3) }])),
    ).toThrow("a playlist's source cannot read the playlist itself");
  });

  it("puts the place on a top-level old rule only when asked", () => {
    expect(() => smartRules([{ type: "quality", quality: "cd" }, { type: "decades", decades: ["90s"] }], { places: true })).toThrow(
      'rules[1]: rule decades must list decades written like "1990s"',
    );
    expect(() => smartRules([{ type: "decades", decades: ["90s"] }])).toThrow(/^rule decades must list/);
    expect(() => smartRules([{ type: "decades", decades: ["90s"] }], { places: false })).toThrow(/^rule decades must list/);
    expect(smartRules([{ type: "quality", quality: "cd" }], { places: true })).toEqual([{ type: "quality", quality: "cd" }]);
  });

  it("reads what a stored combined or smart job reads, in the same order as before", () => {
    const smart = validateJob(
      smartJob([{ type: "quality", quality: "cd" }], {}, [{ type: "playlist", playlistId: qid(7) }, { type: "favourites" }, { type: "playlist", playlistId: qid(4) }]),
    );
    expect(sourceReads(smart.source)).toEqual({ playlists: [qid(7), qid(4)], favourites: true });
    const combined = validateJob(
      rawJob({ source: { type: "combined", inputs: [{ type: "favourites" }, { type: "playlist", playlistId: qid(9) }, { type: "playlist", playlistId: qid(2) }] } }),
    );
    expect(sourceReads(combined.source)).toEqual({ playlists: [qid(9), qid(2)], favourites: true });
  });
});

describe("validateJob with its own schedule defaults", () => {
  it("makes a day job at the given time and a week job on the given day", () => {
    const own = { at: "21:00", weekday: 5 };
    expect(validateJob(rawJob(), own).schedule).toEqual({ every: "day", at: "21:00" });
    expect(validateJob(rawJob({ schedule: { every: "week" } }), own).schedule).toEqual({ every: "week", weekday: 5, at: "21:00" });
  });
  it("keeps what the job says over the defaults", () => {
    expect(validateJob(rawJob({ schedule: { every: "week", weekday: 2, at: "07:30" } }), { at: "21:00", weekday: 5 }).schedule).toEqual({
      every: "week",
      weekday: 2,
      at: "07:30",
    });
  });
  it("uses 06:00 on Monday without them", () => {
    expect(validateJob(rawJob({ schedule: { every: "week" } })).schedule).toEqual({ every: "week", weekday: 1, at: "06:00" });
  });
});
