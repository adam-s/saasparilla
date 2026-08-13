-- The LLM plane (M8 / IMPLEMENTATION §T12.0-T12.1).
--
-- Two tables, and the privacy boundary is the reason for the shape of both:
-- structural metadata about model calls is recorded, bodies never are. The
-- prompt we sent and the question a user asked are not columns here, because
-- a table that holds them becomes a second copy of exactly the data the
-- scrubber exists to keep out of storage.

-- Every model call, one row, written whether it succeeded or failed. This is
-- the observability MLflow's tracing gives you at product scale — recorded in
-- a table because that is the scale we actually need, and because a real
-- tracing product is what Span sells (IMPLEMENTATION: MLflow is a named
-- non-adoption, not an oversight).
create table llm_calls (
  id            bigserial primary key,
  -- Which feature spent the call: 'digest' | 'ask'. Not an enum — a new
  -- feature should not need a migration to be auditable.
  feature       text        not null,
  -- The template that produced the prompt, versioned, so a change in wording
  -- is attributable later. packages/core/src/prompts.ts owns the values.
  prompt_version text       not null,
  provider      text        not null,
  -- What the provider says it actually ran. On the claude-cli path this can
  -- differ from what we asked for, and can be several models in one call.
  model         text,
  input_tokens  integer,
  output_tokens integer,
  -- NOTIONAL on the claude-cli path: plan-billed, and the figure is dominated
  -- by the CLI's own cached system prompt rather than by our prompt. Stored to
  -- show the shape of cost tracking, not to bill anyone.
  cost_usd      numeric(12, 6),
  latency_ms    integer     not null,
  ok            boolean     not null,
  -- The provider's own error text, truncated by the writer. An error message
  -- is diagnostic, not content: it never carries the prompt.
  error         text,
  created_at    timestamptz not null default now()
);

-- The audit's whole purpose is "what did this feature spend, lately".
create index llm_calls_feature_created_idx on llm_calls (feature, created_at desc);

-- One row per generated digest. `week_start` is a UTC Monday and is UNIQUE:
-- regenerating a week REPLACES it rather than accumulating variants, which is
-- the same recompute-and-replace rule the marts follow.
create table digests (
  week_start    date        not null primary key,
  body_md       text        not null,
  model         text        not null,
  prompt_version text       not null,
  -- The aggregates the prompt was built from, so a digest can be explained
  -- without re-running the query it summarized. Structural numbers only.
  input_summary jsonb       not null,
  generated_at  timestamptz not null default now()
);

comment on column digests.week_start is 'UTC Monday of the week summarized';
comment on column llm_calls.cost_usd is 'notional on plan-billed providers';
