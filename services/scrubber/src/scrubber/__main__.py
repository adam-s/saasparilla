"""Entry point: `uv run python -m scrubber` (or `uv run scrubber`)."""

from __future__ import annotations

import logging
import signal
import sys
from types import FrameType

from .app import create_app, serve_in_thread
from .config import from_env
from .consumer import ScrubberConsumer
from .metrics import initialize
from .redact import PATTERNS


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    config = from_env()
    # Enumerated from the patterns themselves — a detector added without a
    # zero series would look like a detector that does not exist.
    initialize([pattern.secret_type for pattern in PATTERNS])

    consumer = ScrubberConsumer(config)
    serve_in_thread(create_app(consumer), config.http_port)

    stopping = False

    def stop(_signum: int, _frame: FrameType | None) -> None:
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)

    consumer.run(should_stop=lambda: stopping)
    return 0


if __name__ == "__main__":
    sys.exit(main())
