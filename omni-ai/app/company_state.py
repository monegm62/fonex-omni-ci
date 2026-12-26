"""Whether a company is active, asked from omni-core before work that no person started.

A suspended or closed company gets no sync, enrichment, eval run or nightly job: they cost
money. When omni-core cannot answer, the last answer counts, and with none the company counts
as active: an outage must not stop every workspace's syncs.
"""

import time
from collections.abc import Callable

from app.config import get_settings
from app.core_client import CoreUnavailable, get_core_client

PATH = "/workspace-state"
CACHE_SECONDS = 30.0


def _ask_core(account_id: int) -> bool | None:
    try:
        response = get_core_client(get_settings()).get(PATH, account_id=account_id, timeout=3.0)
        body = response.json() if response.status_code == 200 else None
    except (CoreUnavailable, ValueError):
        return None
    active = body.get("active") if isinstance(body, dict) else None
    return active if isinstance(active, bool) else None


class CompanyState:
    def __init__(
        self,
        fetch: Callable[[int], bool | None],
        now: Callable[[], float] = time.monotonic,
    ) -> None:
        self._fetch = fetch
        self._now = now
        self._known: dict[int, tuple[float, bool]] = {}

    def active(self, account_id: int) -> bool:
        known = self._known.get(account_id)
        if known and known[0] > self._now():
            return known[1]
        answer = self._fetch(account_id)
        if answer is None:
            return known[1] if known else True
        self._known[account_id] = (self._now() + CACHE_SECONDS, answer)
        return answer


_state = CompanyState(_ask_core)


def company_active(account_id: int) -> bool:
    return _state.active(account_id)
