import { smartRules, type SmartRule } from "../jobs/model.js";

/**
 * The rules in a `--rules` file: JSON, validated like a job's own. `read`
 * returns the file's text (it is injected so this stays pure).
 *
 * @throws {Error} `Could not read the rules in <file>: <reason>`.
 */
export function readRulesFile(file: string, read: (file: string) => string): SmartRule[] {
  try {
    return smartRules(JSON.parse(read(file)) as unknown, { places: true });
  } catch (error) {
    throw new Error(`Could not read the rules in ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
