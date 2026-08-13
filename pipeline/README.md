# pipeline — the Dagster ELT project

Two daily-partitioned marts (`analytics.mart_daily_usage`,
`analytics.mart_tool_stats`) plus the Airbyte connections, loaded as assets
so one graph shows ingestion and transformation together.

Root-level rather than under `services/` because IMPLEMENTATION §T8.2 and the
runbook name this path; see AGENTS.md §Layout.

## The two modes

`ELT_SOURCE_SCHEMA` decides where the marts read from, and it is the gate's
"mart tests run in either mode":

| value | marts read | needs |
| --- | --- | --- |
| `public` (default) | the app schema directly | Postgres only |
| `analytics` | `analytics.raw_*`, Airbyte's synced copy | a completed sync |

The SQL is identical either way — only the `FROM` changes. That equality is
the whole claim "the warehouse copy is faithful" reduces to, and
`tests/test_marts.py` asserts the two modes produce byte-identical marts.

In `analytics` mode the marts also declare Dagster deps on the Airbyte
stream assets, so `AutomationCondition.eager()` has a real upstream. In
`public` mode they declare none — not because a hardcoded dep would break
the load (it would not: Dagster resolves an unknown dep to an external
asset), but because it would LIE. The graph would show every mart waiting
on a stream nothing produces, and `eager()` would be eager about an
upstream that never lands.

## Running

```bash
uv sync
uv run dg dev                     # UI on :3000
uv run dg list defs               # marts only, unless .env has Airbyte creds
```

`.env` (gitignored) needs `AIRBYTE_CLIENT_ID`, `AIRBYTE_CLIENT_SECRET` **and
`AIRBYTE_WORKSPACE_ID`** before the Airbyte assets appear — all three, or
`airbyte_ingest.py` contributes nothing. Fill them from
`abctl local credentials`.

Materialize one partition without the UI:

```bash
ELT_SOURCE_SCHEMA=public uv run python -c \
  "from pipeline.defs.marts import materialize_daily_usage; materialize_daily_usage('2026-07-20')"
```

## Tests

`uv run pytest` — a throwaway database built from the real
`apps/api/migrations/*.sql`, so the SQL under test is the SQL that ships.
Runs inside `pnpm check` as `pnpm pipeline:check`.

## Two things that will bite

- **The mart's day is a UTC calendar day.** The query API buckets in the
  server's timezone, so `scripts/elt-acceptance.mjs` refuses to compare
  unless the API reports UTC — start it with `TZ=UTC`.
- **Dagster asset modules must not use `from __future__ import
  annotations`.** It stringifies the `context` annotation that Dagster
  resolves at decoration time, and every asset fails to load.
