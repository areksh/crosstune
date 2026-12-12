/**
 * The HTTP `Range` header for one song: a single range only (`bytes=a-b`,
 * `bytes=a-`, `bytes=-n`). More than one range, or anything unreadable, means
 * the whole file, which every client must accept.
 */

export type ByteRange = { start: number; end: number };

/** `end` is inclusive and never past the last byte. */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | "unsatisfiable" | undefined {
  if (header === undefined) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return undefined;
  const first = match[1] ?? "";
  const last = match[2] ?? "";
  if (first === "" && last === "") return undefined;
  if (first === "") {
    // The last n bytes.
    const n = Number(last);
    if (n === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(first);
  if (!Number.isSafeInteger(start)) return undefined;
  if (start >= size) return "unsatisfiable";
  if (last === "") return { start, end: size - 1 };
  const end = Number(last);
  if (!Number.isSafeInteger(end) || end < start) return undefined;
  return { start, end: Math.min(end, size - 1) };
}
