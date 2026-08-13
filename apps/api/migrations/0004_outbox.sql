-- The transactional outbox (M6). Intake commits its publish INTENT to
-- Postgres; a relay job moves intents to Kafka. Writing Postgres and Kafka
-- from one handler has no atomicity story at all — either write can succeed
-- alone — so the dual write is replaced by a local transaction plus
-- at-least-once relay, and the consumer's idempotent upsert absorbs the
-- duplicates that at-least-once implies.
create table outbox (
  id           bigint generated always as identity primary key,
  insert_id    text not null unique,     -- receipt-level idempotency; the same key the consumer dedupes on
  topic        text not null,
  msg_key      text not null,            -- session_id where known, else insert_id: ordering is per-key
  payload      jsonb not null,           -- already body-stripped; bodies never reach Postgres, and this IS Postgres
  created_at   timestamptz not null default now(),
  published_at timestamptz,              -- null = the relay still owes this one
  attempts     int not null default 0,
  last_error   text
);

-- Partial index: the relay only ever scans the unpublished tail, which stays
-- small, while the table itself grows. A published row is kept, not deleted —
-- the unique index on insert_id is what makes a redelivered receipt dedupe,
-- and deleting the row would silently give that guarantee a retention window.
create index outbox_unpublished on outbox (id) where published_at is null;

-- Written by the scrubber: how many secrets it replaced in this event. 0 is a
-- real answer (inspected, nothing found); the column is never null.
alter table events add column redactions int not null default 0;
