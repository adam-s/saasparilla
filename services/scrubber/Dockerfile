# The scrubber as the demo script expects it: built from the repo, run by
# compose (06-verification.md §The demo script).
FROM python:3.12-slim

# uv, pinned by digest-free tag on the official distroless image — the same
# tool the maintainer runs locally, so a container run cannot resolve
# different versions than `uv sync` did.
COPY --from=ghcr.io/astral-sh/uv:0.11.18 /uv /uvx /bin/

WORKDIR /app

# Dependencies first: the lockfile changes far less often than the source, so
# this layer survives most rebuilds.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-install-project --no-dev

COPY src ./src
RUN uv sync --frozen --no-dev

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    SCRUBBER_PORT=8100

EXPOSE 8100
# No HEALTHCHECK here: /healthz reports the CONSUMER's state, and compose's
# healthcheck would restart the container for a broker outage the consumer is
# correctly waiting out. Prometheus watches it instead.
CMD ["python", "-m", "scrubber"]
