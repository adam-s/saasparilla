"""The Dagster layer itself — the part `pnpm check` never loaded.

test_marts.py exercises the SQL through `replace_partition`, and the
acceptance script exercises `materialize_*`. Nothing loaded the ASSETS, so a
broken `@dg.asset` decorator or a renamed wrapper would leave the whole gate
green and only surface in an acceptance run (M7 review, N6).

These are cheap: no database, no Airbyte, no Dagster instance — just the
definitions resolving.
"""

import os

import dagster as dg

from pipeline.defs import marts


def test_both_mart_assets_load_and_are_daily_partitioned() -> None:
    defs = dg.Definitions(assets=[marts.mart_daily_usage, marts.mart_tool_stats])
    # Resolving the repository is what would fail on a broken decorator.
    defs.get_repository_def()
    keys = {
        key.to_user_string()
        for asset in (marts.mart_daily_usage, marts.mart_tool_stats)
        for key in asset.keys
    }
    assert keys == {"mart_daily_usage", "mart_tool_stats"}
    for asset in (marts.mart_daily_usage, marts.mart_tool_stats):
        assert asset.partitions_def is marts.daily


def test_the_asset_wrappers_call_the_extracted_functions(monkeypatch) -> None:
    """The wrappers must stay thin. If one stopped calling its function — or
    called the other one — every SQL test would still pass."""
    called: list[tuple[str, str]] = []
    monkeypatch.setattr(
        marts, "materialize_daily_usage", lambda day: called.append(("usage", day)) or 1
    )
    monkeypatch.setattr(
        marts, "materialize_tool_stats", lambda day: called.append(("tools", day)) or 2
    )

    for asset, expected in ((marts.mart_daily_usage, "usage"), (marts.mart_tool_stats, "tools")):
        result = asset(dg.build_asset_context(partition_key="2026-03-04"))
        assert isinstance(result, dg.MaterializeResult)
        assert called[-1] == (expected, "2026-03-04")


def test_marts_depend_on_the_airbyte_streams_only_in_analytics_mode() -> None:
    # A hardcoded dep would fail the whole definitions load on a machine with
    # no Airbyte; no dep at all would leave AutomationCondition.eager() with
    # nothing to be eager about.
    os.environ["ELT_SOURCE_SCHEMA"] = "public"
    assert marts.upstream("sessions") == []
    os.environ["ELT_SOURCE_SCHEMA"] = "analytics"
    assert [key.to_user_string() for key in marts.upstream("sessions")] == ["raw_sessions"]
    os.environ["ELT_SOURCE_SCHEMA"] = "public"


def test_the_project_definitions_resolve_without_airbyte_credentials(
    monkeypatch: object,
) -> None:
    """`dg` autoloads pipeline/.env, so clearing the shell is not enough —
    the variables have to go from the process (M7 review noted this trap)."""
    for name in ("AIRBYTE_WORKSPACE_ID", "AIRBYTE_CLIENT_ID", "AIRBYTE_CLIENT_SECRET"):
        os.environ.pop(name, None)

    import importlib

    from pipeline.defs import airbyte_ingest

    importlib.reload(airbyte_ingest)
    assert airbyte_ingest.defs().assets is None, "Airbyte assets must be absent, not broken"
