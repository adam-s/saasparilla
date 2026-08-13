# Claude Code conventions — quick reference

Authoritative source is the official docs; this file exists so we don't reinvent
formats. Re-fetch if anything here misbehaves.

- Skills: https://code.claude.com/docs/en/skills
- Hooks: https://code.claude.com/docs/en/hooks
- Sub-agents: https://code.claude.com/docs/en/sub-agents
- Settings: https://code.claude.com/docs/en/settings · JSON Schema:
  https://json.schemastore.org/claude-code-settings.json
- Examples: https://github.com/anthropics/skills

## Skills — `.agents/skills/<name>/SKILL.md`

Canonical home is `.agents/skills/`; `.claude/skills` is a symlink to it (create
the symlink when the first skill lands — never a real directory). Frontmatter
requires `name` + `description` (keyword-matched for auto-discovery — front-load
trigger phrases). Useful optional keys: `allowed-tools`,
`disable-model-invocation`, `context: fork` + `agent`, `model`, `effort`,
`paths` (auto-load on matching file globs). Long material goes in sibling
`reference.md` / `examples.md` / `scripts/`, lazy-loaded.

## Hooks — in `.claude/settings.json`, not separate files

`hooks` key maps event → matcher → hook list. Types: `command`, `http`,
`prompt`, `agent`. Events: `PreToolUse`, `PostToolUse`, `SessionStart`,
`CwdChanged`, `FileChanged`, `UserPromptSubmit`, `Stop`. Referenced scripts live
in `.claude/hooks/`. Hooks are how automated behaviors stick — prose in a skill
or memory cannot make anything run deterministically.

## Sub-agents — `.claude/agents/<name>.md`

Frontmatter: `name`, `description`, `tools` / `disallowedTools`, `model`,
`maxTurns`, `isolation: worktree`, `permissionMode`; body is the system prompt.
Use a custom agent only for recurring delegation; one-offs use inline `Agent`
calls.

## Settings

`.claude/settings.json` (committed) / `settings.local.json` (gitignored).
Precedence, higher wins: user `~/.claude/settings.json` → project → project
local → org/managed. Keys: `permissions.allow/deny`, `env`, `hooks`, `model`,
`effort`.

## This repo

Root `AGENTS.md` is canonical (cross-agent); root `CLAUDE.md` is a thin
`@AGENTS.md` import. **Every file here and `AGENTS.md` stays ≤ 100 lines.**
`.claude/` holds `settings.json`, `rules/`, and the `skills` symlink into
`.agents/skills/` (perf-verify, obs-verify, stress-test). Add pieces only
when they earn their place.
