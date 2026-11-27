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

/** Where a command takes one of the default-able flags: two notions, kept apart. */
interface Flag {
  /** The command's parser takes the flag in this mode, so `--private` / `--no-fit` may be given. */
  takes: (args: Args) => boolean;
  /** The saved default applies in this mode (always within `takes`). */
  applies: (args: Args) => boolean;
}

/** Which of the default-able flags a command takes, and in which modes. */
interface Takes {
  /** `--public`: the default applies where the command, as given, makes a new playlist. */
  public?: Flag;
  /** `--fit <minutes>` */
  fit?: Flag;
  /** `--keep <chain>`: only the Deduplicator's. */
  keep?: true;
}

const has = (args: Args, flag: string): boolean => args.includes(flag);
const always = (): boolean => true;
const never = (): boolean => false;
/** Taken, and applied, in the same modes. */
const where = (mode: (args: Args) => boolean): Flag => ({ takes: mode, applies: mode });
const everywhere = where(always);

/** Kinds of `jobs create` that make no playlist of their own to shape. */
const JOB_TIDY = "tidy";
const jobCreate = (args: Args): boolean => args[0] === "create";

/**
 * The table. Built from the parsers in `args.ts`: a command appears with a flag
 * only where its parser has that flag (`--keep` of `combine`, `backup` and
 * `jobs create` mean something else and are never added).
 */
const TABLE: Record<string, Takes> = {
  "playlist-from-artists": { public: everywhere, fit: everywhere },
  "playlist-from-albums": { public: everywhere, fit: everywhere },
  // `--public` only seeds a new playlist (with --name), not an existing one (--playlist).
  "similar-artists": { public: where((args) => !has(args, "--playlist")), fit: everywhere },
  deduplicate: { keep: true },
  // Taken with any target; applied only to a new playlist: not an existing one, not a restore from a backup.
  import: { public: { takes: always, applies: (args) => has(args, "--new-playlist") } },
  combine: { public: everywhere },
  stats: { public: where((args) => has(args, "--decade-playlist")) },
  health: { public: where((args) => has(args, "--orphans-playlist")) },
  split: { public: everywhere },
  "word-play": { public: where((args) => !has(args, "--add-to")) },
  "new-releases": { public: where((args) => has(args, "--name")) },
  // `jobs create <kind>` takes both flags; a tidy-up job makes no playlist and `--into` adopts one.
  // The fit default never applies: each pass would trim the managed playlist again.
  jobs: {
    public: { takes: jobCreate, applies: (args) => jobCreate(args) && args[1] !== JOB_TIDY && !has(args, "--into") },
    fit: { takes: jobCreate, applies: never },
  },
};

/** Whether a command can take a saved default (so settings may be worth reading). */
export function takesDefaultFlags(command: string): boolean {
  return Object.hasOwn(TABLE, command);
}

/** The arguments before a `--` separator, and the rest (from the separator on). */
function split(argv: readonly string[]): { head: Args; tail: string[] } {
  const separator = argv.indexOf("--");
  return separator < 0 ? { head: argv, tail: [] } : { head: argv.slice(0, separator), tail: argv.slice(separator) };
}

/** What a default would add to these arguments: the flags neither given nor declined, where they apply. */
function wanted(command: string, head: Args): { public: boolean; fit: boolean; keep: boolean } {
  const takes = Object.hasOwn(TABLE, command) ? TABLE[command]! : {};
  return {
    public: (takes.public?.applies(head) ?? false) && !has(head, "--public") && !has(head, "--private"),
    fit: (takes.fit?.applies(head) ?? false) && !has(head, "--fit") && !has(head, "--no-fit"),
    keep: takes.keep === true && !has(head, "--keep"),
  };
}

/**
 * Whether a saved default could apply to this command as given, so the
 * settings are worth reading: not where none applies in this mode, nor where
 * each that would was given or declined (`--private` / `--no-fit` alone need
 * no file).
 */
export function needsDefaults(command: string, argv: readonly string[]): boolean {
  const would = wanted(command, split(argv).head);
  return would.public || would.fit || would.keep;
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
 * A default is added only where it applies to the command (in the mode its
 * arguments say), neither form was given, and the default is set. What follows
 * a `--` separator is never read or changed; a default goes in before it.
 *
 * @throws {Error} on `--public` with `--private`, `--fit` with `--no-fit`, or
 *   `--private` / `--no-fit` where the command's parser would refuse the
 *   positive flag.
 */
export function withDefaultFlags(command: string, argv: readonly string[], defaults: Defaults): DefaultedArgs {
  const { head, tail } = split(argv);
  const takes = Object.hasOwn(TABLE, command) ? TABLE[command]! : {};

  const isPrivate = has(head, "--private");
  const noFit = has(head, "--no-fit");
  if (isPrivate && has(head, "--public")) {
    throw new Error("Give --public or --private, not both.");
  }
  if (noFit && has(head, "--fit")) {
    throw new Error("Give --fit or --no-fit, not both.");
  }
  if (isPrivate && !(takes.public?.takes(head) ?? false)) {
    throw new Error(`--private does not apply to ${nameOf(command, head)}`);
  }
  if (noFit && !(takes.fit?.takes(head) ?? false)) {
    throw new Error(`--no-fit does not apply to ${nameOf(command, head)}`);
  }

  const would = wanted(command, head);
  const added: string[][] = [];
  if (would.public && defaults.publicPlaylists) {
    added.push(["--public"]);
  }
  if (would.fit && defaults.fitMinutes !== null) {
    added.push(["--fit", String(defaults.fitMinutes)]);
  }
  if (would.keep && defaults.keep.length > 0) {
    added.push(["--keep", defaults.keep.join(",")]);
  }
  return {
    argv: [...without(without(head, "--private"), "--no-fit"), ...added.flat(), ...tail],
    used: added.map((flag) => flag.join(" ")),
  };
}

/** The one line that says defaults were applied, or undefined when none were. */
export function usedLine(used: readonly string[]): string | undefined {
  return used.length === 0 ? undefined : `Using your saved defaults: ${used.join(", ")}`;
}
