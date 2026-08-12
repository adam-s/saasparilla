// Per-route error boundary. A thrown render error takes down its route, never
// the shell: the sidebar and nav keep working so the user can navigate away.
import { isRouteErrorResponse, Link, useRouteError } from "react-router"
import { Button } from "@/components/ui/button"
import { PanelError, PanelEmpty } from "@/components/states"
import { useRange, withRange } from "@/lib/url-state"

export function RouteError() {
  const error = useRouteError()
  const [range] = useRange()

  if (isRouteErrorResponse(error) && error.status === 404) return <NotFound />

  return (
    <div className="mx-auto w-full max-w-2xl py-12">
      <PanelError
        error={error instanceof Error ? error : new Error(String(error))}
        title="This page hit an error"
        onRetry={() => window.location.reload()}
      />
      <div className="mt-4">
        <Button asChild variant="outline">
          <Link to={withRange("/", range)}>Back to Overview</Link>
        </Button>
      </div>
    </div>
  )
}

export function NotFound({ message = "Nothing here." }: { message?: string }) {
  const [range] = useRange()
  return (
    <div className="mx-auto w-full max-w-md py-16 text-center">
      <PanelEmpty title={message}>
        <Button asChild variant="outline">
          <Link to={withRange("/", range)}>Back to Overview</Link>
        </Button>
      </PanelEmpty>
    </div>
  )
}
