#!/usr/bin/env node
// pnpm cluster up | down | status | verify | versions | exec -- <cmd>
//
// The local GitOps twin's lifecycle: a kind cluster, a registry:2 standing in
// for ECR, and (T10.2) a Gitea container standing in for GitHub. Everything
// runs in Docker — including the CLIs, which live in `deploy/toolbox` rather
// than on the maintainer's machine.
//
// THE ONE THING TO UNDERSTAND HERE is which address each participant can
// actually route to. It is the dual-listener problem from the Kafka work,
// wearing a different hat, and it bites three times:
//
//   host → cluster      `kind get kubeconfig` says 127.0.0.1:<published>
//   toolbox → cluster   that 127.0.0.1 is the TOOLBOX. Needs --internal,
//                       which says <node-container>:6443, which only resolves
//                       if the toolbox joins the kind network.
//   cluster → registry  a pod pulls via containerd on the NODE, so the node
//                       must resolve the registry's container name — hence
//                       the certs.d wiring below, not just a published port.
//
// `localhost:5000` working from your shell proves nothing about any of the
// three. That is why this file exists instead of a README section.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLUSTER = "saasparilla";
const NODE_NET = "kind"; // the network kind creates and owns
const REGISTRY = "saasparilla-registry";
const REGISTRY_PORT = 5000;
const TOOLBOX = "saasparilla-toolbox:latest";

const run = (cmd, args, { quiet = false, input } = {}) => {
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    input,
    stdio: input !== undefined ? ["pipe", "pipe", "pipe"] : quiet ? "pipe" : "inherit",
  });
  return { code: result.status ?? 1, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
};
const docker = (args, opts) => run("docker", args, opts);
const exists = (name) =>
  docker(["inspect", "--type=container", name], { quiet: true }).code === 0;
const running = (name) =>
  docker(["inspect", "-f", "{{.State.Running}}", name], { quiet: true }).out.trim() === "true";

/** Run a command inside the toolbox: repo mounted, Docker socket passed
 *  through, joined to the kind network so `--internal` addresses resolve. */
function toolbox(script, { network = true, quiet = false } = {}) {
  const args = [
    "run",
    "--rm",
    "-v",
    "/var/run/docker.sock:/var/run/docker.sock",
    "-v",
    `${ROOT}:/repo`,
    // kind writes kubeconfig to $HOME; give it a writable one that does not
    // leak into the repo.
    "-e",
    "HOME=/tmp",
  ];
  if (network && docker(["network", "inspect", NODE_NET], { quiet: true }).code === 0)
    args.push("--network", NODE_NET);
  args.push(TOOLBOX, script);
  return docker(args, { quiet });
}

/** kubectl inside the toolbox, against the cluster, via the INTERNAL address.
 *  Every cluster command goes through here — there is no host kubectl path to
 *  drift from. */
const kubectl = (argline, opts) =>
  toolbox(
    `kind get kubeconfig --name ${CLUSTER} --internal > /tmp/kubeconfig 2>/dev/null && ` +
      `KUBECONFIG=/tmp/kubeconfig kubectl ${argline}`,
    opts,
  );

function preflight() {
  if (docker(["info"], { quiet: true }).code !== 0) {
    console.error("cluster: Docker is not running.");
    process.exit(1);
  }
  if (docker(["image", "inspect", TOOLBOX], { quiet: true }).code !== 0) {
    console.log("building the toolbox image (first run)…");
    if (docker(["build", "-t", TOOLBOX, join("deploy", "toolbox")]).code !== 0) {
      console.error("cluster: toolbox build failed.");
      process.exit(1);
    }
  }
  // The Docker VM here is ~7.75 GiB. The compose stack plus a cluster plus
  // image builds does not fit comfortably, and the in-cluster-broker decision
  // (DECISIONS M9 broker-1) means the lab does not NEED compose: the cluster
  // runs its own Postgres, Redis and Redpanda. Warned rather than enforced —
  // stopping the maintainer's stack without asking is not this script's call.
  const appStack = docker(["compose", "ps", "-q"], { quiet: true }).out.trim();
  if (appStack !== "")
    console.log(
      "note: the compose stack is up. The cluster runs its OWN postgres/redis/\n" +
        "      redpanda, so `docker compose down` frees ~2 GB you will want.\n",
    );
}

/** The registry, and the wiring that makes the NODES able to pull from it.
 *  A published port is not enough: containerd runs on the node. */
function ensureRegistry() {
  if (!exists(REGISTRY)) {
    console.log(`starting ${REGISTRY} on :${REGISTRY_PORT}`);
    docker([
      "run", "-d", "--restart=always",
      "-p", `127.0.0.1:${REGISTRY_PORT}:5000`,
      "--name", REGISTRY,
      "registry:2",
    ]);
  } else if (!running(REGISTRY)) {
    docker(["start", REGISTRY]);
  }
}

const KIND_CONFIG = `kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
name: ${CLUSTER}
# config_path turns on containerd's per-registry hosts.d directory, which the
# nodes then read for the localhost:5000 mapping written after creation. This
# is the documented kind local-registry pattern; without it a pod referencing
# localhost:5000 asks the NODE's own localhost and finds nothing.
containerdConfigPatches:
  - |-
    [plugins."io.containerd.cri.v1.images".registry]
      config_path = "/etc/containerd/certs.d"
nodes:
  - role: control-plane
`;

function up() {
  preflight();
  ensureRegistry();

  const already = toolbox(`kind get clusters 2>/dev/null | grep -qx ${CLUSTER} && echo yes || echo no`, {
    network: false,
    quiet: true,
  }).out.includes("yes");

  if (!already) {
    console.log(`creating kind cluster '${CLUSTER}'…`);
    const configPath = join(ROOT, "temp", "kind-config.yaml");
    writeFileSync(configPath, KIND_CONFIG);
    const created = toolbox(
      `kind create cluster --name ${CLUSTER} --config /repo/temp/kind-config.yaml --wait 120s`,
      { network: false },
    );
    if (created.code !== 0) {
      console.error("cluster: kind create failed.");
      process.exit(1);
    }
  } else {
    console.log(`kind cluster '${CLUSTER}' already exists`);
  }

  // The registry must share the nodes' network for the name to resolve.
  if (
    docker(["network", "inspect", NODE_NET, "-f", "{{range .Containers}}{{.Name}} {{end}}"], {
      quiet: true,
    }).out.includes(REGISTRY) === false
  ) {
    console.log(`connecting ${REGISTRY} to the ${NODE_NET} network`);
    docker(["network", "connect", NODE_NET, REGISTRY], { quiet: true });
  }

  // Per-node hosts.toml: localhost:5000 on a NODE means the registry container.
  console.log("wiring containerd → registry on each node");
  const nodes = toolbox(`kind get nodes --name ${CLUSTER}`, { network: false, quiet: true }).out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("No kind nodes"));
  for (const node of nodes) {
    const dir = `/etc/containerd/certs.d/localhost:${REGISTRY_PORT}`;
    docker([
      "exec", node, "bash", "-c",
      `mkdir -p '${dir}' && printf '[host."http://${REGISTRY}:5000"]\\n' > '${dir}/hosts.toml'`,
    ], { quiet: true });
  }

  // The ConfigMap KEP-1755 defines, so tools (and humans) can discover the
  // registry rather than being told about it out of band.
  kubectl(
    `apply -f - <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: local-registry-hosting
  namespace: kube-public
data:
  localRegistryHosting.v1: |
    host: "localhost:${REGISTRY_PORT}"
    help: "https://kind.sigs.k8s.io/docs/user/local-registry/"
EOF`,
    { quiet: true },
  );

  verify();
  status();
}

/** Prove the registry path end to end, because every part of it can look
 *  right and still not work.
 *
 *  `docker push localhost:5000/...` succeeding proves only that the HOST can
 *  reach a published port. The question that matters is whether containerd ON
 *  THE NODE resolves the same name — and kind nodes cannot see the host's
 *  image cache, so a pod that starts from this tag can only have pulled it
 *  through the certs.d wiring. That makes this a real assertion rather than a
 *  smoke test.
 *
 *  Run on every `up`: the wiring is applied by this script and would otherwise
 *  be trusted rather than checked. */
function verify() {
  console.log("\nverifying the cluster can pull from the registry…");
  const tag = `localhost:${REGISTRY_PORT}/cluster-verify:1`;
  // A tiny image that is certainly not already on the node.
  if (docker(["pull", "alpine:3.22"], { quiet: true }).code !== 0) {
    console.log("  SKIP  could not pull alpine:3.22 (offline?) — registry path UNVERIFIED");
    return;
  }
  docker(["tag", "alpine:3.22", tag], { quiet: true });
  if (docker(["push", tag], { quiet: true }).code !== 0) {
    console.error("  FAIL  could not push to the registry");
    process.exit(1);
  }
  kubectl("delete pod cluster-verify --ignore-not-found", { quiet: true });
  const pod = kubectl(
    `run cluster-verify --image=${tag} --restart=Never --command -- /bin/sh -c 'echo ok'`,
    { quiet: true },
  );
  if (pod.code !== 0) {
    console.error(`  FAIL  could not create the probe pod\n${pod.out}`);
    process.exit(1);
  }
  const waited = kubectl("wait --for=jsonpath={.status.phase}=Succeeded pod/cluster-verify --timeout=90s", {
    quiet: true,
  });
  const logs = kubectl("logs cluster-verify", { quiet: true }).out.trim();
  kubectl("delete pod cluster-verify --ignore-not-found", { quiet: true });
  if (waited.code !== 0 || !logs.includes("ok")) {
    console.error(
      "  FAIL  a pod could not pull from the registry — containerd's certs.d\n" +
        "        wiring is wrong, and a published port would still have looked fine.\n" +
        waited.out,
    );
    process.exit(1);
  }
  console.log(`  ok    a pod pulled ${tag} — containerd resolves it on the node`);
}

function down() {
  console.log(`deleting kind cluster '${CLUSTER}'…`);
  toolbox(`kind delete cluster --name ${CLUSTER}`, { network: false });
  if (exists(REGISTRY)) {
    console.log(`removing ${REGISTRY}`);
    docker(["rm", "-f", REGISTRY], { quiet: true });
  }
  console.log("cluster: down. Nothing of it persists.");
}

function status() {
  const clusters = toolbox("kind get clusters 2>/dev/null || true", { network: false, quiet: true })
    .out.trim();
  console.log(`\ncluster '${CLUSTER}': ${clusters.includes(CLUSTER) ? "UP" : "not created"}`);
  console.log(
    `registry ${REGISTRY}: ${exists(REGISTRY) ? (running(REGISTRY) ? "running" : "stopped") : "absent"}`,
  );
  if (!clusters.includes(CLUSTER)) return;
  const nodes = kubectl("get nodes -o wide --no-headers", { quiet: true });
  console.log(`\nnodes:\n${nodes.out.trim()}`);
  const pods = kubectl("get pods -A --no-headers", { quiet: true }).out.trim().split("\n");
  const notReady = pods.filter((p) => p !== "" && !/\s+(Running|Completed)\s+/.test(p));
  console.log(`\npods: ${pods.length} total, ${notReady.length} not Running/Completed`);
  for (const pod of notReady.slice(0, 8)) console.log(`  ${pod}`);
}

const [command, ...rest] = process.argv.slice(2);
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
  case "verify":
    preflight();
    verify();
    break;
  case "versions":
    preflight();
    toolbox("kubectl version --client=true -o yaml | head -3; kind version; flux --version", {
      network: false,
    });
    break;
  case "exec": {
    preflight();
    const script = rest[0] === "--" ? rest.slice(1).join(" ") : rest.join(" ");
    if (script === "") {
      console.error('usage: pnpm cluster exec -- "kubectl get pods -A"');
      process.exit(2);
    }
    process.exit(kubectl(script.replace(/^kubectl\s+/, "")).code);
  }
  default:
    console.log("usage: pnpm cluster up | down | status | verify | versions | exec -- <cmd>");
    process.exit(command === undefined ? 0 : 2);
}
