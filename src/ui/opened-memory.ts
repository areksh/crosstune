/**
 * The playlists opened on this page, as the server last answered them, so
 * that going back to one shows it at once while it is checked again behind
 * (ADR-0023). Only clean answers are kept, never unsaved edits; any write the
 * page makes forgets them all.
 */
export class OpenedMemory<T> {
  readonly #limit: number;
  readonly #kept = new Map<string, T>();
  /** Moves on every write the page sends: an answer read before it is stale. */
  #epoch = 0;

  constructor(limit = 10) {
    this.#limit = limit;
  }

  get(id: string): T | undefined {
    const value = this.#kept.get(id);
    if (value !== undefined) {
      // Most recently used last.
      this.#kept.delete(id);
      this.#kept.set(id, value);
    }
    return value;
  }

  /** A mark for an open about to be sent; see {@link current}. */
  begin(): number {
    return this.#epoch;
  }

  /** Whether no write was sent since the open marked `opened` began. */
  current(opened: number): boolean {
    return opened === this.#epoch;
  }

  /** Keeps `value`, unless it was read by an open begun before a write (`opened`). */
  set(id: string, value: T, opened: number = this.#epoch): void {
    if (opened !== this.#epoch) {
      return;
    }
    this.#kept.delete(id);
    this.#kept.set(id, value);
    while (this.#kept.size > this.#limit) {
      const oldest = this.#kept.keys().next().value;
      if (oldest === undefined) break;
      this.#kept.delete(oldest);
    }
  }

  drop(id: string): void {
    this.#kept.delete(id);
  }

  /** Forgets them all: a write is sent or done. */
  clear(): void {
    this.#epoch += 1;
    this.#kept.clear();
  }
}
