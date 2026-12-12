import { describe, expect, it } from "vitest";
import {
  endedNext,
  formatTime,
  giveUpAfterErrors,
  holdsForInterruption,
  resumeAction,
  serviceWide,
  shownPlaying,
  shownTimes,
  skipNext,
  skipPrevious,
  spaceToggles,
} from "./controls.js";
import { current, startQueue, type QueueItem, type RepeatMode } from "./queue.js";

const item = (n: number): QueueItem => ({ id: `qobuz:${n}` as QueueItem["id"], title: `T${n}`, artistKey: `a${n}` });
const queue = (at: number, repeat: RepeatMode) => startQueue([item(1), item(2), item(3)], at, "off", repeat, Math.random);

describe("formatTime", () => {
  it("formats minutes, hours and bad input", () => {
    expect(formatTime(134.9)).toBe("2:14");
    expect(formatTime(5)).toBe("0:05");
    expect(formatTime(3725)).toBe("1:02:05");
    expect(formatTime(NaN)).toBe("0:00");
    expect(formatTime(-3)).toBe("0:00");
  });
});

describe("skipNext", () => {
  it("advances with repeat one and keeps the mode", () => {
    const s = skipNext(queue(0, "one"), Math.random);
    expect(s?.at).toBe(1);
    expect(s?.repeat).toBe("one");
  });
  it("wraps at the end with repeat one", () => {
    const s = skipNext(queue(2, "one"), Math.random);
    expect(s?.at).toBe(0);
    expect(s?.repeat).toBe("one");
    expect(current(s!)?.title).toBe("T1");
  });
  it("stops at the end with repeat off and wraps with queue", () => {
    expect(skipNext(queue(2, "off"), Math.random)).toBeUndefined();
    expect(skipNext(queue(2, "queue"), Math.random)?.at).toBe(0);
  });
});

describe("endedNext", () => {
  it("replays with repeat one", () => {
    const s = queue(1, "one");
    expect(endedNext(s, Math.random)?.at).toBe(1);
  });
});

describe("skipPrevious", () => {
  it("restarts after 3 s, or at the first song", () => {
    expect(skipPrevious(queue(1, "off"), 3.5)).toEqual({ restart: true });
    expect(skipPrevious(queue(0, "off"), 0.5)).toEqual({ restart: true });
  });
  it("goes back within the first 3 s", () => {
    const r = skipPrevious(queue(2, "off"), 3);
    expect(r.restart).toBe(false);
    if (!r.restart) expect(r.state.at).toBe(1);
  });
});

describe("giveUpAfterErrors", () => {
  it("gives up once every song failed", () => {
    expect(giveUpAfterErrors(2, 3)).toBe(false);
    expect(giveUpAfterErrors(3, 3)).toBe(true);
    expect(giveUpAfterErrors(1, 0)).toBe(true);
  });
  it("gives up after 3 in a row when Qobuz itself failed, not after the whole queue", () => {
    expect(giveUpAfterErrors(2, 50, true)).toBe(false);
    expect(giveUpAfterErrors(3, 50, true)).toBe(true);
    expect(giveUpAfterErrors(3, 50, false)).toBe(false);
    expect(giveUpAfterErrors(2, 2, true)).toBe(true);
  });
});

describe("serviceWide", () => {
  it("is a 502 or a 503, not a song's own refusal", () => {
    expect(serviceWide(502)).toBe(true);
    expect(serviceWide(503)).toBe(true);
    expect(serviceWide(422)).toBe(false);
    expect(serviceWide(undefined)).toBe(false);
  });
});

describe("shownPlaying", () => {
  const base = { opening: false, intendsToPlay: false, held: false, audioPlaying: false };
  it("shows what an opening song is meant to do, unless an interruption holds it", () => {
    expect(shownPlaying({ ...base, opening: true, intendsToPlay: true })).toBe(true);
    expect(shownPlaying({ ...base, opening: true, intendsToPlay: true, held: true })).toBe(false);
    expect(shownPlaying({ ...base, opening: true, audioPlaying: true })).toBe(false);
  });
  it("shows the audio element once the song is open", () => {
    expect(shownPlaying({ ...base, audioPlaying: true })).toBe(true);
    expect(shownPlaying({ ...base, intendsToPlay: true })).toBe(false);
  });
});

describe("shownTimes", () => {
  it("shows the start position and the known length while a song opens", () => {
    expect(shownTimes(42, { position: 0, duration: 99 }, 250)).toEqual({ position: 42, duration: 250 });
    expect(shownTimes(0, { position: 7, duration: 99 }, undefined)).toEqual({ position: 0, duration: 0 });
  });
  it("shows the audio element's own once the song is open", () => {
    expect(shownTimes(undefined, { position: 7, duration: 99 }, 250)).toEqual({ position: 7, duration: 99 });
  });
});

describe("holdsForInterruption", () => {
  it("counts a song still opening that was to play as playing", () => {
    expect(holdsForInterruption(false, true)).toBe(true);
    expect(holdsForInterruption(true, false)).toBe(true);
    expect(holdsForInterruption(false, false)).toBe(false);
  });
});

describe("resumeAction", () => {
  it("does nothing when it was not playing or the song changed", () => {
    expect(resumeAction(false, true, true)).toBe("none");
    expect(resumeAction(true, false, true)).toBe("none");
  });
  it("plays once the ticket has arrived, else leaves it to the pending load", () => {
    expect(resumeAction(true, true, true)).toBe("play");
    expect(resumeAction(true, true, false)).toBe("let-load-play");
  });
});

describe("spaceToggles", () => {
  const base = { code: "Space", modifier: false, typing: false, hasSong: true, dialogOpen: false };
  it("toggles the player on a bare Space with a song and nothing over the page", () => {
    expect(spaceToggles(base)).toBe(true);
  });
  it("leaves Space alone in a field, with a modifier, without a song or under an open dialog", () => {
    expect(spaceToggles({ ...base, typing: true })).toBe(false);
    expect(spaceToggles({ ...base, modifier: true })).toBe(false);
    expect(spaceToggles({ ...base, hasSong: false })).toBe(false);
    expect(spaceToggles({ ...base, dialogOpen: true })).toBe(false);
    expect(spaceToggles({ ...base, code: "KeyK" })).toBe(false);
  });
});
