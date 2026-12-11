/** A name for comparing: accents, case and runs of spaces do not matter; words do ("The Beatles" is not "Beatles"). */
function plain(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

export function sameName(a: string, b: string): boolean {
  return plain(a) === plain(b);
}
