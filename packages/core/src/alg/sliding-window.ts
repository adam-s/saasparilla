// Bucketed sliding-window counter: a ring of `buckets + 1` counters, each
// covering windowMs/buckets. O(1) per hit; count() sums a fixed-size ring, so
// also O(1) in the input. O(buckets) space.
//
// Why buckets + 1 slots for `buckets` buckets: a count at time t must include
// the partially-elapsed oldest bucket (age === buckets) as well as ages
// 0..buckets-1. That is buckets+1 distinct ages, so a ring of exactly
// `buckets` slots would alias the oldest onto the newest and zero it on the
// current epoch's first hit — silently DISCARDING live hits.
//
// The documented imprecision: the oldest bucket is counted in full even when
// only part of it is still inside the window, so count() may OVER-count by up
// to one bucket's worth of hits. It never under-counts. More buckets → a
// tighter bound (60 buckets over a 60s window ⇒ at most 1s of slop).

export class SlidingWindowCounter {
  private readonly bucketMs: number;
  private readonly slots: number;
  private readonly counts: number[];
  private readonly epochs: number[]; // which bucket-epoch each slot holds

  constructor(
    private readonly windowMs: number,
    private readonly buckets: number,
  ) {
    if (buckets < 1 || windowMs < buckets) throw new RangeError("need windowMs >= buckets >= 1");
    this.bucketMs = windowMs / buckets;
    this.slots = buckets + 1;
    this.counts = new Array<number>(this.slots).fill(0);
    this.epochs = new Array<number>(this.slots).fill(Number.NEGATIVE_INFINITY);
  }

  hit(now: number): void {
    const epoch = Math.floor(now / this.bucketMs);
    const slot = ((epoch % this.slots) + this.slots) % this.slots;
    if (this.epochs[slot] !== epoch) {
      this.epochs[slot] = epoch;
      this.counts[slot] = 0;
    }
    this.counts[slot]!++;
  }

  count(now: number): number {
    const epoch = Math.floor(now / this.bucketMs);
    let total = 0;
    for (let slot = 0; slot < this.slots; slot++) {
      const age = epoch - this.epochs[slot]!;
      if (age >= 0 && age <= this.buckets) total += this.counts[slot]!;
    }
    return total;
  }
}
