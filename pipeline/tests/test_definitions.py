"""The Dagster layer itself — the part `pnpm check` never loaded.

test_marts.py exercises the SQL through `replace_partition`, and the
acceptance script exercises `materialize_*`. Nothing loaded the ASSETS, so a
broken `@dg.asset` decorator or a renamed wrapper would leave the whole gate
green and only surface in an acceptance run (M7 review, N6).

These are cheap: no database, no Airbyte, no Dagster instance — just the
definitions resolving.
"""

import subprocess
import sys
from pathlib import Path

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


DEPS_PROBE = """
import os, sys
os.environ["ELT_SOURCE_SCHEMA"] = sys.argv[1]
from pipeline.defs import marts
# EVERY mart, enumerated from the module — naming one asset here is how
# `mart_tool_stats` kept a hardcoded dep through a green suite (M7 round 4),
# which is the house rule "a check saying 'every X' ENUMERATES X".
assets = [v for v in vars(marts).values() if hasattr(v, "specs") and hasattr(v, "keys")]
out = {}
for asset in assets:
    for spec in asset.specs:
        out[spec.key.to_user_string()] = sorted(d.asset_key.to_user_string() for d in spec.deps)
print(sorted(out.items()))
"""


def test_marts_depend_on_the_airbyte_streams_only_in_analytics_mode() -> None:
    """Asserts the ASSET's deps, in a subprocess, per mode.

    `deps=` is frozen when the decorator runs, so flipping the env var inside
    an already-imported process cannot change it — an earlier version of this
    test called `upstream()` directly and passed even with both deps
    hardcoded (M7 review round 3). A subprocess is the only way to observe
    what the asset actually carries.
    """
    expectations = {
        "public": "[('mart_daily_usage', []), ('mart_tool_stats', [])]",
        "analytics": (
            "[('mart_daily_usage', ['raw_sessions']), ('mart_tool_stats', ['raw_tool_calls'])]"
        ),
    }
    for mode, expected in expectations.items():
        result = subprocess.run(
            [sys.executable, "-c", DEPS_PROBE, mode],
            capture_output=True,
            text=True,
            check=True,
            cwd=Path(__file__).resolve().parents[1],
        )
        assert result.stdout.strip() == expected, f"{mode} mode: {result.stdout.strip()}"


LOAD_PROBE = """
import os, sys
for name in ("AIRBYTE_WORKSPACE_ID", "AIRBYTE_CLIENT_ID", "AIRBYTE_CLIENT_SECRET"):
    os.environ.pop(name, None)
os.environ["ELT_SOURCE_SCHEMA"] = "public"
# Through the project's OWN entrypoint — what `dg` resolves — so a broken
# definitions.py fails here rather than only in the UI.
from pipeline.definitions import defs as project_defs
resolved = project_defs()
keys = sorted(k.to_user_string() for a in (resolved.assets or []) for k in a.keys)
print(",".join(keys))
"""


def test_the_whole_project_loads_with_no_airbyte_credentials() -> None:
    """Loads `load_from_defs_folder` — what `dg` itself runs — not just one
    submodule. An earlier version imported `airbyte_ingest` directly, so a
    broken `definitions.py` left the suite green (M7 review round 3).

    In a SUBPROCESS because `dg` autoloads pipeline/.env: clearing the shell
    is not enough, the variables have to be gone from the process.
    """
    result = subprocess.run(
        [sys.executable, "-c", LOAD_PROBE],
        capture_output=True,
        text=True,
        check=True,
        cwd=Path(__file__).resolve().parents[1],
    )
    keys = result.stdout.strip().split(",")
    assert keys == ["mart_daily_usage", "mart_tool_stats"], (
        f"the marts must load, and nothing Airbyte-shaped may: {keys}"
    )
