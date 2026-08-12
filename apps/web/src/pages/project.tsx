// Route "/p/:projectId" — the Overview scoped to one project subtree, plus the
// rollup toggle that makes Span's hierarchical-vs-leaf distinction visible.
import { useParams } from "react-router"
import { useDateWindow, useProjects } from "@/api/hooks"
import type { ProjectNode, QueryFilter, RollupMode } from "@/api/types"
import { trail } from "@/lib/project-tree"
import { Dashboard } from "@/components/panels/dashboard"
import { PanelError, PanelSkeleton } from "@/components/states"
import { NotFound } from "@/components/shell/route-error"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useRange, useRollupMode } from "@/lib/url-state"

/** Every leaf under a node — itself when it has no children. */
function leafIds(node: ProjectNode): string[] {
  return node.children.length === 0 ? [node.id] : node.children.flatMap(leafIds)
}

const ROLLUP_HELP =
  "Hierarchical counts include child projects. Leaf-only counts only sessions run directly in leaf directories — the same distinction Span documents for deployment metrics."

export function ProjectPage() {
  const { projectId } = useParams()
  const [range] = useRange()
  const [rollup, setRollup] = useRollupMode()
  const window = useDateWindow(range, new Date())
  const projects = useProjects(rollup, window)

  if (projects.isPending) return <PanelSkeleton rows={6} />
  if (projects.isError)
    return (
      <PanelError
        error={projects.error}
        onRetry={() => void projects.refetch()}
        title="Couldn't load the project tree"
      />
    )

  const path = projectId ? trail(projects.data.tree, projectId) : null
  const node = path?.[path.length - 1]
  if (!node) return <NotFound message="Project not found." />

  // Leaf-only is core's path-tree definition (alg/path-tree.ts): the sum over
  // LEAF descendants, with an interior node's own sessions excluded. It cannot
  // be an EQ on this node — interior nodes carry a synthesized id that matches
  // no projects row, so an EQ there returns nothing at all.
  const filters: QueryFilter[] =
    rollup === "leaf-only"
      ? [{ field: "project.id", op: "IN", value: leafIds(node) }]
      : [{ field: "project.path", op: "DESCENDANT_OF", value: node.path }]

  return (
    <>
      <div className="flex items-center justify-end">
        <Tooltip>
          <TooltipTrigger asChild>
            <ToggleGroup
              type="single"
              size="sm"
              variant="outline"
              value={rollup}
              onValueChange={(value) => value && setRollup(value as RollupMode)}
              aria-label="Rollup mode"
            >
              <ToggleGroupItem value="hierarchical">Hierarchical</ToggleGroupItem>
              <ToggleGroupItem value="leaf-only">Leaf only</ToggleGroupItem>
            </ToggleGroup>
          </TooltipTrigger>
          <TooltipContent className="max-w-sm">{ROLLUP_HELP}</TooltipContent>
        </Tooltip>
      </div>
      {/* The list stays subtree-scoped in both modes: /sessions only filters by
          projectPath, and showing unrelated sessions would be worse than
          showing a child's. */}
      <Dashboard filters={filters} sessionParams={{ projectPath: node.path }} />
    </>
  )
}
