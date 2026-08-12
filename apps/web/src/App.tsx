// M0 hello page: the canonical dashboard-01 composition (ui.md: every new
// screen imitates an existing block's structure). Replaced by real routes in M4.
import { AppSidebar } from "@/components/blocks/app-sidebar"
import { ChartAreaInteractive } from "@/components/blocks/chart-area-interactive"
import { DataTable } from "@/components/blocks/data-table"
import { SectionCards } from "@/components/blocks/section-cards"
import { SiteHeader } from "@/components/blocks/site-header"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"

import data from "./app/dashboard/data.json"

export function App() {
  return (
    <SidebarProvider>
      <AppSidebar variant="inset" />
      <SidebarInset>
        <SiteHeader />
        <div className="flex flex-1 flex-col">
          <div className="@container/main flex flex-1 flex-col gap-2">
            <div className="flex flex-col gap-4 py-4 md:gap-6 md:py-6">
              <SectionCards />
              <div className="px-4 lg:px-6">
                <ChartAreaInteractive />
              </div>
              <DataTable data={data} />
            </div>
          </div>
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}

export default App
