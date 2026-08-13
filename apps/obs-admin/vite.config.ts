import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

// Two proxies, two very different dependencies:
//   /prom → Prometheus, which this app cannot function without
//   /api  → the SaaS API, needed ONLY by the budgets board (05-obs-admin.md)
// Keeping them separate is what lets sections 1-4 keep working while the API
// is down, and the budgets board show its own error state.
const PROXY = {
  "/prom": {
    target: "http://localhost:9090",
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/prom/, ""),
  },
  "/api": {
    target: "http://localhost:3001",
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/api/, ""),
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      // The budget file is the repo's, not this app's: one file, three
      // consumers (observability.md §5). Imported at build time only so the
      // compiler can prove every budget id has a PromQL query; the values the
      // board renders come from the API at runtime.
      "@budgets": path.resolve(import.meta.dirname, "../../perf/budgets.json"),
    },
  },
  server: { port: 5174, strictPort: true, proxy: PROXY, fs: { allow: [".", "../.."] } },
  preview: { port: 5174, strictPort: true, proxy: PROXY },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    globals: false,
    css: false,
  },
})
