"""Connector entrypoint — the same one Airbyte invokes inside its image.

`uv run python main.py spec | check --config … | discover --config … |
read --config … --catalog …` is the whole protocol, runnable by hand. Being
able to drive a connector from the CLI without the platform is what makes
one debuggable.
"""

import sys

from airbyte_cdk.entrypoint import launch

from source_saasparilla import SourceSaasparilla

if __name__ == "__main__":
    launch(SourceSaasparilla(), sys.argv[1:])
