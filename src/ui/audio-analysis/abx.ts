/** `n` independent picks of which version X is: "A" when random() < 0.5. */
export function abxTrials(n: number, random: () => number): ("A" | "B")[] {
  return Array.from({ length: Math.max(0, n) }, () => (random() < 0.5 ? "A" : "B"));
}

/** P(X ≥ correct) for X ~ Binomial(trials, 0.5), summed in log space. */
export function abxPValue(correctIn: number, trials: number): number {
  if (!Number.isInteger(trials) || trials < 0) throw new RangeError(`trials must be a non-negative integer, got ${trials}`);
  const correct = Math.round(correctIn);
  if (correct <= 0) return 1;
  if (correct > trials) return 0;
  const logFact = new Float64Array(trials + 1);
  for (let i = 1; i <= trials; i++) logFact[i] = logFact[i - 1]! + Math.log(i);
  let p = 0;
  for (let k = correct; k <= trials; k++) {
    p += Math.exp(logFact[trials]! - logFact[k]! - logFact[trials - k]! - trials * Math.LN2);
  }
  return Math.min(1, p);
}
