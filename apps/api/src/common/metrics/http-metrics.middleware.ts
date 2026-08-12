// RED instrumentation for every HTTP request, applied in bootstrap.ts so the
// server and the e2e suite instrument identically.
//
// The route label is the ROUTE TEMPLATE the router matched (`/sessions/:id`),
// never the raw URL — `/sessions/<uuid>` as a label value would mint one time
// series per session and melt Prometheus. Templates are only readable AFTER
// routing, hence reading req.route in the response handler rather than here.
import type { NextFunction, Request, Response } from "express";
import { httpDuration, httpRequests, routeLabel } from "./registry.ts";

/** The matched template, or a bounded placeholder when nothing matched. */
export function templatedRoute(req: Request): string {
  // express types `route` as `any` and as always-present; it is neither
  const path = (req.route as { path?: string } | undefined)?.path;
  if (typeof path !== "string" || path === "") return "unmatched";
  const base = typeof req.baseUrl === "string" ? req.baseUrl : "";
  const full = path === "/" ? (base === "" ? "/" : base) : `${base}${path}`;
  return routeLabel.value(full);
}

export function httpMetricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startNs = process.hrtime.bigint();
  let recorded = false;
  const record = (): void => {
    if (recorded) return;
    recorded = true;
    const seconds = Number(process.hrtime.bigint() - startNs) / 1e9;
    const labels = {
      route: templatedRoute(req),
      method: req.method,
      status: String(res.statusCode),
    };
    httpDuration.observe(labels, seconds);
    httpRequests.inc(labels);
  };
  // 'close' as well as 'finish': a client that hangs up mid-response never
  // fires 'finish', and an uncounted request is exactly the one worth seeing.
  res.on("finish", record);
  res.on("close", record);
  next();
}
