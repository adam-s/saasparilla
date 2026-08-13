# The API image. Built from the REPO ROOT, not from this directory:
#
#   docker build -f apps/api/Dockerfile .
#
# because `api` depends on the `core` workspace package, and a build context of
# apps/api cannot see packages/core. `pnpm images build` does this for you.
#
# Node 24.19.0 (current LTS line, looked up 2026-08-13) — the same major the
# repo develops on, so "works locally" and "works in the cluster" are the same
# runtime rather than two.
FROM node:24.19.0-alpine AS build
WORKDIR /repo
RUN corepack enable

# Manifests, the lockfile, and ALL of packages/core before installing. Not
# tidiness: `core`'s `prepare` script compiles it, pnpm runs prepare during
# install, and with only the manifest present that fails with
# "TS5058: The specified path does not exist: 'tsconfig.build.json'".
# `--ignore-scripts` would dodge it and break @confluentinc/kafka-javascript,
# whose install script fetches the prebuilt native binding.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core packages/core
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter api... --filter core

# The app's own source last, so an edit here reuses every layer above.
COPY apps/api apps/api
RUN pnpm --filter core build && pnpm --filter api build

# `pnpm deploy` is the documented Docker path: it produces a SELF-CONTAINED
# directory — the package's files plus a real node_modules, workspace
# dependencies copied in rather than symlinked — so the runtime stage needs no
# store, no workspace root and no lockfile.
#
# `--legacy` is required, not decorative: pnpm 10 restricts `deploy` to
# workspaces with `inject-workspace-packages=true` so it can derive a dedicated
# lockfile, and --legacy (v10.2.1+) opts out of both. Two other routes were
# tried and rejected — `pnpm install --prod` re-runs `core`'s prepare with
# typescript already pruned ("sh: tsc: not found"), and `pnpm prune --prod`
# does not support recursive execution in a monorepo at all.
RUN pnpm --filter api deploy --legacy --prod /out

FROM node:24.19.0-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /out /app

# Never root. The node image ships a `node` user (uid 1000); nothing here
# writes to the filesystem at runtime.
USER node

EXPOSE 3001
# `node dist/main.js` rather than `pnpm start`: one process, so SIGTERM reaches
# Nest's shutdown hooks instead of a package manager that would swallow it —
# and terminus' graceful shutdown is what makes the readiness probe honest
# during a rolling update.
CMD ["node", "dist/main.js"]
