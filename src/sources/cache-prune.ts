/** Which cache files go to bring the folder under its size cap: the least recently used first. */
export function pruneCache(files: ReadonlyArray<{ path: string; size: number; usedAt: number }>, maxBytes: number): string[] {
  let total = files.reduce((sum, file) => sum + file.size, 0);
  const gone: string[] = [];
  for (const file of [...files].sort((a, b) => a.usedAt - b.usedAt)) {
    if (total <= maxBytes) {
      break;
    }
    gone.push(file.path);
    total -= file.size;
  }
  return gone;
}
