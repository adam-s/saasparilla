# UI — making agent-built dashboards good, by construction

Researched 2026-08-12 against primary sources (GitHub API, npm, shadcn docs
same-day). The question this answers: how do we start the dashboards so a
coding agent reliably produces a good user experience? Four legs: a proven
foundation to imitate, agent-native tooling, token constraints, and a
screenshot/critique loop ([observability.md](observability.md) §4).

## Foundation

**Start clean: `pnpm dlx shadcn@latest init -t vite`, then
`shadcn add dashboard-01`**, and keep **satnaing/shadcn-admin** (13.8k★,
MIT, Vite 8 + TanStack Router/Query/Table + Recharts + Tailwind 4 — a
near-exact stack match) checked out *as a reference to imitate*, not a base
to fork: its README says "not a starter template," and it forks 13 shadcn
components for RTL that `shadcn add` would silently clobber.

- Official blocks (verified in the registry): 27 (`dashboard-01`,
  `sidebar-01..16`, auth) + **70 chart examples**. `dashboard-01` pulls
  app-sidebar, section-cards (KPI tiles), chart-area-interactive, and a
  TanStack data-table — most of our Overview page, canonically composed.
- Mine **Kiranism/next-shadcn-dashboard-starter** (6.8k★) for its *agent
  scaffolding* — committed `AGENTS.md` + 8 `.claude/skills/` (shadcn,
  tanstack-query, web-design-guidelines…) — even though its code is
  Next-locked.
- **Skip Tremor entirely**: its co-founder redirected net-new work to
  shadcn/ui (Aug 2025); repo frozen since. Read its dashboards for taste;
  never take the dependency (it emits Tailwind-v3 idioms at agents).

## The agent-native shadcn stack (the actual leverage)

shadcn's 2026 tooling is explicitly built for coding agents — wire all of
it during T1.5:

1. **MCP server**: `pnpm dlx shadcn@latest mcp init --client claude` — the
   agent browses/searches/installs from registries instead of hallucinating
   component variants.
2. **Skill**: `npx skills add shadcn/ui` — reads `components.json`
   (framework, base, installed components) and knows CLI v4
   (`--dry-run`/`--diff`, `shadcn docs <component>` pipes docs into
   context).
3. **Preset code — a one-shot decision, so make it at T1.5.**
   `init --preset <code>` fixes style + base colors + radius + fonts +
   icons in one agent-legible string. **`baseColor` and `cssVariables`
   cannot be changed after init**; there are now seven base colors
   (neutral/stone/zinc/mauve/olive/mist/taupe) and eight styles — of which
   **Nova** ("reduced padding and margins") and **Rhea** ("compact, built
   for focused product interfaces") are the dashboard-shaped ones. Record
   the resolved code verbatim in this file and paste it into prompts.
   **RESOLVED (M0, 2026-08-12):** `shadcn init -t vite -b radix -p rhea`
   → `components.json` style `radix-rhea`, baseColor `neutral`,
   cssVariables true, iconLibrary lucide. Preset codes are plain names
   (`nova|vega|maia|lyra|mira|luma|sera|rhea`), not `base-style` pairs.
4. **⚠ Pin the base and say it in writing: Base UI became shadcn's default
   2026-07-02, but LLM training data overwhelmingly encodes Radix idioms.**
   We pin `--base radix` (explicit, and note `chart.tsx` ships in four
   registry variants — always add from ours). This line is the single
   highest-value guardrail in this file.
5. **Own registry, eventually**: once KpiTile/Sparkline/BudgetTile exist,
   a root `registry.json` makes this repo a shadcn registry
   (`shadcn add adamsohn/saasparilla/kpi-tile`) — the agent pulls canonical
   code instead of re-deriving it. Convention to copy:
   openstatus's `skills-lock.json` pinning external skills by content hash.

Composition rule (why this works — shadcn's stated rationale for adding
structural trees to every doc page): *"LLMs and coding agents compose
elements more reliably when they can see the full structure."* Every new
screen imitates an existing block's structure; no invented layouts. Pull a
tree into context on demand with `shadcn docs <component>`.

The skill's rules are the ones agents actually break: `className` is
layout-only (never component colors), `Skeleton` not custom
`animate-pulse`, `Badge` not a styled span, `Separator` not `<hr>`,
`gap-*` not `space-y-*`, `size-10` not `w-10 h-10`, no manual `dark:`
color overrides, no manual z-index. ⚠ Its radius formula is stale
(2025-era `calc(var(--radius) - 2px)` vs the current `* 0.8` scale) —
correct it if an agent reasons from it. CLI note: from the monorepo root,
every `shadcn` command needs `-c apps/web`.

## Tokens — constrain with variables, not taste

shadcn theming = CSS variables in **OKLCH** on `:root` + `.dark`, exposed
via Tailwind v4 `@theme inline`. We use the semantic pairs as-is, the five
`--chart-*` slots for series colors (dataviz discipline still applies for
sequential/diverging scales), and derive everything from `--radius`. Custom
tokens follow the documented three-step recipe. Agents inherit consistency
because there is nothing else to choose from. Rule: **no raw color literals
in components — tokens only** (grep-enforceable in `ui-spec.mjs`).

## Chart layer

**shadcn `chart.tsx` (Recharts 3.x) is the default** — not because it's the
best chart library but because it's the biggest corpus (57M weekly
downloads, 70 official examples): the agent has seen
`ChartContainer`/`ChartConfig`/`ChartTooltipContent` thousands of times.
(No rigorous LLM-per-library benchmark exists — this is documented-footprint
inference, flagged as such.)

Known agent tripwires: **on Tailwind v4 it's `color: "var(--chart-1)"`, not
`"hsl(var(--chart-1))"`** — the v3 form is what's in the training corpus and
it silently produces no color; `ChartConfig` keys break on spaces/special
chars (sanitize data field names first); config conflates data keys with
display metadata — confusing on dynamic data, so build chart configs from
the `/metadata/metrics` response, never inline. Define `--chart-1..5` before
phase 5 rather than letting the agent invent series colors.

Escape hatches, only where Recharts can't go: **latency heatmap** → port
uPlot's `demos/latency-heatmap.html` (MIT, ~200 lines, literally this
problem) behind `uplot-react`; histograms stay Recharts over pre-bucketed
data (read Perses' histogram plugin for bucket math). The hand-drawn
FocusTimeSvg and obs-admin sparklines stay hand-drawn — they're the
whiteboard artifacts.

## Observability dashboard (obs-admin) — copyable sources

- **openstatusHQ/data-table-filters** (2.2k★, **MIT** — the separate repo,
  not the AGPL monorepo; pushed daily): a shadcn registry
  (`npx shadcn@latest add https://data-table.openstatus.dev/r/data-table.json`)
  with cmdk filter palette, infinite React Query table, and **cell
  renderers for `bar`, `heatmap`, `gauge`, `status-code`, `level-indicator`**
  — half of obs-admin's table work. Ships its own AGENTS.md/skills/llms.txt
  — built to be consumed by Claude Code. Use the zustand/memory state
  adapter on Vite (nuqs is the Next-coupled part).
- **Grafana `packages/grafana-ui`** — Apache-2.0 by explicit carve-out
  (verified in LICENSING.md): `Sparkline` (uPlot reference impl),
  `BigValue` (stat tiles), `RadialGauge`. **The heatmap *panel* is AGPL —
  outside the carve-out; don't copy it.**
- **hyperdxio/hyperdx** (9.8k★, MIT, no carve-outs) — `chartSync.tsx`
  (cross-panel crosshair sync) is the piece that's annoying to write.
- **Perses plugins** (Apache-2.0) — read for ECharts option construction
  (stat/status-history/histogram); don't depend (React 17/18 peers, MUI).
- Dead ends: `react-sparklines` (last publish 2017), Tinybird templates
  (no license), grafana/scenes (host-app-coupled).

## The loop that keeps quality honest

Compose from blocks/registry, then: `scripts/snapshot.mjs` screenshots the
seeded states (empty/50/5k × narrow/wide) → compare against the previous
label → a `design-critique` skill reviews the shots against this file →
`ui-spec.mjs` asserts structural budgets (DOM scaling, states present, no
console errors). Same verifier machinery as
[observability.md](observability.md) — UX quality is checked, not vibed.

Two deterministic additions, because **prompting is not the fix**:

- **`eslint-plugin-tailwindcss` with `no-arbitrary-value: error`** wired
  into `pnpm check` (v4.2.0 supports Tailwind v4). Catches `p-[17px]` /
  `bg-[#1a5276]` mechanically. Pair with a grep for raw color utilities
  (`text-emerald-600`, `bg-green-500`) — the shadcn skill flags exactly
  these, and our MetricCard's "Δ vs previous period" is the precise case an
  unconstrained agent renders as `text-emerald-600` instead of a `Badge`.
- **An `evals.json` gate**, copying shadcn's own pattern: 5–10 prompts with
  binary expectations, re-run whenever the UI instructions change. Their
  eval #3 is nearly verbatim our Overview page ("4 stat cards in a grid,
  each with title, large number, percentage-change badge, loading skeleton")
  and asserts full Card composition, `Skeleton` over `animate-pulse`,
  `Badge` over styled spans, semantic tokens over `bg-green-500`.

Why deterministic checks and not better instructions: models emit flat
repeated markup regardless of what's installed (DesignBench: component-based
design in 0.24% of React outputs); what measurably helps is a verification
loop (Vibe Code Bench, r = 0.72) plus explicit architectural context
(WebDesignIter, −11.4 pts without it). IMPLEMENTATION.md is that context;
these gates are that loop. M4 sharpened the loop's own rule: **a check
counts only once it has been seen red** — the first per-route check passed
five dead panels, and its replacement's wait was vacuous until proven
against a deliberately hung API.

## Rendered-page invariants — how visual bugs stay impossible (M5)

M5's five review rounds all failed on the RENDERED page, never in a unit
test: the sidebar shipped rows 24 px wide and its primary nav 1,424 px
off-screen while every web test was green. The lesson generalizes: **the
DOM is the product; a test that never renders real layout verifies a
different program.** These invariants apply to every component, existing
or new — derive the check from the invariant instead of waiting for the
bug. Numbers below are the M5 instances, kept so the stakes stay concrete.

1. **Containment.** Nothing paints past its container: for every LEAF
   element, `box.right ≤ container.right` (the 66 px icon rail leaked
   tree rows, then footer text). A check claiming "nothing overflows"
   scans every leaf — scoping it to one element class is how the footer
   leak survived a passing check.
2. **Text survives.** Every text node fits or truncates *with ellipsis*,
   keeping its full value reachable (tooltip/`title`). The datum a row
   exists to show (a count, a status) is `shrink-0` — never what flex
   sacrifices ("576" once rendered 6 px wide; one count reached 0 px).
3. **Bounded growth.** Anything data-fed states its bound at 10× today's
   data: lists paginate/virtualize, labels truncate — and nesting never
   compounds an unbounded inset (one indent per level × real 6-deep paths
   spent 198 of 256 px on whitespace; cap the physical inset and let a
   1 px guide line carry depth).
4. **Chrome stays put.** Primary navigation and page-level controls never
   share a scroll container with unbounded content (expanding the tree
   scrolled Overview/Sessions 1,424 px above the viewport).
5. **A number never contradicts its verdict.** Formatting must not round
   a failing value into its passing target — "target 0% · current 0% ·
   FAIL" shipped because 4e-7 rounded to 0%; below representable
   precision print "<0.001%", never 0.
6. **Absence is shown, never dropped.** An unmeasured value is a visible
   state ("n/a", "no data", "· N unmeasured"), never removed from a
   denominator — "5 of 5 passing" once meant three budgets checked by
   nobody.
7. **One fact, one source.** A value rendered twice derives from one
   exported expression/module, with a test binding every consumer —
   `api.error_rate_5xx` had three consumers and shipped meaning two
   different things on one page.

Verifier discipline, or the invariants are decoration:

- **Geometry is measured** (`getBoundingClientRect` vs container and
  viewport). Playwright's `isVisible()` returned `true` for the link
  1,424 px off-screen — "attached and not hidden" is not "on screen".
- **Positive preconditions.** Every browser check asserts ≥N elements
  found before judging them — otherwise it passes against a dead API's
  error page, an empty query, or `Math.max()` of an empty list.
- **Every state renders and gets measured**: loading / error / empty /
  DENSE (10× data is the fixture, not the demo set) / collapsed / narrow
  / both themes / keyboard. Each `data-state` variant a component carries
  is a state to measure.
- **Replacing a design-system component with a primitive starts by
  diffing the component's source** — its classes ARE behavior.
  `group-data-[collapsible=icon]:hidden` *was* collapsed mode; the plain
  `<ul>` that dropped it re-rendered the whole tree into the icon rail.
- **Seen red or it doesn't count** (the M4 rule, still the law): revert
  the fix or break the thing, watch the new check fail, restore. All five
  sidebar assertions and both board-format tests went red before merge.

## Tripwires hit while building M4 (each cost a real debugging round)

- **A gated TanStack query (`enabled: false`) reports "pending" forever.**
  Whatever computes the gate (the metric catalog, a slot map) needs its own
  error path — see `slotFailure()` in `apps/web/src/api/slots.ts`. Five
  panels once spun eternally with the only error signal unrendered.
- **jsdom has no layout.** TanStack Virtual windows zero rows there no
  matter what you stub (initialRect, ResizeObserver, getBoundingClientRect
  were all tried). Assert the windowing *switch* in RTL; assert row counts
  and timing in ui-spec's real browser.
- **React Compiler lint (`react-hooks` v7) enforces purity mechanically:**
  no `Date.now()` in render, no setState directly in an effect body, no
  ref reads during render. Clocks are state set by an interval (first tick
  via `setTimeout(fn, 0)`); syncing state from the URL uses the
  adjust-during-render pattern, not an effect.
- **`core` builds to CJS.** The web app needs `optimizeDeps.include:
  ["core"]` or dev-mode named imports fail; and web `typecheck` must be
  `tsc -b` — the root tsconfig is references-only, so `tsc --noEmit`
  checks nothing (6 real errors slipped past it once).
- **Playwright's `**/api/**` route glob also matches Vite's `/src/api/*`
  module URLs** in dev — intercept on `pathname.startsWith("/api/")`.
- **Script budgets are measured on `vite preview`, never the dev server**
  (598 ms dev vs 113 ms built for the same page). Preview shares the dev
  proxy config; ui-spec refuses to measure a dev server.
- **Radix uses roving tabindex** — a static `tabIndex === -1` scan calls
  the range picker unreachable; verify keyboard access by actually
  pressing Tab. Radix Select in jsdom needs the `hasPointerCapture` stub
  (`src/test/setup.ts`).

## Decisions locked here

| decision | choice | why |
| --- | --- | --- |
| starter | clean `init -t vite` + `dashboard-01` + shadcn-admin as reference | template README + RTL forks make forking it a trap |
| base | **radix, pinned, stated in prompts** | LLM corpus is Radix; Base UI default since 2026-07 |
| charts | shadcn chart.tsx (Recharts) default; uPlot heatmap escape | corpus size; the one visual Recharts lacks |
| obs table | openstatus data-table-filters registry | MIT, agent-native, heatmap/gauge cells included |
| Tremor | never a dependency | frozen by its own founders |
| color discipline | tokens only, eslint + grep enforced | agents drift; only a checker in the loop stops it |
| Storybook | skip for now | its docs half is redundant (shadcn primitives are public + in-repo); its test half we already get from Vitest + Playwright. MCP addon is preview + React-only |
