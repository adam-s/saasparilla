# The connector as Airbyte runs it: one image, one entrypoint, the protocol
# on stdout. Airbyte invokes `spec|check|discover|read` as arguments and reads
# AirbyteMessages from stdout — which is why nothing here may print to stdout
# except the protocol itself.
FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:0.11.18 /uv /uvx /bin/

WORKDIR /airbyte/integration_code

# Dependencies first; the CDK is large and changes far less often than source.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-install-project --no-dev

COPY source_saasparilla ./source_saasparilla
COPY main.py ./
RUN uv sync --frozen --no-dev

ENV PATH="/airbyte/integration_code/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    AIRBYTE_ENTRYPOINT="python /airbyte/integration_code/main.py"

# Both are required: Airbyte reads AIRBYTE_ENTRYPOINT for some launch paths
# and execs the ENTRYPOINT for others. They must agree.
ENTRYPOINT ["python", "/airbyte/integration_code/main.py"]

LABEL io.airbyte.name=airbyte/source-saasparilla \
      io.airbyte.version=0.2.0
