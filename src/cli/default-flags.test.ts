import { describe, expect, it } from "vitest";

import { NO_DEFAULTS, type Defaults } from "../settings/model.js";
import {
  parseAlbumArgs,
  parseBackupArgs,
  parseCombineArgs,
  parseDedupeArgs,
  parseHealthArgs,
  parseImportArgs,
  parseJobsArgs,
  parsePlaylistArgs,
  parseSimilarArgs,
  parseSplitArgs,
  parseStatsArgs,
  parseNewReleasesArgs,
  parseWordPlayArgs,
} from "./args.js";
import { needsDefaults, takesDefaultFlags, usedLine, withDefaultFlags } from "./default-flags.js";

const ALL: Defaults = { keep: ["first-added", "highest-quality"], publicPlaylists: true, fitMinutes: 60, service: null };
const PUBLIC: Defaults = { ...NO_DEFAULTS, publicPlaylists: true };
const FIT: Defaults = { ...NO_DEFAULTS, fitMinutes: 60 };

describe("withDefaultFlags", () => {
  it("adds nothing when no default is saved", () => {
    const argv = ["--name", "Mix", "Radiohead"];
    expect(withDefaultFlags("playlist-from-artists", argv, NO_DEFAULTS)).toEqual({ argv, used: [] });
    expect(withDefaultFlags("deduplicate", ["--favourites"], NO_DEFAULTS)).toEqual({ argv: ["--favourites"], used: [] });
  });

  it("adds --public to a command that creates a playlist, and not when --public or --private was given", () => {
    const argv = ["--name", "Mix", "Radiohead"];
    expect(withDefaultFlags("playlist-from-artists", argv, PUBLIC)).toEqual({ argv: [...argv, "--public"], used: ["--public"] });
    expect(withDefaultFlags("playlist-from-artists", [...argv, "--public"], PUBLIC).used).toEqual([]);
    const privately = withDefaultFlags("playlist-from-artists", [...argv, "--private"], PUBLIC);
    expect(privately).toEqual({ argv, used: [] });
  });

  it("removes --private and --no-fit before the parser sees them", () => {
    const out = withDefaultFlags("playlist-from-albums", ["--name", "A", "--no-fit", "--private", "X - Y"], ALL);
    expect(out.argv).toEqual(["--name", "A", "X - Y"]);
    expect(out.used).toEqual([]);
    expect(parseAlbumArgs(out.argv).plan).toBeUndefined();
  });

  it("refuses both forms together", () => {
    expect(() => withDefaultFlags("split", ["--public", "--private"], NO_DEFAULTS)).toThrow("Give --public or --private, not both.");
    expect(() => withDefaultFlags("playlist-from-artists", ["--fit", "30", "--no-fit"], NO_DEFAULTS)).toThrow(
      "Give --fit or --no-fit, not both.",
    );
  });

  it("refuses --private on a command that takes no --public", () => {
    expect(() => withDefaultFlags("deduplicate", ["--favourites", "--private"], ALL)).toThrow("--private does not apply to deduplicate");
    expect(() => withDefaultFlags("stats", ["--favourites", "--private"], ALL)).toThrow("--private does not apply to stats");
    expect(() => withDefaultFlags("combine", ["--playlist", "1", "--no-fit"], ALL)).toThrow("--no-fit does not apply to combine");
    expect(() => withDefaultFlags("jobs", ["list", "--private"], ALL)).toThrow("--private does not apply to jobs list");
    expect(() => withDefaultFlags("jobs", ["list", "--no-fit"], ALL)).toThrow("--no-fit does not apply to jobs list");
  });

  it("adds --fit only where --fit exists, and --keep only for the Deduplicator", () => {
    expect(withDefaultFlags("playlist-from-albums", ["--name", "A"], FIT).used).toEqual(["--fit 60"]);
    expect(withDefaultFlags("split", ["--favourites"], FIT).used).toEqual([]);
    expect(withDefaultFlags("deduplicate", ["--favourites"], ALL)).toEqual({
      argv: ["--favourites", "--keep", "first-added,highest-quality"],
      used: ["--keep first-added,highest-quality"],
    });
    expect(withDefaultFlags("deduplicate", ["--favourites", "--keep", "oldest"], ALL).used).toEqual([]);
    for (const [command, argv] of [
      ["combine", ["--playlist", "1", "--playlist", "2"]],
      ["backup", ["set", "--keep", "3"]],
      ["jobs", ["create", "combined", "--name", "N"]],
    ] as const) {
      const out = withDefaultFlags(command, argv, ALL).argv;
      expect(out.filter((arg) => arg === "--keep").length).toBe(argv.filter((arg) => arg === "--keep").length);
    }
    expect(takesDefaultFlags("backup")).toBe(false);
    expect(takesDefaultFlags("export")).toBe(false);
    expect(takesDefaultFlags("jobs")).toBe(true);
  });

  it("respects a mode: stats gets --public only with --decade-playlist; health only with --orphans-playlist", () => {
    expect(withDefaultFlags("stats", ["--favourites"], ALL)).toEqual({ argv: ["--favourites"], used: [] });
    expect(withDefaultFlags("stats", ["--favourites", "--decade-playlist", "1990s"], ALL).used).toEqual(["--public"]);
    expect(withDefaultFlags("health", ["--follow-artists"], ALL).used).toEqual([]);
    expect(withDefaultFlags("health", ["--orphans-playlist"], ALL).used).toEqual(["--public"]);
    expect(withDefaultFlags("new-releases", ["--favourite-albums"], ALL).used).toEqual([]);
    expect(withDefaultFlags("import", ["--account", "backup.json"], ALL).used).toEqual([]);
    expect(withDefaultFlags("jobs", ["create", "combined", "--into", "5"], ALL).used).toEqual([]);
  });

  it("leaves what follows -- alone", () => {
    const out = withDefaultFlags("playlist-from-artists", ["--name", "Mix", "--", "--public", "--private"], ALL);
    expect(out.argv).toEqual(["--name", "Mix", "--public", "--fit", "60", "--", "--public", "--private"]);
    expect(parsePlaylistArgs(out.argv).artists).toEqual(["--public", "--private"]);
    expect(() => withDefaultFlags("deduplicate", ["--", "--private"], ALL)).not.toThrow();
  });

  it("every command and mode in the table is accepted by its real parser with the defaults added", () => {
    interface Row {
      command: string;
      /** A valid argv where the defaults apply, and what the parser then holds. */
      applies: string[];
      parse: (argv: string[]) => unknown;
      expected: { used: string[]; check: (parsed: any) => void };
      /** The same command in a mode where they do not: left as it was. */
      not?: string[];
    }
    const both = ["--public", "--fit 60"];
    const rows: Row[] = [
      {
        command: "playlist-from-artists",
        applies: ["--name", "Mix", "Radiohead", "Bjork"],
        parse: parsePlaylistArgs,
        expected: {
          used: both,
          check: (p) => {
            expect(p.isPublic).toBe(true);
            expect(p.plan.fitMinutes).toBe(60);
            expect(p.artists).toEqual(["Radiohead", "Bjork"]);
          },
        },
      },
      {
        command: "playlist-from-artists",
        applies: ["--name", "Mix", "--", "Radiohead"],
        parse: parsePlaylistArgs,
        expected: { used: both, check: (p) => expect([p.isPublic, p.artists]).toEqual([true, ["Radiohead"]]) },
      },
      {
        command: "playlist-from-albums",
        applies: ["--name", "Mix", "Radiohead - OK Computer"],
        parse: parseAlbumArgs,
        expected: {
          used: both,
          check: (p) => {
            expect(p.isPublic).toBe(true);
            expect(p.plan.fitMinutes).toBe(60);
            expect(p.entries).toEqual(["Radiohead - OK Computer"]);
          },
        },
      },
      {
        command: "similar-artists",
        applies: ["--name", "Mix", "Radiohead"],
        parse: parseSimilarArgs,
        expected: {
          used: both,
          check: (p) => {
            expect(p.source.isPublic).toBe(true);
            expect(p.plan.fitMinutes).toBe(60);
          },
        },
      },
      {
        // From a playlist: no --public (it is refused there), still --fit.
        command: "similar-artists",
        applies: ["--playlist", "123"],
        parse: parseSimilarArgs,
        expected: { used: ["--fit 60"], check: (p) => expect([p.source.type, p.plan.fitMinutes]).toEqual(["playlist", 60]) },
      },
      {
        command: "deduplicate",
        applies: ["--favourites"],
        parse: parseDedupeArgs,
        expected: { used: ["--keep first-added,highest-quality"], check: (p) => expect(p.keep).toEqual(["first-added", "highest-quality"]) },
        not: ["--favourites", "--keep", "oldest"],
      },
      {
        command: "import",
        applies: ["--new-playlist", "Back", "list.json"],
        parse: parseImportArgs,
        expected: { used: ["--public"], check: (p) => expect([p.isPublic, p.file]).toEqual([true, "list.json"]) },
        not: ["--playlist", "5", "list.json"],
      },
      {
        command: "import",
        applies: ["--new-playlist", "Back", "--", "list.json"],
        parse: parseImportArgs,
        expected: { used: ["--public"], check: (p) => expect([p.isPublic, p.file]).toEqual([true, "list.json"]) },
      },
      {
        command: "combine",
        applies: ["--playlist", "1", "--playlist", "2"],
        parse: parseCombineArgs,
        expected: { used: ["--public"], check: (p) => expect([p.isPublic, p.keep]).toEqual([true, "highest-quality"]) },
      },
      {
        command: "stats",
        applies: ["--favourites", "--decade-playlist", "1990s"],
        parse: parseStatsArgs,
        expected: { used: ["--public"], check: (p) => expect(p.decadePlaylist.isPublic).toBe(true) },
        not: ["--favourites"],
      },
      {
        command: "health",
        applies: ["--orphans-playlist"],
        parse: parseHealthArgs,
        expected: { used: ["--public"], check: (p) => expect(p.isPublic).toBe(true) },
        not: ["--follow-artists"],
      },
      {
        command: "split",
        applies: ["--favourites", "--by", "artist"],
        parse: parseSplitArgs,
        expected: { used: ["--public"], check: (p) => expect(p.isPublic).toBe(true) },
      },
      {
        command: "word-play",
        applies: ["--sentence", "hello world"],
        parse: parseWordPlayArgs,
        expected: { used: ["--public"], check: (p) => expect(p.isPublic).toBe(true) },
        not: ["--sentence", "hello world", "--add-to", "5"],
      },
      {
        command: "new-releases",
        applies: ["--name", "Fresh"],
        parse: parseNewReleasesArgs,
        expected: { used: ["--public"], check: (p) => expect(p.target.isPublic).toBe(true) },
        not: ["--favourite-albums"],
      },
      {
        // A managed playlist is public by default, never trimmed (each pass would trim it again).
        command: "jobs",
        applies: ["create", "new-releases", "--favourites", "--name", "Fresh"],
        parse: parseJobsArgs,
        expected: {
          used: ["--public"],
          check: (p) => {
            expect(p.definition.target).toEqual({ type: "created", isPublic: true });
            expect(p.definition.shape?.maxMinutes).toBeUndefined();
          },
        },
        not: ["create", "tidy", "favourites", "--dedupe"],
      },
      {
        // Adopting an existing playlist: nothing is added.
        command: "jobs",
        applies: ["create", "combined", "--playlist", "1", "--playlist", "2", "--name", "N"],
        parse: parseJobsArgs,
        expected: { used: ["--public"], check: (p) => expect(p.definition.source.keep).toBeUndefined() },
        not: ["create", "combined", "--playlist", "1", "--playlist", "2", "--into", "3"],
      },
    ];
    for (const row of rows) {
      const out = withDefaultFlags(row.command, row.applies, ALL);
      expect(out.used, `${row.command} ${row.applies.join(" ")}`).toEqual(row.expected.used);
      row.expected.check(row.parse(out.argv));
      if (row.not !== undefined) {
        expect(withDefaultFlags(row.command, row.not, ALL), `${row.command} ${row.not.join(" ")}`).toEqual({
          argv: row.not,
          used: [],
        });
        expect(() => row.parse(row.not!)).not.toThrow();
      }
    }
    // The commands with another `--keep` still parse as they did.
    expect(() => parseBackupArgs(withDefaultFlags("backup", ["set", "--keep", "3"], ALL).argv)).not.toThrow();
  });
});

describe("jobs create and the fit default", () => {
  it("a new managed playlist gains --public and no --fit", () => {
    const out = withDefaultFlags("jobs", ["create", "follow", "123", "--name", "Mirror"], ALL);
    expect(out).toEqual({ argv: ["create", "follow", "123", "--name", "Mirror", "--public"], used: ["--public"] });
    const parsed = parseJobsArgs(out.argv) as any;
    expect(parsed.definition.target).toEqual({ type: "created", isPublic: true });
    expect(parsed.definition.shape?.maxMinutes).toBeUndefined();
  });
});

describe("--private and --no-fit where the parser takes the positive flag but no default applies", () => {
  // Each: a mode where the parser accepts --public (or --fit), with no default added there.
  const accepted: { command: string; argv: string[]; flag: "--private" | "--no-fit"; parse: (argv: string[]) => unknown }[] = [
    { command: "jobs", argv: ["create", "combined", "--playlist", "1", "--playlist", "2", "--into", "3"], flag: "--private", parse: parseJobsArgs },
    { command: "jobs", argv: ["create", "tidy", "favourites", "--dedupe"], flag: "--private", parse: parseJobsArgs },
    { command: "jobs", argv: ["create", "tidy", "favourites", "--dedupe"], flag: "--no-fit", parse: parseJobsArgs },
    { command: "jobs", argv: ["create", "follow", "123", "--name", "Mirror"], flag: "--no-fit", parse: parseJobsArgs },
    { command: "jobs", argv: ["create", "combined", "--playlist", "1", "--playlist", "2", "--into", "3"], flag: "--no-fit", parse: parseJobsArgs },
    { command: "import", argv: ["--playlist", "5", "list.json"], flag: "--private", parse: parseImportArgs },
  ];
  it.each(accepted)("$command $argv $flag is taken out and parses", ({ command, argv, flag, parse }) => {
    const positive = flag === "--private" ? ["--public"] : ["--fit", "60"];
    expect(() => parse([...argv, ...positive])).not.toThrow();
    const out = withDefaultFlags(command, [...argv, flag], ALL);
    // Only what the flag declines is held back: a new managed playlist still takes the public default.
    expect(out.argv.filter((arg) => flag === "--private" || arg !== "--public")).toEqual(argv);
    expect(() => parse(out.argv)).not.toThrow();
  });

  // Each: a mode where the parser refuses the positive flag, so the negative one is refused too.
  const refused: { command: string; argv: string[]; flag: "--private" | "--no-fit"; parse: (argv: string[]) => unknown }[] = [
    { command: "similar-artists", argv: ["--playlist", "123"], flag: "--private", parse: parseSimilarArgs },
    { command: "stats", argv: ["--favourites"], flag: "--private", parse: parseStatsArgs },
    { command: "health", argv: ["--follow-artists"], flag: "--private", parse: parseHealthArgs },
    { command: "word-play", argv: ["--sentence", "hello world", "--add-to", "5"], flag: "--private", parse: parseWordPlayArgs },
    { command: "new-releases", argv: ["--favourite-albums"], flag: "--private", parse: parseNewReleasesArgs },
    { command: "combine", argv: ["--playlist", "1", "--playlist", "2"], flag: "--no-fit", parse: parseCombineArgs },
    { command: "deduplicate", argv: ["--favourites"], flag: "--private", parse: parseDedupeArgs },
    { command: "jobs", argv: ["list"], flag: "--private", parse: parseJobsArgs },
  ];
  it.each(refused)("$command $argv $flag is refused, as the positive flag is", ({ command, argv, flag, parse }) => {
    const positive = flag === "--private" ? ["--public"] : ["--fit", "60"];
    expect(() => parse([...argv, ...positive])).toThrow();
    expect(() => withDefaultFlags(command, [...argv, flag], ALL)).toThrow(`${flag} does not apply to`);
  });
});

describe("needsDefaults", () => {
  it("is false where no default could apply in this mode", () => {
    expect(needsDefaults("jobs", ["list"])).toBe(false);
    expect(needsDefaults("stats", ["--favourites"])).toBe(false);
    expect(needsDefaults("health", ["--follow-artists"])).toBe(false);
    expect(needsDefaults("import", ["--account", "backup.json"])).toBe(false);
    expect(needsDefaults("new-releases", ["--favourite-albums"])).toBe(false);
    expect(needsDefaults("jobs", ["create", "tidy", "favourites", "--dedupe"])).toBe(false);
    expect(needsDefaults("export", ["--favourites"])).toBe(false);
  });
  it("is true where one could", () => {
    expect(needsDefaults("playlist-from-artists", ["--name", "Mix", "Radiohead"])).toBe(true);
    expect(needsDefaults("deduplicate", ["--favourites"])).toBe(true);
    expect(needsDefaults("stats", ["--favourites", "--decade-playlist", "1990s"])).toBe(true);
    expect(needsDefaults("jobs", ["create", "follow", "1", "--name", "M"])).toBe(true);
    expect(needsDefaults("playlist-from-artists", ["--name", "Mix", "--private"])).toBe(true);
  });
  it("is false when every default that could apply was given or declined", () => {
    expect(needsDefaults("playlist-from-artists", ["--name", "Mix", "--private", "--no-fit"])).toBe(false);
    expect(needsDefaults("playlist-from-artists", ["--name", "Mix", "--public", "--fit", "30"])).toBe(false);
    expect(needsDefaults("deduplicate", ["--favourites", "--keep", "oldest"])).toBe(false);
    expect(needsDefaults("jobs", ["create", "follow", "1", "--name", "M", "--private"])).toBe(false);
  });
  it("reads no flag after --", () => {
    expect(needsDefaults("playlist-from-artists", ["--name", "Mix", "--", "--private", "--no-fit"])).toBe(true);
  });
});

describe("usedLine", () => {
  it("joins what was used, and is undefined for none", () => {
    expect(usedLine(["--public", "--fit 60"])).toBe("Using your saved defaults: --public, --fit 60");
    expect(usedLine([])).toBeUndefined();
  });
});
