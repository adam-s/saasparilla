"""Emit the Python side of the shared pipeline fixtures as JSON on stdout.

Used by tools/pipeline-fixtures.ts, which runs the TS side in-process and
refuses to write the fixture unless the two agree. Not imported by the
service.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from scrubber.redact import redact_string  # noqa: E402
from scrubber.reduce import reduce_hook_payload, strip_bodies  # noqa: E402

fixture_dir = Path(sys.argv[1])
# Pins the "no usable timestamp" fallback so those cases are comparable.
now = datetime.fromisoformat(sys.argv[2].replace("Z", "+00:00"))

redaction = json.loads((fixture_dir / "redaction-cases.json").read_text())
reduction = json.loads((fixture_dir / "reduction-cases.json").read_text())

out = {
    "redaction": [
        dict(zip(("expected", "counts"), redact_string(case["input"]), strict=True))
        for case in redaction["cases"]
    ],
    "reduction": [reduce_hook_payload(case["input"], now) for case in reduction["reduction"]],
    "stripping": [strip_bodies(case["input"]) for case in reduction["stripping"]],
}
json.dump(out, sys.stdout)
