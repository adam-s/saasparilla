# saasparilla

An engineering-intelligence platform that measures the maintainer's own Claude
Code usage: session transcripts and hook events in, metrics out, dashboards and
an LLM digest on top. TypeScript · NestJS · React · Postgres · Redis/BullMQ ·
Kafka · Airbyte · Dagster · Python · K8s/Flux.

Private, and built as interview prep — but built for real, because the point is
being able to re-derive it at a whiteboard rather than to have shipped it.

## Run it

```sh
./init.sh          # stack up, database migrated, harness asserted
pnpm ci-local      # the gate CI runs — starts its own services
```

`pnpm ci-local` is the one to trust before pushing. `pnpm check` is a subset and
will pass on a machine that is quietly lending the test suite a broker.

## Privacy

This measures **real** Claude Code sessions, so nothing transcript-derived is
ever committed: no fixture captured from `~/.claude`, no real project name, no
session title. `pnpm privacy` enforces it on every `pnpm check`, enumerating the
real names from disk rather than from a hand-written list; `pnpm privacy:history`
scans every blob in every commit before a branch's first push.

## Where things are

| | |
| --- | --- |
| Instructions for coding agents | [AGENTS.md](AGENTS.md) — the canonical rules |
| What to build, and why | [docs/product/](docs/product/), from `00` |
| How it is built | [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) |
| CI, and every boundary interface | [docs/ci.md](docs/ci.md) §As built |
| Branch protection, as code | [.github/rulesets/](.github/rulesets/) |
| What is done | `pnpm gates` — a gate flips only on evidence on disk |

Everything above is a pointer. Nothing in this file is the source of truth for
anything, deliberately: a README that restates the rules is a second copy to
keep true, and it is always the copy that goes stale.
