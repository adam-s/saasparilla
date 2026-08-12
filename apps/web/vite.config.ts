import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

const API_PROXY = {
  "/api": {
    target: "http://localhost:3001",
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api/, ""),
  },
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  // `core` is a linked workspace package that builds to CJS (the Nest API needs
  // CJS). Vite skips linked deps when pre-bundling, so named imports would fail
  // in dev; listing it here makes esbuild convert it to ESM up front.
  optimizeDeps: {
    include: ["core"],
  },
  // Dev and preview proxy identically: ui-spec.mjs measures the script-time
  // budget against `vite preview` (production assets), where the number means
  // something — a dev bundle is ~4x slower and would fail for the wrong reason.
  server: { proxy: API_PROXY },
  preview: { proxy: API_PROXY },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    globals: false,
    css: false,
  },
})
