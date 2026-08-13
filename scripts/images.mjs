#!/usr/bin/env node
// pnpm images build [tag] | push [tag] | list
//
// Builds the four app images and pushes them to the local registry that stands
// in for ECR. This is the half of T10.3 a CI job owns in the real world — and
// it is deliberately the ONLY way a new version enters the cluster: nothing
// here applies a manifest or talks to Kubernetes. Flux notices the tag.
//
// TAGS ARE THE INTERFACE. Image automation compares tags, so they must sort
// the way "newer" sorts: `0.1.<n>` here, filtered by semver policy in
// clusters/local/images.yaml. `latest` would give ImagePolicy nothing to
// compare and make the running version unknowable, which is why deploy-lint
// rejects it in a manifest.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REGISTRY_PORT, ROOT, docker, run } from "./lib/toolbox.mjs";

const REGISTRY = `localhost:${REGISTRY_PORT}`;
const IMAGES = [
  { name: "saasparilla-api", dockerfile: "apps/api/Dockerfile" },
  { name: "saasparilla-web", dockerfile: "apps/web/Dockerfile" },
  { name: "saasparilla-obs-admin", dockerfile: "apps/obs-admin/Dockerfile" },
  // The scrubber's Dockerfile predates this script (M6) and takes the service
  // directory as its context, not the repo root: it is a self-contained uv
  // project with no workspace dependency to reach for.
  { name: "saasparilla-scrubber", dockerfile: "services/scrubber/Dockerfile", context: "services/scrubber" },
];

/** The default tag comes from the base kustomization's `images:` transformer
 *  — the ONE place that owns the version (automation rewrites its `newTag`
 *  lines; the Deployments' refs are pinned fallbacks the transformer
 *  overrides). An earlier version read apps.yaml and kept returning 0.1.0
 *  after the cluster had rolled to 0.1.1: when a refactor moves data, every
 *  READER moves with it, and this one had no check enumerating it. */
function tagFromManifests() {
  const kustomization = readFileSync(join(ROOT, "deploy", "base", "kustomization.yaml"), "utf8");
  const tags = [...kustomization.matchAll(/newTag:\s*"?([^\s"#]+)/g)].map((m) => m[1]);
  const distinct = [...new Set(tags)];
  if (distinct.length !== 1)
    console.log(`note: the images transformer pins ${distinct.length} distinct tags: ${distinct.join(", ")}`);
  return distinct[0] ?? "0.1.0";
}

function build(tag) {
  for (const image of IMAGES) {
    const reference = `${REGISTRY}/${image.name}:${tag}`;
    console.log(`\n▶ building ${reference}`);
    const result = docker([
      "build",
      "-f", image.dockerfile,
      "-t", reference,
      image.context ?? ".",
    ]);
    if (result.code !== 0) {
      console.error(`images: build failed for ${image.name}`);
      process.exit(1);
    }
  }
  console.log(`\nimages: built ${IMAGES.length} at :${tag}`);
}

function push(tag) {
  for (const image of IMAGES) {
    const reference = `${REGISTRY}/${image.name}:${tag}`;
    if (docker(["image", "inspect", reference], { quiet: true }).code !== 0) {
      console.error(`images: ${reference} is not built — run \`pnpm images build ${tag}\``);
      process.exit(1);
    }
    if (docker(["push", reference], { quiet: true }).code !== 0) {
      console.error(`images: push failed for ${reference} — is \`pnpm cluster up\` running?`);
      process.exit(1);
    }
    console.log(`  ok    pushed ${reference}`);
  }
  console.log(
    `\nimages: ${IMAGES.length} in the registry at :${tag}.\n` +
      "Nothing was applied to the cluster — that is Flux's job, and T10.3's point.",
  );
}

/** What the registry actually holds, asked of the registry rather than of
 *  docker's local cache — the cache lies about what a NODE can pull. */
function list() {
  for (const image of IMAGES) {
    const tags = run("curl", ["-sS", `http://${REGISTRY}/v2/${image.name}/tags/list`], {
      quiet: true,
    }).out.trim();
    console.log(`${image.name.padEnd(24)} ${tags}`);
  }
}

const [command, tagArgument] = process.argv.slice(2);
const tag = tagArgument ?? tagFromManifests();
switch (command) {
  case "build":
    build(tag);
    break;
  case "push":
    push(tag);
    break;
  case "list":
    list();
    break;
  default:
    console.log("usage: pnpm images build [tag] | push [tag] | list");
    process.exit(command === undefined ? 0 : 2);
}
