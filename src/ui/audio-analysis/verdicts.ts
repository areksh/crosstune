/**
 * What Compare says about a song in words, and which songs carry the same
 * audio. Plain statements of what was measured: never which version is better.
 */

import type { SongAnalysis } from "./analyse.js";

const kHz = (hz: number): string => (hz / 1000).toFixed(1);

/** The highest a CD (44.1 kHz) or 48 kHz master can carry, in Hz. */
const CD_BAND_HZ = 24000;

/**
 * The verdicts that apply, in a fixed order. A cliff below 20 kHz is called a
 * lossy source and then not also a master of a lower rate: the cliff is the
 * more telling. A file claiming more than 48 kHz whose content stops below a
 * quarter of its rate was likely made from a CD master when the content
 * stops within the CD band (24 kHz), else from some lower-rate master (a
 * 176.4 or 192 kHz file stopping at 40 kHz, say). `claimedRate` is in Hz.
 */
export function verdicts(a: SongAnalysis, info: { claimedRate: number; claimedBits: number }): string[] {
  const out: string[] = [];
  const { hz, cliff } = a.cutoff;
  const lossy = cliff && hz > 0 && hz < 20000;
  if (lossy) {
    out.push(`Cliff at ${kHz(hz)} kHz: a lossy source`);
  } else if (hz > 0 && info.claimedRate > 48000 && hz < info.claimedRate / 4) {
    out.push(`Content stops at ${kHz(hz)} kHz: likely a ${hz <= CD_BAND_HZ ? "CD" : "lower-rate"} master`);
  }
  if (a.realBits < info.claimedBits) out.push(`Only ${a.realBits} of ${info.claimedBits} bits carry sound`);
  if (a.clipping.runs > 0) out.push(`Clipped in ${a.clipping.runs} ${a.clipping.runs === 1 ? "place" : "places"}`);
  if (a.correlation > 0.98) out.push("Near mono");
  return out;
}

/** Indexes sharing a non-empty MD5, in groups of two or more, in order of first appearance. */
export function bitIdenticalGroups(md5s: string[]): number[][] {
  const groups = new Map<string, number[]>();
  md5s.forEach((md5, i) => {
    if (md5 === "") return;
    const group = groups.get(md5);
    if (group === undefined) groups.set(md5, [i]);
    else group.push(i);
  });
  return [...groups.values()].filter((g) => g.length >= 2);
}

const SILENT_DB = -140;

function level(db: number, unit: string, digits = 1): string {
  return Number.isFinite(db) && db > SILENT_DB ? `${db.toFixed(digits)} ${unit}` : "silent";
}

/** The numbers, labelled, in the order the page lists them. */
export function figures(a: SongAnalysis): { label: string; value: string }[] {
  const { hz, cliff } = a.cutoff;
  const dc = a.dcOffsetDb.length > 0 ? Math.max(...a.dcOffsetDb) : SILENT_DB;
  const balance = Math.round(a.balanceDb * 10) / 10;
  return [
    { label: "Loudness", value: level(a.loudness.integratedLufs, "LUFS") },
    { label: "Loudness range", value: `${a.loudness.rangeLu.toFixed(1)} LU` },
    { label: "True peak", value: level(a.loudness.truePeakDb, "dBTP") },
    { label: "Sample peak", value: level(a.samplePeakDb, "dBFS") },
    { label: "Dynamic range", value: `DR${a.dr}` },
    { label: "Bits used", value: String(a.realBits) },
    { label: "Content up to", value: hz > 0 ? `${kHz(hz)} kHz${cliff ? ", a cliff" : ""}` : "not found" },
    {
      label: "Clipping",
      value: a.clipping.runs > 0 ? `${a.clipping.runs} ${a.clipping.runs === 1 ? "run" : "runs"}, ${a.clipping.samples} samples` : "none",
    },
    { label: "Balance (L-R)", value: `${balance > 0 ? "+" : ""}${balance.toFixed(1)} dB` },
    { label: "Correlation", value: a.correlation.toFixed(2) },
    { label: "DC offset", value: dc > SILENT_DB ? `${dc.toFixed(0)} dB` : "none" },
  ];
}
