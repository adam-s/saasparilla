// GET /metadata/projects — the project tree with session counts rolled up in
// either mode. The rollup itself is core's path-tree; this file only turns
// dotted paths back into a nested response.
//
// Why both modes exist (Span's documented sharp edge): hierarchical counts a
// node's own sessions plus its descendants'; leaf-only sums leaf descendants
// only, so sessions run directly in a parent directory disappear. Showing the
// toggle makes that failure mode visible instead of folklore.
import { Inject, Injectable } from "@nestjs/common";
import type { Pool } from "pg";
import { rollup, type RollupMode } from "core";
import { PG_POOL } from "../db.ts";

export interface ProjectNode {
  id: string;
  name: string;
  path: string;
  sessions: number;
  children: ProjectNode[];
}

@Injectable()
export class ProjectsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async tree(start: string, end: string, mode: RollupMode, tz: string): Promise<ProjectNode[]> {
    const res = await this.pool.query<{ id: string; path: string; sessions: string }>(
      `select p.id, p.path, count(s.id) as sessions
         from projects p
         left join sessions s
           on s.project_id = p.id
          and s.started_at >= ($1::date)::timestamp at time zone $3
          and s.started_at <  (($2::date) + 1)::timestamp at time zone $3
        group by p.id, p.path
        order by p.id`,
      [start, end, tz],
    );

    // Every project is present even with zero sessions in the range, so the
    // sidebar does not reshuffle as the user moves the date window.
    const counts = new Map<string, number>();
    // path → the id to show: distinct dirs can dot to one path (migration
    // 0002), so the first id in a stable order wins.
    const idsByPath = new Map<string, string>();
    for (const row of res.rows) {
      counts.set(row.path, (counts.get(row.path) ?? 0) + Number(row.sessions));
      if (!idsByPath.has(row.path)) idsByPath.set(row.path, row.id);
    }
    if (counts.size === 0) return [];

    const totals = rollup(counts, mode);
    return this.nest(totals, idsByPath);
  }

  /** Dotted paths → nested nodes. O(total path segments). */
  private nest(totals: Map<string, number>, idsByPath: Map<string, string>): ProjectNode[] {
    const nodes = new Map<string, ProjectNode>();
    for (const [path, sessions] of totals) {
      const segments = path.split(".");
      nodes.set(path, {
        // an interior node is a directory, not an ingested project: synthesize
        // the id Claude Code would have munged for it
        id: idsByPath.get(path) ?? `-${segments.join("-")}`,
        name: segments[segments.length - 1]!,
        path,
        sessions,
        children: [],
      });
    }
    const roots: ProjectNode[] = [];
    for (const [path, node] of nodes) {
      const cut = path.lastIndexOf(".");
      const parent = cut === -1 ? undefined : nodes.get(path.slice(0, cut));
      if (parent === undefined) roots.push(node);
      else parent.children.push(node);
    }
    const sort = (list: ProjectNode[]): void => {
      list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const node of list) sort(node.children);
    };
    sort(roots);
    return roots;
  }
}
