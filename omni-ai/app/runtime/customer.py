"""Who the customer of a conversation is, for the tools an AI Agent calls (review finding B30).

omni-core answers it from the channel, never from what somebody typed: on WhatsApp the number that
writes (``phone_proof: sender``), on e-mail the address the answer goes to (``email_proof:
reply_address``), on a web chat the id the shop's own site signed. A value without a proof is not
sent at all. An e-mail's sender can be forged and nothing here can tell, so a tool that may change
something and takes the e-mail always waits for an approval (``changes_by_email``).

- Every MCP call carries a signed token (``_meta``, key ``META_KEY``) and every Function call a
  ``context``: the workspace, the conversation and the contact.
- A tool's parameter can be bound to the customer's phone or e-mail
  (``agent_tools.customer_params``). The model neither sees nor fills it, and without a proof the
  tool does not run.
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from app.core_client import CoreUnavailable, OmniCoreClient

logger = logging.getLogger(__name__)
META_KEY = "omni-ai/context"
FIELDS = ("phone", "email", "identifier")  # what a parameter can be bound to
_NAMES = {"phone": "phone number", "email": "e-mail address", "identifier": "customer ID"}


class CustomerUnknown(Exception):
    """A bound parameter has no proven value; the message is for the model."""

    def __init__(self, field: str) -> None:
        super().__init__(
            f"This channel does not confirm the customer's {_NAMES[field]}, so this tool cannot "
            "be used in this conversation. Offer a colleague."
        )


@dataclass(frozen=True)
class Customer:
    conversation_id: int
    contact_id: int | None
    identifier: str | None = None  # the id the shop's own site signed for its web chat
    phone: str | None = None
    phone_proof: str | None = None
    email: str | None = None
    email_proof: str | None = None

    def proven(self, field: str) -> str | None:
        """omni-core names an ``identifier`` only when the site signed it."""
        proof = {"phone": self.phone_proof, "email": self.email_proof}.get(field, "signed")
        value: str | None = getattr(self, field)
        return value if proof else None

    def claims(self, fields: set[str]) -> dict[str, Any]:
        """The contact, and of the rest only the ``fields`` the Admin gave this tool."""
        found: dict[str, Any] = {"contact_id": self.contact_id}
        for field in FIELDS:
            if field in fields:
                found[field] = self.proven(field)
                if field != "identifier":
                    found[f"{field}_proof"] = getattr(self, f"{field}_proof")
        return found


def changes_by_email(customer_params: dict[str, str] | None, *, read_only: bool) -> bool:
    """Whether a tool must wait for an approval whatever its switch says."""
    return not read_only and "email" in (customer_params or {}).values()


Reader = Callable[[], Customer | None]


def nobody() -> Customer | None:
    """Test Chat, evals and simulations: there is no customer."""
    return None


def reader(core: OmniCoreClient, *, account_id: int, conversation_id: int | None) -> Reader:
    """Asks omni-core once, when the first tool needs it. None when it does not answer: a bound
    tool then refuses to run."""
    if not conversation_id:
        return nobody
    kept: list[Customer | None] = []

    def read() -> Customer | None:
        if not kept:
            kept.append(_fetch(core, account_id, conversation_id))
        return kept[0]

    return read


def _fetch(core: OmniCoreClient, account_id: int, conversation_id: int) -> Customer | None:
    try:
        response = core.get(f"/ai_customers/{conversation_id}", account_id=account_id, timeout=5.0)
        body = response.json() if response.status_code == 200 else None
    except (CoreUnavailable, ValueError):
        body = None
    if not isinstance(body, dict):
        logger.warning(
            "Conversation %s: omni-core did not say who the customer is", conversation_id
        )
        return None
    texts = {
        name: str(body[name]) if body.get(name) else None
        for name in ("identifier", "phone", "phone_proof", "email", "email_proof")
    }
    contact_id = body.get("contact_id")
    return Customer(conversation_id, int(contact_id) if contact_id else None, **texts)


def without(schema: dict[str, Any], names: dict[str, str]) -> dict[str, Any]:
    """A tool's input schema as the model sees it: without its bound parameters."""
    if not names:
        return schema
    out = dict(schema)
    out["properties"] = {
        k: v for k, v in (schema.get("properties") or {}).items() if k not in names
    }
    if "required" in schema:
        out["required"] = [k for k in schema["required"] if k not in names]
    return out
