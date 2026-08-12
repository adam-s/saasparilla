// Quickselect with three-way (Dutch-flag) partitioning and pivots from a
// fixed LCG, so runs are deterministic and adversarial inputs can't be
// crafted against a known fixed index. Average O(n); worst case O(n²) is
// accepted: inputs here are per-session metric arrays (thousands, not
// billions), and the deterministic-pivot simplicity is worth more than
// introselect's guarantees.

function swap(xs: number[], a: number, b: number): void {
  const tmp = xs[a]!;
  xs[a] = xs[b]!;
  xs[b] = tmp;
}

/** In-place: the value that would sit at index k if xs were sorted. */
export function quickselect(xs: number[], k: number): number {
  if (xs.length === 0) throw new RangeError("quickselect on empty array");
  if (k < 0 || k >= xs.length) throw new RangeError(`k=${k} out of range [0, ${xs.length})`);
  let lo = 0;
  let hi = xs.length - 1;
  let seed = 0x9e3779b9; // fixed LCG (numerical-recipes constants) — deterministic
  const nextRand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  for (;;) {
    if (lo === hi) return xs[lo]!;
    const pivot = xs[lo + (nextRand() % (hi - lo + 1))]!;
    // three-way partition: [lo, lt) < pivot, [lt, i) == pivot, (gt, hi] > pivot
    let lt = lo;
    let gt = hi;
    let i = lo;
    while (i <= gt) {
      const x = xs[i]!;
      if (x < pivot) swap(xs, lt++, i++);
      else if (x > pivot) swap(xs, i, gt--);
      else i++;
    }
    if (k < lt) hi = lt - 1;
    else if (k > gt) lo = gt + 1;
    else return pivot;
  }
}

/**
 * Percentile by linear interpolation between closest ranks (the numpy
 * default): rank = (p/100)·(n−1); answer = lower + frac·(upper − lower).
 * Copies the input (callers keep their order); two quickselect passes.
 */
export function percentile(xs: number[], p: number): number {
  if (xs.length === 0) throw new RangeError("percentile on empty array");
  // `p < 0 || p > 100` alone lets NaN through both comparisons
  if (!Number.isFinite(p) || p < 0 || p > 100) throw new RangeError(`p=${p} outside [0, 100]`);
  const copy = [...xs];
  const rank = (p / 100) * (copy.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  const lowerVal = quickselect(copy, lower);
  if (upper === lower) return lowerVal;
  const upperVal = quickselect(copy, upper);
  return lowerVal + (rank - lower) * (upperVal - lowerVal);
}
