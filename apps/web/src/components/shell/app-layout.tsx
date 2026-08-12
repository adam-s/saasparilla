// The shell every route renders inside: sidebar + header (title, range picker,
// theme toggle) + the route outlet. The shell never depends on route data, so
// killing the API leaves navigation working.
import { Navigate, Outlet, useLocation, useSearchParams } from "react-router"
import { RangePicker } from "@/components/shell/range-picker"
import { AppSidebar } from "@/components/shell/app-sidebar"
import { PageTitle } from "@/components/shell/page-title"
import { ThemeToggle } from "@/components/shell/theme-toggle"
import { Separator } from "@/components/ui/separator"
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar"
import { isRangeKey } from "@/api/range"
import { useRange, withRange } from "@/lib/url-state"

export function AppLayout() {
  const [range, setRange] = useRange()
  const [searchParams] = useSearchParams()
  const location = useLocation()

  // 04-web-app.md: the range is in the URL on every route. A missing OR
  // invalid value redirects once to the normalized URL (hash preserved) —
  // declaratively, and `replace` so Back still leaves the app.
  if (!isRangeKey(searchParams.get("range")))
    return (
      <Navigate
        to={withRange(`${location.pathname}${location.search}`, range) + location.hash}
        replace
      />
    )

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset>
        <header className="bg-background sticky top-0 flex h-14 shrink-0 items-center gap-2 border-b">
          <div className="flex w-full items-center gap-2 px-4 lg:px-6">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
            <PageTitle />
            <div className="ml-auto flex items-center gap-2">
              <RangePicker range={range} onChange={setRange} />
              <ThemeToggle />
            </div>
          </div>
        </header>
        {/* A div, not <main>: SidebarInset already renders the main landmark. */}
        <div data-slot="page-content" className="flex flex-1 flex-col gap-4 p-4 lg:gap-6 lg:p-6">
          <Outlet />
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}
