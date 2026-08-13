#!/usr/bin/env node
// airbyte-setup — creates (or re-finds) the Postgres→Postgres connection that
// lands the app schema in `analytics.raw_*`. Idempotent: run it as many times
// as you like, it converges on one source, one destination, one connection.
//
// This exists because the alternative is a paragraph of UI instructions. A
// connection clicked together in the browser is not reviewable, not
// reproducible on a fresh `abctl local install`, and not something a reader
// can diff — the config below IS the documentation of what was configured.
//
// Credentials come from `abctl local credentials` via pipeline/.env (which is
// gitignored — they are local-instance secrets, and a local secret in git is
// still a secret in git).
//
// The CUSTOM connector (connectors/source-saasparilla) is registered by
// `node scripts/airbyte-register-connector.mjs` — a custom definition needs
// the CONFIG api (/api/v1), which this script does not otherwise touch.
//
// Usage: node scripts/airbyte-setup.mjs [--sync] [--json]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, parseArgs } from "./lib/obs.mjs";

const args = parseArgs();
const RUN_SYNC = args.has("sync");
const AS_JSON = args.has("json");

const env = readEnv();
const API = env.AIRBYTE_API_BASE ?? "http://localhost:8000/api/public/v1";

// The app's Postgres runs on the HOST; Airbyte runs in a kind cluster. The
// host is `host.docker.internal` from in there — `localhost` would be the
// connector pod itself, which is the single most common local-Airbyte
// mistake and produces a "connection refused" that looks like a dead
// database.
const PG = {
  host: process.env.AIRBYTE_PG_HOST ?? "host.docker.internal",
  port: Number(process.env.AIRBYTE_PG_PORT ?? 5434),
  database: process.env.AIRBYTE_PG_DATABASE ?? "saasparilla",
  username: process.env.AIRBYTE_PG_USER ?? "saas",
  password: process.env.AIRBYTE_PG_PASSWORD ?? "saas",
};

const SOURCE_NAME = "saasparilla-app-postgres";
const DESTINATION_NAME = "saasparilla-analytics-postgres";
const CONNECTION_NAME = "app-to-analytics";

/** The streams, their cursors and their keys — the whole point of the phase.
 *  incremental_deduped_history = cursor + primary key: "just keep the table
 *  correct". Append alone would duplicate on every at-least-once redelivery;
 *  full refresh would re-read 68k rows to learn nothing. */
const STREAMS = [
  { name: "sessions", syncMode: "incremental_deduped_history", cursorField: ["ended_at"], primaryKey: [["id"]] },
  { name: "tool_calls", syncMode: "incremental_deduped_history", cursorField: ["started_at"], primaryKey: [["id"]] },
];

function readEnv() {
  try {
    const text = readFileSync(join(ROOT, "pipeline", ".env"), "utf8");
    return Object.fromEntries(
      text
        .split("\n")
        .filter((line) => line.trim() !== "" && !line.startsWith("#"))
        .map((line) => {
          const at = line.indexOf("=");
          return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
        }),
    );
  } catch {
    return {};
  }
}

let token = null;
async function auth() {
  if (token !== null) return token;
  const clientId = env.AIRBYTE_CLIENT_ID ?? process.env.AIRBYTE_CLIENT_ID;
  const clientSecret = env.AIRBYTE_CLIENT_SECRET ?? process.env.AIRBYTE_CLIENT_SECRET;
  if (clientId === undefined || clientSecret === undefined)
    fail("no Airbyte credentials — write pipeline/.env from `abctl local credentials`");
  const res = await api("/applications/token", {
    method: "POST",
    body: { client_id: clientId, client_secret: clientSecret, "grant-type": "client_credentials" },
    anonymous: true,
  });
  token = res.access_token;
  return token;
}

async function api(path, { method = "GET", body, anonymous = false } = {}) {
  const headers = { "content-type": "application/json" };
  if (!anonymous) headers.authorization = `Bearer ${await auth()}`;
  const res = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  const text = await res.text();
  if (!res.ok) fail(`${method} ${path} → ${res.status}: ${text.slice(0, 400)}`);
  return text === "" ? {} : JSON.parse(text);
}

const fail = (message) => {
  console.error(`airbyte-setup: ${message}`);
  process.exit(1);
};

/** Find-or-create by NAME. Airbyte has no upsert, and creating a second
 *  identically-named source on every run is how a local instance ends up with
 *  nine of everything and a sync you cannot attribute. */
async function findOrCreate(collection, name, create) {
  // PAGINATED: a single limit=100 page silently "finds nothing" past the
  // hundredth item and creates a duplicate — defeating the convergence this
  // function exists for (M7 review). Walk until a short page.
  const PAGE = 100;
  let offset = 0;
  for (;;) {
    const page = await api(
      `/${collection}?workspaceIds=${workspaceId}&limit=${PAGE}&offset=${offset}`,
    );
    const items = page.data ?? [];
    const match = items.find((item) => item.name === name);
    if (match !== undefined) return { ...match, reused: true };
    if (items.length < PAGE) break;
    offset += PAGE;
  }
  return { ...(await api(`/${collection}`, { method: "POST", body: create() })), reused: false };
}

const workspaces = await (async () => api("/workspaces"))();
const workspaceId = workspaces.data?.[0]?.workspaceId;
if (workspaceId === undefined) fail("no workspace — is `abctl local install` finished?");

const source = await findOrCreate("sources", SOURCE_NAME, () => ({
  name: SOURCE_NAME,
  workspaceId,
  configuration: {
    sourceType: "postgres",
    ...PG,
    schemas: ["public"],
    ssl_mode: { mode: "disable" },
    // Standard, not Xmin/CDC: the streams below name their own cursor
    // fields, which is the "incremental + dedup on a business column"
    // shape the phase is about. CDC is the other lesson (it catches
    // deletes) and needs a replication slot we do not want on a dev box.
    replication_method: { method: "Standard" },
    tunnel_method: { tunnel_method: "NO_TUNNEL" },
  },
}));

const destination = await findOrCreate("destinations", DESTINATION_NAME, () => ({
  name: DESTINATION_NAME,
  workspaceId,
  configuration: {
    destinationType: "postgres",
    ...PG,
    // Same database, different schema: the warehouse copy lives beside the
    // app's tables so the mart SQL can be compared against the source in one
    // query. A separate database would be the production shape.
    schema: "analytics",
    ssl_mode: { mode: "disable" },
    tunnel_method: { tunnel_method: "NO_TUNNEL" },
  },
}));

const connection = await findOrCreate("connections", CONNECTION_NAME, () => ({
  name: CONNECTION_NAME,
  sourceId: source.sourceId,
  destinationId: destination.destinationId,
  // `raw_` so the landed tables are visibly the warehouse's copy, not the
  // app's tables; the marts read one or the other by config.
  prefix: "raw_",
  namespaceDefinition: "destination",
  // Manual: Dagster is the scheduler. Two schedulers on one pipeline is how
  // you get a sync racing the mart that reads it.
  schedule: { scheduleType: "manual" },
  configurations: { streams: STREAMS },
}));

// Read the connection BACK rather than reporting what we asked for: on a
// reused connection the local STREAMS constant is what this script wanted,
// not what the instance is configured with, and the acceptance asserts the
// sync mode from this. A connection someone re-pointed at full_refresh in the
// UI must be visible here, not papered over by our own request body.
const live = await api(`/connections/${connection.connectionId}`);
const summary = {
  workspaceId,
  sourceId: source.sourceId,
  destinationId: destination.destinationId,
  connectionId: connection.connectionId,
  streams: (live.configurations?.streams ?? []).map((stream) => ({
    name: stream.name,
    syncMode: stream.syncMode,
    cursorField: stream.cursorField,
    primaryKey: stream.primaryKey,
  })),
  reused: {
    source: source.reused,
    destination: destination.reused,
    connection: connection.reused,
  },
};

if (RUN_SYNC) {
  const job = await api("/jobs", {
    method: "POST",
    body: { connectionId: connection.connectionId, jobType: "sync" },
  });
  let status = job.status;
  const deadline = Date.now() + 15 * 60_000;
  while ((status === "pending" || status === "running") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    status = (await api(`/jobs/${job.jobId}`)).status;
  }
  const final = await api(`/jobs/${job.jobId}`);
  summary.sync = { jobId: final.jobId, status: final.status, rowsSynced: final.rowsSynced };
  if (final.status !== "succeeded") fail(`sync ${final.jobId} ended ${final.status}`);
}

if (AS_JSON) console.log(JSON.stringify(summary, null, 2));
else {
  console.log(`workspace   ${workspaceId}`);
  console.log(`source      ${source.sourceId} ${source.reused ? "(reused)" : "(created)"}`);
  console.log(`destination ${destination.destinationId} ${destination.reused ? "(reused)" : "(created)"}`);
  console.log(`connection  ${connection.connectionId} ${connection.reused ? "(reused)" : "(created)"}`);
  if (summary.sync !== undefined)
    console.log(`sync        job ${summary.sync.jobId} ${summary.sync.status}, ${summary.sync.rowsSynced} rows`);
}
