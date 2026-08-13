"""FastAPI surface: /healthz for orchestration, /metrics for Prometheus.

It runs in a thread beside the poll loop. Kept deliberately thin — this
service's job is on the consumer thread, and an HTTP layer that can answer
while consumption is dead would be a liveness probe that lies. /healthz
therefore reports the consumer's own state, not the web server's.
"""

from __future__ import annotations

import threading

import uvicorn
from fastapi import FastAPI, Response

from .consumer import ScrubberConsumer
from .metrics import render


def create_app(consumer: ScrubberConsumer) -> FastAPI:
    app = FastAPI(title="saasparilla scrubber", docs_url=None, redoc_url=None)

    @app.get("/healthz")
    def healthz() -> Response:
        # 503 while the loop is not running: an orchestrator restarting this
        # pod is the correct response to a consumer that stopped.
        status = 200 if consumer.running else 503
        return Response(
            content=(
                f'{{"consuming":{str(consumer.running).lower()},'
                f'"processed":{consumer.processed},'
                f'"deadLettered":{consumer.dead_lettered}}}'
            ),
            media_type="application/json",
            status_code=status,
        )

    @app.get("/metrics")
    def metrics() -> Response:
        return Response(content=render(), media_type="text/plain; version=0.0.4")

    return app


def serve_in_thread(app: FastAPI, port: int) -> threading.Thread:
    config = uvicorn.Config(app, host="0.0.0.0", port=port, log_level="warning")  # noqa: S104
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, name="scrubber-http", daemon=True)
    thread.start()
    return thread
