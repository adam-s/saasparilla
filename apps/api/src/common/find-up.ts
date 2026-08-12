// Locate a repo file from wherever the process happens to have started.
//
// The API starts from `apps/api` in dev, from an image root in a container,
// and from either in a test runner, so any fixed relative depth is right in
// exactly one of them. Walking up until the path exists is right in all three.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX_LEVELS = 8;

/** @returns the absolute path, or null when no ancestor has it. */
export function findUp(relativePath: string, startDir: string = process.cwd()): string | null {
  let dir = startDir;
  for (let i = 0; i < MAX_LEVELS; i++) {
    const candidate = join(dir, relativePath);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** findUp, but a missing file is a build error rather than a null to handle. */
export function findUpOrThrow(relativePath: string, startDir: string = process.cwd()): string {
  const found = findUp(relativePath, startDir);
  if (found === null) throw new Error(`${relativePath} not found above ${startDir}`);
  return found;
}
