#!/usr/bin/env node
// pnpm gitops up | down | status | push | pull | verify
//
// T10.2: the credential-free GitOps loop. A Gitea container is the git server
// (the GitHub stand-in), `flux bootstrap gitea` is the REAL bootstrap code
// path — it creates the repo, commits Flux's own manifests and configures the
// cluster to sync from them — and nothing is installed on the host.
//
// THE PROBLEM THIS FILE EXISTS TO SOLVE is one name resolving in two planes.
// The git URL Flux commits is read by two very different clients:
//
//   the toolbox       a container on the `kind` docker network → Docker's own
//                     DNS resolves container names and aliases
//   source-controller a POD → asks CoreDNS, which forwards to the NODE's
//                     /etc/resolv.conf — and what that points at is a
//                     property of the Docker flavour, not of Kubernetes
//
// So `docker run --network kind curl https://saasparilla-gitea:3000` succeeding
// proves nothing about the cluster; it exercises only the first plane. On this
// machine the second plane happens to work unaided: Docker Desktop gives the
// node `nameserver 192.168.65.254`, a routable address that answers for
// container names, and a drill that deleted the hosts block below found pods
// still resolving the git server (over IPv6, at that). A node whose resolver
// is container-local instead — Docker's embedded 127.0.0.11 is one — cannot be
// reached from a pod at all, and the same repo would fail there.
//
// That is why `up` does BOTH: it pins the name in CoreDNS so the answer is one
// deterministic IPv4 address on every flavour, and it ASSERTS resolution from
// inside a pod rather than inferring it from the toolbox. The assumption that
// holds on the author's laptop and breaks on a contributor's is exactly the
// one worth a check.
//
// Same lesson as the Kafka dual-listener and the registry certs.d wiring: the
// ADVERTISED address is the one that has to be routable, from wherever the
// thing reading it happens to run.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CLUSTER,
  KUBECONFIG_FETCH,
  NODE_NET,
  REGISTRY,
  REGISTRY_PORT,
  ROOT,
  addressOn,
  docker,
  exists,
  kubectl,
  noteComposeStack,
  preflight,
  run,
  running,
  toolbox,
  waitFor,
} from "./lib/toolbox.mjs";

const GITEA = "saasparilla-gitea";
// Looked up 2026-08-13 from Docker Hub's tag API, per AGENTS.md §Conventions.
const GITEA_IMAGE = "gitea/gitea:1.27.1";
// The one name both planes must resolve. `.local` rather than a bare label so
// it can never collide with a Kubernetes Service name.
const GITEA_HOST = "gitea.saasparilla.local";
const GITEA_PORT = 3000;
const GITEA_PUBLISHED = 3030; // host → UI only; nothing in-cluster uses it
const OWNER = "flux";
const REPO = "saasparilla";
const FLUX_PATH = "clusters/local";

const TEMP = join(ROOT, "temp");
const CREDS = join(TEMP, "gitea-credentials.json"); // temp/ is gitignored
const TLS = join(TEMP, "gitea-tls");
const CERT = join(TLS, "cert.pem");
const KEY = join(TLS, "key.pem");
const CERT_IN_TOOLBOX = "/repo/temp/gitea-tls/cert.pem";

const url = `https://localhost:${GITEA_PUBLISHED}`;
const inClusterUrl = `https://${GITEA_HOST}:${GITEA_PORT}`;
const die = (message) => {
  console.error(`gitops: ${message}`);
  process.exit(1);
};

/** The git server speaks TLS, and that is a REQUIREMENT rather than polish.
 *  `flux bootstrap` clones with basic auth, and its git client refuses to send
 *  basic auth over plain HTTP — "basic auth cannot be sent over HTTP", with no
 *  flag to override. So a lab git server on http:// cannot be bootstrapped at
 *  all, which is worth knowing before building one.
 *
 *  Self-signed, and its own CA: one cert, three names — the in-cluster alias
 *  the pods use, and localhost/127.0.0.1 so the host can push to the published
 *  port without disabling verification anywhere. Key and cert live in
 *  gitignored temp/, regenerated whenever they are missing. */
function ensureCert() {
  if (existsSync(CERT) && existsSync(KEY)) return;
  mkdirSync(TLS, { recursive: true });
  const result = run("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365",
    "-keyout", KEY, "-out", CERT,
    "-subj", `/CN=${GITEA_HOST}`,
    "-addext", `subjectAltName=DNS:${GITEA_HOST},DNS:localhost,IP:127.0.0.1`,
  ], { quiet: true });
  if (result.code !== 0) die(`could not generate a TLS cert:\n${result.out}`);
  // Gitea runs as uid 1000 and must read the key; the directory is gitignored
  // and never leaves this machine.
  run("chmod", ["644", KEY], { quiet: true });
  console.log(`  ok    self-signed cert for ${GITEA_HOST} (temp/gitea-tls/)`);
}

/** curl from the HOST against the published port. Enough to drive Gitea's
 *  API; deliberately NOT enough to conclude anything about the cluster. */
function api(method, path, { body, auth } = {}) {
  const args = ["-sS", "--cacert", CERT, "-X", method, "-H", "Content-Type: application/json"];
  if (auth !== undefined) args.push("-u", auth);
  if (body !== undefined) args.push("-d", JSON.stringify(body));
  args.push(`${url}${path}`);
  const result = run("curl", [...args, "-w", "\\n%{http_code}"], { quiet: true });
  const lines = result.out.trim().split("\n");
  const status = Number(lines.pop());
  const text = lines.join("\n");
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status, text, json };
}

/** A lab password, generated per install and written to gitignored temp/.
 *  Nothing tracked ever holds it — which is also why `pnpm privacy` has no
 *  exemption to grant here. */
function credentials() {
  if (existsSync(CREDS)) return JSON.parse(readFileSync(CREDS, "utf8"));
  mkdirSync(TEMP, { recursive: true });
  const password = `lab-${[...crypto.getRandomValues(new Uint8Array(12))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
  const value = { username: OWNER, password, email: `${OWNER}@saasparilla.local` };
  writeFileSync(CREDS, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  return value;
}

function ensureGitea() {
  const creds = credentials();
  ensureCert();
  if (!exists(GITEA)) {
    console.log(`starting ${GITEA} (${GITEA_IMAGE})`);
    const created = docker([
      "run", "-d", "--name", GITEA,
      "--network", NODE_NET,
      // The alias is what makes ONE url work from the toolbox; CoreDNS below
      // is what makes the same url work from a pod.
      "--network-alias", GITEA_HOST,
      "-p", `127.0.0.1:${GITEA_PUBLISHED}:${GITEA_PORT}`,
      // No volume: the git server is disposable, like the cluster. What is
      // durable lives in the maintainer's real repo, which is the point.
      "-v", `${TLS}:/certs:ro`,
      "-e", "GITEA__security__INSTALL_LOCK=true",
      "-e", "GITEA__server__PROTOCOL=https",
      "-e", "GITEA__server__CERT_FILE=/certs/cert.pem",
      "-e", "GITEA__server__KEY_FILE=/certs/key.pem",
      // ROOT_URL is the address Gitea PUBLISHES (clone buttons, webhooks). It
      // must be the in-cluster name for the same reason Kafka's advertised
      // listener must be: it is consumed elsewhere.
      "-e", `GITEA__server__ROOT_URL=${inClusterUrl}/`,
      "-e", "GITEA__server__DISABLE_SSH=true",
      "-e", "GITEA__service__DISABLE_REGISTRATION=true",
      "-e", "GITEA__repository__DEFAULT_BRANCH=main",
      GITEA_IMAGE,
    ]);
    if (created.code !== 0) die("could not start Gitea");
  } else if (!running(GITEA)) {
    docker(["start", GITEA]);
  }

  if (!waitFor("gitea", () => api("GET", "/api/healthz").status === 200, { timeoutSeconds: 180 }))
    die("Gitea never became healthy");

  // Idempotent: create the admin on first run, reset the password afterwards
  // so a regenerated credentials file still opens the door.
  const listed = docker(["exec", "-u", "git", GITEA, "gitea", "admin", "user", "list"], {
    quiet: true,
  }).out;
  const verb = new RegExp(`\\b${OWNER}\\b`).test(listed) ? "change-password" : "create";
  const result = docker(
    [
      "exec", "-u", "git", GITEA, "gitea", "admin", "user", verb,
      "--username", creds.username, "--password", creds.password,
      ...(verb === "create" ? ["--email", creds.email, "--admin"] : []),
      "--must-change-password=false",
    ],
    { quiet: true },
  );
  if (result.code !== 0) die(`gitea admin user ${verb} failed:\n${result.out}`);
  console.log(`  ok    gitea admin '${creds.username}' (password in temp/gitea-credentials.json)`);
  return creds;
}

/** A fresh token per bootstrap. Gitea shows a token's value exactly once, so
 *  the old one is deleted rather than guessed at. It lands in an env var and
 *  never in a tracked file or in .git/config.
 *
 *  ONLY bootstrap calls this. An earlier version minted here on every push and
 *  broke the cluster: deleting `flux-bootstrap` revokes the credential Flux
 *  put in its own source secret, and source-controller starts answering
 *  "authentication required: Failed to authenticate user" — a failure that
 *  looks like a git server problem and is entirely self-inflicted. Pushes
 *  authenticate as the lab admin instead. */
function mintToken(creds) {
  const auth = `${creds.username}:${creds.password}`;
  // A unique name per bootstrap, and the old one is never revoked. Rotating
  // in place has a window: source-controller can be mid-reconcile holding the
  // credential being deleted, and its failure ("authentication required")
  // arrives while the new secret is already applied — a self-inflicted
  // outage that reads as a git server fault. The stale tokens live in a
  // container `pnpm gitops down` deletes.
  const name = `flux-bootstrap-${[...crypto.getRandomValues(new Uint8Array(4))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
  const created = api("POST", `/api/v1/users/${creds.username}/tokens`, {
    auth,
    body: { name, scopes: ["write:repository", "write:user"] },
  });
  if (created.status !== 201 || created.json?.sha1 === undefined)
    die(`could not mint a token (HTTP ${created.status}): ${created.text}`);
  console.log("  ok    minted a Gitea token for bootstrap");
  return created.json.sha1;
}

/** The repo Flux will bootstrap into, created BEFORE the push so the working
 *  tree's history is what Flux finds — bootstrap into an empty repo would
 *  produce a repo containing Flux and nothing else, and the whole exercise is
 *  that the cluster syncs from THIS repo. Public, because a lab on 127.0.0.1
 *  needs no auth to read, and an anonymous clone is one fewer place a token
 *  can be written down. */
function ensureRepo(creds) {
  const auth = `${creds.username}:${creds.password}`;
  if (api("GET", `/api/v1/repos/${OWNER}/${REPO}`, { auth }).status !== 200) {
    const created = api("POST", "/api/v1/user/repos", {
      auth,
      body: { name: REPO, private: false, default_branch: "main", auto_init: false },
    });
    if (created.status !== 201) die(`could not create the repo: ${created.text}`);
  }
  push();
}

/** Push the working branch to Gitea as `main` — this is the human half of the
 *  loop, standing in for `git push origin`. Credentials are passed inline so
 *  they are never persisted: `git remote add` with them in the URL would write
 *  them into .git/config, which no privacy check reads. */
function push({ quiet = false } = {}) {
  const creds = credentials();
  const remote = `https://${creds.username}:${creds.password}@localhost:${GITEA_PUBLISHED}/${OWNER}/${REPO}.git`;
  const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { quiet: true }).out.trim();
  // Trust the lab CA for this command only: `sslVerify=false` would also
  // accept a wrong certificate, and the point of the SANs is that nothing
  // here needs verification turned off.
  const result = run("git", ["-c", `http.sslCAInfo=${CERT}`, "push", "--force", remote, "HEAD:refs/heads/main"], { quiet: true });
  if (result.code !== 0) die(`git push to Gitea failed:\n${result.out.replaceAll(token, "***")}`);
  if (!quiet) console.log(`  ok    pushed ${branch} → gitea/${OWNER}/${REPO} main`);
}

/** Pin the git server's name in the CLUSTER's DNS.
 *
 *  Pods resolve through CoreDNS, which forwards to the node's resolv.conf.
 *  Whether that reaches a resolver knowing Docker's container names depends on
 *  the Docker flavour: here it does (Docker Desktop hands the node a routable
 *  192.168.65.254), and a drill confirmed pods resolve the alias with this
 *  block removed. A node pointed at a container-local resolver instead cannot
 *  do that from a pod at all.
 *
 *  So this is determinism rather than repair: one hosts entry, one IPv4
 *  answer, the same on every flavour — and `verify` proves it from inside a
 *  pod instead of assuming it. `fallthrough` matters: without it CoreDNS
 *  answers NXDOMAIN for every other name it would have resolved. */
function teachClusterDns() {
  // Two names, two planes. The git server is read by source-controller; the
  // REGISTRY is read by image-reflector-controller — both pods, neither able
  // to use `localhost:5000`, which on the node means the registry and in a pod
  // means the pod. The manifests keep `localhost:5000` because containerd on
  // the NODE resolves it through certs.d; the scanner uses the name below.
  const hosts = [
    [addressOn(GITEA), GITEA_HOST],
    [addressOn(REGISTRY), REGISTRY],
  ];
  const address = hosts[0][0];
  if (address === "") die(`${GITEA} has no address on the ${NODE_NET} network`);
  if (hosts[1][0] === "") die(`${REGISTRY} has no address on the ${NODE_NET} network`);

  const corefile = kubectl(
    "-n kube-system get configmap coredns -o jsonpath='{.data.Corefile}'",
    { quiet: true },
  ).out.trim();
  if (!corefile.includes("ready")) die(`could not read the CoreDNS Corefile:\n${corefile}`);

  // Re-runnable: strip any block this script wrote before adding the current
  // address, so a Gitea container that came back on a new IP is corrected
  // rather than shadowed by a stale entry.
  const entries = hosts.map(([ip, name]) => `        ${ip} ${name}`).join("\n");
  const block = `    hosts {\n${entries}\n        fallthrough\n    }`;
  const stripped = corefile.replace(/ {4}hosts \{[\s\S]*?\n {4}\}\n/g, "");
  const patched = stripped.replace(/^(\s*ready\s*)$/m, `$1\n${block}`);
  if (!patched.includes(GITEA_HOST)) die("could not splice a hosts block into the Corefile");

  const manifest = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "coredns", namespace: "kube-system" },
    data: { Corefile: patched },
  };
  writeFileSync(join(TEMP, "coredns.yaml"), JSON.stringify(manifest));
  if (kubectl("apply -f /repo/temp/coredns.yaml", { quiet: true }).code !== 0)
    die("could not apply the patched CoreDNS ConfigMap");
  kubectl("-n kube-system rollout restart deployment coredns", { quiet: true });
  kubectl("-n kube-system rollout status deployment coredns --timeout=90s", { quiet: true });
  for (const [ip, name] of hosts)
    console.log(`  ok    CoreDNS resolves ${name} → ${ip} (pods, not just containers)`);
}

function bootstrap(token) {
  console.log("\nflux bootstrap gitea — the real bootstrap path, no cloud account\n");
  const result = toolbox(
    `${KUBECONFIG_FETCH}flux bootstrap gitea` +
      ` --hostname=${inClusterUrl}` +
      // --ca-file teaches BOTH readers of that URL: the CLI cloning now, and
      // (through the flux-system secret it writes) source-controller
      // reconciling for as long as the cluster lives.
      ` --ca-file=${CERT_IN_TOOLBOX}` +
      ` --owner=${OWNER} --repository=${REPO} --branch=main --path=${FLUX_PATH}` +
      " --personal --private=false --token-auth" +
      // T10.3 needs these two; bootstrapping them now means image automation
      // is a commit away rather than a re-bootstrap.
      " --components-extra=image-reflector-controller,image-automation-controller",
    { env: { GITEA_TOKEN: token } },
  );
  if (result.code !== 0) die("flux bootstrap failed");
}

/** Bring Flux's own commits home. Bootstrap (and, in T10.3, image automation)
 *  writes to the GITEA copy; a working tree that never pulls them back is a
 *  repo that has quietly forked from what the cluster is running. */
function pull() {
  const remote = `https://localhost:${GITEA_PUBLISHED}/${OWNER}/${REPO}.git`;
  const fetched = run("git", ["-c", `http.sslCAInfo=${CERT}`, "fetch", remote, "main"], {
    quiet: true,
  });
  if (fetched.code !== 0) die(`could not fetch from Gitea:\n${fetched.out}`);
  const merged = run("git", ["merge", "--ff-only", "FETCH_HEAD"], { quiet: true });
  if (merged.code !== 0) {
    console.log("  note  Gitea's main is not a fast-forward of this branch:");
    console.log(`        ${merged.out.trim().split("\n")[0]}`);
    return;
  }
  console.log(`  ok    ${merged.out.trim().split("\n")[0]}`);
}

/** Does a POD resolve the git server, and to the address we pinned?
 *
 *  The toolbox answering is not evidence: it is a container on the Docker
 *  network, served by a different resolver than any pod. This runs a throwaway
 *  pod — pulling from the local registry, so it also re-exercises that path —
 *  and requires the answer to be the address CoreDNS was taught. An answer
 *  from somewhere else (an IPv6 record via the node's upstream, say) means the
 *  hosts block is not in effect, which is a working cluster today and a broken
 *  one on the next machine. */
function verifyPodDns() {
  const expected = addressOn(GITEA);
  kubectl("-n default delete pod dnsprobe --ignore-not-found", { quiet: true });
  const probe = kubectl(
    `-n default run dnsprobe --restart=Never --attach --rm --quiet ` +
      `--image=localhost:${REGISTRY_PORT}/cluster-verify:1 --command -- ` +
      `getent ahostsv4 ${GITEA_HOST}`,
    { quiet: true },
  );
  kubectl("-n default delete pod dnsprobe --ignore-not-found", { quiet: true });
  if (!probe.out.includes(expected))
    die(
      `a pod does not resolve ${GITEA_HOST} to ${expected} — the answer was:\n` +
        `        ${probe.out.trim().split("\n").slice(0, 3).join("\n        ") || "(nothing)"}`,
    );
  console.log(`  ok    pod dns           ${GITEA_HOST} → ${expected}, from inside the cluster`);
}

/** The assertion. Not "did bootstrap exit 0" — it did that with the wrong DNS
 *  too — but "is the cluster reconciling from that URL right now". */
function verify() {
  verifyPodDns();
  const sources = kubectl("-n flux-system get gitrepository flux-system -o json", { quiet: true });
  if (sources.code !== 0) die("no GitRepository named flux-system — bootstrap has not run");
  const source = JSON.parse(sources.out);
  const ready = (source.status?.conditions ?? []).find((c) => c.type === "Ready");
  const sourceUrl = source.spec?.url ?? "";
  console.log(`\nGitRepository flux-system → ${sourceUrl}`);
  if (ready?.status !== "True")
    die(
      "the cluster cannot pull from the git server it was bootstrapped against.\n" +
        `        ${ready?.message ?? "no Ready condition yet"}\n` +
        "        If this says 'no such host', CoreDNS has not been taught the alias:\n" +
        "        the toolbox resolves it via Docker's DNS, a pod cannot.",
    );
  console.log(`  ok    Ready — ${ready.message}`);

  const kustomizations = JSON.parse(
    kubectl("-n flux-system get kustomizations -o json", { quiet: true }).out,
  ).items;
  let failed = 0;
  for (const item of kustomizations) {
    const condition = (item.status?.conditions ?? []).find((c) => c.type === "Ready");
    const mark = condition?.status === "True" ? "ok  " : "FAIL";
    if (condition?.status !== "True") failed += 1;
    console.log(`  ${mark}  ${item.metadata.name.padEnd(18)} ${condition?.message ?? "no status"}`);
  }
  if (kustomizations.length === 0) die("no Kustomizations exist");
  if (failed > 0) process.exit(1);

  // A Ready Kustomization means the objects were APPLIED and their health
  // checks passed — it does not mean the ingress works. Envoy Gateway install
  // succeeded while the Gateway sat Programmed=False for want of an address,
  // with nothing in Flux's status hinting at it, so the infrastructure layer
  // is asserted on its own terms: is there an edge, and did the routes attach?
  // READ THESE STATUSES WITH SUSPICION. Gateway API status is written by the
  // controller that manages the object — and when an object stops being
  // managed, the last status is simply LEFT BEHIND. Point a Gateway at a
  // GatewayClass that does not exist and it keeps reporting Programmed=True;
  // point an HTTPRoute at a Gateway that does not exist and its status still
  // names the old parent as Accepted. Both were observed here. So every check
  // below compares the status against the CURRENT spec rather than trusting
  // a condition on its own.
  const gateway = JSON.parse(
    kubectl("-n saasparilla get gateway edge -o json", { quiet: true }).out || "null",
  );
  if (gateway === null) die("Gateway 'edge' does not exist");
  const classes = JSON.parse(
    kubectl("get gatewayclasses -o json", { quiet: true }).out || '{"items":[]}',
  ).items;
  const gatewayClass = classes.find((c) => c.metadata.name === gateway.spec?.gatewayClassName);
  const accepted = (gatewayClass?.status?.conditions ?? []).find((c) => c.type === "Accepted");
  if (accepted?.status !== "True")
    die(
      `Gateway 'edge' names GatewayClass '${gateway.spec?.gatewayClassName}', which ` +
        `${gatewayClass === undefined ? "does not exist" : "is not Accepted"} — any Programmed ` +
        "condition on the Gateway is stale, not current",
    );
  const programmed = (gateway.status?.conditions ?? []).find((c) => c.type === "Programmed");
  if (programmed?.status !== "True")
    die(`Gateway 'edge' is not Programmed: ${programmed?.message ?? "no condition yet"}`);
  const address = gateway.status.addresses?.[0]?.value ?? "?";
  console.log(`  ok    gateway edge      Programmed by class '${gatewayClass.metadata.name}', ${address}`);

  const routes = JSON.parse(
    kubectl("-n saasparilla get httproutes -o json", { quiet: true }).out || '{"items":[]}',
  ).items;
  // Accepted, and accepted by the parent the SPEC currently names. Not
  // ResolvedRefs: the backends are Services the apps Kustomization creates, so
  // until T10.3 builds those images a route is correctly attached and
  // correctly unresolvable.
  const unattached = routes.filter((route) => {
    const wanted = new Set((route.spec?.parentRefs ?? []).map((ref) => ref.name));
    return !(route.status?.parents ?? []).some(
      (parent) =>
        wanted.has(parent.parentRef?.name) &&
        (parent.conditions ?? []).some((c) => c.type === "Accepted" && c.status === "True"),
    );
  });
  if (unattached.length > 0)
    die(
      "HTTPRoute(s) not accepted by the parent their spec names: " +
        unattached.map((r) => r.metadata.name).join(", "),
    );
  console.log(`  ok    httproutes        ${routes.length} attached to the edge listener`);

  console.log(`\ngitops: ${kustomizations.length} Kustomization(s) Ready, syncing from ${sourceUrl}`);
}

function status() {
  console.log(`gitea ${GITEA}: ${exists(GITEA) ? (running(GITEA) ? "running" : "stopped") : "absent"}`);
  if (running(GITEA)) console.log(`  UI    ${url}  (in-cluster: ${inClusterUrl})`);
  const flux = kubectl("-n flux-system get pods --no-headers", { quiet: true });
  console.log(flux.code === 0 ? `\nflux-system:\n${flux.out.trim()}` : "\nflux: not installed");
}

function up() {
  preflight();
  noteComposeStack();
  if (!toolbox(`kind get clusters 2>/dev/null | grep -qx ${CLUSTER} && echo yes`, {
    network: false,
    quiet: true,
  }).out.includes("yes"))
    die("no cluster — run `pnpm cluster up` first");

  const creds = ensureGitea();
  ensureRepo(creds);
  teachClusterDns();
  bootstrap(mintToken(creds));
  pull();
  verify();
}

function down() {
  if (exists(GITEA)) {
    docker(["rm", "-f", GITEA], { quiet: true });
    console.log(`removed ${GITEA}`);
  }
  console.log("gitops: down. The cluster (and Flux on it) is `pnpm cluster down`.");
}

const [command] = process.argv.slice(2);
switch (command) {
  case "up":
    up();
    break;
  case "down":
    down();
    break;
  case "status":
    preflight();
    status();
    break;
  case "push":
    preflight();
    push();
    kubectl("-n flux-system annotate gitrepository flux-system reconcile.fluxcd.io/requestedAt=now --overwrite", { quiet: true });
    console.log("  ok    asked flux-system to reconcile now");
    break;
  case "pull":
    pull();
    break;
  case "verify":
    preflight();
    verify();
    break;
  default:
    console.log("usage: pnpm gitops up | down | status | push | pull | verify");
    process.exit(command === undefined ? 0 : 2);
}
