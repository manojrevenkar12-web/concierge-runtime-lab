import { Rng } from "./random.js";

export function mean(xs: readonly number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

export function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return (s[lo] as number) + ((s[hi] as number) - (s[lo] as number)) * (pos - lo);
}

export interface Interval {
  point: number;
  lo: number;
  hi: number;
}

// Cluster bootstrap: resample clusters (employees) with replacement and recompute the statistic.
// Requests from one person are correlated, so resampling requests alone would overstate certainty.
export function clusterBootstrap<T>(
  clusters: readonly T[][],
  stat: (rows: T[]) => number,
  reps = 400,
  level = 0.95,
  seed = 7,
): Interval {
  const rng = new Rng(`bootstrap:${seed}`);
  const all = clusters.flat();
  const point = stat(all);
  const draws: number[] = [];
  for (let r = 0; r < reps; r++) {
    const sample: T[] = [];
    for (let i = 0; i < clusters.length; i++)
      sample.push(...(clusters[rng.int(0, clusters.length - 1)] ?? []));
    draws.push(stat(sample));
  }
  const a = (1 - level) / 2;
  return { point, lo: quantile(draws, a), hi: quantile(draws, 1 - a) };
}

export function round(x: number, digits = 3): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
