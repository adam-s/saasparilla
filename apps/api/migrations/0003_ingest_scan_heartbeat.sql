-- The freshness line needs "when did ingest last CONFIRM the disk state",
-- which is different from last_mtime (when data last changed): an idle
-- afternoon must read as a healthy ingest, not a stale one. Stamped on every
-- completed sweep, even when nothing was upserted.
alter table ingest_watermark add column last_scan_at timestamptz;
