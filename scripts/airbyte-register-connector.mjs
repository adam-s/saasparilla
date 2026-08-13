#!/usr/bin/env node
// airbyte-register-connector — builds connectors/source-saasparilla, loads it
// into the local kind cluster, registers it as a CUSTOM source definition,
// and (with --sync) creates the connection and runs it.
//
// This exists for the reason airbyte-setup.mjs exists: the alternative was a
// paragraph of prose in a gate file, which is neither reviewable nor
// reproducible. The M7 review found that prose pointing at a list of "four
// calls" that had never been written down anywhere.
//
// Two things here are not obvious and both cost time to discover:
//   * a custom definition needs the CONFIG api (/api/v1). The public API has
//     no endpoint for it. Both accept the same bearer token — a 401 means the
//     token expired (they are short-lived), not that the endpoint is closed.
//   * `kind` the CLI is not installed (abctl bundles the cluster, not the
//     tool), so the image goes in via `docker save | ctr images import` into
//     the node's containerd, namespace k8s.io.
//
// Usage: node scripts/airbyte-register-connector.mjs [--sync] [--tag 0.2.0]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, parseArgs } from "./lib/obs.mjs";

const args = parseArgs();
const RUN_SYNC = args.has("sync");
const IMAGE = "airbyte/source-saasparilla";
const CONNECTOR_DIR = join(ROOT, "connectors", "source-saasparilla");

/** Version comes from the connector's own pyproject, so the image tag, the
 *  Dockerfile label and the registered definition cannot drift apart — they
 *  did (M7 review: image 0.2.0 carried a 0.1.0 label). */
const TAG =
  args.get("tag") ??
  (readFileSync(join(CONNECTOR_DIR, "pyproject.toml"), "utf8").match(
    /^version = "([^"]+)"/m,
  )?.[1] ??
    null);
if (TAG === null) fail("could not read version from connectors/source-saasparilla/pyproject.toml");

const NAME = `saasparilla /query ${TAG}`;
const SOURCE_NAME = "saasparilla-query-api";
const CONNECTION_NAME = "query-api-to-analytics";
const DESTINATION_NAME = "saasparilla-analytics-postgres";
const CLUSTER = "airbyte-abctl-control-plane";

const env = readEnv();
const PUBLIC_API = env.AIRBYTE_API_BASE ?? "http://localhost:8000/api/public/v1";
const CONFIG_API = env.AIRBYTE_CONFIG_API_BASE ?? "http://localhost:8000/api/v1";

function readEnv() {
  try {
    return Object.fromEntries(
      readFileSync(join(ROOT, "pipeline", ".env"), "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "" && !line.startsWith("#"))
        .map((line) => [line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1).trim()]),
    );
  } catch {
    return {};
  }
}

function fail(message) {
  console.error(`airbyte-register-connector: ${message}`);
  process.exit(1);
}

const { execFileSync } = await import("node:child_process");
const sh = (command, argv, options = {}) => {
  try {
    return execFileSync(command, argv, { encoding: "utf8", ...options });
  } catch (error) {
    fail(`${command} ${argv.slice(0, 3).join(" ")} failed: ${String(error.stderr ?? error).slice(-300)}`);
  }
};

let token = null;
async function auth() {
  if (token !== null) return token;
  const clientId = env.AIRBYTE_CLIENT_ID ?? process.env.AIRBYTE_CLIENT_ID;
  const clientSecret = env.AIRBYTE_CLIENT_SECRET ?? process.env.AIRBYTE_CLIENT_SECRET;
  if (clientId === undefined || clientSecret === undefined)
    fail("no credentials — write pipeline/.env from `abctl local credentials`");
  const res = await fetch(`${PUBLIC_API}/applications/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_id: clientId,
      client_secret: clientSecret,
      "grant-type": "client_credentials",
    }),
  });
  if (!res.ok) fail(`token → ${res.status}`);
  token = (await res.json()).access_token;
  return token;
}

/** Walks pages until a short one. A single limit=100 read silently "finds
 *  nothing" past the hundredth item and creates a duplicate — the exact
 *  defect round 1 fixed in airbyte-setup.mjs and round 3 caught here. */
async function findByName(collection, name) {
  const PAGE = 100;
  for (let offset = 0; ; offset += PAGE) {
    const page = await call(
      PUBLIC_API,
      `/${collection}?workspaceIds=${workspaceId}&limit=${PAGE}&offset=${offset}`,
      undefined,
      { method: "GET" },
    );
    const items = page.data ?? [];
    const match = items.find((item) => item.name === name);
    if (match !== undefined) return match;
    if (items.length < PAGE) return undefined;
  }
}

async function call(base, path, body, { method = "POST" } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${await auth()}` },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(180_000),
  });
  const text = await res.text();
  if (!res.ok) fail(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  return text === "" ? {} : JSON.parse(text);
}

// 1. build + load ---------------------------------------------------------
console.log(`▸ building ${IMAGE}:${TAG}`);
sh("docker", ["build", "-q", "-t", `${IMAGE}:${TAG}`, "."], { cwd: CONNECTOR_DIR });
const labelled = sh("docker", [
  "inspect", `${IMAGE}:${TAG}`, "--format", "{{index .Config.Labels \"io.airbyte.version\"}}",
]).trim();
if (labelled !== TAG)
  fail(`the image labels itself ${labelled} but is tagged ${TAG} — fix the Dockerfile LABEL`);

console.log("▸ importing into the kind cluster's containerd");
sh("sh", ["-c", `docker save ${IMAGE}:${TAG} | docker exec -i ${CLUSTER} ctr --namespace=k8s.io images import -`]);

// 2. register -------------------------------------------------------------
const workspaceId =
  env.AIRBYTE_WORKSPACE_ID ??
  (await call(PUBLIC_API, "/workspaces", undefined, { method: "GET" })).data?.[0]?.workspaceId;
if (workspaceId === undefined) fail("no workspace — is `abctl local install` finished?");

const definitions = await call(CONFIG_API, "/source_definitions/list_for_workspace", { workspaceId });
const existing = (definitions.sourceDefinitions ?? []).find(
  (definition) => definition.dockerRepository === IMAGE && definition.dockerImageTag === TAG,
);
const definitionId =
  existing?.sourceDefinitionId ??
  (
    await call(CONFIG_API, "/source_definitions/create_custom", {
      workspaceId,
      sourceDefinition: {
        name: NAME,
        dockerRepository: IMAGE,
        dockerImageTag: TAG,
        documentationUrl: "https://docs.airbyte.com/integrations/custom-connectors",
      },
    })
  ).sourceDefinitionId;
console.log(`definition  ${definitionId} ${existing ? "(reused)" : "(created)"}`);

// 3. source + check -------------------------------------------------------
const sourceName = `${SOURCE_NAME}-${TAG.replaceAll(".", "-")}`;
let sourceId = (await findByName("sources", sourceName))?.sourceId;
if (sourceId === undefined) {
  sourceId = (
    await call(CONFIG_API, "/sources/create", {
      workspaceId,
      sourceDefinitionId: definitionId,
      name: sourceName,
      // host.docker.internal: the API runs on the HOST, the connector in the
      // cluster. `localhost` would be the connector pod itself.
      connectionConfiguration: {
        api_url: process.env.CONNECTOR_API_URL ?? "http://host.docker.internal:3001",
        start_date: process.env.CONNECTOR_START_DATE ?? "2026-07-19",
        timeout: 30,
      },
    })
  ).sourceId;
}
const checked = await call(CONFIG_API, "/sources/check_connection", { sourceId });
if (checked.status !== "succeeded")
  fail(`the connector's own check failed in-cluster: ${JSON.stringify(checked).slice(0, 300)}`);
console.log(`source      ${sourceId} (check ${checked.status})`);

// 4. connection + sync ----------------------------------------------------
const destinationId = (await findByName("destinations", DESTINATION_NAME))?.destinationId;
if (destinationId === undefined) fail(`no destination named ${DESTINATION_NAME} — run airbyte-setup first`);

const existingConnection = await findByName("connections", CONNECTION_NAME);
// A version bump creates a NEW source (the name carries the tag), and a
// connection found by name would still point at the OLD one — the script
// would then report a successful sync of the previous image. Airbyte cannot
// re-point a connection's source, so the honest move is to replace it.
// Failure between the delete and the create leaves NO connection. That is
// recoverable by re-running (the create branch is entered when none is
// found), and it is the honest trade: Airbyte cannot re-point a connection's
// source, so a bump has to replace it. Untested against a real bump — the
// label guard above means simulating one requires editing the Dockerfile.
if (existingConnection !== undefined && existingConnection.sourceId !== sourceId) {
  console.log("▸ connection points at a different source (version bump) — replacing it");
  await call(PUBLIC_API, `/connections/${existingConnection.connectionId}`, undefined, {
    method: "DELETE",
  });
}
let connectionId =
  existingConnection?.sourceId === sourceId ? existingConnection.connectionId : undefined;
if (connectionId === undefined) {
  connectionId = (
    await call(PUBLIC_API, "/connections", {
      name: CONNECTION_NAME,
      sourceId,
      destinationId,
      prefix: "raw_",
      namespaceDefinition: "destination",
      schedule: { scheduleType: "manual" },
      // Keyed on ts ALONE: /query exposes no project id and its labels
      // collide, so (ts, project) silently deduped rows away (M7 review).
      configurations: {
        streams: [
          {
            name: "daily_usage",
            syncMode: "incremental_deduped_history",
            cursorField: ["ts"],
            primaryKey: [["ts"]],
          },
        ],
      },
    })
  ).connectionId;
}
console.log(`connection  ${connectionId}`);

if (RUN_SYNC) {
  const job = await call(PUBLIC_API, "/jobs", { connectionId, jobType: "sync" });
  let status = job.status;
  const deadline = Date.now() + 15 * 60_000;
  while ((status === "pending" || status === "running") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    status = (await call(PUBLIC_API, `/jobs/${job.jobId}`, undefined, { method: "GET" })).status;
  }
  const final = await call(PUBLIC_API, `/jobs/${job.jobId}`, undefined, { method: "GET" });
  console.log(`sync        job ${final.jobId} ${final.status}, ${final.rowsSynced} rows`);
  if (final.status !== "succeeded") fail(`sync ended ${final.status}`);
}
