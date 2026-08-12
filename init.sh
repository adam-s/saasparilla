#!/usr/bin/env bash
# Session ritual entrypoint (runbook §Harness): bring the stack up, assert
# the harness, show where we are. Safe to run repeatedly.
set -euo pipefail
cd "$(dirname "$0")"

echo "== docker stack"
docker compose up -d
docker compose ps --format 'table {{.Name}}\t{{.Status}}\t{{.Ports}}'

echo "== harness"
node scripts/assert-harness.mjs

echo "== gates"
node scripts/gates.mjs status

echo "== recent commits"
git log --oneline -10 || true
