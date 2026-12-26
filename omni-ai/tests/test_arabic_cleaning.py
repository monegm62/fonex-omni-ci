"""The cleaning of Arabic words for product search, on the examples that omni-core and omni-flows
read too. An example with its own ``product_search`` value names a difference that is on purpose."""

import json
from pathlib import Path

import pytest

from app.kb.text import normalize

EXAMPLES = json.loads(
    (Path(__file__).parents[2] / "dev/shared-tests/customer-words.json").read_text("utf-8")
)["arabic_cleaning"]


@pytest.mark.parametrize("example", EXAMPLES, ids=lambda e: e["text"])
def test_the_examples_of_all_services(example: dict[str, str]) -> None:
    expected = example.get("clean") or example["product_search"]
    assert normalize(example["text"]).strip() == expected
