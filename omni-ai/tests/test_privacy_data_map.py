"""Every table of omni-ai is named in the privacy data map (what an export holds, what an erase
does). The map is one file for the whole product, kept in omni-core."""

import json
from pathlib import Path

from app import models  # noqa: F401 - registers the tables
from app.db import Base

MAP = (
    Path(__file__).resolve().parents[2] / "chatwoot/engines/omni_core/config/privacy/data_map.json"
)


def test_every_table_is_in_the_map_and_no_other() -> None:
    named = {key for key in json.loads(MAP.read_text(encoding="utf-8")) if key[:8] == "omni_ai."}

    assert named == {str(name) for name in Base.metadata.tables}
