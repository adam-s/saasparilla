// The container-side of the cluster lifecycle, shared by `pnpm cluster` and
// `pnpm gitops`.
//
// Everything the local GitOps twin needs — kubectl, kind, flux, git — lives in
// `deploy/toolbox`, never on the host (DECISIONS `M9 T10.2a`). Both scripts
// drive it, so the mount set, the network join and the kubeconfig fetch are
// defined ONCE here: two copies would drift on the first flag either one needs.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CLUSTER = "saasparilla";
export const NODE_NET = "kind"; // the network kind creates and owns
export const REGISTRY = "saasparilla-registry";
export const REGISTRY_PORT = 5000;
export const TOOLBOX = "saasparilla-toolbox:latest";

export const run = (cmd, args, { quiet = false, input, env } = {}) => {
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    input,
    env: env === undefined ? process.env : { ...process.env, ...env },
    stdio: input !== undefined ? ["pipe", "pipe", "pipe"] : quiet ? "pipe" : "inherit",
  });
  return { code: result.status ?? 1, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
};
export const docker = (args, opts) => run("docker", args, opts);
export const exists = (name) =>
  docker(["inspect", "--type=container", name], { quiet: true }).code === 0;
export const running = (name) =>
  docker(["inspect", "-f", "{{.State.Running}}", name], { quiet: true }).out.trim() === "true";
/** A container's address ON THE KIND NETWORK — the one the nodes can route to,
 *  which is never 127.0.0.1 and never the published port. */
export const addressOn = (name, network = NODE_NET) =>
  docker(
    ["inspect", "-f", `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, name],
    { quiet: true },
  ).out.trim();

/** Run a command inside the toolbox: repo mounted, Docker socket passed
 *  through, joined to the kind network so `--internal` addresses resolve. */
export function toolbox(script, { network = true, quiet = false, env = {} } = {}) {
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
  for (const [key, value] of Object.entries(env)) args.push("-e", `${key}=${value}`);
  if (network && docker(["network", "inspect", NODE_NET], { quiet: true }).code === 0)
    args.push("--network", NODE_NET);
  args.push(TOOLBOX, script);
  return docker(args, { quiet });
}

/** The one line that makes a toolbox command talk to the cluster: `--internal`
 *  rewrites the server address from 127.0.0.1:<published> (which inside a
 *  container is the CONTAINER) to <node>:6443, which resolves only because the
 *  toolbox joined the kind network. */
export const KUBECONFIG_FETCH =
  `kind get kubeconfig --name ${CLUSTER} --internal > /tmp/kubeconfig 2>/dev/null && ` +
  `export KUBECONFIG=/tmp/kubeconfig && `;

/** kubectl inside the toolbox, against the cluster, via the INTERNAL address.
 *  Every cluster command goes through here — there is no host kubectl path to
 *  drift from. */
export const kubectl = (argline, opts) => toolbox(`${KUBECONFIG_FETCH}kubectl ${argline}`, opts);

export function preflight() {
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
}

/** The Docker VM here is ~7.75 GiB. The compose stack plus a cluster plus
 *  image builds does not fit comfortably, and the in-cluster-broker decision
 *  (DECISIONS M9 broker-1) means the lab does not NEED compose: the cluster
 *  runs its own Postgres, Redis and Redpanda. Warned rather than enforced —
 *  stopping the maintainer's stack without asking is not this script's call.
 *
 *  Called from the human-facing verbs (`up`, `status`) only, NOT from
 *  preflight: `cluster exec`'s stdout is parsed by drills and callers, and a
 *  note printed above every result forced a `tail -n +N` on every consumer —
 *  advisory text on a machine-read channel is its own kind of bug. */
export function noteComposeStack() {
  const appStack = docker(["compose", "ps", "-q"], { quiet: true }).out.trim();
  if (appStack !== "")
    console.log(
      "note: the compose stack is up. The cluster runs its OWN postgres/redis/\n" +
        "      redpanda, so `docker compose down` frees ~2 GB you will want.\n",
    );
}

/** Wait for a predicate, polling. Returns true if it went true in time.
 *  Sleeps in a subprocess because a Node script has no blocking sleep and a
 *  busy loop on a memory-tight VM competes with the thing being waited for. */
export function waitFor(label, predicate, { timeoutSeconds = 120, everySeconds = 2 } = {}) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  process.stdout.write(`waiting for ${label}…`);
  for (;;) {
    if (predicate()) {
      process.stdout.write(" ok\n");
      return true;
    }
    if (Date.now() > deadline) {
      process.stdout.write(` TIMEOUT after ${timeoutSeconds}s\n`);
      return false;
    }
    process.stdout.write(".");
    spawnSync("sleep", [String(everySeconds)]);
  }
}
