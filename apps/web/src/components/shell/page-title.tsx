// Header title, derived from the route rather than pushed up from pages: the
// project page shows its ancestors as breadcrumbs (each one clickable).
import { Fragment } from "react"
import { Link, useLocation, useParams } from "react-router"
import { useDateWindow, useProjects } from "@/api/hooks"
import { trail } from "@/lib/project-tree"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { useRange, useRollupMode, withRange } from "@/lib/url-state"

function Heading({ children }: { children: string }) {
  return <h1 className="text-base font-medium">{children}</h1>
}

export function PageTitle() {
  const location = useLocation()
  const { projectId } = useParams()
  const [range] = useRange()
  const [rollup] = useRollupMode()
  const window = useDateWindow(range, new Date())
  const projects = useProjects(rollup, window)

  if (location.pathname === "/") return <Heading>Overview</Heading>
  if (location.pathname === "/sessions") return <Heading>Sessions</Heading>
  if (location.pathname.startsWith("/s/")) return <Heading>Session</Heading>
  if (!projectId) return <Heading>Not found</Heading>

  const path = projects.data ? trail(projects.data.tree, projectId) : null
  if (!path) return <Heading>Project</Heading>

  return (
    <Breadcrumb>
      <BreadcrumbList>
        {path.map((node, i) => (
          // The separator is a sibling <li>, never nested inside the item.
          <Fragment key={node.id}>
            <BreadcrumbItem>
              {i === path.length - 1 ? (
                <BreadcrumbPage>{node.name}</BreadcrumbPage>
              ) : (
                <BreadcrumbLink asChild>
                  <Link to={withRange(`/p/${encodeURIComponent(node.id)}`, range)}>
                    {node.name}
                  </Link>
                </BreadcrumbLink>
              )}
            </BreadcrumbItem>
            {i === path.length - 1 ? null : <BreadcrumbSeparator />}
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  )
}
