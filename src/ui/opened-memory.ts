/**
 * The playlists opened on this page, as the server last answered them, so
 * that going back to one shows it at once while it is checked again behind
 * (ADR-0023). Only clean answers are kept, never unsaved edits; any write the
 * page makes forgets them all.
 */
export class OpenedMemory<T> {
  readonly #limit: number;
  readonly #kept = new Map<string, T>();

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

  set(id: string, value: T): void {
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

  clear(): void {
    this.#kept.clear();
  }
}
