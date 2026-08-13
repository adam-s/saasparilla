-- Phase-2 scope only. Later phases add numbered migrations in build order
-- (0004 outbox + events.redactions shipped in M6; next: 0005 analytics
-- grant, 0006 digests + llm_calls); 0001 is never widened retroactively.

create table projects (
  id         text primary key,          -- munged dir, e.g. -Users-adamsohn-Projects-saasparilla
  path       text not null unique,      -- dotted: Users.adamsohn.Projects.saasparilla
  name       text not null              -- leaf: saasparilla
);

create table sessions (
  id            uuid primary key,
  project_id    text not null references projects(id),
  title         text,
  model         text,                   -- last assistant model seen
  git_branch    text,
  cc_version    text,
  started_at    timestamptz not null,
  ended_at      timestamptz not null,
  turn_count    int not null default 0, -- main-chain turns only
  input_tokens  bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens     bigint not null default 0,
  cache_creation_tokens bigint not null default 0,
  est_cost_usd  numeric(12,6),          -- null when the model is unknown, never 0
  shape         text,
  shape_evidence jsonb not null default '[]'::jsonb,
  sidechain_tool_calls int not null default 0
);
create index on sessions (project_id, started_at);
create index on sessions (started_at);
create index on sessions (shape);
create index on sessions (model);

create table turns (
  id          bigint generated always as identity primary key,
  session_id  uuid not null references sessions(id) on delete cascade,
  idx         int not null,             -- 0-based within session
  prompt_uuid uuid,
  prompt_chars int,
  started_at  timestamptz not null,
  ended_at    timestamptz,
  input_tokens bigint default 0, output_tokens bigint default 0,
  unique (session_id, idx)
);

create table tool_calls (
  id          text primary key,         -- tool_use block id (globally unique)
  session_id  uuid not null references sessions(id) on delete cascade,
  turn_idx    int not null,
  name        text not null,
  file_path   text,                     -- thrash detection only; never in an API response
  started_at  timestamptz not null,
  duration_ms int,                      -- null when the session was interrupted
  is_error    boolean not null default false
);
create index on tool_calls (session_id, started_at);
create index on tool_calls (name);
create index on tool_calls (started_at);

create table events (                    -- POST /events + hook deliveries
  id          bigint generated always as identity primary key,
  insert_id   text not null unique,      -- idempotency key (Span's contract)
  type        text not null,
  payload     jsonb not null,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now()
);
create index on events (type, occurred_at);

create table ingest_files (              -- incremental-scan watermarks
  path         text primary key,
  size_bytes   bigint not null,
  mtime        timestamptz not null,
  byte_offset  bigint not null,          -- resume point; reset to 0 if the file shrank
  last_scan_at timestamptz not null
);

create table ingest_watermark (          -- single-row version for cache keys
  id int primary key default 1 check (id = 1),
  version bigint not null default 0,
  last_mtime timestamptz
);
insert into ingest_watermark default values;
