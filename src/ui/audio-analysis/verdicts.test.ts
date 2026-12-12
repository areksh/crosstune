import { describe, expect, it } from "vitest";
import type { SongAnalysis } from "./analyse.js";
import { bitIdenticalGroups, figures, verdicts } from "./verdicts.js";

/** A clean 24/96 song with content up to 40 kHz. */
function clean(over: Partial<SongAnalysis> = {}): SongAnalysis {
  return {
    sampleRate: 96000,
    channels: 2,
    seconds: 200,
    spectrogram: { columns: 1, bins: 1, db: new Float32Array(1), binHz: 1, secondsPerColumn: 1 },
    average: { binHz: 1, db: new Float32Array(1) },
    cutoff: { hz: 40000, cliff: false },
    realBits: 24,
    samplePeakDb: -0.5,
    clipping: { runs: 0, samples: 0 },
    dcOffsetDb: [-120, -120],
    balanceDb: 0.1,
    correlation: 0.7,
    waveform: { min: new Float32Array(1), max: new Float32Array(1) },
    loudness: { integratedLufs: -14, rangeLu: 8, truePeakDb: -0.3 },
    dr: 9,
    ...over,
  };
}

const HIRES = { claimedRate: 96000, claimedBits: 24 };

describe("verdicts", () => {
  it("says nothing about a clean 24/96 with content to 40 kHz", () => {
    expect(verdicts(clean(), HIRES)).toEqual([]);
  });

  it("calls content stopping below half the claimed Nyquist a CD master", () => {
    expect(verdicts(clean({ cutoff: { hz: 22000, cliff: false } }), HIRES)).toEqual([
      "Content stops at 22.0 kHz: likely a CD master",
    ]);
  });

  it("at 176.4 and 192 kHz, calls content within the CD band a CD master and above it a lower-rate master", () => {
    for (const claimedRate of [176400, 192000]) {
      const at = (hz: number) => verdicts(clean({ sampleRate: claimedRate, cutoff: { hz, cliff: false } }), { claimedRate, claimedBits: 24 });
      expect(at(20000)).toEqual(["Content stops at 20.0 kHz: likely a CD master"]);
      expect(at(24000)).toEqual(["Content stops at 24.0 kHz: likely a CD master"]);
      expect(at(30000)).toEqual(["Content stops at 30.0 kHz: likely a lower-rate master"]);
      expect(at(40000)).toEqual(["Content stops at 40.0 kHz: likely a lower-rate master"]);
      expect(at(claimedRate / 4 + 100)).toEqual([]);
      expect(at(16000).length).toBe(1);
    }
  });

  it("at 88.2 kHz says nothing about content above a quarter of the rate", () => {
    const at = (hz: number) => verdicts(clean({ sampleRate: 88200, cutoff: { hz, cliff: false } }), { claimedRate: 88200, claimedBits: 24 });
    expect(at(21000)).toEqual(["Content stops at 21.0 kHz: likely a CD master"]);
    expect(at(23000)).toEqual([]);
  });

  it("calls a cliff below 20 kHz at 192 kHz a lossy source, and only that", () => {
    expect(verdicts(clean({ cutoff: { hz: 16000, cliff: true } }), { claimedRate: 192000, claimedBits: 24 })).toEqual([
      "Cliff at 16.0 kHz: a lossy source",
    ]);
  });

  it("does not call a 44.1 or 48 kHz file a CD master", () => {
    const cd = clean({ sampleRate: 44100, cutoff: { hz: 10000, cliff: false } });
    expect(verdicts(cd, { claimedRate: 44100, claimedBits: 16 })).toEqual([]);
    expect(verdicts(cd, { claimedRate: 48000, claimedBits: 24 })).toEqual([]);
  });

  it("does not judge a cutoff it could not find", () => {
    expect(verdicts(clean({ cutoff: { hz: 0, cliff: false } }), HIRES)).toEqual([]);
  });

  it("calls a cliff below 20 kHz a lossy source, and only that", () => {
    expect(verdicts(clean({ cutoff: { hz: 16000, cliff: true } }), HIRES)).toEqual(["Cliff at 16.0 kHz: a lossy source"]);
    expect(verdicts(clean({ cutoff: { hz: 16000, cliff: true } }), { claimedRate: 44100, claimedBits: 16 })).toEqual([
      "Cliff at 16.0 kHz: a lossy source",
    ]);
    expect(verdicts(clean({ cutoff: { hz: 20500, cliff: true } }), { claimedRate: 44100, claimedBits: 16 })).toEqual([]);
  });

  it("names the bits that carry sound", () => {
    expect(verdicts(clean({ realBits: 16 }), HIRES)).toEqual(["Only 16 of 24 bits carry sound"]);
  });

  it("counts clipping", () => {
    expect(verdicts(clean({ clipping: { runs: 12, samples: 50 } }), HIRES)).toEqual(["Clipped in 12 places"]);
    expect(verdicts(clean({ clipping: { runs: 1, samples: 3 } }), HIRES)).toEqual(["Clipped in 1 place"]);
  });

  it("flags near mono", () => {
    expect(verdicts(clean({ correlation: 0.99 }), HIRES)).toEqual(["Near mono"]);
    expect(verdicts(clean({ correlation: 0.98 }), HIRES)).toEqual([]);
  });

  it("lists every one that applies, in order", () => {
    const all = clean({ cutoff: { hz: 22050, cliff: false }, realBits: 16, clipping: { runs: 3, samples: 9 }, correlation: 1 });
    expect(verdicts(all, HIRES)).toEqual([
      "Content stops at 22.1 kHz: likely a CD master",
      "Only 16 of 24 bits carry sound",
      "Clipped in 3 places",
      "Near mono",
    ]);
  });
});

describe("bitIdenticalGroups", () => {
  it("groups indexes sharing an MD5, two or more", () => {
    expect(bitIdenticalGroups(["aa", "bb", "aa", "cc", "bb", "aa"])).toEqual([
      [0, 2, 5],
      [1, 4],
    ]);
  });

  it("never groups an empty MD5", () => {
    expect(bitIdenticalGroups(["", "", "aa"])).toEqual([]);
    expect(bitIdenticalGroups([])).toEqual([]);
  });
});

describe("figures", () => {
  it("reads out every number", () => {
    expect(figures(clean())).toEqual([
      { label: "Loudness", value: "-14.0 LUFS" },
      { label: "Loudness range", value: "8.0 LU" },
      { label: "True peak", value: "-0.3 dBTP" },
      { label: "Sample peak", value: "-0.5 dBFS" },
      { label: "Dynamic range", value: "DR9" },
      { label: "Bits used", value: "24" },
      { label: "Content up to", value: "40.0 kHz" },
      { label: "Clipping", value: "none" },
      { label: "Balance (L-R)", value: "+0.1 dB" },
      { label: "Correlation", value: "0.70" },
      { label: "DC offset", value: "-120 dB" },
    ]);
  });

  it("says silent, cliff, runs and not found", () => {
    const f = figures(
      clean({
        loudness: { integratedLufs: -Infinity, rangeLu: 0, truePeakDb: -140 },
        samplePeakDb: -140,
        cutoff: { hz: 16000, cliff: true },
        clipping: { runs: 2, samples: 9 },
        balanceDb: -1.27,
        dcOffsetDb: [-140, -90],
      }),
    );
    const value = (label: string): string | undefined => f.find((x) => x.label === label)?.value;
    expect(value("Loudness")).toBe("silent");
    expect(value("True peak")).toBe("silent");
    expect(value("Sample peak")).toBe("silent");
    expect(value("Content up to")).toBe("16.0 kHz, a cliff");
    expect(value("Clipping")).toBe("2 runs, 9 samples");
    expect(value("Balance (L-R)")).toBe("-1.3 dB");
    expect(value("DC offset")).toBe("-90 dB");
    expect(figures(clean({ cutoff: { hz: 0, cliff: false } })).find((x) => x.label === "Content up to")?.value).toBe("not found");
    expect(figures(clean({ dcOffsetDb: [] })).find((x) => x.label === "DC offset")?.value).toBe("none");
  });
});
