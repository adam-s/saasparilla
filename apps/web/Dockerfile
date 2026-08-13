# The web bundle behind nginx. Built from the REPO ROOT (`web` imports the
# `core` workspace package):
#
#   docker build -f apps/web/Dockerfile .
#
FROM node:24.19.0-alpine AS build
WORKDIR /repo
RUN corepack enable

# packages/core in full before the install: its `prepare` script compiles it
# during install, and a manifest alone makes that fail (see apps/api's
# Dockerfile for the long version).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core packages/core
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter web... --filter core

COPY apps/web apps/web
RUN pnpm --filter core build && pnpm --filter web build

# nginx 1.30.4 — the current stable line, looked up 2026-08-13.
FROM nginx:1.30.4-alpine
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
