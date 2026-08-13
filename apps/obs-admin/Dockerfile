# The obs-admin bundle behind nginx. Built from the REPO ROOT:
#
#   docker build -f apps/obs-admin/Dockerfile .
#
FROM node:24.19.0-alpine AS build
WORKDIR /repo
RUN corepack enable

# packages/core in full before the install: its `prepare` script compiles it
# during install, and a manifest alone makes that fail (see apps/api's
# Dockerfile for the long version).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core packages/core
COPY apps/obs-admin/package.json apps/obs-admin/
RUN pnpm install --frozen-lockfile --filter obs-admin... --filter core

COPY apps/obs-admin apps/obs-admin
# The `@budgets` alias in tsconfig.app.json and vite.config.ts resolves to
# ../../perf/budgets.json — "the one budget file every layer reads"
# (AGENTS.md §Layout). Without it here the build fails with TS2307 rather than
# silently shipping different thresholds than the stress runs assert, which is
# the right failure but only if the file is a build input on purpose.
COPY perf perf
RUN pnpm --filter core build && pnpm --filter obs-admin build

FROM nginx:1.30.4-alpine
COPY --from=build /repo/apps/obs-admin/dist /usr/share/nginx/html
COPY apps/obs-admin/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
