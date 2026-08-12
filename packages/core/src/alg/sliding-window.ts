// Bucketed sliding-window counter: a ring of `buckets` counters, each
// covering windowMs/buckets. O(1) per hit/count (bucket count is a fixed
// constructor-time constant), O(buckets) space. The documented imprecision:
// the oldest bucket is counted in full even when only part of it is still
// inside the window, so `count` can over-count by up to one bucket's worth
// of hits — never under-count. More buckets → tighter bound.

export class SlidingWindowCounter {
  private readonly bucketMs: number;
  private readonly counts: number[];
  private readonly epochs: number[]; // which bucket-epoch each slot holds

  constructor(
    private readonly windowMs: number,
    private readonly buckets: number,
  ) {
    if (buckets < 1 || windowMs < buckets) throw new RangeError("need windowMs >= buckets >= 1");
    this.bucketMs = windowMs / buckets;
    this.counts = new Array<number>(buckets).fill(0);
    this.epochs = new Array<number>(buckets).fill(-1);
  }

  hit(now: number): void {
    const epoch = Math.floor(now / this.bucketMs);
    const slot = epoch % this.buckets;
    if (this.epochs[slot] !== epoch) {
      this.epochs[slot] = epoch;
      this.counts[slot] = 0;
    }
    this.counts[slot]!++;
  }

  count(now: number): number {
    const epoch = Math.floor(now / this.bucketMs);
    let total = 0;
    for (let slot = 0; slot < this.buckets; slot++) {
      const age = epoch - this.epochs[slot]!;
      // age === buckets keeps the oldest, partially-in-window bucket: that is
      // the documented over-count (never under-count) bound of one bucket.
      if (age >= 0 && age <= this.buckets) total += this.counts[slot]!;
    }
    return total;
  }
}
