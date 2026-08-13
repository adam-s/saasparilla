-- The ELT landing zone (M7). Airbyte writes `analytics.raw_*`; Dagster writes
-- `analytics.mart_*`. Nothing in the app writes here — the app owns `public`,
-- and this schema is the boundary where "our data" becomes "the warehouse's
-- copy of our data".
--
-- Created by a migration rather than by Airbyte's "create schema if missing"
-- so the boundary exists in version control: a reader of migrations/ can see
-- every schema this database has, and the ELT tools land in a place that was
-- declared for them rather than one they invented at first sync.
create schema if not exists analytics;

-- Same role as the app, deliberately: this is a single-tenant personal
-- warehouse, and inventing an `analytics_writer` role here would be
-- ceremony without a second principal to separate. In a real deployment the
-- ELT tool gets its own role with usage+create on this schema and NOTHING on
-- public — worth saying out loud, worth not pretending to have done.
grant usage, create on schema analytics to saas;

-- Marts are rebuilt per day-partition (recompute-and-replace, never
-- increment), so the primary key IS the partition key plus the group. A
-- re-materialized partition deletes its own rows and reinserts them; nothing
-- accumulates, and re-running a backfill is a no-op on the row set.
create table analytics.mart_daily_usage (
  day                   date   not null,
  project_id            text   not null,
  sessions              bigint not null,
  input_tokens          bigint not null,
  output_tokens         bigint not null,
  cache_read_tokens     bigint not null,
  cache_creation_tokens bigint not null,
  -- null, never 0, when every session in the day had an unknown model: the
  -- app's cost rule (01-domain.md) that a mart must not quietly break.
  est_cost_usd          numeric(14, 6),
  materialized_at       timestamptz not null default now(),
  primary key (day, project_id)
);

create table analytics.mart_tool_stats (
  day             date   not null,
  tool_name       text   not null,
  calls           bigint not null,
  errors          bigint not null,
  -- Summed, not averaged: an average of averages does not re-aggregate, and
  -- a consumer that wants the mean can divide by `calls` itself.
  duration_ms_sum bigint not null,
  -- Computed WITHIN the day partition. Percentiles do not merge across
  -- partitions — reading this across a week gives you seven p95s, not the
  -- week's p95, and the column name says which.
  duration_ms_p95 integer,
  materialized_at timestamptz not null default now(),
  primary key (day, tool_name)
);

-- The mart's day is a UTC calendar day. The query API buckets in the
-- caller's timezone, so a mart cannot serve every viewer without
-- materializing one copy per zone; the equality test pins tz=UTC for that
-- reason, and a mart-backed rollup is only valid for a UTC-bucketed request.
comment on column analytics.mart_daily_usage.day is 'UTC calendar day';
comment on column analytics.mart_tool_stats.day is 'UTC calendar day';
