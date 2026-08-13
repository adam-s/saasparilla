# deploy/ — what runs in a cluster (T10.1, T10.2)

Two layers, split the way [docs/kubernetes-flux.md](../docs/kubernetes-flux.md)
§layout splits them:

| Directory | Holds | Applied by |
| --- | --- | --- |
| `base/` | the four apps + their stateful dependencies | `apps` (T10.3) |
| `infrastructure/controllers/` | operators and their CRDs (Envoy Gateway) | `infra-controllers` |
| `infrastructure/configs/` | the CRs those operators consume, and the namespace | `infra-configs` |
| `toolbox/` | kubectl + kind + flux in an image, so none are on the host | — |

The Flux `Kustomization` CRs that apply them live in
[clusters/local/](../clusters/local), which holds **no workloads** — it is the
per-cluster entrypoint `flux bootstrap` targets, and `dependsOn` there is what
orders the layers. `pnpm gitops up` stands the whole loop up; `pnpm gitops
verify` asserts it.

Validate it without a cluster:

```sh
pnpm deploy-lint     # also runs inside pnpm check
kubectl kustomize deploy/base   # the render, if you want to read it
```

## What is here, and why

| File | Holds |
| --- | --- |
| `config.yaml` | ConfigMap of in-cluster wiring + a lab-only Secret |
| `data.yaml` | Postgres, Redis, Redpanda — the stateful dependencies |
| `topics.yaml` | the Job that creates the Kafka topics |
| `apps.yaml` | api, web, obs-admin, scrubber |

**The broker is in-cluster** (DECISIONS `M9 broker-1`). `IMPLEMENTATION.md`
§T10.1 puts the scrubber in this base, the scrubber is a Kafka *consumer*, so a
base without a broker does not run. Pointing it at the host's compose broker
was rejected: it breaks the property the exercise exists to demonstrate — that
swapping Gitea→GitHub and registry:2→ECR changes *nothing else*.

**Topics are created by a Job**, mirroring compose's `redpanda-init`. Partition
count is an infrastructure decision — raising it later re-shuffles
key→partition for keys already in flight — and an app that creates its own
topics hides that from review. The Job is idempotent because Flux will re-apply
it, and a permanently-failing Job holds a Kustomization not-Ready forever.

**Ingest is off** (`INGEST_ENABLED=false`). The scanner reads
`~/.claude/projects` — the maintainer's real transcripts. A cluster has no such
directory and must never be given one. Left on, it would sweep an empty path
and look perfectly healthy.

## The probes are not symmetric, on purpose

A probe is worth only what its endpoint reports:

- **api** `/healthz` is terminus: 200 iff *both* Postgres and Redis answer. That
  is a **readiness** probe — take me out of the Service while my dependencies
  are down. As liveness it would be actively harmful: a brief Postgres wobble
  would restart every API pod at once, converting a recoverable dependency blip
  into an outage. Liveness here is a TCP socket: *is this still a server*.
- **scrubber** `/healthz` reports the **consumer's** state, not the web
  server's. Its own module docstring says an HTTP layer that can answer while
  consumption is dead "would be a liveness probe that lies", and that
  restarting the pod is the correct response. So both probes use it.
- **web / obs-admin** are static bundles behind nginx. No dependency exists for
  a readiness probe to check, so both probes are the same shallow GET.

`deploy-lint` enforces the trap in this: a container that serves HTTP may not
use a `tcpSocket` readiness probe, because a socket that accepts while the
database is gone puts the pod into the Service to serve 503s.

## What deploy-lint checks that a schema validator would not

Kubeconform and friends check *shape*. These check *agreement*:

- the kustomization and the directory match **both ways**, in every kustomize
  directory it *discovers* — a file on disk that nobody lists looks deployed,
  reviews clean, and never reaches the cluster; a hand-written list of
  directories to check has that same bug one level up
- every Service selector matches a real pod template (else: DNS resolves,
  connections hang, no endpoints)
- every hostname in the ConfigMap names a Service this base defines — the
  cluster form of config that points at something nothing serves
- images are pinned, because `:latest` makes the running version unknowable and
  gives image automation no tag to compare
- and for `clusters/<env>/`: each Kustomization's `path` is a real kustomize
  directory, `dependsOn` names something that exists, the ordering graph is a
  DAG, `prune`/`wait` are on, and no workload is parked there. Without `wait`,
  Ready means *applied* — and configs would race the CRDs they need

## How a new version gets here (T10.3)

```sh
pnpm images build 0.1.1 && pnpm images push 0.1.1
```

…and then nothing. `ImageRepository` scans the registry, `ImagePolicy` picks
the newest `0.1.x`, `ImageUpdateAutomation` commits the tag to Gitea, and the
`apps` Kustomization rolls it out. No kubectl, no `flux` command, no manifest
applied by hand — the tag appearing in a registry is the whole trigger.
`pnpm gitops pull` brings the bot's commit back into this working tree.

The version lives in ONE place: the base `kustomization.yaml`'s `images:`
transformer, whose `newTag:` lines carry the `# {"$imagepolicy":
"flux-system:<app>:tag"}` markers. NOT on the Deployments' `image:` lines — a
`:tag` marker there replaces the whole reference with a bare tag, which is the
mistake that shipped once and is now a deploy-lint check (`markers ↔
policies`, both directions: a typo'd marker never updates; a policy no marker
reads scans for nothing). The `:tag` form matters because the manifests
address the registry as `localhost:5000` (**containerd on the node** resolves
that through `certs.d`) while the scanner is a pod addressing
`saasparilla-registry:5000`. Two names for one registry, each correct in its
own plane — so automation rewrites the tag and never the host.
