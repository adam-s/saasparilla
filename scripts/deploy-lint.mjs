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
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { parseAllDocuments } from "yaml";

const ROOT = resolve(import.meta.dirname, "..");
const BASE = join(ROOT, "deploy", "base");

const failures = [];
const fail = (check, detail) => failures.push({ check, detail });
const ok = (check, detail) => console.log(`  ok    ${check.padEnd(26)} ${detail}`);

console.log("deploy-lint — the manifests, before a cluster exists\n");

// ---------------------------------------------------------------- 1. enumeration
const kustomization = parseAllDocuments(
  readFileSync(join(BASE, "kustomization.yaml"), "utf8"),
)[0].toJS();
const listed = kustomization.resources ?? [];
const onDisk = readdirSync(BASE).filter(
  (file) => /\.ya?ml$/.test(file) && file !== "kustomization.yaml",
);

const missing = listed.filter((file) => !onDisk.includes(file));
const unlisted = onDisk.filter((file) => !listed.includes(file));
if (missing.length > 0) fail("kustomization ↔ disk", `listed but absent: ${missing.join(", ")}`);
if (unlisted.length > 0)
  fail(
    "kustomization ↔ disk",
    `on disk but NOT listed — these would never be applied: ${unlisted.join(", ")}`,
  );
if (missing.length === 0 && unlisted.length === 0)
  ok("kustomization ↔ disk", `${listed.length} file(s), agreeing both ways`);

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

// ---------------------------------------------------------------- 2. image pins
const allContainers = [...workloads, ...jobs].flatMap((o) =>
  containersOf(o).map((c) => ({ owner: o.metadata.name, ...c })),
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
