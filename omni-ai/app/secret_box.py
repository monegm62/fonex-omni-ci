"""AES-256-GCM secrets, byte-compatible with omni-core's ``Omni::SecretBox``.

Envelope: ``"v1:" + base64(nonce[12] + tag[16] + ciphertext)``; key = SHA-256 of
``OMNI_SECRETS_KEY_FILE`` content or ``OMNI_SECRETS_KEY``. One key for both services,
so the installer manages a single secret.
"""

import base64
import hashlib
import json
import os
from pathlib import Path
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

PREFIX = "v1:"
NONCE_BYTES = 12
TAG_BYTES = 16
_DEV_FALLBACK = "omni_secret_box:omni-dev-ephemeral-secret-key"


class SecretBoxError(Exception):
    """Raised when a secret cannot be decrypted or no key is configured."""


def resolve_key(env: dict[str, str] | None = None, production: bool = False) -> bytes:
    source = os.environ if env is None else env
    key_file = source.get("OMNI_SECRETS_KEY_FILE", "").strip()
    if key_file and Path(key_file).is_file():
        return hashlib.sha256(Path(key_file).read_text(encoding="utf-8").strip().encode()).digest()
    raw = source.get("OMNI_SECRETS_KEY", "").strip()
    if raw:
        return hashlib.sha256(raw.encode()).digest()
    if production:
        raise SecretBoxError("OMNI_SECRETS_KEY_FILE or OMNI_SECRETS_KEY must be set in production")
    return hashlib.sha256(_DEV_FALLBACK.encode()).digest()


def encrypt_string(plaintext: str, key: bytes) -> str:
    nonce = os.urandom(NONCE_BYTES)
    sealed = AESGCM(key).encrypt(nonce, plaintext.encode(), None)
    ciphertext, tag = sealed[:-TAG_BYTES], sealed[-TAG_BYTES:]
    return PREFIX + base64.b64encode(nonce + tag + ciphertext).decode()


def decrypt_string(encoded: str, key: bytes) -> str:
    if not encoded.startswith(PREFIX):
        raise SecretBoxError("Unsupported ciphertext format")
    try:
        blob = base64.b64decode(encoded[len(PREFIX) :], validate=True)
    except ValueError as exc:
        raise SecretBoxError("Invalid ciphertext encoding") from exc
    if len(blob) < NONCE_BYTES + TAG_BYTES:
        raise SecretBoxError("Ciphertext payload truncated")
    nonce, tag, data = (
        blob[:NONCE_BYTES],
        blob[NONCE_BYTES : NONCE_BYTES + TAG_BYTES],
        blob[NONCE_BYTES + TAG_BYTES :],
    )
    try:
        return AESGCM(key).decrypt(nonce, data + tag, None).decode()
    except InvalidTag as exc:
        raise SecretBoxError("Secret decryption failed") from exc


def encrypt_json(value: dict[str, Any], key: bytes) -> str:
    return encrypt_string(json.dumps(value, separators=(",", ":")), key)


def decrypt_json(encoded: str | None, key: bytes) -> dict[str, Any]:
    if not encoded:
        return {}
    parsed = json.loads(decrypt_string(encoded, key))
    if not isinstance(parsed, dict):
        raise SecretBoxError("Secret payload is not an object")
    return parsed


def mask(secret: str | None) -> dict[str, Any]:
    """What the browser may see about a stored secret: is it set, and its last 4 characters."""
    if not secret:
        return {"configured": False, "last4": None}
    return {"configured": True, "last4": secret[-4:] if len(secret) >= 4 else "****"}
