/** Running a command's writes under the lock that keeps them apart from a managed playlist's refresh and the web page's saves. */

export const BUSY_MESSAGE = "A managed playlist is being refreshed, or another change is being saved. Try again in a moment.";

/**
 * Run `work` holding the lock `acquire` takes, and release it however `work` ends.
 *
 * @throws {Error} with {@link BUSY_MESSAGE} when the lock cannot be taken; `work` is not run.
 */
export async function underLock<T>(acquire: () => Promise<{ release(): void } | undefined>, work: () => Promise<T>): Promise<T> {
  const lock = await acquire();
  if (lock === undefined) {
    throw new Error(BUSY_MESSAGE);
  }
  try {
    return await work();
  } finally {
    lock.release();
  }
}
