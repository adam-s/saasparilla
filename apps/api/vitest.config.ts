import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // e2e talks to one Postgres test database; parallel files would race on it
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
