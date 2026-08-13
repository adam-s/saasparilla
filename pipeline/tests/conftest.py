"""A throwaway database per test session, built from the REAL migrations.

Test isolation is step zero here for the same reason it is in the API suite:
these tests delete and reinsert whole day-partitions, and pointing that at the
dev database would rewrite the maintainer's own analytics.

The migrations are replayed by reading `apps/api/migrations/*.sql` in
lexicographic order — exactly what `migrate.ts` does with them. If that
runner ever grows logic beyond "apply each file in a transaction", this
fixture has to learn it too; the assumption is written down here so the drift
is findable.
"""

import contextlib
import os
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest

REPO = Path(__file__).resolve().parents[2]
MIGRATIONS = REPO / "apps" / "api" / "migrations"
ADMIN_URL = os.environ.get("TEST_DATABASE_URL", "postgresql://saas:saas@localhost:5434/saasparilla")
# Per-process, NOT a fixed name: the session fixture drops the database
# `with (force)`, which TERMINATES another run's sessions. Two concurrent
# runs — a developer and CI, or two CI jobs on one Postgres — destroyed each
# other non-deterministically: whichever run started second dropped the
# first's database out from under it and the rest of that suite errored with
# `database "saasparilla_mart_test" does not exist` (M7 review round 4
# reproduced it; the error COUNT varies with where the drop lands, so it is
# not quoted here — round 5 measured a different one).
TEST_DB = f"saasparilla_mart_test_{os.getpid()}"
TEST_URL = ADMIN_URL.rsplit("/", 1)[0] + f"/{TEST_DB}"


def _admin(sql: str) -> None:
    with psycopg.connect(ADMIN_URL, autocommit=True) as conn, conn.cursor() as cur:
        cur.execute(sql)


def _sweep_abandoned() -> None:
    """Drop test databases left by runs that are no longer alive.

    The fixed name used to self-heal: a SIGKILLed run's database was dropped by
    the next run, which wanted the same name. Per-process names removed that,
    so a killed run would leak a database no later run ever names. This sweeps
    them by the pid embedded in the name.

    Deliberately WITHOUT `(force)` and ignoring every error: if a pid has been
    recycled onto a live run, that run holds connections and the drop simply
    fails — a leaked database is a far better outcome than terminating
    someone's suite.
    """
    with psycopg.connect(ADMIN_URL, autocommit=True) as conn, conn.cursor() as cur:
        cur.execute("select datname from pg_database where datname like 'saasparilla_mart_test_%'")
        names = [row[0] for row in cur.fetchall()]
    for name in names:
        suffix = name.rsplit("_", 1)[-1]
        if not suffix.isdigit() or int(suffix) == os.getpid():
            continue
        try:
            os.kill(int(suffix), 0)
            continue  # alive — not ours to drop
        except PermissionError:
            continue  # alive, owned by another user
        except ProcessLookupError:
            pass
        with contextlib.suppress(psycopg.Error):
            _admin(f"drop database if exists {name}")


@pytest.fixture(scope="session", autouse=True)
def database() -> Iterator[str]:
    _sweep_abandoned()
    _admin(f"drop database if exists {TEST_DB} with (force)")
    _admin(f"create database {TEST_DB}")
    files = sorted(MIGRATIONS.glob("*.sql"))
    # A silently empty glob would build an empty database and green the suite.
    assert len(files) >= 5, f"expected the real migrations, found {len(files)} in {MIGRATIONS}"
    with psycopg.connect(TEST_URL) as conn:
        for path in files:
            with conn.transaction(), conn.cursor() as cur:
                cur.execute(path.read_text())
    os.environ["DATABASE_URL"] = TEST_URL
    yield TEST_URL
    _admin(f"drop database if exists {TEST_DB} with (force)")


@pytest.fixture(autouse=True)
def clean_tables(database: str) -> Iterator[None]:
    """Every test starts from empty. Seeding in the fixture instead would make
    the tests order-dependent the moment one of them writes."""
    yield
    with psycopg.connect(database, autocommit=True) as conn, conn.cursor() as cur:
        cur.execute(
            "truncate analytics.mart_daily_usage, analytics.mart_tool_stats, "
            "tool_calls, turns, sessions, projects restart identity cascade"
        )
        cur.execute("drop table if exists analytics.raw_sessions, analytics.raw_tool_calls")


@pytest.fixture
def conn(database: str) -> Iterator[psycopg.Connection]:
    with psycopg.connect(database) as connection:
        yield connection


@pytest.fixture(autouse=True)
def default_source_mode() -> Iterator[None]:
    """Every test starts in `public` mode. The either-mode test flips it, and
    a leaked flip would silently retarget every test after it."""
    os.environ["ELT_SOURCE_SCHEMA"] = "public"
    yield
    os.environ["ELT_SOURCE_SCHEMA"] = "public"
