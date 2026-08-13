// Which path an intake event takes to Postgres.
//
// `kafka` is the DEFAULT and the real product: receipt → outbox → topic →
// Python scrubber → Postgres, so every event is inspected before storage.
// `direct` exists for tests that need the event in the database without a
// broker; it must apply the identical reduction and redaction, because the
// transport is invisible to the API contract (02-data-plane.md).
export type Transport = "kafka" | "direct";

/** Overridable (KAFKA_TOPIC_EVENTS) so a test can own its own topic: sharing
 * the product topic would leave test events for the real scrubber to store in
 * the real database. The DLT name is derived, never configured apart. */
export const TOPIC_EVENTS = "usage-events";
export const dltTopic = (events: string): string => `${events}.dlt`;

/**
 * Unknown values throw rather than defaulting: TRANSPORT=Direct or a stray
 * quote silently meaning "kafka" would route a test's events into a topic
 * nothing was consuming, and the failure would surface as an empty table.
 */
export function parseTransport(raw: string | undefined): Transport {
  if (raw === undefined || raw === "") return "kafka";
  if (raw === "kafka" || raw === "direct") return raw;
  throw new Error(`TRANSPORT must be 'kafka' or 'direct', got '${raw}'`);
}
