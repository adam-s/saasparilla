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
import { useServerTimezone } from "@/api/hooks"

export function AnalyticsTimezone() {
  const timezone = useServerTimezone()
  const browser = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (timezone === undefined) return null

  // Called out only when they differ: a line that always says "days in
  // America/New_York" to a reader in America/New_York is noise, and noise is
  // what gets ignored on the day it matters.
  const differs = timezone !== browser
  return (
    <p
      className={`px-2 text-xs ${differs ? "text-foreground" : "text-muted-foreground"}`}
      data-slot="analytics-timezone"
      title={
        differs
          ? `Days, weeks and months are counted in ${timezone}. Your browser is in ${browser}, so a "day" here may not match your local day.`
          : `Days, weeks and months are counted in ${timezone}.`
      }
    >
      {differs ? `Days in ${timezone} (not ${browser})` : `Days in ${timezone}`}
    </p>
  )
}
