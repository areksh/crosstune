/**
 * Every measurement Compare shows for one song, in one call: what the
 * analysis worker runs on a song's samples at the file's own rate. The
 * difference test (`differenceOf`) runs there too, on the playback copies.
 */

import { difference, findOffset, residualDb, toMono } from "./align.js";
import { drScore } from "./dr.js";
import { balanceDb, clipping, correlation, dcOffsetDb, realBitDepth, samplePeakDb, waveform } from "./levels.js";
import { loudness } from "./loudness.js";
import { averageSpectrum, findCutoff, spectrogram, type AverageSpectrum, type Spectrogram } from "./spectrum.js";

export interface SongAnalysis {
  sampleRate: number;
  channels: number;
  seconds: number;
  /** Of the mid channel. */
  spectrogram: Spectrogram;
  average: AverageSpectrum;
  cutoff: { hz: number; cliff: boolean };
  realBits: number;
  samplePeakDb: number;
  clipping: { runs: number; samples: number };
  dcOffsetDb: number[];
  balanceDb: number;
  correlation: number;
  waveform: { min: Float32Array; max: Float32Array };
  /** `integratedLufs` is -Infinity for silence (it survives postMessage, not JSON). */
  loudness: { integratedLufs: number; rangeLu: number; truePeakDb: number };
  dr: number;
}

/** Runs every measurement; `onStep` names each before it starts (for progress). */
export function analyse(
  channels: Float32Array[],
  sampleRate: number,
  claimedBits: number,
  onStep: (step: string) => void = () => undefined,
): SongAnalysis {
  const length = channels.reduce((m, ch) => Math.max(m, ch.length), 0);
  onStep("Spectrogram");
  const spec = spectrogram(toMono(channels), sampleRate);
  onStep("Average spectrum");
  const average = averageSpectrum(channels, sampleRate);
  onStep("Bit depth and levels");
  const realBits = realBitDepth(channels, claimedBits);
  const peak = samplePeakDb(channels);
  const clipped = clipping(channels);
  const dc = dcOffsetDb(channels);
  onStep("Stereo");
  const balance = balanceDb(channels);
  const corr = correlation(channels);
  const wave = waveform(channels);
  onStep("Loudness and true peak");
  const level = loudness(channels, sampleRate);
  onStep("Dynamic range");
  const dr = drScore(channels, sampleRate);
  return {
    sampleRate,
    channels: channels.length,
    seconds: sampleRate > 0 ? length / sampleRate : 0,
    spectrogram: spec,
    average,
    cutoff: findCutoff(average),
    realBits,
    samplePeakDb: peak,
    clipping: clipped,
    dcOffsetDb: dc,
    balanceDb: balance,
    correlation: corr,
    waveform: wave,
    loudness: level,
    dr,
  };
}

/** The buffers in an analysis, to transfer rather than copy across to the page. */
export function analysisTransfers(a: SongAnalysis): ArrayBuffer[] {
  const buffers = [a.spectrogram.db.buffer, a.average.db.buffer, a.waveform.min.buffer, a.waveform.max.buffer];
  return [...new Set(buffers)].filter((b): b is ArrayBuffer => b instanceof ArrayBuffer);
}

export interface DifferenceResult {
  sampleRate: number;
  /** Samples by which B lags A. */
  offset: number;
  /** The gain applied to B before subtracting (from the two loudnesses). */
  gainB: number;
  /** The remainder's level relative to A, in dB. */
  residualDb: number;
  channels: Float32Array[];
  spectrogram: Spectrogram;
}

/**
 * A − B, lined up in time (cross-correlation of the mid channels) and with B
 * brought to A's integrated loudness; B keeps gain 1 when either loudness is
 * not finite. Both must be at `sampleRate`.
 */
export function differenceOf(
  a: Float32Array[],
  b: Float32Array[],
  sampleRate: number,
  lufsA: number,
  lufsB: number,
): DifferenceResult {
  const offset = findOffset(toMono(a), toMono(b), sampleRate);
  const gainB = Number.isFinite(lufsA) && Number.isFinite(lufsB) ? 10 ** ((lufsA - lufsB) / 20) : 1;
  const channels = difference(a, b, offset, gainB);
  return {
    sampleRate,
    offset,
    gainB,
    residualDb: residualDb(a, channels),
    channels,
    spectrogram: spectrogram(toMono(channels), sampleRate),
  };
}
