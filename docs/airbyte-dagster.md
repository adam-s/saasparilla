# Airbyte + Dagster — study track + hands-on exercise

Researched 2026-08-12 against primary sources (versions verified that day).
Part of the infra study tracks; the build exercise at the bottom plugs into
saasparilla. Companion tracks: [kafka.md](kafka.md),
[kubernetes-flux.md](kubernetes-flux.md).

## Airbyte locally — the 2026 reality

- **Docker Compose is dead.** Deprecated at Airbyte 1.0 (Aug 2024); even the
  `abctl --migrate` path has since been removed.
- **`abctl` is the sanctioned local path** — and it is secretly Kubernetes:
  it stands up a **kind cluster inside Docker** and installs the Helm chart.
  "abctl vs helm-on-kind" is a false choice; abctl *is* helm-on-kind, wrapped.
  Great interview line, and it doubles as k8s practice.

```bash
curl -LsfS https://get.airbyte.com | bash -   # installs abctl
abctl local install --low-resource-mode        # 2 CPU / 8GB; default wants 4 CPU
abctl local credentials                        # prints login
# UI at http://localhost:8000 — first install can take ~30 min (image pulls)
```

- Airbyte **2.0** shipped 2025-10-14: requires abctl ≥ 0.30.2, and 2.0 is the
  **last release supporting Helm chart V1** — start anything new on V2.
- abctl is local-dev only (can't target an existing cluster); production is
  the Helm chart.
- Lightweight alternative worth naming in an interview: **PyAirbyte** — the
  connector catalog as a Python library, no platform, no cluster.

## GitHub source → Postgres — the beginner sync, with the real gotchas

- OSS auth is **Personal Access Token only** (OAuth is Cloud-exclusive) —
  the most common tripwire. PAT scopes: `repo, read:org, read:repo_hook,
  read:user, read:discussion, read:project, workflow`.
- Advertised: 26 "incremental" streams. Actually truly incremental: **4**
  (`comments`, `commits`, `issues`, `review_comments`). Most others read
  everything and only *emit* new records — server-side filtering, not a
  cursor. Know this gap between advertised sync mode and actual API cost.
- Rate limit 5,000 req/hr; the connector can rotate multiple PATs and waits
  (configurable 1–240 min) when throttled.

## Dagster locally — the 2026 idiom

Current toolchain: **uv + `create-dagster` + the `dg` CLI** (`dagster dev`
still works; `dg dev` is what the docs show).

```bash
uvx create-dagster@latest project pipeline   # scaffolds src/<name>/defs/
cd pipeline && source .venv/bin/activate
dg dev                                        # UI at http://localhost:3000
```

The 2026 shift: `definitions.py` **autoloads everything under `defs/`** — no
hand-written imports to register assets. Components add a YAML-first layer: a
`defs.yaml` in a folder produces assets with no `@asset` function. CLI verbs
to memorize: `dg scaffold defs`, `dg list defs`, `dg check defs`, `dg dev`.

## dagster-airbyte — asset-based, actively maintained

Modern API (legacy `load_assets_from_airbyte_instance` etc. is deprecated,
no announced removal date — don't claim one):

```python
import dagster as dg
from dagster_airbyte import AirbyteWorkspace, build_airbyte_assets_definitions

airbyte = AirbyteWorkspace(
    rest_api_base_url="http://localhost:8000/api/public/v1",
    configuration_api_base_url="http://localhost:8000/api/v1",   # both required on OSS
    workspace_id=dg.EnvVar("AIRBYTE_WORKSPACE_ID"),
    client_id=dg.EnvVar("AIRBYTE_CLIENT_ID"),                    # preferred over user/pass
    client_secret=dg.EnvVar("AIRBYTE_CLIENT_SECRET"),
)
defs = dg.Definitions(
    assets=build_airbyte_assets_definitions(workspace=airbyte),
    resources={"airbyte": airbyte},
)
```

Docs recommend the **Component** for new projects
(`dg scaffold defs dagster_airbyte.AirbyteWorkspaceComponent airbyte_ingest`).
The whole conceptual payload: each Airbyte connection stream becomes a
Dagster **asset**; materializing the asset triggers the sync. Dagster doesn't
reimplement ingestion — it represents Airbyte's output tables in the asset
graph and calls the API.

## Repos worth studying (stars/recency verified 2026-08-12)

| repo | stars | last push | why |
| --- | --- | --- | --- |
| [dagster-io/dagster `examples/`](https://github.com/dagster-io/dagster) | 16.0k | 2026-08-11 | `docs_projects/project_elt_pipeline` (Sling+dlt+DuckDB — the maintained flagship), `ingestion-patterns` (push/pull/poll incl. Kafka + webhook, has docker-compose) |
| [dagster-io/dagster-open-platform](https://github.com/dagster-io/dagster-open-platform) | 468 | 2026-07-31 | Dagster Labs' real internal platform, open-sourced — best "what production looks like" reference (note: Fivetran/Sling/dlt, not Airbyte) |
| [l-mds/local-data-stack](https://github.com/l-mds/local-data-stack) | 397 | 2025-09-30 | dagster+dbt+duckdb template, partition-centric |
| [cnstlungu/portable-data-stack-dagster](https://github.com/cnstlungu/portable-data-stack-dagster) | 264 | 2026-04-05 | end-to-end with Compose + dbt + Superset |

Framing to carry into the interview: **Dagster's own flagship ELT example
doesn't use Airbyte** — its center of gravity moved to embedded ELT
(Sling/dlt). Why Airbyte anyway: connector-catalog breadth + a managed
control plane, vs embedded-ELT's lower operational surface.

## Interview one-liners (orthodox answers)

- **Assets vs ops/jobs**: an asset declares a thing that should exist and its
  dependencies; ops are imperative steps — assets have largely superseded
  them except for work producing no data artifact.
- **Partitions**: a `PartitionsDefinition` makes a slice independently
  addressable — materialize one day, not the whole table.
- **Backfills**: one action materializing a partition range across the graph;
  `BackfillPolicy` picks single-run vs run-per-partition.
- **Schedules vs sensors**: cron tick vs polling for evidence — and the 2026
  answer is **Declarative Automation** (`AutomationCondition.eager()` /
  `.on_cron()`) replacing both; docs say to prefer it over
  `multi_asset_sensor`.
- **Idempotent re-materialization**: same partition ⇒ same end state —
  overwrite/merge keyed on the partition, never blind append (saasparilla's
  agg_daily rule, same principle).
- **Airbyte sync modes**: full-refresh overwrite (replace, no history) /
  full-refresh append (snapshot stack, unbounded) / incremental append
  (cursor field, at-least-once ⇒ duplicates possible, missed rows if cursor
  doesn't bump) / **incremental append + dedup** (cursor + primary key — the
  "just keep the table correct" mode).
- **CDC**: read the WAL/binlog instead of a cursor — captures updates *and
  deletes* (`_ab_cdc_deleted_at`); needs PKs, tables not views, and misses
  `TRUNCATE`/`ALTER` (schema change ⇒ re-snapshot).
- **The normalization arc** (the likely deep-dive): dbt-in-a-container
  ("Basic Normalization") → native **Typing & Deduping** (Destinations V2,
  dbt removed) → **Direct-Load** (destination type-casts on write, no
  persistent `_airbyte_raw_` tables). Each step removes an intermediate
  materialization. (Direct-load destination coverage is undocumented — don't
  assert it.)

## The saasparilla exercise (phase 8) — zero-credential ELT, then the stretch

**Primary loop (no external credentials — deliberately un-gated):**
`abctl local install` → **Postgres source → Postgres destination** — our own
app schema synced into `analytics.raw_*` with **incremental append + dedup**
on `sessions`/`tool_calls` (cursors `ended_at`/`started_at`, PK ids) →
`uvx create-dagster` project in `pipeline/` → `AirbyteWorkspaceComponent` in
`defs/` so connections appear as assets → downstream `@asset`s with
`DailyPartitionsDefinition` + `AutomationCondition.eager()` building
`analytics.mart_daily_usage` and `analytics.mart_tool_stats`
(recompute-and-replace the partition — the idempotency story made
runnable). The API's heavy rollups may read the marts; app-schema queries
must keep returning identical numbers (that equality is a test).

**Stretch:** GitHub source → `analytics.raw_gh_*` putting AI usage beside
GitHub outcomes — Span's product thesis. **Runnable without a PAT**: the
connector accepts a GitHub-Enterprise base URL, so point it at a local
**stub container** (tiny FastAPI serving recorded GitHub REST fixtures;
any token string satisfies it) — the connector code path is real, only the
upstream is canned; swap in api.github.com + a PAT later and nothing else
changes. Plus a **custom Python source connector** built on
`airbyte-python-cdk` reading our own `/query` API — fully local, no
credentials. Span maintains live forks of `airbyte`, `airbyte-python-cdk`,
and `PyAirbyte` — writing CDK connectors is the literal deployed-engineer
job; doing it once over an API you own is the cheapest honest rehearsal.

Done when: you can explain every row of this file from memory, a `dg dev`
materialization rebuilds a mart the dashboard renders, and
mart-vs-query-time numbers agree on fixtures.

## Current reading (docs > blog posts — no canonical recent Airbyte+Dagster post exists)

- Dagster: ELT with Sling/dlt example · Declarative Automation guide
- Airbyte 2.0 release notes (2025-10-14) · sync-modes + CDC + T&D docs
- RBC Borealis, "Designing Scalable Multi-Tenant Data Pipelines with
  Dagster's Declarative Orchestration" — rare substantial recent third-party
  piece, platform-flavored.
