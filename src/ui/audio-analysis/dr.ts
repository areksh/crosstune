/**
 * Dynamic range, as the DR meter reports it: per channel, 3 s blocks with the
 * block RMS (times sqrt 2) and the block peak; DR is the second-highest peak
 * over the RMS of the loudest 20 % of blocks, in dB, averaged over channels and
 * rounded. Silence scores 0. A constant (DC or tiny) signal has peak equal to
 * its RMS, so with the sqrt 2 factor it scores -3, not 0.
 */
export function drScore(channels: Float32Array[], sampleRate: number): number {
  const size = Math.max(1, Math.round(sampleRate * 3));
  const scores: number[] = [];
  for (const ch of channels) {
    const full = Math.floor(ch.length / size);
    const blocks = full > 0 ? full : ch.length > 0 ? 1 : 0;
    if (blocks === 0) continue;
    const rms: number[] = [];
    const peaks: number[] = [];
    for (let b = 0; b < blocks; b++) {
      const from = b * size;
      const to = full > 0 ? from + size : ch.length;
      let sum = 0;
      let peak = 0;
      for (let i = from; i < to; i++) {
        const v = ch[i]!;
        sum += v * v;
        const a = Math.abs(v);
        if (a > peak) peak = a;
      }
      rms.push(Math.sqrt(sum / (to - from)) * Math.SQRT2);
      peaks.push(peak);
    }
    rms.sort((a, b) => b - a);
    peaks.sort((a, b) => b - a);
    const top = Math.max(1, Math.ceil(blocks * 0.2));
    let sq = 0;
    for (let i = 0; i < top; i++) sq += rms[i]! * rms[i]!;
    const rms20 = Math.sqrt(sq / top);
    const peak2 = peaks[1] ?? peaks[0]!;
    if (rms20 > 0 && peak2 > 0) scores.push(20 * Math.log10(peak2 / rms20));
  }
  if (scores.length === 0) return 0;
  return Math.round(scores.reduce((s, v) => s + v, 0) / scores.length);
}
