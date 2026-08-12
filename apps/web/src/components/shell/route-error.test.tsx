// A render error inside a route must be caught by that route's boundary: the
// user sees a designed error page, not a blank screen.
import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { createMemoryRouter, Outlet, RouterProvider } from "react-router"
import { NotFound, RouteError } from "./route-error"
import { Providers } from "@/test/render"

function Boom(): never {
  throw new Error("loader exploded")
}

function Shell() {
  return (
    <div>
      <nav>shell nav</nav>
      <Outlet />
    </div>
  )
}

function renderRoutes(initial: string) {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <Shell />,
        errorElement: <RouteError />,
        children: [
          { index: true, element: <div>overview</div> },
          { path: "boom", element: <Boom />, errorElement: <RouteError /> },
          { path: "*", element: <NotFound /> },
        ],
      },
    ],
    { initialEntries: [initial] }
  )
  return render(
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  )
}

describe("route error boundary", () => {
  it("catches a throwing route and keeps the shell mounted", () => {
    // react-router logs the caught error; the assertion is what it renders.
    const spy = vi.spyOn(console, "error").mockImplementation(() => {})
    renderRoutes("/boom")
    expect(screen.getByText("This page hit an error")).toBeInTheDocument()
    expect(screen.getByText("loader exploded")).toBeInTheDocument()
    expect(screen.getByText("shell nav")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Back to Overview" })).toBeInTheDocument()
    spy.mockRestore()
  })

  it("renders the not-found copy for an unknown route", () => {
    renderRoutes("/no-such-page")
    expect(screen.getByText("Nothing here.")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Back to Overview" })).toBeInTheDocument()
  })
})
