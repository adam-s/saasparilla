// App shell sidebar (04-web-app.md): brand, the two fixed nav entries, the
// project tree, and the ingest-freshness footer.
import { LayoutDashboardIcon, ListIcon } from "lucide-react"
import { Link, useLocation, useParams } from "react-router"
import { useDateWindow, useFeatures, useProjects, useTimezoneError } from "@/api/hooks"
import { pathOf } from "@/lib/project-tree"
import { PanelError, PanelSkeleton } from "@/components/states"
import { AnalyticsTimezone } from "@/components/shell/analytics-timezone"
import { IngestStatus } from "@/components/shell/ingest-status"
import { ProjectTree } from "@/components/shell/project-tree"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"
import { useRange, useRollupMode, withRange } from "@/lib/url-state"

const NAV = [
  { to: "/", label: "Overview", icon: LayoutDashboardIcon },
  { to: "/sessions", label: "Sessions", icon: ListIcon },
]

export function AppSidebar() {
  const [range] = useRange()
  const [rollup] = useRollupMode()
  const window = useDateWindow(range)
  const features = useFeatures()
  const tzError = useTimezoneError()
  const projects = useProjects(rollup, window)
  const location = useLocation()
  const { projectId } = useParams()

  const activePath = projectId && projects.data ? pathOf(projects.data.tree, projectId) : null

  return (
    <Sidebar collapsible="icon" variant="inset">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild size="lg">
              <Link to={withRange("/", range)}>
                <span className="bg-primary text-primary-foreground flex size-8 items-center justify-center rounded-lg font-semibold">
                  S
                </span>
                <span className="font-semibold">saasparilla</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>

        {/* The two destinations live in the HEADER, which does not scroll.
            In SidebarContent they shared a scroll container with the project
            tree: expanding the tree carried Overview and Sessions 1,424 px
            above the viewport, so the app's primary navigation was simply
            gone until you scrolled the rail back up. */}
        <SidebarMenu>
          {NAV.map(({ to, label, icon: Icon }) => (
            <SidebarMenuItem key={to}>
              <SidebarMenuButton asChild isActive={location.pathname === to} tooltip={label}>
                <Link to={withRange(to, range)}>
                  <Icon />
                  <span>{label}</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Projects</SidebarGroupLabel>
          {tzError ? (
            <div className="px-2">
              <PanelError error={tzError} onRetry={features.refetch} />
            </div>
          ) : projects.isPending ? (
            <PanelSkeleton rows={4} className="px-2" />
          ) : projects.isError ? (
            <div className="px-2">
              <PanelError
                error={projects.error}
                onRetry={() => void projects.refetch()}
                title="Project tree unavailable"
              />
            </div>
          ) : (
            <ProjectTree tree={projects.data.tree} activePath={activePath} range={range} />
          )}
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <IngestStatus />
        <AnalyticsTimezone />
      </SidebarFooter>
    </Sidebar>
  )
}
