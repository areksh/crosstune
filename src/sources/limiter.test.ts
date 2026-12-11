import { describe, expect, it } from "vitest";
import { createLimiter, LASTFM_PER_SECOND } from "./limiter.js";

function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
  };
}

describe("createLimiter", () => {
  it("lets 4 through at once and spaces the rest to 4 a second", async () => {
    const clock = fakeClock();
    const limiter = createLimiter(4, clock);
    await Promise.all(Array.from({ length: 8 }, () => limiter.take()));
    expect(clock.now()).toBeGreaterThanOrEqual(1000);
    expect(clock.now()).toBeLessThan(1300);
  });

  it("does not wait for the first burst", async () => {
    const clock = fakeClock();
    const limiter = createLimiter(4, clock);
    await Promise.all(Array.from({ length: 4 }, () => limiter.take()));
    expect(clock.now()).toBe(0);
  });

  it("never starts more than 4 in any second", async () => {
    const clock = fakeClock();
    const limiter = createLimiter(4, clock);
    const times: number[] = [];
    await Promise.all(
      Array.from({ length: 13 }, async () => {
        await limiter.take();
        times.push(clock.now());
      }),
    );
    for (let i = 4; i < times.length; i++) {
      expect(times[i]! - times[i - 4]!).toBeGreaterThanOrEqual(1000);
    }
  });

  it("takes in the order asked", async () => {
    const limiter = createLimiter(4, fakeClock());
    const order: number[] = [];
    await Promise.all(Array.from({ length: 9 }, (_, i) => limiter.take().then(() => order.push(i))));
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("works with the real clock", async () => {
    await createLimiter(LASTFM_PER_SECOND).take();
  });

  describe("observe", () => {
    const reset = (remaining: string) => new Headers({ "x-ratelimit-remaining": remaining, "x-ratelimit-reset-in": "6" });

    it("holds the next turn until the reset when none remain", async () => {
      const clock = fakeClock();
      const limiter = createLimiter(1, clock);
      limiter.observe!(reset("0"));
      await limiter.take();
      expect(clock.now()).toBe(6000);
    });

    it("changes nothing while some remain, or without the headers", async () => {
      const clock = fakeClock();
      const limiter = createLimiter(1, clock);
      limiter.observe!(reset("5"));
      limiter.observe!(new Headers());
      await limiter.take();
      expect(clock.now()).toBe(0);
    });

    it("ignores an unreadable or empty remaining", async () => {
      for (const bad of ["abc", ""]) {
        const clock = fakeClock();
        const limiter = createLimiter(1, clock);
        limiter.observe!(reset(bad));
        await limiter.take();
        expect(clock.now()).toBe(0);
      }
    });

    it("holds at most a minute", async () => {
      const clock = fakeClock();
      const limiter = createLimiter(1, clock);
      limiter.observe!(new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset-in": "3600" }));
      await limiter.take();
      expect(clock.now()).toBe(60000);
    });
  });
});
