"""Drops cached workspace access when omni-core changes a member's role or removes them
(Phase 11 design §8)."""

import asyncio
import json
import logging
from collections.abc import Callable
from typing import Any

from redis.asyncio import Redis

from app.workspace import WorkspaceAccessClient

logger = logging.getLogger(__name__)

# The plain name is the one in the design. omni-core publishes through redis-namespace, which
# is expected to put "alfred:" in front of it, so both are subscribed. Pub/sub ignores the database
# number of the URL.
CHANNELS = ("omni:access:invalidate", "alfred:omni:access:invalidate")


def _connect(url: str) -> Redis:
    return Redis.from_url(url, socket_keepalive=True)


def handle_message(data: bytes, access: WorkspaceAccessClient) -> None:
    try:
        body = json.loads(data)
        account_id, user_id = body["account_id"], body["user_id"]
        # type() and not isinstance(): true is not an id.
        if not all(type(value) is int and value > 0 for value in (account_id, user_id)):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        logger.warning("Ignored a malformed access invalidation message")
        return
    access.invalidate(account_id, user_id)


async def listen(
    redis_url: str,
    access: WorkspaceAccessClient,
    *,
    connect: Callable[[str], Any] = _connect,
    retry_delay: float = 1.0,
) -> None:
    """Runs until cancelled. A Redis outage only delays it: the cache then ages out as before."""
    lost = False
    while True:
        try:
            async with connect(redis_url) as client, client.pubsub() as pubsub:
                await pubsub.subscribe(*CHANNELS)
                while True:
                    message = await pubsub.get_message(timeout=30.0)
                    if message is None:
                        continue
                    if message["type"] == "subscribe":
                        # Also sent when redis-py reconnects by itself: messages may be missed.
                        access.clear()
                        lost = False
                    elif message["type"] == "message":
                        handle_message(message["data"], access)
        except Exception as exc:  # CancelledError is not an Exception: shutdown passes.
            if not lost:
                logger.warning("Access invalidation is not listening: %s", type(exc).__name__)
            lost = True
            await asyncio.sleep(retry_delay)
