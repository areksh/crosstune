/**
 * Small text helpers for the CLI's human-readable output.
 */

/**
 * "1 track", "0 tracks", "1,240 tracks": a count with its noun in the right
 * number. `plural` defaults to the noun plus "s".
 */
export function count(n: number, noun: string, plural = `${noun}s`): string {
  return `${n.toLocaleString("en-GB")} ${n === 1 ? noun : plural}`;
}

/**
 * `text` as one word for a POSIX shell to paste back: single-quoted, so `$`,
 * backslashes and spaces stay as they are (a `'` is closed, escaped, reopened).
 */
export function shellWord(text: string): string {
  return `'${text.replace(/'/g, "'\\''")}'`;
}

/** What follows a created playlist's name: " (public)" when it is, else nothing. */
export function publicNote(isPublic: boolean): string {
  return isPublic ? " (public)" : "";
}
