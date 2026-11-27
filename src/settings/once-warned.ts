/**
 * A reader of `settings.json` that, once it has thrown, gives `quiet()` until it
 * reads again, so an unreadable file is warned of once a breakage, not at every
 * pass (the `serve` ticker passes every minute).
 */
export function onceWarned<T>(read: () => T, quiet: () => T): () => T {
  let warned = false;
  return () => {
    try {
      const value = read();
      warned = false;
      return value;
    } catch (error) {
      if (warned) {
        return quiet();
      }
      warned = true;
      throw error;
    }
  };
}
