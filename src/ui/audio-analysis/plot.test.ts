import { describe, expect, it } from "vitest";
import {
  axisFraction,
  axisValue,
  curvePoints,
  formatHz,
  frequencyTicks,
  LOG_FLOOR_HZ,
  rampColour,
  renderSpectrogram,
  SONG_COLOURS,
  waveformColumns,
  zoomAxis,
} from "./plot.js";
import type { Spectrogram } from "./spectrum.js";

describe("rampColour", () => {
  it("runs from the ground at the floor to white at 0 dB, clamped", () => {
    expect(rampColour(-120)).toEqual([14, 15, 20]);
    expect(rampColour(-500)).toEqual([14, 15, 20]);
    expect(rampColour(0)).toEqual([255, 255, 255]);
    expect(rampColour(12)).toEqual([255, 255, 255]);
  });

  it("gets brighter as the level rises", () => {
    const sum = (c: [number, number, number]): number => c[0] + c[1] + c[2];
    let last = -1;
    for (let db = -120; db <= 0; db += 10) {
      const s = sum(rampColour(db));
      expect(s).toBeGreaterThan(last);
      last = s;
    }
  });

  it("takes another floor", () => {
    expect(rampColour(-60, -60)).toEqual([14, 15, 20]);
  });
});

describe("axisValue and axisFraction", () => {
  it("map linearly", () => {
    const r = { from: 0, to: 48000 };
    expect(axisValue(0.5, r, false)).toBe(24000);
    expect(axisFraction(12000, r, false)).toBe(0.25);
  });

  it("map logarithmically and invert", () => {
    const r = { from: 20, to: 20000 };
    expect(axisValue(0, r, true)).toBeCloseTo(20);
    expect(axisValue(1 / 3, r, true)).toBeCloseTo(200);
    expect(axisFraction(2000, r, true)).toBeCloseTo(2 / 3);
    expect(axisFraction(axisValue(0.42, r, true), r, true)).toBeCloseTo(0.42);
  });

  it("keep a log axis above its floor", () => {
    expect(axisValue(0, { from: 0, to: 20000 }, true)).toBeCloseTo(LOG_FLOOR_HZ);
    expect(axisFraction(0, { from: 20, to: 20000 }, true)).toBe(0);
  });

  it("never divide by an empty range", () => {
    expect(axisFraction(5, { from: 5, to: 5 }, false)).toBe(0);
  });
});

describe("zoomAxis", () => {
  const full = { from: 0, to: 100 };
  const near = (r: { from: number; to: number }, from: number, to: number): void => {
    expect(r.from).toBeCloseTo(from, 9);
    expect(r.to).toBeCloseTo(to, 9);
  };

  it("zooms to the dragged stretch, either way round", () => {
    near(zoomAxis({ from: 0, to: 100 }, 0.2, 0.6, false, full, 1), 20, 60);
    near(zoomAxis({ from: 20, to: 60 }, 0.75, 0.25, false, full, 1), 30, 50);
  });

  it("keeps at least the smallest span, inside the full range", () => {
    near(zoomAxis({ from: 0, to: 100 }, 0.5, 0.5625, false, full, 10), 48.125, 58.125);
    near(zoomAxis({ from: 0, to: 100 }, 0.99, 1, false, full, 10), 90, 100);
    near(zoomAxis({ from: 0, to: 100 }, 0, 0.01, false, full, 10), 0, 10);
  });

  it("zooms in the axis's own space on a log axis", () => {
    const z = zoomAxis({ from: 20, to: 20000 }, 1 / 3, 2 / 3, true, { from: 20, to: 20000 }, 10);
    expect(z.from).toBeCloseTo(200);
    expect(z.to).toBeCloseTo(2000);
  });
});

describe("renderSpectrogram", () => {
  // Two columns, 5 bins of 1 kHz: one loud bin at 3 kHz in the second column.
  const spec: Spectrogram = {
    columns: 2,
    bins: 5,
    db: Float32Array.from([-120, -120, -120, -120, -120, -120, -120, -120, 0, -120]),
    binHz: 1000,
    secondsPerColumn: 1,
  };

  it("draws high frequencies at the top and time left to right", () => {
    const px = renderSpectrogram(spec, { from: 0, to: 2 }, { from: 0, to: 4000 }, false, 2, 4);
    expect(px.length).toBe(2 * 4 * 4);
    const at = (x: number, y: number): number[] => Array.from(px.subarray((y * 2 + x) * 4, (y * 2 + x) * 4 + 4));
    // Row 0 is 3.5 kHz (bin 4 at 4 kHz or 3 kHz: the loudest of the bins it covers).
    expect(at(1, 0)).toEqual([255, 255, 255, 255]);
    expect(at(0, 0)).toEqual([14, 15, 20, 255]);
    expect(at(1, 3)).toEqual([14, 15, 20, 255]);
  });

  it("keeps a narrow line visible when bins outnumber rows", () => {
    const px = renderSpectrogram(spec, { from: 0, to: 2 }, { from: 0, to: 4000 }, false, 2, 1);
    expect(Array.from(px.subarray(4, 8))).toEqual([255, 255, 255, 255]);
  });

  it("returns an empty image for no pixels", () => {
    expect(renderSpectrogram(spec, { from: 0, to: 2 }, { from: 0, to: 4000 }, false, 0, 0).length).toBe(0);
  });
});

describe("frequencyTicks and formatHz", () => {
  it("gives round linear ticks within the range", () => {
    expect(frequencyTicks({ from: 0, to: 22050 }, false)).toEqual([0, 5000, 10000, 15000, 20000]);
    expect(frequencyTicks({ from: 0, to: 96000 }, false)).toEqual([0, 20000, 40000, 60000, 80000]);
    expect(frequencyTicks({ from: 1000, to: 1800 }, false)).toEqual([1000, 1200, 1400, 1600, 1800]);
  });

  it("gives 1-2-5 ticks on a log axis", () => {
    expect(frequencyTicks({ from: 20, to: 24000 }, true)).toEqual([20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]);
  });

  it("formats", () => {
    expect(formatHz(500)).toBe("500 Hz");
    expect(formatHz(1000)).toBe("1 kHz");
    expect(formatHz(22050)).toBe("22.05 kHz");
  });
});

describe("curvePoints", () => {
  it("places a level per pixel column, louder higher", () => {
    const avg = { binHz: 1000, db: Float32Array.from([0, -60, -120, -120, -120]) };
    const pts = curvePoints(avg, { from: 0, to: 4000 }, { from: -120, to: 0 }, false, 5, 100);
    expect(pts).toHaveLength(5);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[4]![1]).toBe(100);
    expect(pts[1]![1]).toBeLessThan(pts[3]![1]);
  });

  it("interpolates between bins, so a log axis's low end is not a staircase", () => {
    const avg = { binHz: 1000, db: Float32Array.from([0, -60, -120]) };
    const pts = curvePoints(avg, { from: 0, to: 1000 }, { from: -120, to: 0 }, false, 3, 120);
    expect(pts[1]).toEqual([1, 30]);
  });

  it("stops at the song's own Nyquist", () => {
    const avg = { binHz: 1000, db: Float32Array.from([0, 0, 0]) };
    const pts = curvePoints(avg, { from: 0, to: 8000 }, { from: -120, to: 0 }, false, 9, 100);
    expect(pts.length).toBe(3);
  });
});

describe("waveformColumns", () => {
  it("reduces to one min and max per pixel", () => {
    const min = Float32Array.from([-0.125, -0.5, -0.25, -0.375]);
    const max = Float32Array.from([0.125, 0.25, 0.875, 0.375]);
    expect(waveformColumns(min, max, 2)).toEqual([
      [-0.5, 0.25],
      [-0.375, 0.875],
    ]);
  });

  it("stretches when there are fewer points than pixels", () => {
    expect(waveformColumns(Float32Array.from([-1]), Float32Array.from([1]), 3)).toEqual([
      [-1, 1],
      [-1, 1],
      [-1, 1],
    ]);
  });
});

describe("SONG_COLOURS", () => {
  it("has one colour per song", () => {
    expect(SONG_COLOURS).toHaveLength(6);
    expect(new Set(SONG_COLOURS).size).toBe(6);
  });
});
