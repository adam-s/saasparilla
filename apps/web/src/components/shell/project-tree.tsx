// The project tree in the sidebar. Nodes expand on demand and the branch
// holding the active project is open on arrival.
//
// Path compression: a chain like Users → adamsohn → Projects carries no
// information when every link has the same session count, so equal-count
// single-child chains collapse into one "Users/adamsohn/Projects" row (the
// radix-tree trick). Counts differ the moment a directory has sessions of its
// own, and then the chain stays expanded.
import { ChevronRightIcon } from "lucide-react"
import { Link } from "react-router"
import type { ProjectNode } from "@/api/types"
import type { RangeKey } from "@/api/range"
import { withRange } from "@/lib/url-state"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
} from "@/components/ui/sidebar"

interface CompressedNode {
  node: ProjectNode
  label: string
  /** Paths this one row now stands for, ancestors included. */
  merged: string[]
}

function compress(node: ProjectNode): CompressedNode {
  let current = node
  const parts = [node.name]
  const merged = [node.path]
  while (current.children.length === 1 && current.children[0].sessions === current.sessions) {
    current = current.children[0]
    parts.push(current.name)
    merged.push(current.path)
  }
  return { node: current, label: parts.join("/"), merged }
}

function containsPath(node: ProjectNode, path: string): boolean {
  return path === node.path || path.startsWith(`${node.path}.`)
}

function TreeNode({
  node,
  activePath,
  range,
  depth,
}: {
  node: ProjectNode
  activePath: string | null
  range: RangeKey
  depth: number
}) {
  const { node: target, label, merged } = compress(node)
  // A compressed row stands in for its whole chain, so arriving at any node in
  // that chain (via a breadcrumb, say) still highlights the row that leads there.
  const isActive = activePath !== null && merged.includes(activePath)
  const onActiveBranch = activePath !== null && containsPath(target, activePath)

  const button = (
    <SidebarMenuButton asChild isActive={isActive} tooltip={target.path}>
      <Link to={withRange(`/p/${encodeURIComponent(target.id)}`, range)}>
        <span className="truncate">{label}</span>
        <span className="text-muted-foreground ml-auto tabular-nums">{target.sessions}</span>
      </Link>
    </SidebarMenuButton>
  )

  if (target.children.length === 0) return <SidebarMenuItem>{button}</SidebarMenuItem>

  return (
    <Collapsible defaultOpen={onActiveBranch || depth === 0} className="group/collapsible">
      <SidebarMenuItem>
        <div className="flex items-center">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="hover:bg-sidebar-accent flex size-6 shrink-0 items-center justify-center rounded-md"
              aria-label={`Toggle ${label}`}
            >
              <ChevronRightIcon className="size-4 transition-transform group-data-[state=open]/collapsible:rotate-90" />
            </button>
          </CollapsibleTrigger>
          <div className="min-w-0 flex-1">{button}</div>
        </div>
        <CollapsibleContent>
          <SidebarMenuSub>
            {target.children.map((child) => (
              <TreeNode
                key={child.id}
                node={child}
                activePath={activePath}
                range={range}
                depth={depth + 1}
              />
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  )
}

export function ProjectTree({
  tree,
  activePath,
  range,
}: {
  tree: ProjectNode[]
  activePath: string | null
  range: RangeKey
}) {
  return (
    <SidebarMenu>
      {tree.map((node) => (
        <TreeNode key={node.id} node={node} activePath={activePath} range={range} depth={0} />
      ))}
    </SidebarMenu>
  )
}
