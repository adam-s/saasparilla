# apps/web — the dashboard

React 19 + Vite 8 + Tailwind 4 + shadcn (radix-rhea preset, base pinned to
radix). The spec for every screen and state is
[docs/product/04-web-app.md](../../docs/product/04-web-app.md); stack rules
and the tripwires that cost real debugging time are
[docs/ui.md](../../docs/ui.md).

- Dev: `pnpm dev` (proxies `/api` → :3001). Tests: `pnpm test` (Vitest +
  Testing Library, jsdom). Typecheck is `tsc -b` — plain `--noEmit` checks
  nothing here (references-only root tsconfig).
- The browser-level gate is `pnpm ui-spec` from the repo root, against
  `pnpm preview --port 4173` — never the dev server (script budgets).
- Adding components: `npx shadcn@latest add <name> -c apps/web` from the
  repo root. Vendored output in `src/components/ui/` is exempt from the
  lint gates and the 500-line cap; everything authored is not.
- No metric-id string literals anywhere: panels name a slot, the server
  says which metric fills it (`src/api/slots.ts`); `pnpm metric-ids` greps
  the build as the tripwire.
