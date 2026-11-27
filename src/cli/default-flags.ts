import type { Defaults } from "../settings/model.js";

/**
 * Saved defaults for the command line (ADR-0018): the one place where a flag a
 * person left out is filled in from `settings.json`, before the command's own
 * parser runs. Pure: no file, no logger.
 *
 * `--private` and `--no-fit` ("not this time") are handled here too and never
 * reach a parser.
 */

export interface DefaultedArgs {
  /** The arguments for the command's parser. */
  argv: string[];
  /** What was added, e.g. `["--public", "--fit 60"]`. */
  used: string[];
}

/** The arguments before a `--` separator (what flags can be read from). */
type Args = readonly string[];

/** Which of the default-able flags a command takes, and in which modes. */
interface Takes {
  /** `--public`: true where the command, as given, makes a new playlist. */
  public?: (args: Args) => boolean;
  /** `--fit <minutes>` */
  fit?: (args: Args) => boolean;
  /** `--keep <chain>`: only the Deduplicator's. */
  keep?: true;
}

const has = (args: Args, flag: string): boolean => args.includes(flag);
const always = (): boolean => true;

/** Kinds of `jobs create` that make no playlist of their own to shape. */
const JOB_TIDY = "tidy";

/**
 * The table. Built from the parsers in `args.ts`: a command appears with a flag
 * only where its parser has that flag (`--keep` of `combine`, `backup` and
 * `jobs create` mean something else and are never added).
 */
const TABLE: Record<string, Takes> = {
  "playlist-from-artists": { public: always, fit: always },
  "playlist-from-albums": { public: always, fit: always },
  // `--public` only seeds a new playlist (with --name), not an existing one (--playlist).
  "similar-artists": { public: (args) => !has(args, "--playlist"), fit: always },
  deduplicate: { keep: true },
  // Only a new playlist: not an existing one, not a restore from a backup.
  import: { public: (args) => has(args, "--new-playlist") },
  combine: { public: always },
  stats: { public: (args) => has(args, "--decade-playlist") },
  health: { public: (args) => has(args, "--orphans-playlist") },
  split: { public: always },
  "word-play": { public: (args) => !has(args, "--add-to") },
  "new-releases": { public: (args) => has(args, "--name") },
  // `jobs create <kind>`: a tidy-up job makes no playlist; `--into` adopts one.
  jobs: {
    public: (args) => args[0] === "create" && args[1] !== JOB_TIDY && !has(args, "--into"),
    fit: (args) => args[0] === "create" && args[1] !== JOB_TIDY && !has(args, "--into"),
  },
};

/** Whether a command can take a saved default (so settings are worth reading). */
export function takesDefaultFlags(command: string): boolean {
  return Object.hasOwn(TABLE, command);
}

/** The name a refusal uses: `jobs create`, not just `jobs`. */
function nameOf(command: string, args: Args): string {
  return command === "jobs" && args[0] !== undefined ? `jobs ${args[0]}` : command;
}

/** Take every occurrence of `flag` out of `args`. */
function without(args: Args, flag: string): string[] {
  return args.filter((arg) => arg !== flag);
}

/**
 * Add the saved defaults a command takes and the person left out, and take
 * `--private` and `--no-fit` out.
 *
 * A default is added only where the command (in the mode its arguments say)
 * takes the flag, neither form was given, and the default is set. What follows
 * a `--` separator is never read or changed; a default goes in before it.
 *
 * @throws {Error} on `--public` with `--private`, `--fit` with `--no-fit`, or
 *   `--private` / `--no-fit` where the command takes no such flag.
 */
export function withDefaultFlags(command: string, argv: readonly string[], defaults: Defaults): DefaultedArgs {
  const separator = argv.indexOf("--");
  const head = separator < 0 ? argv : argv.slice(0, separator);
  const tail = separator < 0 ? [] : argv.slice(separator);
  const takes = Object.hasOwn(TABLE, command) ? TABLE[command]! : {};

  const isPrivate = has(head, "--private");
  const noFit = has(head, "--no-fit");
  if (isPrivate && has(head, "--public")) {
    throw new Error("Give --public or --private, not both.");
  }
  if (noFit && has(head, "--fit")) {
    throw new Error("Give --fit or --no-fit, not both.");
  }
  const takesPublic = takes.public?.(head) ?? false;
  const takesFit = takes.fit?.(head) ?? false;
  if (isPrivate && !takesPublic) {
    throw new Error(`--private does not apply to ${nameOf(command, head)}`);
  }
  if (noFit && !takesFit) {
    throw new Error(`--no-fit does not apply to ${nameOf(command, head)}`);
  }

  const kept = without(without(head, "--private"), "--no-fit");
  const added: string[][] = [];
  if (takesPublic && !isPrivate && !has(kept, "--public") && defaults.publicPlaylists) {
    added.push(["--public"]);
  }
  if (takesFit && !noFit && !has(kept, "--fit") && defaults.fitMinutes !== null) {
    added.push(["--fit", String(defaults.fitMinutes)]);
  }
  if (takes.keep === true && !has(kept, "--keep") && defaults.keep.length > 0) {
    added.push(["--keep", defaults.keep.join(",")]);
  }
  return {
    argv: [...kept, ...added.flat(), ...tail],
    used: added.map((flag) => flag.join(" ")),
  };
}

/** The one line that says defaults were applied, or undefined when none were. */
export function usedLine(used: readonly string[]): string | undefined {
  return used.length === 0 ? undefined : `Using your saved defaults: ${used.join(", ")}`;
}
