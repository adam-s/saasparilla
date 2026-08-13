# Kubernetes + FluxCD + EKS — study track + hands-on exercise

Researched 2026-08-12, verified against primary sources (GitHub API star
counts/dates same day). Companion tracks: [kafka.md](kafka.md),
[airbyte-dagster.md](airbyte-dagster.md), [ci.md](ci.md),
[observability.md](observability.md).

## Flux project health (the "is it safe to bet on" answer)

CNCF **Graduated** (2022-11-30). Weaveworks died Feb 2024; Flux didn't:
current **v2.9.4** (2026-08-07), ~monthly cadence. Governance is
multi-vendor — 9 core maintainers: 3 ControlPlane (incl. Stefan Prodan),
1 SUSE, others independent. ControlPlane is the commercial steward
(FIPS builds, CVE SLAs, a Web UI) but upstream stays Apache-2.0.
License trap worth naming: the **Flux Operator is AGPL-3.0**.

Flux 2.9 notes an interviewer might touch: Helm post-render default changed
`nohooks` → `combined` (breaking); old `v1beta2` image/notification APIs
removed; bootstrap can SSH-sign commits.

## Local practice loop — kind + bootstrap

**kind, not minikube/k3d** — it's what Flux's own docs and CI use, and it
matches exact Kubernetes versions (Flux v2.9 needs **k8s ≥1.33**; the
get-started page still says 1.25 — trust the installation page).

`flux install` is explicitly "for testing purposes"; the real path is
**bootstrap**, because it commits Flux's own manifests so Flux manages and
upgrades itself from the repo:

```bash
kind create cluster --name saas
flux check --pre
flux bootstrap github --owner=$GITHUB_USER --repository=saasparilla-fleet \
  --branch=main --path=./clusters/local --personal
```

Declarative alternative to know by name: the **Flux Operator** (`FluxInstance`
CRD). For a fast local OCI loop: `controlplaneio-fluxcd/flux-operator-local-dev`
(`make up`, registry on `localhost:5050`). Skip `stefanprodan/flux-local-dev` —
untouched since 2023.

## The canonical repo layout (memorize the load-bearing ideas)

From the actual file tree of `fluxcd/flux2-kustomize-helm-example` (1.3k★,
pushed 2026-07-08 — modernized: cert-manager + **Envoy Gateway/Gateway API**,
Helm via **OCIRepository** + semver, not the 2023 blog-post version):

```text
apps/
  base/<app>/            # HelmRelease/Deployment, env-agnostic
  staging/  production/  # kustomize overlays patching values only
infrastructure/
  controllers/           # operators (helm-installed) — CRDs first
  configs/               # the CRs those operators consume
clusters/<env>/
  flux-system/           # gotk-components + gotk-sync (bootstrap-owned)
  infrastructure.yaml  apps.yaml   # Flux Kustomization CRs only
```

1. **`clusters/<env>/` contains no workloads** — only Flux `Kustomization`
   CRs; it's the per-cluster entrypoint bootstrap targets.
2. **`apps/base` + `apps/<env>`** are overlay pairs — per-env Helm values as
   patches, never forked copies.
3. **Ordering via `dependsOn`** — apps depend on infrastructure, so the
   Gateway/cert-manager exist before apps needing them.
4. **controllers/ split from configs/** because CRDs must exist before CRs.
5. **Env divergence by semver policy**: staging `>=1.0.0-alpha`, production
   `>=1.0.0` — same manifests, different release appetite.

## Repos worth studying (verified 2026-08-12)

| repo | ★ | pushed | why |
| --- | --- | --- | --- |
| fluxcd/flux2-kustomize-helm-example | 1,289 | 2026-07 | start here; the layout above |
| stefanprodan/gitops-istio | 669 | 2026-05 | closest to our shape: real frontend+backend apps, Flagger canaries |
| fluxcd/flux2-multi-tenancy | 604 | 2026-05 | SA-impersonation tenancy — "12 teams, one cluster" |
| onedr0p/home-ops + cluster-template | 2.9k/2.8k | 2026-08 | most-copied real-world Flux monorepo; SOPS, Renovate bumps |
| aws-solutions-library-samples/eks-saas-gitops | 107 | 2026-04 | multi-tenant SaaS on EKS, Flux via Terraform |

Notable negative finding: **no credible NestJS+Flux example exists** (only
ArgoCD ones). Right interview line: the Flux layer is language-agnostic —
learn the layout, swap podinfo for your image.

## EKS one-liners (with the traps)

- **EKS vs self-managed**: EKS buys an SLA'd, AWS-patched control plane at
  $0.10/hr with IAM/VPC/ELB integration; self-managed only wins for
  control-plane customization EKS forbids. **EKS Auto Mode** (2024-12)
  extends management to the data plane — Bottlerocket-only, no SSH, 21-day
  max node life, ~12% fee; it's the console default but documented as one
  option, *not* an AWS blanket recommendation (don't overclaim).
- **Karpenter vs cluster-autoscaler**: Karpenter (v1.14, GA since 2024-08)
  is the 2026 default answer — direct EC2 Fleet calls, right-sized nodes,
  consolidation; cluster-autoscaler is the ASG-bound legacy path. AWS docs
  present both neutrally and Karpenter carries no AWS SLA — say "community
  consensus," not "AWS recommends." CRD lineage they test: Provisioner→
  **NodePool**, AWSNodeTemplate→**EC2NodeClass**, Machine→**NodeClaim**.
- **Pod Identity vs IRSA — the trap**: Pod Identity is the recommended
  default ("whenever possible" — AWS verbatim) but IRSA is **not
  deprecated** and still *required* for Fargate, Windows, Outposts,
  self-managed clusters. Why Pod Identity scales: IRSA hits the 100
  OIDC-providers-per-account cap and per-pod `AssumeRoleWithWebIdentity`;
  Pod Identity assumes once per node and adds session tags (ABAC).
  Cross-account chaining landed 2025-06.
- **Ingress vs Gateway API**: Ingress is **frozen, not deprecated**;
  aws-load-balancer-controller went **Gateway API GA in v3.0 (2026-01)** —
  greenfield starts on Gateway API (ALB↔HTTPRoute, NLB↔L4 routes; never mix
  L4+L7 on one Gateway). VPC Lattice is the east-west axis, not a
  competitor. The canonical Flux example already ships Envoy Gateway.
- **ECR flow**: CI → OIDC-federated role (no static keys) → push immutable
  git-SHA tag → deploy by digest → kubelet pulls via node role
  (`AmazonEC2ContainerRegistryPullOnly`, not old ReadOnly). Immutable tags
  break pull-through-cache repos — keep PTC repos mutable.
- **Flux image automation**: GA at `image.toolkit.fluxcd.io/v1` (Flux 2.7),
  **not installed by bootstrap** (`--components-extra=image-reflector-controller,image-automation-controller`),
  ECR auth via `.spec.provider: aws` (the CronJob credential-sync guide is
  dead — don't propose it). Auth preference order, Flux verbatim: Pod
  Identity → IRSA → keys (discouraged) → node role. Controllers-vs-CI-commit
  is a tradeoff, not consensus — CI already knows the digest it pushed;
  controllers keep the registry as source of truth.

## Flux vs ArgoCD (asked at a Flux shop — lead with architecture)

Argo leads adoption (24k★ vs 8.3k★; the famous "60% share" figure is from an
**Argo-community self-survey** that never measured Flux — don't cite it as
market share). The orthodox framing (CNCF 2025): Argo = all-in-one product
with a UI developers open; Flux = composable controllers, CRDs all the way
down. At a Flux shop: desired state lives entirely in the Kubernetes API, so
the same RBAC/admission/kubectl govern delivery — no second control plane to
secure; `dependsOn` + health gating make fleet reconciliation deterministic;
OCI-artifact sourcing (ControlPlane's "Gitless GitOps" d2 pattern) ships
signed immutable releases instead of syncing a mutable branch. Concede the
UI honestly.

**Memorize the four OpenGitOps principles** (likely opening question):
declarative · versioned-and-immutable · **pulled automatically** ·
continuously reconciled. Principle 3 is exactly why Flux ≠ `kubectl apply`
in CI.

## The saasparilla exercise (phase 10) — kind first, then real AWS

1. Write a plain `deploy/` Kustomize base for api + web + obs-admin +
   scrubber (Postgres/Redis stay compose-local or in-cluster via chart
   dependencies — either, but say why).
2. **The credential-free GitOps loop — everything real, everything in
   Docker**: `kind create cluster` + a **Gitea container** as the git
   server (`flux bootstrap gitea --hostname localhost:3030` — the SAME
   bootstrap code path as GitHub, token minted locally via Gitea's API) +
   a **`registry:2` container** as the ECR stand-in. Canonical
   three-directory layout under `clusters/local/`; Envoy Gateway as the
   infrastructure layer; `dependsOn` ordering. Then close the **full
   image-automation loop with zero cloud**: build → push to
   `localhost:5000` → ImageRepository/ImagePolicy scan it →
   ImageUpdateAutomation commits the bump to Gitea → cluster rolls.
   (Alternative flavor worth doing once: `flux push artifact` to the local
   registry + `OCIRepository` — the Gitless-GitOps d2 pattern, also fully
   local.)
3. `/healthz` (terminus on the API, FastAPI on the scrubber) becomes
   liveness/readiness probes — the payoff of the phase-4 health module.
4. **The AWS leg (decided: option a — real AWS at hobby cost; now the
   *paid mirror of a loop already proven locally*).** One `t4g.small` EC2
   (ARM, ~$12/mo, stoppable) running **k3s** — a DIFFERENT distribution from
   the local twin, which is kind/upstream (DECISIONS resolved this by
   precedence; the old "even the distribution matches" line assumed k3d and
   was wrong). What transfers is the GitOps loop, not the distro: Flux
   bootstrapped to `clusters/aws/` in the same repo; swap Gitea→GitHub,
   registry:2→ECR, and NodePort→LoadBalancer in the EnvoyProxy CR, and
   *nothing else changes* — that substitution being boring is the lesson. Postgres/Redis in-cluster with a
   small PVC (a lab, not HA — say so). The **EKS mapping is spoken, not
   paid for**: k3s node ↔ managed node group/Karpenter, k3s ServiceLB ↔
   aws-load-balancer-controller, local kubeconfig ↔ Access Entries, manual
   secret ↔ Pod Identity. `aws ec2 stop-instances` when idle.
5. Stretch: image-automation controllers bumping tags from ECR — the full
   Actions→ECR→Flux→EC2 loop ([ci.md](ci.md) covers the CI half).

Done when: `flux get kustomizations` is all Ready on **both** clusters; a
`git push` changing an image tag rolls the EC2 cluster with no SSH; deleting
a Deployment heals within a reconcile interval; stop/start of the instance
resumes clean; and you can give the Flux-vs-Argo answer and the k3s→EKS
mapping without notes.

## As built (M9) — the facts the exercise actually taught

Written after doing it, and each line here corrects something the sections
above imply but do not say. Operating detail lives in
[.agents/skills/cluster-loop](../.agents/skills/cluster-loop/SKILL.md).

1. **Bootstrap requires HTTPS.** Flux's git client refuses to send basic auth
   over plain HTTP ("basic auth cannot be sent over HTTP") with **no override
   flag**, so `flux bootstrap gitea --hostname http://…` cannot work at all.
   The lab Gitea serves a self-signed cert whose SANs cover both the
   in-cluster name and `localhost`; `--ca-file` puts that CA into the
   flux-system secret, where source-controller reads it thereafter.
2. **Two names for one registry.** Manifests keep `localhost:5000/...`, which
   **containerd on the node** resolves via `certs.d`; the ImageRepository
   scanner is a *pod*, where `localhost` is the pod, so it uses
   `saasparilla-registry:5000`. Automation may therefore rewrite tags, never
   hosts.
3. **`$imagepolicy` marker placement is load-bearing.** `:tag` on a
   Deployment's `image:` line replaces the **entire reference** with a bare
   tag — the cluster then tries to pull an image literally named `0.1.1`.
   `:tag` belongs on `newTag:` in a kustomization `images:` transformer; the
   plain form (no suffix) replaces a full reference.
4. **kind has no load balancer.** Envoy Gateway's default LoadBalancer Service
   never gets an address, so the Gateway reports
   `Programmed=False: No addresses have been assigned` with every controller
   healthy. Expose NodePort via an EnvoyProxy CR on the GatewayClass
   `parametersRef` — the one file the EKS leg swaps.
5. **Gateway API status can be stale.** A controller that stops managing an
   object leaves its last status behind: a Gateway pointed at a nonexistent
   class still reads `Programmed=True`. Check status *against the current
   spec*, never alone.
6. **`enableServiceLinks` is a footgun.** Kubernetes injects `<SERVICE>_PORT`
   Docker-link variables into every pod; a Service named `scrubber` shadowed
   the scrubber's own `SCRUBBER_PORT` config and crash-looped it.
7. **A stuck Kustomization ignores reconcile requests.** With `wait: true` it
   holds its full timeout on a rollout that cannot succeed. `flux suspend`
   then `flux resume` is the only fast way out.
8. **Migrations belong in an initContainer, not a Job.** Image automation
   rewrites the tag, a Job's pod template is immutable, and the Kustomization
   then fails with "field is immutable" on exactly the event GitOps exists for.

Corrected claim: the local twin's pods resolved the Docker-network alias
*without* the CoreDNS hosts entry this repo installs — on Docker Desktop the
node's resolver is routable. The entry is kept for determinism across Docker
flavours, and `pnpm gitops verify` now proves resolution **from inside a pod**
rather than inferring it from a container on the same network.
