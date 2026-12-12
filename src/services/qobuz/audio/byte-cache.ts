/** An in-memory cache of decrypted bytes, least recently used out first, held to a byte cap. */
export class ByteCache {
  private readonly entries = new Map<string, Uint8Array>();
  private total = 0;

  constructor(private readonly capBytes: () => number) {}

  get size(): number {
    return this.total;
  }

  /** Let go of everything held. */
  clear(): void {
    this.entries.clear();
    this.total = 0;
  }

  get(key: string): Uint8Array | undefined {
    const bytes = this.entries.get(key);
    if (!bytes) return undefined;
    this.entries.delete(key);
    this.entries.set(key, bytes);
    return bytes;
  }

  set(key: string, bytes: Uint8Array): void {
    const old = this.entries.get(key);
    if (old) {
      this.total -= old.byteLength;
      this.entries.delete(key);
    }
    const cap = this.capBytes();
    if (bytes.byteLength > cap) {
      this.evictTo(cap);
      return;
    }
    this.entries.set(key, bytes);
    this.total += bytes.byteLength;
    this.evictTo(cap);
  }

  private evictTo(cap: number): void {
    for (const [key, bytes] of this.entries) {
      if (this.total <= cap) break;
      this.entries.delete(key);
      this.total -= bytes.byteLength;
    }
  }
}
