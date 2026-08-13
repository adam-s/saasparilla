// The one timezone every calendar-shaped number in this product is computed in.
//
// 01-domain.md §Time semantics puts bucketing in "the server's IANA timezone
// (env TZ, else system default)". That is still the default here — but it was
// AMBIENT, and ambient is how two processes on one machine came to disagree:
// the API started with TZ=UTC reported 1,662 sessions for July while an MCP
// server started from a normal shell reported 1,664, at the same watermark,
// both correct (DECISIONS 2026-08-13 T12.3).
//
// So the zone becomes namable: `ANALYTICS_TZ` wins when set, and every process
// in the deployment can be given the same one on purpose rather than inheriting
// whatever its shell had. This is the split the industry already settled:
// Datadog treats the zone as a per-USER display preference because its windows
// are rolling instant ranges where the zone moves only axis labels; PostHog
// makes it a per-PROJECT setting because "sessions per day" is a calendar
// question and two teammates must not get different answers for the same
// Tuesday. This product is the second kind, so the zone is one setting, owned
// by the server, and published (`GET /metadata/features`) rather than guessed.

/** Thrown at startup, not at query time: an unusable zone reaches Postgres as
 *  `at time zone 'Nope/Nowhere'` and fails every request with a database error
 *  that names neither the setting nor the fix. */
export class TimezoneConfigError extends Error {
  constructor(value: string, source: string) {
    super(
      `${source}='${value}' is not a valid IANA timezone (e.g. UTC, America/New_York). ` +
        "Every bucket boundary is computed in it, so this must be a real zone.",
    );
    this.name = "TimezoneConfigError";
  }
}

/** Real zone, or not. `Intl` is the authority Node already ships; a bad name
 *  throws RangeError here rather than 500ing a query later. */
export function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * `ANALYTICS_TZ` → `TZ` → the host's zone.
 *
 * The fallback chain keeps 01-domain.md's documented behaviour intact when
 * nothing is set, so this is additive rather than a contract change; setting
 * ANALYTICS_TZ is how a deployment stops depending on which shell started which
 * process.
 */
export function resolveAnalyticsTimezone(env: NodeJS.ProcessEnv = process.env): string {
  for (const source of ["ANALYTICS_TZ", "TZ"] as const) {
    const value = env[source];
    if (value === undefined || value === "") continue;
    if (!isValidTimezone(value)) throw new TimezoneConfigError(value, source);
    return value;
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
