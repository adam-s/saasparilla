// Quantile estimation from a Prometheus-style cumulative histogram — the same
// arithmetic `histogram_quantile()` does, so a number the verifier scripts
// print from /metrics deltas matches the number the dashboard shows.
//
// Prometheus's rule, in one line: find the first bucket whose cumulative count
// reaches q·total, then interpolate LINEARLY between that bucket's lower and
// upper bounds. The estimate is therefore only as good as the bucket layout —
// a value inside the widest bucket can be off by that bucket's width, which is
// why registry.ts sizes buckets around the budgets they must resolve.
//
// O(b log b) for b buckets (the sort), O(b) after.

export interface HistogramBucket {
  /** Upper bound, inclusive; Infinity for the +Inf bucket. */
  le: number;
  /** CUMULATIVE observations at or below `le` — Prometheus's convention. */
  count: number;
}

/**
 * @param q quantile in [0, 1]
 * @returns the estimate, or null when the histogram observed nothing — an
 *   empty histogram has no p95, and reporting 0 would read as "very fast".
 */
export function histogramQuantile(buckets: HistogramBucket[], q: number): number | null {
  if (!Number.isFinite(q) || q < 0 || q > 1) throw new RangeError(`q=${q} outside [0, 1]`);
  if (buckets.length === 0) return null;

  const sorted = [...buckets].sort((a, b) => a.le - b.le);
  const total = sorted[sorted.length - 1]!.count;
  if (total <= 0) return null;

  const target = q * total;
  let lowerBound = 0; // observations are non-negative durations/sizes
  let lowerCount = 0;
  for (const bucket of sorted) {
    if (bucket.count >= target) {
      // Everything past the last finite bound is unbounded above, so the most
      // honest answer is that bound itself, not Infinity.
      if (!Number.isFinite(bucket.le)) return lowerBound;
      const inBucket = bucket.count - lowerCount;
      if (inBucket <= 0) return bucket.le;
      return lowerBound + ((target - lowerCount) / inBucket) * (bucket.le - lowerBound);
    }
    lowerBound = bucket.le;
    lowerCount = bucket.count;
  }
  // q·total exceeded every cumulative count: the histogram is malformed
  // (counts must be non-decreasing and end at the total), so say so.
  return lowerBound;
}
