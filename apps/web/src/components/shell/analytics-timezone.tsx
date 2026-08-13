// Sidebar footer: which calendar the numbers are counted in.
//
// Every "day", "week" and "month" in this app is a calendar unit in the
// SERVER's analytics timezone, not the reader's. Those are usually the same and
// occasionally are not — an API started with TZ=UTC and a reader in New York
// disagree about which day the last four hours of every evening belong to. The
// annotations on every /query response have always carried the zone; nothing
// ever showed it, so a reader had no way to tell a quiet evening from a
// calendar they were not on.
//
// PostHog does the same thing for the same reason: its project timezone is a
// setting you can see, because "sessions per day" is meaningless until you know
// whose day. Instants elsewhere in the UI (a session's start time, "2h ago")
// stay in the browser's zone, which is Datadog's rule and the right one for a
// point in time.
import { GlobeIcon } from "lucide-react"
import { useServerTimezone } from "@/api/hooks"

export function AnalyticsTimezone() {
  const timezone = useServerTimezone()
  const browser = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (timezone === undefined) return null

  // The mismatch gets its own line rather than a parenthetical, because the
  // parenthetical wrapped mid-zone-name and made the least important line in
  // the footer the loudest thing in it. Icon and gap match IngestStatus above,
  // so the two read as one block instead of two decisions.
  const differs = timezone !== browser
  return (
    <div
      data-slot="analytics-timezone"
      title={
        differs
          ? `Days, weeks and months are counted in ${timezone}. Your browser is in ${browser}, so a "day" here may not match your local day.`
          : `Days, weeks and months are counted in ${timezone}.`
      }
    >
      <p className="text-muted-foreground flex items-center gap-2 px-2 text-xs">
        <GlobeIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">Days in {timezone}</span>
      </p>
      {differs ? (
        <p className="text-muted-foreground/70 truncate pl-9 text-xs">you’re in {browser}</p>
      ) : null}
    </div>
  )
}
