// Binary min-heap over a caller-supplied comparator, plus topK built on it.
// The heap is unstable: equal elements surface in no particular order.

export class MinHeap<T> {
  private readonly items: T[] = [];

  constructor(private readonly compare: (a: T, b: T) => number) {}

  get size(): number {
    return this.items.length;
  }

  peek(): T | undefined {
    return this.items[0];
  }

  push(item: T): void {
    this.items.push(item);
    let i = this.items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.compare(this.items[i]!, this.items[parent]!) >= 0) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): T | undefined {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0 && last !== undefined) {
      this.items[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  private siftDown(i: number): void {
    const n = this.items.length;
    for (;;) {
      const left = 2 * i + 1;
      const right = left + 1;
      let smallest = i;
      if (left < n && this.compare(this.items[left]!, this.items[smallest]!) < 0) smallest = left;
      if (right < n && this.compare(this.items[right]!, this.items[smallest]!) < 0) smallest = right;
      if (smallest === i) return;
      this.swap(i, smallest);
      i = smallest;
    }
  }

  private swap(a: number, b: number): void {
    const tmp = this.items[a]!;
    this.items[a] = this.items[b]!;
    this.items[b] = tmp;
  }
}

/**
 * The k largest items per `compare`, descending. A size-k min-heap holds the
 * current keepers; its root is the weakest, so each candidate needs one
 * comparison and at most one push/pop. O(n log k) time, O(k) space.
 */
export function topK<T>(items: Iterable<T>, k: number, compare: (a: T, b: T) => number): T[] {
  if (k <= 0) return [];
  const heap = new MinHeap(compare);
  for (const item of items) {
    if (heap.size < k) {
      heap.push(item);
    } else if (compare(item, heap.peek()!) > 0) {
      heap.pop();
      heap.push(item);
    }
  }
  const out: T[] = [];
  while (heap.size > 0) out.push(heap.pop()!);
  return out.reverse();
}
