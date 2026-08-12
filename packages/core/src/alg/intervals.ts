// Interval merge + coverage: sort by start, then a single sweep folding each
// interval into the last merged one when it starts at-or-before its end.
// Touching endpoints ([1,2],[2,3]) merge — focus time treats back-to-back
// tool activity as one continuous block.

export type Interval = [start: number, end: number];

/** Merged, non-overlapping intervals in ascending order. O(n log n). */
export function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const first = sorted[0]!;
  const out: Interval[] = [[first[0], first[1]]];
  for (let i = 1; i < sorted.length; i++) {
    const [start, end] = sorted[i]!;
    const last = out[out.length - 1]!;
    if (start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      out.push([start, end]);
    }
  }
  return out;
}

/** Total length covered by the union of the intervals. O(n log n). */
export function coverage(intervals: Interval[]): number {
  let total = 0;
  for (const [start, end] of mergeIntervals(intervals)) total += end - start;
  return total;
}
