/** Hands out turns so that at most `perSecond` requests start in any second. */
export interface Limiter {
  take(): Promise<void>;
}

export interface LimiterClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Last.fm asks for no more than a few requests a second; this is across the whole process. */
export const LASTFM_PER_SECOND = 4;

const realClock: LimiterClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * A burst of up to `perSecond` goes through at once; the next one waits until a
 * second has passed since the turn `perSecond` places before it. Turns are given
 * in the order asked.
 */
export function createLimiter(perSecond: number, clock: LimiterClock = realClock): Limiter {
  const recent: number[] = []; // times of the last `perSecond` turns, oldest first
  let tail: Promise<void> = Promise.resolve();

  async function turn(): Promise<void> {
    const oldest = recent.length >= perSecond ? recent[0] : undefined;
    if (oldest !== undefined) {
      const wait = oldest + 1000 - clock.now();
      if (wait > 0) await clock.sleep(wait);
    }
    recent.push(clock.now());
    if (recent.length > perSecond) recent.shift();
  }

  return {
    take(): Promise<void> {
      const mine = tail.then(turn);
      tail = mine;
      return mine;
    },
  };
}
