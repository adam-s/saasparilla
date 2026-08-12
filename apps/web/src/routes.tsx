// Three real routes plus the session detail, all inside the shell layout.
// Each child carries its own errorElement so a render error takes down the
// panel area, not the navigation (04-web-app.md §Cross-cutting).
import { createBrowserRouter } from "react-router"
import { AppLayout } from "@/components/shell/app-layout"
import { NotFound, RouteError } from "@/components/shell/route-error"
import { OverviewPage } from "@/pages/overview"
import { ProjectPage } from "@/pages/project"
import { SessionPage } from "@/pages/session"
import { SessionsPage } from "@/pages/sessions"

export const router = createBrowserRouter([
  {
    path: "/",
    element: <AppLayout />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <OverviewPage />, errorElement: <RouteError /> },
      { path: "sessions", element: <SessionsPage />, errorElement: <RouteError /> },
      { path: "p/:projectId", element: <ProjectPage />, errorElement: <RouteError /> },
      { path: "s/:sessionId", element: <SessionPage />, errorElement: <RouteError /> },
      { path: "*", element: <NotFound /> },
    ],
  },
])
