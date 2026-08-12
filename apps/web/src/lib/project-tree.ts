// Tree lookups shared by the sidebar, the breadcrumbs, and the project page.
import type { ProjectNode } from "@/api/types"

/** Ancestors-then-self for a node id, or null when the id is unknown. */
export function trail(nodes: ProjectNode[], id: string): ProjectNode[] | null {
  for (const node of nodes) {
    if (node.id === id) return [node]
    const rest = trail(node.children, id)
    if (rest) return [node, ...rest]
  }
  return null
}

export function pathOf(nodes: ProjectNode[], id: string): string | null {
  return trail(nodes, id)?.at(-1)?.path ?? null
}
