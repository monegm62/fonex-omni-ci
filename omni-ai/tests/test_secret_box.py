"""AES-GCM secrets are byte-compatible with omni-core's Omni::SecretBox."""

import hashlib

import pytest

from app.secret_box import (
    SecretBoxError,
    decrypt_json,
    decrypt_string,
    encrypt_json,
    encrypt_string,
    mask,
    resolve_key,
)

# Produced by Ruby OpenSSL exactly as Omni::SecretBox does (key "vector-key-1", fixed nonce).
RUBY_VECTOR = "v1:AQEBAQEBAQEBAQEBVPHoTy4PpKfZZDh4m/xQxyZUhOErSd0Ouw1mOaOsRm9Bq8LRt5p/o5Rd"


def test_decrypts_a_value_written_by_omni_core() -> None:
    key = hashlib.sha256(b"vector-key-1").digest()
    assert decrypt_json(RUBY_VECTOR, key) == {"api_key": "sk-test-1234"}


def test_round_trip_and_tamper_detection() -> None:
    key = resolve_key({"OMNI_SECRETS_KEY": "unit-key"})
    sealed = encrypt_string("سر مهم", key)
    assert sealed.startswith("v1:")
    assert decrypt_string(sealed, key) == "سر مهم"
    assert decrypt_json(encrypt_json({"a": 1}, key), key) == {"a": 1}
    assert decrypt_json(None, key) == {}

    tampered = sealed[:-4] + ("AAAA" if not sealed.endswith("AAAA") else "BBBB")
    with pytest.raises(SecretBoxError):
        decrypt_string(tampered, key)
    with pytest.raises(SecretBoxError):
        decrypt_string(sealed, resolve_key({"OMNI_SECRETS_KEY": "other-key"}))
    with pytest.raises(SecretBoxError, match="format"):
        decrypt_string("plain", key)
    with pytest.raises(SecretBoxError, match="truncated"):
        decrypt_string("v1:AAAA", key)


def test_key_sources_and_production_rule(tmp_path) -> None:  # type: ignore[no-untyped-def]
    key_file = tmp_path / "key"
    key_file.write_text("file-key\n")
    assert (
        resolve_key({"OMNI_SECRETS_KEY_FILE": str(key_file)})
        == hashlib.sha256(b"file-key").digest()
    )
    assert resolve_key({"OMNI_SECRETS_KEY": " env-key "}) == hashlib.sha256(b"env-key").digest()
    assert len(resolve_key({})) == 32
    with pytest.raises(SecretBoxError, match="production"):
        resolve_key({}, production=True)


def test_mask_never_reveals_the_secret() -> None:
    assert mask(None) == {"configured": False, "last4": None}
    assert mask("sk-abcdef1234") == {"configured": True, "last4": "1234"}
    assert mask("abc") == {"configured": True, "last4": "****"}


def test_model_indexes_match_the_migration() -> None:
    from pathlib import Path

    from app.db import Base

    versions = Path(__file__).parents[1] / "alembic" / "versions"
    migration = "\n".join(p.read_text(encoding="utf-8") for p in versions.glob("*.py"))
    for table in Base.metadata.tables.values():
        for index in table.indexes:
            assert f'"{index.name}"' in migration, index.name


def test_decrypts_a_value_written_by_omni_flows() -> None:
    vector = "v1:AgICAgICAgICAgIC6hWDUb163IdH6QP44SOFMhKF3OVBh/2COLgdDW39iUnenbGU+Kads5Hk"
    key = hashlib.sha256(b"vector-key-1").digest()
    assert decrypt_json(vector, key) == {"api_key": "sk-node-5678"}
