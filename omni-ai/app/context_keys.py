"""The Ed25519 key that signs custom-tool context tokens (``<PREFIX>_JWT``; owner decision A).

The private key comes from ``OMNI_AI_CONTEXT_KEY_FILE`` (a PEM file) or ``OMNI_AI_CONTEXT_KEY``
(PEM text, or the base64 of the 32-byte raw seed). Production refuses to start without one.
Development and test generate an ephemeral key per process: there is no fixed fallback key, so a
token from one machine is never valid on another. The public half is served unauthenticated at
``/.well-known/jwks.json``; a tool's own backend verifies the token with it (algorithm EdDSA,
audience ``custom-tool:<tool_id>``).
"""

import base64
import binascii
import functools
import hashlib
import os
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

KEY_FILE_ENV = "OMNI_AI_CONTEXT_KEY_FILE"
KEY_ENV = "OMNI_AI_CONTEXT_KEY"
MISSING_MESSAGE = f"{KEY_FILE_ENV} or {KEY_ENV} must be set in production"


class ContextKeyError(Exception):
    """No usable signing key."""


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


@functools.lru_cache(maxsize=4)
def _parse(material: str) -> Ed25519PrivateKey:
    text = material.strip()
    try:
        if text.startswith("-----BEGIN"):
            key = serialization.load_pem_private_key(text.encode(), password=None)
        else:
            key = Ed25519PrivateKey.from_private_bytes(base64.b64decode(text, validate=True))
    except (ValueError, TypeError, binascii.Error) as exc:
        raise ContextKeyError("The context-token key is not a valid Ed25519 private key") from exc
    if not isinstance(key, Ed25519PrivateKey):
        raise ContextKeyError("The context-token key is not a valid Ed25519 private key")
    return key


@functools.lru_cache(maxsize=1)
def _ephemeral() -> Ed25519PrivateKey:
    return Ed25519PrivateKey.generate()


def signing_key(*, production: bool) -> Ed25519PrivateKey:
    path = os.environ.get(KEY_FILE_ENV, "").strip()
    if path:
        file = Path(path)
        if not file.is_file():
            raise ContextKeyError(f"{KEY_FILE_ENV} does not name a readable file")
        return _parse(file.read_text(encoding="utf-8"))
    raw = os.environ.get(KEY_ENV, "").strip()
    if raw:
        return _parse(raw)
    if production:
        raise ContextKeyError(MISSING_MESSAGE)
    return _ephemeral()


def public_raw(*, production: bool) -> bytes:
    return (
        signing_key(production=production)
        .public_key()
        .public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    )


def key_id(*, production: bool) -> str:
    """RFC 7638-style thumbprint of the public key, shortened."""
    return _b64url(hashlib.sha256(public_raw(production=production)).digest())[:16]


def jwks(*, production: bool) -> dict[str, Any]:
    return {
        "keys": [
            {
                "kty": "OKP",
                "crv": "Ed25519",
                "x": _b64url(public_raw(production=production)),
                "kid": key_id(production=production),
                "alg": "EdDSA",
                "use": "sig",
            }
        ]
    }


def clear_cache() -> None:
    _parse.cache_clear()
    _ephemeral.cache_clear()
