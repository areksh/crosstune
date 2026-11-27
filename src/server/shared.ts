/**
 * One run at a time: while `run` is in flight, every call gets the same
 * promise; once it has settled (kept or broken) the next call runs afresh.
 */
export function shared<T>(run: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | undefined;
  return () => {
    if (inFlight === undefined) {
      const started = Promise.resolve().then(run);
      const clear = (): void => {
        if (inFlight === started) {
          inFlight = undefined;
        }
      };
      started.then(clear, clear);
      inFlight = started;
    }
    return inFlight;
  };
}
