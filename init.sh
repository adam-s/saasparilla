#!/usr/bin/env bash
# Session ritual entrypoint (runbook §Harness): bring the stack up, assert
# the harness, show where we are. Safe to run repeatedly.
set -euo pipefail
cd "$(dirname "$0")"

echo "== docker stack"
docker compose up -d
docker compose ps --format 'table {{.Name}}\t{{.Status}}\t{{.Ports}}'

# Migrate every session: M6's dev API ran against a database missing a
# migration and every relay job failed — a failure only the live stack could
# show, because every test migrates its own database. Idempotent, so cheap.
echo "== migrate"
for _ in $(seq 1 30); do
  docker compose exec -T postgres pg_isready -U saas -q 2>/dev/null && break
  sleep 1
done
pnpm --silent migrate

echo "== harness"
node scripts/assert-harness.mjs

echo "== gates"
node scripts/gates.mjs status

echo "== recent commits"
git log --oneline -10 || true
