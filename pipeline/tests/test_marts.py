"""The mart contract: recompute-and-replace, partition-scoped, mode-agnostic.

These run against a throwaway database built from the real migrations, so the
SQL under test is the SQL that ships — not a copy of it in a fixture.
"""

import os
from datetime import datetime, timedelta, timezone

import psycopg
import pytest

from pipeline.defs.marts import (
    DAILY_USAGE_SQL,
    TOOL_STATS_SQL,
    replace_partition,
    source_table,
)

DAY = "2026-03-04"
OTHER_DAY = "2026-03-05"


def test_the_migrations_actually_replayed(conn: psycopg.Connection) -> None:
    # An empty replay would give every test below an empty database and a
    # uniformly green suite, so assert the schema is really there.
    with conn.cursor() as cur:
        cur.execute(
            "select count(*) from information_schema.tables "
            "where table_schema in ('public', 'analytics')"
        )
        assert cur.fetchone()[0] >= 8


def seed(
    conn: psycopg.Connection, *, day: str = DAY, sessions: int = 3, cost: float | None = 1.5
) -> None:
    """One project, N sessions on `day`, each with two tool calls."""
    start = datetime.fromisoformat(day).replace(tzinfo=timezone.utc) + timedelta(hours=9)
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            "insert into projects (id, path, name) values (%s, %s, %s) on conflict do nothing",
            ("-demo-proj", "demo.proj", "proj"),
        )
        for index in range(sessions):
            # sessions.id is a uuid column, so the id has to be a real one —
            # the day goes in the last 12 hex digits to keep days distinct.
            session_id = f"{index:08d}-0000-4000-8000-{day.replace('-', '')}0000"
            cur.execute(
                """insert into sessions (id, project_id, started_at, ended_at, turn_count,
                       input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens,
                       est_cost_usd, model)
                   values (%s, %s, %s, %s, 4, 100, 40, 500, 20, %s, 'claude-opus-5')""",
                (session_id, "-demo-proj", start, start + timedelta(minutes=30), cost),
            )
            for call in range(2):
                cur.execute(
                    """insert into tool_calls (id, session_id, turn_idx, name, started_at,
                           duration_ms, is_error)
                       values (%s, %s, 0, %s, %s, %s, %s)""",
                    (
                        f"toolu_{index}_{call}_{day}",
                        session_id,
                        "Bash",
                        start + timedelta(minutes=call),
                        100 * (call + 1),
                        # ASYMMETRIC on purpose — 1 error in 6, not 3 in 6.
                        # With half the calls erroring, `count(*) filter (where
                        # is_error)` and its exact inverse produce the same
                        # number, and the assertion below cannot tell them
                        # apart: inverting the mart's expression left this
                        # suite green (M7 review round 5).
                        index == 0 and call == 1,
                    ),
                )


def materialize(conn: psycopg.Connection, day: str = DAY) -> None:
    replace_partition(
        conn,
        "analytics.mart_daily_usage",
        day,
        DAILY_USAGE_SQL.format(sessions=source_table("sessions")),
    )
    replace_partition(
        conn,
        "analytics.mart_tool_stats",
        day,
        TOOL_STATS_SQL.format(tool_calls=source_table("tool_calls")),
    )


def rows(conn: psycopg.Connection, table: str) -> list[tuple]:
    """Everything but `materialized_at` — the timestamp is expected to move on
    a re-materialization; the DATA is what must not."""
    with conn.cursor() as cur:
        cur.execute(f"select * from {table} order by 1, 2")
        columns = [d.name for d in cur.description]
        keep = [i for i, name in enumerate(columns) if name != "materialized_at"]
        return [tuple(row[i] for i in keep) for row in cur.fetchall()]


def test_a_partition_materializes_the_expected_aggregates(conn: psycopg.Connection) -> None:
    seed(conn)
    materialize(conn)
    usage = rows(conn, "analytics.mart_daily_usage")
    assert len(usage) == 1
    day, project, sessions, input_tokens, output_tokens, cache_read, cache_creation, cost = usage[0]
    assert (str(day), project, sessions) == (DAY, "-demo-proj", 3)
    assert (input_tokens, output_tokens, cache_read, cache_creation) == (300, 120, 1500, 60)
    assert float(cost) == pytest.approx(4.5)

    tools = rows(conn, "analytics.mart_tool_stats")
    assert len(tools) == 1
    _, tool_name, calls, errors, duration_sum, p95 = tools[0]
    assert (tool_name, calls, errors, duration_sum) == ("Bash", 6, 1, 900)
    assert p95 == 200


def test_re_materializing_a_partition_is_a_no_op_on_the_row_set(conn: psycopg.Connection) -> None:
    # The claim the whole design exists for: run it twice, get the same rows.
    # An INSERT-only mart would double every number here.
    seed(conn)
    materialize(conn)
    first = (rows(conn, "analytics.mart_daily_usage"), rows(conn, "analytics.mart_tool_stats"))
    materialize(conn)
    materialize(conn)
    assert (
        rows(conn, "analytics.mart_daily_usage"),
        rows(conn, "analytics.mart_tool_stats"),
    ) == first


def test_a_partition_replaces_stale_rows_rather_than_merging(conn: psycopg.Connection) -> None:
    seed(conn)
    materialize(conn)
    with conn.transaction(), conn.cursor() as cur:
        cur.execute("delete from sessions where id::text like '00000002%'")  # one session goes away
    materialize(conn)
    usage = rows(conn, "analytics.mart_daily_usage")
    assert usage[0][2] == 2, "the mart still reports a session the source no longer has"


def test_materializing_one_day_leaves_other_days_alone(conn: psycopg.Connection) -> None:
    seed(conn, day=DAY)
    seed(conn, day=OTHER_DAY)
    materialize(conn, DAY)
    materialize(conn, OTHER_DAY)
    before = rows(conn, "analytics.mart_daily_usage")
    assert {str(row[0]) for row in before} == {DAY, OTHER_DAY}

    materialize(conn, DAY)  # re-run ONE partition
    assert rows(conn, "analytics.mart_daily_usage") == before


def test_cost_is_null_not_zero_when_no_session_has_a_price(conn: psycopg.Connection) -> None:
    # 01-domain.md: an unknown model costs null, never 0. A mart that
    # coalesced to 0 would turn "we cannot price this" into "this was free".
    seed(conn, cost=None)
    materialize(conn)
    assert rows(conn, "analytics.mart_daily_usage")[0][7] is None


def test_an_empty_day_materializes_to_no_rows_not_a_zero_row(conn: psycopg.Connection) -> None:
    materialize(conn, "2026-03-09")
    assert rows(conn, "analytics.mart_daily_usage") == []


def test_the_mart_is_identical_in_either_mode(conn: psycopg.Connection, database: str) -> None:
    """The gate's phrase, made executable.

    `analytics` mode reads Airbyte's synced copy; `public` mode reads the app
    schema. If the warehouse copy is faithful, the marts must be byte-equal —
    that equality is the only thing that makes a mart-backed number
    trustworthy.
    """
    seed(conn)
    with conn.transaction(), conn.cursor() as cur:
        # Stand in for Airbyte's landed tables: same columns, plus the
        # _airbyte_* metadata its destination adds, so the mart SQL is proven
        # to ignore the extra columns rather than to have never met them.
        for table in ("sessions", "tool_calls"):
            cur.execute(f"create table analytics.raw_{table} as select * from public.{table}")
            cur.execute(
                f"alter table analytics.raw_{table} "
                f"add column _airbyte_raw_id text, add column _airbyte_extracted_at timestamptz, "
                f"add column _airbyte_meta jsonb, add column _airbyte_generation_id bigint"
            )

    os.environ["ELT_SOURCE_SCHEMA"] = "public"
    materialize(conn)
    from_app = (rows(conn, "analytics.mart_daily_usage"), rows(conn, "analytics.mart_tool_stats"))

    os.environ["ELT_SOURCE_SCHEMA"] = "analytics"
    assert source_table("sessions") == 'analytics."raw_sessions"'
    materialize(conn)
    from_warehouse = (
        rows(conn, "analytics.mart_daily_usage"),
        rows(conn, "analytics.mart_tool_stats"),
    )

    os.environ["ELT_SOURCE_SCHEMA"] = "public"
    assert from_warehouse == from_app
    assert from_app[0] != [], "both modes produced nothing — the comparison proved nothing"


def test_the_partition_window_is_utc_regardless_of_the_session_timezone(
    conn: psycopg.Connection, database: str
) -> None:
    """The window must be pinned to UTC exactly like the day label.

    `started_at >= %s::date` promotes the date using the SESSION TimeZone, so
    under a non-UTC session the window and the label disagree: rows leak into
    a neighbouring partition whose DELETE never ran, and the day under-reports.
    Found by the M7 review; this pins the fix against the ambient config that
    was silently making it correct.
    """
    seed(conn, day=DAY)
    # 23:30 UTC on the partition day — inside the UTC day, but on the NEXT
    # local day for any zone east of UTC and the PREVIOUS one for zones west.
    edge = datetime.fromisoformat(DAY).replace(tzinfo=timezone.utc) + timedelta(
        hours=23, minutes=30
    )
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """insert into sessions (id, project_id, started_at, ended_at, turn_count,
                   input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens,
                   est_cost_usd, model)
               values (%s, %s, %s, %s, 1, 7, 3, 0, 0, 0.5, 'claude-opus-5')""",
            ("99999999-0000-4000-8000-000000000001", "-demo-proj", edge, edge),
        )

    for session_tz in ("UTC", "America/New_York", "Asia/Tokyo"):
        with psycopg.connect(database) as tz_conn:
            with tz_conn.cursor() as cur:
                cur.execute(f"set time zone '{session_tz}'")
            materialize(tz_conn, DAY)
            with tz_conn.cursor() as cur:
                cur.execute(
                    "select day::text, sessions from analytics.mart_daily_usage order by day"
                )
                rows_out = cur.fetchall()
        assert rows_out == [(DAY, 4)], f"session tz {session_tz} changed the partition: {rows_out}"


def test_a_null_token_column_is_stored_coalesced_and_diverges_from_the_api(
    conn: psycopg.Connection,
) -> None:
    """What the coalesce actually does — and what it does NOT do.

    The M7 review caught this claiming to reconcile the mart with /query. It
    cannot: the catalog computes sum(input_tokens + output_tokens), which
    DROPS a row where either side is NULL, while summing the columns
    separately keeps the non-NULL side. The coalesce only protects this
    table's `not null` columns from an all-NULL group.

    `public.sessions` declares these NOT NULL, so a NULL can only arrive via
    the warehouse copy — a sync-fidelity defect, and clause 3 failing on it
    is the correct alarm rather than a false one.
    """
    start = datetime.fromisoformat(DAY).replace(tzinfo=timezone.utc) + timedelta(hours=9)
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            "insert into projects (id, path, name) values (%s, %s, %s) on conflict do nothing",
            ("-demo-proj", "demo.proj", "proj"),
        )
        # Only reachable through the nullable warehouse copy, so build the
        # stand-in and point the mart at it.
        cur.execute("create table analytics.raw_sessions (like public.sessions including defaults)")
        cur.execute("alter table analytics.raw_sessions alter column input_tokens drop not null")
        cur.execute(
            """insert into analytics.raw_sessions (id, project_id, started_at, ended_at,
                   turn_count, input_tokens, output_tokens, cache_read_tokens,
                   cache_creation_tokens, est_cost_usd, model)
               values (%s,%s,%s,%s,1,null,5,0,0,1.0,'claude-opus-5'),
                      (%s,%s,%s,%s,1,7,3,0,0,1.0,'claude-opus-5')""",
            (
                "aaaaaaaa-0000-4000-8000-000000000001",
                "-demo-proj",
                start,
                start,
                "aaaaaaaa-0000-4000-8000-000000000002",
                "-demo-proj",
                start,
                start,
            ),
        )

    # Only the usage mart reads sessions; the tool mart needs its own
    # stand-in to exist before analytics mode can materialize anything.
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            "create table analytics.raw_tool_calls (like public.tool_calls including defaults)"
        )

    os.environ["ELT_SOURCE_SCHEMA"] = "analytics"
    try:
        materialize(conn, DAY)
    finally:
        os.environ["ELT_SOURCE_SCHEMA"] = "public"

    row = rows(conn, "analytics.mart_daily_usage")[0]
    _, _, _, input_tokens, output_tokens, *_ = row
    assert (input_tokens, output_tokens) == (7, 8)

    # And the divergence the old comment claimed to have closed is REAL:
    with conn.cursor() as cur:
        cur.execute("select sum(input_tokens + output_tokens) from analytics.raw_sessions")
        api_expression = cur.fetchone()[0]
    assert api_expression == 10
    assert input_tokens + output_tokens == 15, "mart and API differ under NULL — by design, tested"


def test_an_all_null_token_group_materializes_zero_rather_than_aborting(
    conn: psycopg.Connection,
) -> None:
    """What the coalesce in DAILY_USAGE_SQL is actually for.

    SQL `sum()` already ignores NULLs, so `sum(coalesce(x,0))` and `sum(x)`
    are IDENTICAL for any group with at least one non-NULL value — the
    earlier version of this test seeded a mixed group and therefore pinned
    nothing (M7 review round 3, caught by deleting both coalesces and
    watching the suite stay green).

    The only case the coalesce changes is a group where EVERY row is NULL:
    bare `sum()` returns NULL, which violates mart_daily_usage's `not null`
    column and aborts the whole partition. Airbyte's copy makes every column
    nullable, so this is reachable exactly there.
    """
    start = datetime.fromisoformat(DAY).replace(tzinfo=timezone.utc) + timedelta(hours=9)
    with conn.transaction(), conn.cursor() as cur:
        cur.execute(
            "insert into projects (id, path, name) values (%s, %s, %s) on conflict do nothing",
            ("-demo-proj", "demo.proj", "proj"),
        )
        for table in ("sessions", "tool_calls"):
            cur.execute(
                f"create table analytics.raw_{table} (like public.{table} including defaults)"
            )
        for column in ("input_tokens", "output_tokens", "cache_read_tokens"):
            cur.execute(f"alter table analytics.raw_sessions alter column {column} drop not null")
        # EVERY row NULL for the token columns — the case that aborts.
        cur.execute(
            """insert into analytics.raw_sessions (id, project_id, started_at, ended_at,
                   turn_count, input_tokens, output_tokens, cache_read_tokens,
                   cache_creation_tokens, est_cost_usd, model)
               values (%s,%s,%s,%s,1,null,null,null,0,1.0,'claude-opus-5'),
                      (%s,%s,%s,%s,1,null,null,null,0,1.0,'claude-opus-5')""",
            (
                "bbbbbbbb-0000-4000-8000-000000000001",
                "-demo-proj",
                start,
                start,
                "bbbbbbbb-0000-4000-8000-000000000002",
                "-demo-proj",
                start,
                start,
            ),
        )

    os.environ["ELT_SOURCE_SCHEMA"] = "analytics"
    try:
        materialize(conn, DAY)
    finally:
        os.environ["ELT_SOURCE_SCHEMA"] = "public"

    row = rows(conn, "analytics.mart_daily_usage")[0]
    _, _, sessions, input_tokens, output_tokens, cache_read, *_ = row
    assert (sessions, input_tokens, output_tokens, cache_read) == (2, 0, 0, 0)
