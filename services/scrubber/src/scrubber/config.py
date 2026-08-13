"""Configuration, from the environment, validated once at startup."""

from __future__ import annotations

import os

from pydantic import BaseModel, Field


class Config(BaseModel):
    """Every setting the service has. Defaults match docker-compose.yml and
    DECISIONS.md's port choices, so a bare `uv run scrubber` works locally."""

    brokers: str = Field(default="localhost:19092")
    topic: str = Field(default="usage-events")
    group_id: str = Field(default="scrubber")
    database_url: str = Field(default="postgresql://saas:saas@localhost:5434/saasparilla")
    http_port: int = Field(default=8100)
    # Offsets are committed after the write, in batches: committing per message
    # costs a round trip per event, and the crash window it closes is already
    # covered by the idempotent upsert.
    commit_every: int = Field(default=50)
    poll_timeout_s: float = Field(default=1.0)

    @property
    def dlt_topic(self) -> str:
        """Derived, never configured apart — a DLT pointing at another topic's
        family is a debugging trap."""
        return f"{self.topic}.dlt"


def from_env() -> Config:
    return Config(
        brokers=os.environ.get("KAFKA_BROKERS", "localhost:19092"),
        topic=os.environ.get("KAFKA_TOPIC_EVENTS", "usage-events"),
        group_id=os.environ.get("KAFKA_GROUP_ID", "scrubber"),
        database_url=os.environ.get(
            "DATABASE_URL", "postgresql://saas:saas@localhost:5434/saasparilla"
        ),
        http_port=int(os.environ.get("SCRUBBER_PORT", "8100")),
        commit_every=int(os.environ.get("SCRUBBER_COMMIT_EVERY", "50")),
    )
