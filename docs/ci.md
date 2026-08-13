# CI/CD — local-first testing, GitHub Actions, AWS handoff

Researched 2026-08-12 against primary sources; **§As built (2026-08-13)**
records what actually shipped and supersedes the research where the two
differ. Companion tracks: [kafka.md](kafka.md),
[kubernetes-flux.md](kubernetes-flux.md), [observability.md](observability.md).

## The thesis: local == CI by construction

CI is a **thin wrapper around pnpm scripts**; test dependencies belong to
**testcontainers**, not to CI YAML. Then local and CI are identical because
they run the same code — not because a simulator approximates CI.

- **act** (nektos/act, 71k★) is stalled, not dead: no substantive commits in
  ~10 weeks, bus-factor 1, and three structural gaps — services use bridge
  networking (GHA uses localhost — the #1 "green in act, red in CI" cause),
  cache speaks only the legacy v1 protocol, and **OIDC is absent entirely**,
  so the AWS deploy path can't be exercised. Keep act for exactly one job:
  workflow-YAML dry runs (`act -n`).
- Earthly — the commercial "local == CI" product — shut down 2025-07:
  *"users gravitated toward strategies that avoided our commercial
  offering."* DIY thin-wrapper won. That's the interview line.

## Testcontainers (testcontainers-node v12, healthy: 0 open issues)

Owns Postgres/Redis/Redpanda in tests: ephemeral, random ports,
parallel-safe, identical everywhere. `docker-compose.yml` remains for
`pnpm dev` only. Don't use GHA `services:` blocks (published-images-only,
localhost-vs-label asymmetry, dead weight locally).

Breaking changes most blog posts predate: **v11 removed default images**
(`new PostgreSqlContainer("postgres:16-alpine")` — tag required); **v12
needs Node ≥22.22** and waits on the image's Docker healthcheck by default.

The idiomatic Vitest wiring is `globalSetup` + `project.provide()` /
`inject()` (globalSetup runs in a separate scope — module state doesn't
cross). Tricks from production repos worth stealing:

- **immich** (NestJS): `Wait.forLogMessage('database system is ready…', 2)`
  — the `2` matters, Postgres logs it twice — and
  `fsync=off full_page_writes=off synchronous_commit=off` for test speed.
- **n8n**: `CREATE DATABASE … TEMPLATE` cloning per test file — isolation
  without replaying migrations; `DB_POSTGRESDB_POOL_SIZE=1` *deliberately*
  to surface pool deadlocks.
- **trigger.dev**: testcontainers as a workspace package exporting Vitest
  `test.extend` fixtures; `withCiResourceLimits()`; a lagging-replica
  container for replication tests.

Resource reality: a private-repo `ubuntu-latest` runner is **2 vCPU / 8 GB**
(public: 4/16). Postgres + Redis + Redpanda + app is tight — pair
`.withResourcesQuota({ memory, cpu })` with Vitest `maxWorkers` /
`fileParallelism: false`. In CI set `TESTCONTAINERS_REUSE_ENABLE=false`;
point `TESTCONTAINERS_HUB_IMAGE_NAME_PREFIX` at an ECR pull-through cache
(connects this to the AWS story).

## GitHub Actions — the 2026 idioms

- **Setup**: `pnpm/setup@v2` is the successor action (pnpm ≥11: installs the
  native binary, replaces `actions/setup-node` via `runtime: node@24`,
  auto-installs). On pnpm ≤10, `pnpm/action-setup` **must precede**
  `actions/setup-node` (setup-node shells out to `pnpm store path`).
  Corepack is dead on Node ≥25 — keep the `packageManager` field, drop
  `corepack enable`.
- **Sharding**: Vitest has it natively —
  `vitest run --reporter=blob --shard=i/n`, then a merge job with
  `--merge-reports`. Splits by *file*, not test. Coverage merging across
  shards is genuinely undocumented — don't claim it works.
- **Monorepo filtering**: the zero-tooling winner is
  `pnpm --filter "...[origin/main]"` (changed packages **and dependents** —
  a `core` change fans out to api+web; needs `fetch-depth: 0`).
  `dorny/paths-filter` (alive, v4) for job gating — with
  `predicate-quantifier: every`, else `!negations` are silently OR'd no-ops.
  Trap: a workflow skipped by `on.paths` **never reports its check**, so a
  *required* check hangs forever — use a gate job + `if:` for required
  checks; `merge_group` events ignore `paths` entirely.
- **Concurrency**: cancel in-progress on PRs, **never on main** (a cancelled
  main run = unverified commit or interrupted deploy):
  `group: ${{ github.workflow }}-${{ github.head_ref || github.run_id }}`.
- **Docker caching**: `type=gha,mode=max` — `mode=min` only caches the final
  stage, useless for multi-stage Node builds where `pnpm install` lives in a
  discarded stage. But GHA cache is 10 GB/repo, branch-scoped, LRU — a
  mode=max image evicts your pnpm store cache. Scale-up answer:
  `cache-to: type=registry,ref=<ecr>/cache,mode=max,image-manifest=true`.
- **Security orthodoxy**: SHA-pin every third-party action with a `# vN`
  comment (the tj-actions/changed-files supply-chain attack, CVE-2025-30066,
  hit ~23k repos; SHA-pinning was the complete mitigation — and org policy
  can now *require* SHAs). `permissions: {}` at workflow top, grant per job.
  `persist-credentials: false` on checkouts. Lint with **zizmor**.
- New and worth naming: **parallel steps within a job** GA'd 2026-06
  (`background: true`, `wait-all`) — overlap `pnpm install` with buildx
  bootstrap without splitting jobs.
- Reusable workflow (`workflow_call`) = multiple jobs, own runners/matrix,
  `secrets: inherit` (direct callee only). Composite action = steps inside
  the caller's job, no secrets context. Best small study:
  testcontainers-node's `checks.yml` — diff→JSON matrix→fan-out→an `end` job
  aggregating `needs.*.result` so a *dynamic* matrix still yields one stable
  required check.

## AWS handoff — Actions → ECR → Flux → EKS

**The interview point all patterns share: GitHub Actions never holds cluster
credentials.** CI builds and pushes an image; Flux applies. (OpenGitOps
principles 3–4: pulled automatically, continuously reconciled — `kubectl
apply` from CI is definitionally not GitOps.)

- **OIDC** (`aws-actions/configure-aws-credentials@v6` — v6, not the v4 all
  blogs show): `permissions: {id-token: write}`, role trust on `aud` +
  `sub = repo:ORG/REPO:ref:...`. Thumbprints are ignored now, but you still
  create the IAM OIDC provider. **2026 trap to name unprompted**: repos
  created (or renamed/transferred) after **2026-07-15** get immutable
  subject claims — `repo:org@ID/repo@ID:...` — so Terraform hardcoding the
  name-based `sub` breaks on every new repo.
- **ECR**: tag by **git SHA** (AWS's own words: `latest` is for testing);
  `IMMUTABLE_WITH_EXCLUSION` (2025-07) = immutable everywhere, `latest` +
  `buildcache` excluded; pull-through cache for Docker Hub (secret named
  `ecr-pullthroughcache/…`; don't set full immutability on PTC repos).
- **The GitOps handoff, three ways** (know all three, combine a+c):
  (a) **Flux image automation** — GA at `image.toolkit.fluxcd.io/v1` (Flux
  2.7), `# {"$imagepolicy": ...}` markers, ECR auth via `provider: aws`,
  controllers need `--components-extra=…`, webhook receivers for
  push-speed; digest pinning via `digestReflectionPolicy` is the end state.
  (b) **CI commits a kustomize bump** — honest majority; needs a PAT/App
  token only because `GITHUB_TOKEN` pushes don't retrigger workflows
  (irrelevant when Flux polls); tradeoff: CI now writes to the config repo.
  (c) **`flux push artifact` to OCI** — Flux docs now *deprecate* the older
  manifest-generation guide in favor of OCI artifacts; ControlPlane's
  "Gitless GitOps" D2 architecture is this pattern completed.
  Sharp contrast for a Flux shop: Argo's Image Updater is still argoproj-labs
  with a "not for critical production" README; Flux's equivalent is GA
  inside a graduated project.
- **Testing GitOps config**: the canonical example's `e2e.yaml` — kind →
  flux install → create source/kustomization → `kubectl wait` → curl — runs
  identically on a laptop. Local-first applied to GitOps.
- EKS auth du jour: Access Entries (`aws-auth` deprecated, no removal date);
  Pod Identity for new workloads, IRSA still required on Fargate/Windows/
  Anywhere. Legit CI-touches-cluster exceptions (bootstrap, preview envs,
  migration jobs) get short-lived OIDC → namespace-scoped access entry,
  never cluster-admin.

## Observability + performance gates in CI

- **Trace assertions** (the pattern that's alive — no maintained JS
  trace-assert library exists; malabi archived, tracetest dormant): AWS's
  retail-store-sample does `docker compose up --wait` with a
  **tracing overlay file** (adds otel-collector + Jaeger, sets
  `OTEL_EXPORTER_OTLP_ENDPOINT`), runs functional tests, then asserts via
  the Jaeger query API with `jq` ("catalog SQL span exists", "Redis set
  span exists"). For unit-level: `InMemorySpanExporter` +
  `SimpleSpanProcessor`, assert on `getFinishedSpans()`. Ours doubles: the
  OTLP receiver endpoint gets integration-tested by *sending* it real OTLP.
- **Load gates**: **k6** (`thresholds: {http_req_failed: ['rate<0.01'],
  http_req_duration: ['p(95)<200']}` → exit code 99 fails CI; note
  AGPL-3.0). **Pin k6 to the 1.x LTS line** — v2 removed flags/executors,
  so an unpinned action silently changes behavior; add
  `delayAbortEval: '10s'` on abortive thresholds or one warm-up request
  aborts the run. Prefer error-rate over latency percentiles as the *PR*
  gate (stable under noise); calibrate any latency threshold from ~20 runs
  on main, set 2–3× worst observed. autocannon stays for local
  micro-benchmarks (our `api-bench.mjs`); artillery is the JS-native
  alternative (its `ensure` fails on a typo'd metric name — k6 silently
  passes one).
- **Wall-clock p95 on shared runners is a flaky gate** — measured CV is
  ~2.7%, so a 2% regression gate false-alarms ~45% of the time. Order of
  preference: CodSpeed (`@codspeed/vitest-plugin`, instruction counting —
  deterministic on noisy CI; caveat: peers cap at Vite 7/Vitest 4, may need
  a pinned bench workspace) → distribution-aware trend gating (bencher's
  t-test) → k6 absolute thresholds only nightly on a dedicated runner.
- **Frontend**: Lighthouse CI is **dormant** (no release in 14 months) —
  advisory only, and **install `@lhci/cli`, never bare `lhci`** (the
  unscoped npm name is squatted with code that executes in CI). The
  deterministic budget is **size-limit** with `@size-limit/preset-app` as a
  plain step (its GitHub action is stale and breaks on pnpm). Our real
  frontend gate is `ui-spec.mjs` ([observability.md](observability.md)) —
  structural budgets, not scores.
- **OTel test traps**: use `SimpleSpanProcessor` in tests — `Batch` returns
  `[]` until `forceFlush()`, the classic flaky assertion; `exporter.reset()`
  in beforeEach, not `shutdown()` (permanent). JS SDK 3.0 lands ~2026-09
  (providers merge, `.register()` gone, `span.parentSpanId` →
  `parentSpanContext?.spanId`) — write assertions in the 3.0-forward form.

## The saasparilla pipeline (phase 11) — TARGET, partly superseded

What follows was the plan on 2026-08-12. §As built says what exists;
`--filter "...[origin/main]"`, sharding, size-limit, zizmor, testcontainers
and every AWS/nightly leg are still target state.

```text
PR:    pnpm --filter "...[origin/main]" check     # typecheck+unit+integration (testcontainers)
       vitest shards (2) → merge-reports → one required gate job
       scrubber: ruff + pytest (testcontainers-python: redpanda+postgres)
       size-limit (web) · zizmor (workflows)
main:  everything above (no cancel-in-progress)
       buildx → ECR (git-SHA tags: api, web, obs-admin, scrubber) via OIDC v6
       flux image automation bumps clusters/aws (the EC2 k3s cluster)
night: k6 thresholds vs composed stack · stress.mjs budgets · flux e2e on kind
```

Every stage is a pnpm script runnable locally first; the workflow files are
wrappers. Done when: a broken migration fails the PR gate locally *and* in
CI with the same output; a deliberate p95 regression fails the nightly; and
the deploy path works with zero long-lived AWS keys anywhere.

## Repos to study (verified 2026-08-12)

| repo | ★ | why |
| --- | --- | --- |
| formbricks/formbricks | 12.8k | the only full loop: pnpm monorepo → integration tests → ECR via OIDC → EKS; migration Job with sync-wave ordering; SHA-pinned + harden-runner everywhere |
| triggerdotdev/trigger.dev | 16k | best testcontainers architecture; 12-way shard matrix with *measured* tradeoff comments; the Docker address-pool exhaustion fix |
| immich-app/immich | 110k | NestJS + pnpm + testcontainers globalSetup; JSON pre-job gating; retag-without-rebuild jobs |
| aws-containers/retail-store-sample-app | 583 | the tracing-overlay + Jaeger-assertion e2e pattern |
| fluxcd/flux2-kustomize-helm-example | 1.3k | GitOps e2e on kind that runs locally |

Ruled out so you don't waste time: nestjs/nest CI is CircleCI (citing it as
a GHA example is a visible mistake); cal.com/twenty/novu lack testcontainers
or GitOps; testcontainers-node has no `examples/` dir — its module tests
*are* the examples.

---

# As built (2026-08-13)

The repo got a private origin (`adam-s/saasparilla`) and a working PR gate on
2026-08-13. This section is the record; where it disagrees with the research
above, this section is what exists.

## The shape: one pipeline, one caller

The thesis at the top of this file — *local == CI by construction* — is
implemented literally rather than aspired to:

- **`scripts/ci-local.mjs` IS the pipeline.** Run it on the laptop; it starts
  its own services and runs every stage.
- **`.github/workflows/ci.yml` may do exactly two things**: put a toolchain on
  the runner, and call that script. It has one `run:` step.
- **`scripts/ci-parity.mjs` enforces that**, and runs *inside* the pipeline it
  describes, so the rule cannot be quietly dropped.

`./init.sh` and `ci-local` overlap and that is intentional, not drift:
`init.sh` is the session bootstrap — full dev stack up, migrate, harness,
status — and prepares your desk; `ci-local` is the gate and reproduces the
runner, starting its own minimal services and overriding your shell's env.
Both migrate because both are idempotent. One prepares state; the other
refuses to trust it.

For the current stages, run `node scripts/ci-local.mjs --list`. **They are
deliberately not restated here** — a prose copy of a step list is precisely the
drift the parity check exists to kill, and a doc that lies about the pipeline is
worse than one that makes you type a command.

`ci-parity` asserts four things beyond the delegation: node/pnpm versions match
the repo, every action is pinned to a 40-char SHA, `permissions: {}` sits at
workflow level, and **no import differs from its file's case on disk**. That
last one is the divergence class no amount of running identical commands
locally can catch: macOS is case-insensitive, `ubuntu-latest` is not, and `tsc`
only notices when some *other* file imports the correct casing.

## Why ci-local supplies its own dependencies

Three CI failures on the first day, all the same shape — **green locally, red on
the runner, because this machine had state a fresh checkout does not**:

| Missing on the runner | Caught by | Fix |
| --- | --- | --- |
| `apps/api/.env` (gitignored) → no `DATABASE_URL` | `migrate` | read `DATABASE_URL`/`REDIS_URL` from `apps/api/.env.example`, overriding the shell |
| a Kafka broker (the dev stack had run for days) | `pipeline.e2e` | `services` starts redpanda; a `topics` step runs the compose service that owns partitions |
| CPU — a property sweep timed out at vitest's 5s default on 2 vCPU | `time.test.ts` | cached `Intl.DateTimeFormat` by zone: **1277ms → 38ms** |

The second is the one to remember: `pnpm check` had **never been runnable on a
clean machine**, and nobody could tell, because every machine that ran it had a
broker. The runner found a real defect in the repo's main gate.

The third is the one people get wrong. The tempting fix is a bigger timeout.
`Intl.DateTimeFormat` is expensive to *construct*, and `startOfCalendarDay` was
building a fresh one on each of ~30 binary-search steps — one date conversion
paying for thirty locale resolutions, on a path every day-bucketed query uses.
**A slow test on a slow runner was reporting a real inefficiency.** Raising the
limit would have hidden it and the next regression too.

The rule: *a local pass proves nothing unless the local run supplies its own
dependencies.* `ci-local` therefore reproduces CI, not your desk — the
documented config wins over the surrounding shell, or the divergence just moves
from a file to a shell profile.

## Boundary interfaces, and how each is configured

Every place a process talks to something outside itself. Each is a place CI can
differ from a laptop; see above for what that costs.

**In the PR gate:**

| Boundary | Client | How CI stands it up |
| --- | --- | --- |
| Postgres | `pg`, `psycopg` | `postgres:16-alpine` on **5434** from the repo's own compose file; **`pg_isready` polled** — `compose up --wait` calls a container with no healthcheck ready the moment it is *running*, and Postgres accepts connections a beat later. `pnpm migrate` first; `bootTestApp` creates and drops a database per suite |
| Redis | `ioredis` + BullMQ | `redis:7-alpine` on **6381**; `redis-cli ping` polled; each suite owns a **logical db** (registry in `test/support.ts`) and flushes it |
| Kafka | `@confluentinc/kafka-javascript`, `confluent-kafka` | `redpandadata/redpanda` with the **dual listener** (`internal://redpanda:9092`, `external://localhost:19092`) — a client uses the *advertised* address after metadata discovery, not the bootstrap one. `--wait` honours its `rpk cluster health` check. **Topics are created by a separate compose service**, because partition count is infra: raising it later re-shuffles key→partition for live keys |
| HTTP | NestJS + supertest | the real `AppModule` through `configureApp()`, **listening on a port** — supertest otherwise opens and closes a server per request, which a 100-request limiter burst turns into 100 listen/close cycles |
| Python | uv · pytest · ruff | `astral-sh/setup-uv` with `enable-cache: true`; three projects, each with its own lock |
| Filesystem | `~/.claude/projects/**` | **never crossed in CI.** `INGEST_ENABLED=false` stops the *worker*, not merely the scheduler. `scripts/privacy-grep.mjs` guards the other direction |
| LLM | `claude` CLI, Anthropic SDK | never live. `LLM_PROVIDER=none` or an injected mock; the `anthropic-api` state is proved with a **fake key** — no socket. `LlmService` WARNs at startup when a live provider resolves, because `resolveProvider` auto-detects `claude` on `PATH` |
| MCP | `@modelcontextprotocol/sdk` | a **real MCP client** over the real streamable-HTTP transport, in-process |

**Not in the PR gate** — named, because an unlisted gap reads as coverage:

| Boundary | Today | What CI would need |
| --- | --- | --- |
| Browser (`pnpm ui-spec`, 49 checks) | laptop only | built `web` + `vite preview` + API with the limiter raised. Standard: the official Playwright Docker image pinned by tag, `fullyParallel` before sharding, retries at exactly 2 |
| Kafka drills | own broker/ports; stops the broker | its own job — destructive by design |
| Airbyte ELT | needs the API on 3001 with **TZ=UTC** | the platform; upstream runs connector tests through `airbyte-ci` (Dagger — same locally and in CI) |
| Dagster runtime | `pipeline/` pytest is in the gate | assets unit-tested by direct invocation |
| Prometheus + Grafana | own compose project | `promtool check rules` + rule **unit tests** |
| OTLP receiver | **not implemented** — 03-api.md promises `/otel/v1/*`, the router does not serve it (DECISIONS M8 review-3b) | — |
| K8s + Flux | M9 | `helm/kind-action` + `fluxcd/flux2/action`, then `kubectl wait --for=condition=ready` |
| AWS ECR/EKS | not built | OIDC — see below |

## The OIDC fact this repo must not forget

GitHub changed subject claims for repositories created on or after
**2026-07-15**. This one was created **2026-08-13**, so it is affected.
Measured, not assumed:

```
$ gh api repos/adam-s/saasparilla/actions/oidc/customization/sub
{"use_default":true,"use_immutable_subject":false,
 "sub_claim_prefix":"repo:adam-s@232388/saasparilla@1333283442"}
```

When the AWS leg lands, the IAM trust policy must match

```
repo:adam-s@232388/saasparilla@1333283442:ref:refs/heads/main
```

and **not** `repo:adam-s/saasparilla:ref:refs/heads/main`. A Terraform module
hardcoding the name-based form fails with a bare *"Not authorized to perform
sts:AssumeRoleWithWebIdentity"* — an error that names neither the cause nor the
fix. The §AWS handoff section above flagged this as a trap to name unprompted;
it is now a fact about this repository, recorded here because M9 will need it
and a gitignored scratch file is not a place to keep it.

## Branch protection

`main` requires a PR and a green `ci`, cannot be force-pushed or deleted, and
**nobody can bypass** — the maintainer included. The ruleset is checked in at
[`.github/rulesets/protect-main.json`](../.github/rulesets/protect-main.json)
with the commands to re-assert it; see that directory's README for why config
living only in a web UI counts as unrecorded infrastructure.

## Gaps, ranked by what they would actually catch

1. ~~**`uv --locked`**~~ — done 2026-08-13. A stale Python lockfile used to
   pass; now the three Python check scripts fail on it, matching what
   `--frozen-lockfile` already did for pnpm.
2. **A Playwright job.** 49 rendered-page checks run nowhere but this laptop,
   and docs/ui.md §Rendered-page invariants makes them part of "done".
3. **`promtool check rules` + rule unit tests.** Cheap, and the budgets board
   depends on those rules being right.
4. **zizmor** on the workflow. We SHA-pin and set `permissions: {}` by hand and
   `ci-parity` asserts both, so this is defence in depth rather than a hole.
5. **Sharding** — not yet. `pnpm check` is ~40s local, ~90s CI. The mechanism
   when it is needed: `--reporter=blob --shard=i/n` then a merge job.

## What we do that the surveyed repos mostly do not

- **One `run:` step, enforced.** Most repos duplicate the pipeline in YAML.
  Ours cannot drift because there is nothing to drift from.
- **An import-case check** for the macOS→Linux break (see §The shape).
- **A privacy tripwire in the gate.** `pnpm privacy` enumerates real project
  names from `~/.claude/projects` and `~/Projects` rather than a hand list;
  `--history` scans every blob in every commit before a first push.
