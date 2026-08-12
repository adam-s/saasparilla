// Cardinality guard for label values that come from outside the process.
//
// A Prometheus label whose values are unbounded (a raw URL, a client-supplied
// event type) turns one metric into a million time series and takes the whole
// obs stack with it. Route templates are bounded by the router, but `type` on
// /events is whatever the caller sent — so every externally-influenced label
// goes through here: the first `max` distinct values are kept verbatim and
// everything after collapses to "other". O(1) per call.
export class BoundedLabel {
  private readonly seen = new Set<string>();

  constructor(
    private readonly max: number,
    private readonly overflow = "other",
  ) {}

  /** @returns the value itself while under the cap, else the overflow label. */
  value(raw: string): string {
    const candidate = raw === "" ? this.overflow : raw;
    if (this.seen.has(candidate)) return candidate;
    if (this.seen.size >= this.max) return this.overflow;
    this.seen.add(candidate);
    return candidate;
  }

  /** Distinct values admitted so far — the cardinality test reads this. */
  get size(): number {
    return this.seen.size;
  }
}
