"""Airbyte connections as Dagster assets.

The conceptual payload of the whole phase: Dagster does NOT reimplement
ingestion. Each Airbyte stream becomes an asset in the graph; materializing
it calls Airbyte's API and waits. That is what lets `mart_daily_usage`
declare a dependency on the synced table rather than on a hope that a sync
ran first.

Loaded defensively: with no Airbyte reachable (CI, a fresh clone, the
maintainer's laptop before `abctl local install`), this module contributes
NO assets rather than failing the whole definitions load. The marts are the
milestone's testable core and must stay loadable without a platform — which
is the same "runs in either mode" property the mart SQL has.
"""

import os

import dagster as dg

WORKSPACE_ID = os.environ.get("AIRBYTE_WORKSPACE_ID")
CLIENT_ID = os.environ.get("AIRBYTE_CLIENT_ID")
CLIENT_SECRET = os.environ.get("AIRBYTE_CLIENT_SECRET")
REST_API = os.environ.get("AIRBYTE_API_BASE", "http://localhost:8000/api/public/v1")
# Both bases are required on OSS: the public API cannot describe connections
# on its own, and dagster-airbyte reads the configuration API for that.
CONFIG_API = os.environ.get("AIRBYTE_CONFIG_API_BASE", "http://localhost:8000/api/v1")

_configured = all(value not in (None, "") for value in (WORKSPACE_ID, CLIENT_ID, CLIENT_SECRET))


@dg.definitions
def defs() -> dg.Definitions:
    if not _configured:
        # Silent by design at import time; `dg list defs` shows the marts and
        # nothing Airbyte-shaped, which is the honest picture of a machine
        # with no Airbyte on it.
        return dg.Definitions()

    # AirbyteWorkspace, NOT AirbyteCloudWorkspace: the Cloud class ignores
    # rest_api_base_url and calls api.airbyte.com, which answers 401 for a
    # local instance's credentials — a self-hosted deployment pointed at
    # someone else's control plane.
    from dagster_airbyte import AirbyteWorkspace, build_airbyte_assets_definitions

    workspace = AirbyteWorkspace(
        workspace_id=WORKSPACE_ID,
        client_id=CLIENT_ID,
        client_secret=CLIENT_SECRET,
        rest_api_base_url=REST_API,
        configuration_api_base_url=CONFIG_API,
    )
    return dg.Definitions(
        assets=build_airbyte_assets_definitions(workspace=workspace),
        resources={"airbyte": workspace},
    )
