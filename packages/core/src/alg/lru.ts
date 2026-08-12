// LRU cache with per-entry TTL: Map for O(1) lookup + hand-written doubly
// linked list for O(1) recency updates and eviction. TTL is checked lazily
// on get — an expired entry is treated as a miss and purged then; there is
// no timer. `now` is injected so tests never sleep.

interface Node<K, V> {
  key: K;
  value: V;
  expiresAt: number;
  prev: Node<K, V> | null;
  next: Node<K, V> | null;
}

export class LruTtl<K, V> {
  private readonly map = new Map<K, Node<K, V>>();
  private head: Node<K, V> | null = null; // most recently used
  private tail: Node<K, V> | null = null; // least recently used

  constructor(
    private readonly capacity: number,
    private readonly ttlMs: number,
  ) {
    if (capacity < 1) throw new RangeError("capacity must be >= 1");
  }

  get size(): number {
    return this.map.size;
  }

  get(key: K, now: number = Date.now()): V | undefined {
    const node = this.map.get(key);
    if (node === undefined) return undefined;
    if (now >= node.expiresAt) {
      this.unlink(node);
      this.map.delete(key);
      return undefined;
    }
    this.unlink(node);
    this.linkFront(node);
    return node.value;
  }

  set(key: K, value: V, now: number = Date.now()): void {
    const existing = this.map.get(key);
    if (existing !== undefined) {
      this.unlink(existing);
      this.map.delete(key);
    }
    if (this.map.size >= this.capacity && this.tail !== null) {
      this.map.delete(this.tail.key);
      this.unlink(this.tail);
    }
    const node: Node<K, V> = { key, value, expiresAt: now + this.ttlMs, prev: null, next: null };
    this.linkFront(node);
    this.map.set(key, node);
  }

  private linkFront(node: Node<K, V>): void {
    node.prev = null;
    node.next = this.head;
    if (this.head !== null) this.head.prev = node;
    this.head = node;
    if (this.tail === null) this.tail = node;
  }

  private unlink(node: Node<K, V>): void {
    if (node.prev !== null) node.prev.next = node.next;
    else this.head = node.next;
    if (node.next !== null) node.next.prev = node.prev;
    else this.tail = node.prev;
    node.prev = null;
    node.next = null;
  }
}
