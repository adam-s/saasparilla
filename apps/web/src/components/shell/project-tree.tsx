// The project tree in the sidebar. Nodes expand on demand and the branch
// holding the active project is open on arrival.
//
// Path compression: a chain like Users → adamsohn → Projects carries no
// information when every link has the same session count, so equal-count
// single-child chains collapse into one "Users/adamsohn/Projects" row (the
// radix-tree trick). Counts differ the moment a directory has sessions of its
// own, and then the chain stays expanded.
//
// INDENT IS CAPPED, and that is the whole design. Physical nesting compounds:
// with one inset per level, real paths (6+ deep here) spent 198 px of a 256 px
// rail on whitespace, rows collapsed to 24 px wide rendering NO text, and 57
// count badges were clipped — one to 0 px. Past the cap a row keeps its guide
// line but takes no further inset, so a label can never be squeezed out of
// existence no matter how deep the tree goes. Exact depth was never legible
// from indentation at that scale anyway; the tooltip carries the full path.
import { ChevronRightIcon } from "lucide-react"
import { Link } from "react-router"
import type { ProjectNode } from "@/api/types"
import type { RangeKey } from "@/api/range"
import { cn } from "@/lib/utils"
import { withRange } from "@/lib/url-state"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"

/** Levels that still earn an inset. Beyond this the guide line carries depth. */
const INDENT_CAP = 3
/** Chevron column, so a leaf's label lines up with its siblings' labels. */
const TWISTY = "size-6 shrink-0"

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
    // min-w-0 lets the label truncate; shrink-0 on the count means the number
    // is never what gets sacrificed for it. The count is the row's only datum.
    <SidebarMenuButton asChild isActive={isActive} tooltip={`${target.path} · ${target.sessions}`}>
      <Link to={withRange(`/p/${encodeURIComponent(target.id)}`, range)}>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-muted-foreground shrink-0 tabular-nums">{target.sessions}</span>
      </Link>
    </SidebarMenuButton>
  )

  if (target.children.length === 0)
    return (
      <SidebarMenuItem>
        {/* Spacer in the chevron column: leaves line up with their siblings. */}
        <div className="flex items-center">
          <span className={TWISTY} aria-hidden />
          <div className="min-w-0 flex-1">{button}</div>
        </div>
      </SidebarMenuItem>
    )

  return (
    <Collapsible defaultOpen={onActiveBranch || depth === 0} className="group/collapsible">
      <SidebarMenuItem>
        <div className="flex items-center">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className={cn(
                TWISTY,
                "hover:bg-sidebar-accent flex items-center justify-center rounded-md",
              )}
              aria-label={`Toggle ${label}`}
            >
              <ChevronRightIcon className="size-4 transition-transform group-data-[state=open]/collapsible:rotate-90" />
            </button>
          </CollapsibleTrigger>
          <div className="min-w-0 flex-1">{button}</div>
        </div>
        <CollapsibleContent>
          <ul
            className={cn(
              "border-sidebar-border flex min-w-0 flex-col border-l",
              depth < INDENT_CAP ? "ml-3 pl-1" : "pl-1",
            )}
          >
            {target.children.map((child) => (
              <TreeNode
                key={child.id}
                node={child}
                activePath={activePath}
                range={range}
                depth={depth + 1}
              />
            ))}
          </ul>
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
