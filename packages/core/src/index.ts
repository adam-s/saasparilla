// Public surface of the core package: pure domain types + hand-written
// algorithms, zero runtime dependencies (AGENTS.md hard rule).
export * from "./types.ts";
export * from "./shape.ts";
export * from "./pricing.ts";
export * from "./format.ts";
export * from "./time.ts";
export * from "./prompts.ts";
export * from "./alg/heap.ts";
export * from "./alg/intervals.ts";
export * from "./alg/quickselect.ts";
export * from "./alg/histogram-quantile.ts";
export * from "./alg/path-tree.ts";
export * from "./alg/sliding-window.ts";
export * from "./alg/lru.ts";
export * from "./alg/cursor.ts";
export * from "./transcript/records.ts";
export * from "./transcript/parse.ts";
export * from "./transcript/assemble.ts";
