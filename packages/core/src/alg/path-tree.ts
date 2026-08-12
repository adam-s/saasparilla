// Trie over dotted paths (Users.adamsohn.Projects.saasparilla) with two
// rollup modes. Hierarchical: a node's value = its own + all descendants'.
// Leaf-only: a node's value = the sum over leaf descendants only — an
// interior node's OWN value is excluded by design (Span's deployments
// gotcha: sessions run directly in a parent directory vanish from
// leaf-only rollups). O(total path segments).

interface TrieNode {
  children: Map<string, TrieNode>;
  own: number;
}

/**
 * Is `path` the node `ancestor` or below it? Segment-aware on purpose: a raw
 * `startsWith` would make `Users.adamsohn.Projects.saasparilla2` a descendant
 * of `…Projects.saasparilla`. The API's DESCENDANT_OF filter is this
 * predicate. O(length of ancestor).
 */
export function isDescendantPath(path: string, ancestor: string): boolean {
  if (ancestor === "") return true; // the implicit root contains everything
  if (!path.startsWith(ancestor)) return false;
  return path.length === ancestor.length || path[ancestor.length] === ".";
}

export type RollupMode = "hierarchical" | "leaf-only";

function insert(root: TrieNode, path: string, value: number): void {
  let node = root;
  for (const segment of path.split(".")) {
    let child = node.children.get(segment);
    if (child === undefined) {
      child = { children: new Map(), own: 0 };
      node.children.set(segment, child);
    }
    node = child;
  }
  node.own += value;
}

/**
 * Per-node aggregates for every node implied by the input paths (including
 * ancestors that carry no own value). Keys of the result are dotted paths.
 */
export function rollup(nodeValues: Map<string, number>, mode: RollupMode): Map<string, number> {
  const root: TrieNode = { children: new Map(), own: 0 };
  for (const [path, value] of nodeValues) {
    if (path.length === 0) throw new RangeError("empty path");
    insert(root, path, value);
  }
  const out = new Map<string, number>();
  // post-order: children first, then combine
  const visit = (node: TrieNode, path: string): number => {
    let fromChildren = 0;
    for (const [segment, child] of node.children) {
      fromChildren += visit(child, path === "" ? segment : `${path}.${segment}`);
    }
    const isLeaf = node.children.size === 0;
    const total =
      mode === "hierarchical" ? node.own + fromChildren : isLeaf ? node.own : fromChildren;
    if (path !== "") out.set(path, total);
    return total;
  };
  visit(root, "");
  return out;
}
