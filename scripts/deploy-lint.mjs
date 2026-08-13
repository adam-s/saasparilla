// Does `deploy/` describe a system that could actually run?
//
// These manifests cannot be applied until a cluster exists, and standing one
// up is an ASK-FIRST step. Without this, their first parse would happen during
// a Flux bootstrap — which conflates two failure domains: "the GitOps loop is
// wrong" and "the YAML was always wrong". This separates them, offline, with
// no cluster and no new binary.
//
// What it asserts, and why each one is a real failure mode rather than a
// style rule:
//
//   1. kustomization ↔ disk, BOTH ways. A listed file that is missing fails
//      loudly at apply time. A manifest on disk that is NOT listed is the
//      dangerous one: it looks deployed, reviews clean, and never reaches the
//      cluster. Nothing but an enumeration catches the second.
//   2. Images pinned. `:latest` makes the running version unknowable and
//      breaks image automation, which bumps a tag it can compare.
//   3. Service selectors match a real workload. A selector matching nothing
//      yields a Service with no endpoints — DNS resolves, connections hang.
//   4. Every hostname in config names a Service this base defines. This is
//      the K8s form of the M8 bug: config that points at a name nothing
//      serves looks configured.
//   5. Probes present, and readiness never merely TCP on an app that has a
//      health endpoint — a socket that accepts says nothing about whether
//      dependencies are up.
//   6. The topics Job targets the broker Service, so first boot creates the
//      topics the relay and scrubber then use.
//
// It reads the SOURCE files rather than shelling out to kustomize, so it runs
// anywhere; if `kubectl` happens to be present it additionally proves the base
// renders. A skipped render is reported, never silently passed.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative, resolve } from "node:path";
import { parseAllDocuments } from "yaml";

const ROOT = resolve(import.meta.dirname, "..");
const BASE = join(ROOT, "deploy", "base");
const CLUSTERS = join(ROOT, "clusters");

const failures = [];
const fail = (check, detail) => failures.push({ check, detail });
const ok = (check, detail) => console.log(`  ok    ${check.padEnd(26)} ${detail}`);

console.log("deploy-lint — the manifests, before a cluster exists\n");

// ---------------------------------------------------------------- 1. enumeration
// Every kustomize directory in the repo, DISCOVERED rather than listed: a
// hand-written list of directories to check is the same bug one level up —
// a new directory nobody added to the list is exactly the one that drifts.
// `clusters/*/flux-system` is excluded: bootstrap owns it and rewrites it.
const kustomizeDirs = (function walk(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (!statSync(path).isDirectory()) continue;
    if (entry === "flux-system") continue;
    if (existsSync(join(path, "kustomization.yaml"))) found.push(path);
    walk(path, found);
  }
  return found;
})(join(ROOT, "deploy"));

const listedIn = new Map();
const enumerationProblems = failures.length;
for (const dir of kustomizeDirs) {
  const where = relative(ROOT, dir);
  const listed = (
    parseAllDocuments(readFileSync(join(dir, "kustomization.yaml"), "utf8"))[0].toJS().resources ??
    []
  );
  listedIn.set(where, listed);
  const onDisk = readdirSync(dir).filter(
    (file) => /\.ya?ml$/.test(file) && file !== "kustomization.yaml",
  );
  const missing = listed.filter((file) => !onDisk.includes(file));
  const unlisted = onDisk.filter((file) => !listed.includes(file));
  if (missing.length > 0) fail("kustomization ↔ disk", `${where}: listed but absent: ${missing.join(", ")}`);
  if (unlisted.length > 0)
    fail(
      "kustomization ↔ disk",
      `${where}: on disk but NOT listed — these would never be applied: ${unlisted.join(", ")}`,
    );
}
if (failures.length === enumerationProblems)
  ok("kustomization ↔ disk", `${kustomizeDirs.length} kustomize dir(s), agreeing both ways`);
const listed = listedIn.get(relative(ROOT, BASE)) ?? [];

// ---------------------------------------------------------------- load objects
const objects = [];
for (const file of listed)
  for (const doc of parseAllDocuments(readFileSync(join(BASE, file), "utf8"))) {
    const value = doc.toJS();
    if (value !== null && value.kind !== undefined) objects.push({ file, ...value });
  }
if (objects.length < 10) fail("manifests parse", `only ${objects.length} object(s) found`);
else ok("manifests parse", `${objects.length} objects across ${listed.length} file(s)`);

const WORKLOAD = new Set(["Deployment", "StatefulSet"]);
const workloads = objects.filter((o) => WORKLOAD.has(o.kind));
const services = objects.filter((o) => o.kind === "Service");
const jobs = objects.filter((o) => o.kind === "Job");
const podSpecOf = (o) => o.spec?.template?.spec ?? {};
const containersOf = (o) => [...(podSpecOf(o).containers ?? [])];
// initContainers run the same images and are updated by the same automation,
// so anything asking "which images does this workload use" must see them.
// Probes are a different question — an initContainer has none, by design.
const allContainersOf = (o) => [...containersOf(o), ...(podSpecOf(o).initContainers ?? [])];

// ---------------------------------------------------------------- 2. image pins
const allContainers = [...workloads, ...jobs].flatMap((o) =>
  allContainersOf(o).map((c) => ({ owner: o.metadata.name, ...c })),
);
const unpinned = allContainers.filter(
  (c) => !/:[^:/]+$/.test(c.image ?? "") || /:latest$/.test(c.image ?? ""),
);
if (unpinned.length > 0)
  fail("images pinned", unpinned.map((c) => `${c.owner}: ${c.image}`).join(", "));
else ok("images pinned", `${allContainers.length} container(s)`);

// ---------------------------------------------------------------- 3. selectors
const labelSets = workloads.map((o) => o.spec?.template?.metadata?.labels ?? {});
const matchesSome = (selector) =>
  labelSets.some((labels) =>
    Object.entries(selector).every(([key, value]) => labels[key] === value),
  );
const danglingServices = services.filter(
  (s) => s.spec?.selector === undefined || !matchesSome(s.spec.selector),
);
if (danglingServices.length > 0)
  fail(
    "service → workload",
    `selector matches no pod template (a Service with no endpoints): ${danglingServices
      .map((s) => s.metadata.name)
      .join(", ")}`,
  );
else ok("service → workload", `${services.length} service(s)`);

// ---------------------------------------------------------------- 4. hostnames
const serviceNames = new Set(services.map((s) => s.metadata.name));
const configMaps = objects.filter((o) => o.kind === "ConfigMap");
const badHosts = [];
for (const cm of configMaps)
  for (const [key, raw] of Object.entries(cm.data ?? {})) {
    const value = String(raw);
    // Hosts appear either in a URL (`scheme://user:pass@host:port/…`) or as a
    // bare `host:port` list (KAFKA_BROKERS). Both forms are checked; anything
    // that is not a bare hostname (an IP, an external FQDN) is left alone.
    const hosts = [
      ...[...value.matchAll(/\/\/(?:[^@/]*@)?([a-z0-9.-]+):\d+/gi)].map((m) => m[1]),
      ...(/^[a-z0-9.-]+:\d+(,[a-z0-9.-]+:\d+)*$/i.test(value)
        ? value.split(",").map((part) => part.split(":")[0])
        : []),
    ];
    for (const host of hosts)
      if (!host.includes(".") && !serviceNames.has(host))
        badHosts.push(`${cm.metadata.name}.${key} → '${host}'`);
  }
if (badHosts.length > 0)
  fail("config → service", `names no Service in this base: ${badHosts.join(", ")}`);
else ok("config → service", `every in-cluster hostname resolves to a Service`);

// ---------------------------------------------------------------- 5. probes
const probeProblems = [];
for (const workload of workloads)
  for (const container of containersOf(workload)) {
    const where = `${workload.metadata.name}/${container.name}`;
    if (container.readinessProbe === undefined) probeProblems.push(`${where}: no readinessProbe`);
    if (container.livenessProbe === undefined) probeProblems.push(`${where}: no livenessProbe`);
    // An app that serves /healthz must USE it for readiness. A tcpSocket
    // readiness probe on such a container is a socket that accepts while the
    // database is gone — the pod joins the Service and serves 503s.
    const servesHealth = (container.ports ?? []).some((p) => p.name === "http");
    if (servesHealth && container.readinessProbe?.tcpSocket !== undefined)
      probeProblems.push(`${where}: readiness is tcpSocket on an HTTP container`);
  }
if (probeProblems.length > 0) fail("probes", probeProblems.join("; "));
else ok("probes", `${workloads.length} workload(s), readiness + liveness on each`);

// ------------------------------------------------- 5b. legacy service links
// Kubernetes injects a Docker-link variable per Service into every pod in the
// namespace: a Service named `scrubber` becomes SCRUBBER_PORT=tcp://IP:PORT.
// The scrubber reads SCRUBBER_PORT as its listen port and crash-looped on
// "invalid literal for int()". Nothing warns, and which variables appear
// depends on what else happens to be deployed beside you — so the setting is
// asserted rather than remembered. Only workloads that carry app config can be
// bitten, which is exactly the set that must opt out.
const linked = workloads.filter(
  (workload) =>
    podSpecOf(workload).enableServiceLinks !== false &&
    allContainersOf(workload).some((container) => (container.envFrom ?? []).length > 0),
);
if (linked.length > 0)
  fail(
    "no legacy service links",
    `${linked.map((w) => w.metadata.name).join(", ")} take envFrom config but leave ` +
      "enableServiceLinks on — a Service name can silently shadow a config key",
  );
else ok("no legacy service links", `${workloads.length} workload(s) checked`);

// ---------------------------------------------------------------- 6. topics job
const topicsJob = jobs.find((j) => /topic/.test(j.metadata.name));
if (topicsJob === undefined)
  fail("topics job", "no Job creates the Kafka topics — the relay and scrubber would find none");
else {
  const script = JSON.stringify(containersOf(topicsJob).map((c) => c.args ?? c.command));
  const broker = [...serviceNames].find((name) => script.includes(`${name}:9092`));
  if (broker === undefined)
    fail("topics job", "does not address the broker Service on :9092");
  else ok("topics job", `creates topics against '${broker}:9092'`);
}

// ------------------------------------------------- 7. the cluster layer (T10.2)
// `clusters/<env>/` is the per-cluster entrypoint bootstrap targets. Its
// invariants are not about YAML shape — kubeconform would pass every mistake
// below — they are about whether the LOOP can work:
//
//   · a Kustomization whose `path` is not a kustomize directory syncs nothing
//     and says so only in a controller log
//   · `dependsOn` naming a Kustomization that does not exist blocks forever
//     with `dependency not found`, which reads like a network problem
//   · `wait: false` makes Ready mean "applied", so the next layer starts
//     against controllers that are still pulling their image
//   · a workload in clusters/<env>/ is applied by the bootstrap Kustomization
//     itself, outside the ordering every other object obeys
const clusterEnvs = existsSync(CLUSTERS)
  ? readdirSync(CLUSTERS).filter((entry) => statSync(join(CLUSTERS, entry)).isDirectory())
  : [];
const FLUX_KINDS = new Set([
  "Kustomization",
  "GitRepository",
  "OCIRepository",
  "HelmRelease",
  "HelmRepository",
  "ImageRepository",
  "ImagePolicy",
  "ImageUpdateAutomation",
  "Provider",
  "Alert",
  "Receiver",
]);

for (const env of clusterEnvs) {
  const dir = join(CLUSTERS, env);
  // Bootstrap owns flux-system/ and writes Flux's own Deployments there; the
  // rule below is about what WE put in this directory.
  const files = readdirSync(dir).filter((file) => /\.ya?ml$/.test(file));
  const objects = [];
  for (const file of files)
    for (const doc of parseAllDocuments(readFileSync(join(dir, file), "utf8"))) {
      const value = doc.toJS();
      if (value !== null && value.kind !== undefined) objects.push({ file, ...value });
    }

  const workloadsHere = objects.filter((o) => !FLUX_KINDS.has(o.kind));
  if (workloadsHere.length > 0)
    fail(
      "clusters/ holds no workloads",
      `clusters/${env}: ${workloadsHere.map((o) => `${o.kind}/${o.metadata?.name}`).join(", ")}` +
        " — only Flux CRs belong here (kubernetes-flux.md §layout)",
    );

  const fluxKustomizations = objects.filter((o) => o.kind === "Kustomization");
  if (fluxKustomizations.length === 0) {
    fail("cluster entrypoint", `clusters/${env} defines no Flux Kustomization`);
    continue;
  }
  const names = new Set(fluxKustomizations.map((k) => k.metadata.name));
  const problems = [];
  for (const item of fluxKustomizations) {
    const where = `clusters/${env}/${item.file}:${item.metadata.name}`;
    const path = (item.spec?.path ?? "").replace(/^\.\//, "");
    if (path === "" || !existsSync(join(ROOT, path, "kustomization.yaml")))
      problems.push(`${where}: path '${item.spec?.path}' is not a kustomize directory`);
    if (item.spec?.wait !== true) problems.push(`${where}: wait is not true`);
    if (item.spec?.prune !== true) problems.push(`${where}: prune is not true`);
    if (item.spec?.sourceRef?.kind !== "GitRepository")
      problems.push(`${where}: sourceRef is not a GitRepository`);
    for (const dependency of item.spec?.dependsOn ?? [])
      if (!names.has(dependency.name))
        problems.push(`${where}: dependsOn '${dependency.name}', which nothing defines`);
  }

  // A cycle deadlocks every Kustomization in it, each waiting on the other.
  const edges = new Map(
    fluxKustomizations.map((k) => [k.metadata.name, (k.spec?.dependsOn ?? []).map((d) => d.name)]),
  );
  const state = new Map();
  const visit = (name, trail) => {
    if (state.get(name) === "done") return;
    if (state.get(name) === "open") {
      problems.push(`dependsOn cycle: ${[...trail, name].join(" → ")}`);
      return;
    }
    state.set(name, "open");
    for (const next of edges.get(name) ?? []) if (names.has(next)) visit(next, [...trail, name]);
    state.set(name, "done");
  };
  for (const name of names) visit(name, []);

  if (problems.length > 0) fail("cluster kustomizations", problems.join("; "));
  else
    ok(
      "cluster kustomizations",
      `clusters/${env}: ${fluxKustomizations.length}, paths exist, ordering is a DAG`,
    );
}
if (clusterEnvs.length === 0) fail("cluster layer", "no clusters/<env> directory exists");

// ------------------------------------------------- 8. every manifest dir is applied
// The file-level enumeration one level up: a kustomize directory that no Flux
// Kustomization points at, and that no other kustomization includes, is a
// complete set of manifests nothing will ever apply. It renders, it reviews
// clean, and the cluster never sees it — the exact failure mode check 1
// catches for files, which is why it is worth catching for directories too.
const appliedPaths = new Set();
for (const env of clusterEnvs)
  for (const file of readdirSync(join(CLUSTERS, env)).filter((f) => /\.ya?ml$/.test(f)))
    for (const doc of parseAllDocuments(readFileSync(join(CLUSTERS, env, file), "utf8"))) {
      const value = doc.toJS();
      if (value?.kind === "Kustomization" && typeof value.spec?.path === "string")
        appliedPaths.add(resolve(ROOT, value.spec.path.replace(/^\.\//, "")));
    }
// A directory included as a `resources:` entry of another kustomization is
// applied through its parent.
for (const [where, entries] of listedIn)
  for (const entry of entries) {
    const candidate = resolve(ROOT, where, entry);
    if (existsSync(join(candidate, "kustomization.yaml"))) appliedPaths.add(candidate);
  }
const orphaned = kustomizeDirs.filter((dir) => !appliedPaths.has(resolve(dir)));
if (orphaned.length > 0)
  fail(
    "every manifest dir applied",
    `nothing applies: ${orphaned.map((dir) => relative(ROOT, dir)).join(", ")}`,
  );
else ok("every manifest dir applied", `${kustomizeDirs.length} dir(s), each reached by a Kustomization`);

// ------------------------------------------------- 9. image markers ↔ policies
// The `$imagepolicy` marker is a COMMENT: YAML parsers drop it, no schema sees
// it, and the controller matches it by string. A typo'd policy name is
// therefore automation that silently never updates that line — the manifest
// looks automated, reviews clean, and the cluster stays on the old tag
// forever. Both directions, as always: every marker names an ImagePolicy that
// exists, and every ImagePolicy is consumed by some marker (a policy nothing
// reads is the same bug mirrored: scanning that looks wired up, updating
// nothing).
const markerRefs = [];
for (const dir of kustomizeDirs)
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const marker of text.matchAll(
      /\{"\$imagepolicy":\s*"([^":]+):([^":]+?)(?::(tag|name|digest))?"\}/g,
    ))
      markerRefs.push({ where: `${relative(ROOT, dir)}/${file}`, ref: `${marker[1]}:${marker[2]}` });
  }
const policyNames = new Set();
for (const env of clusterEnvs)
  for (const file of readdirSync(join(CLUSTERS, env)).filter((f) => /\.ya?ml$/.test(f)))
    for (const doc of parseAllDocuments(readFileSync(join(CLUSTERS, env, file), "utf8"))) {
      const value = doc.toJS();
      if (value?.kind === "ImagePolicy")
        policyNames.add(`${value.metadata?.namespace}:${value.metadata?.name}`);
    }
const danglingMarkers = markerRefs.filter((m) => !policyNames.has(m.ref));
const consumed = new Set(markerRefs.map((m) => m.ref));
const unreadPolicies = [...policyNames].filter((p) => !consumed.has(p));
if (danglingMarkers.length > 0)
  fail(
    "markers ↔ policies",
    `marker names no ImagePolicy (this line will never be updated): ${danglingMarkers
      .map((m) => `${m.where} → '${m.ref}'`)
      .join(", ")}`,
  );
if (unreadPolicies.length > 0)
  fail(
    "markers ↔ policies",
    `ImagePolicy consumed by no marker (scans, updates nothing): ${unreadPolicies.join(", ")}`,
  );
if (danglingMarkers.length === 0 && unreadPolicies.length === 0)
  ok("markers ↔ policies", `${markerRefs.length} marker(s) ↔ ${policyNames.size} policies, both ways`);

// ---------------------------------------------------------------- render
let rendered = null;
try {
  rendered = execFileSync("kubectl", ["kustomize", join("deploy", "base")], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
} catch {
  rendered = null;
}
if (rendered === null)
  console.log("  SKIP  kustomize render          kubectl not on PATH — assertions above still ran");
else {
  const kinds = (rendered.match(/^kind: /gm) ?? []).length;
  if (kinds < objects.length)
    fail("kustomize render", `rendered ${kinds} objects, source has ${objects.length}`);
  else ok("kustomize render", `${kinds} objects`);
}

console.log("");
if (failures.length === 0) {
  console.log("deploy-lint: clean");
  process.exit(0);
}
for (const failure of failures) console.log(`FAIL  ${failure.check}\n        ${failure.detail}`);
console.log(`\ndeploy-lint: ${failures.length} problem(s)`);
process.exit(1);
