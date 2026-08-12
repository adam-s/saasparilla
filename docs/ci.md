# CI/CD — local-first testing, GitHub Actions, AWS handoff

Researched 2026-08-12 against primary sources. Companion tracks:
[kafka.md](kafka.md), [kubernetes-flux.md](kubernetes-flux.md),
[observability.md](observability.md).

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

## The saasparilla pipeline (phase 11)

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
