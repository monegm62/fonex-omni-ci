import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decryptString,
  encryptString,
  resolveSecretsKey,
  SecretBoxError,
} from '../src/secret-box.js';

// Produced by this service (Node), decrypted by the Ruby spec (secret_box_spec.rb) with the same
// key and JSON; keeps the Node -> Ruby/Python direction honest.
const NODE_VECTOR = 'v1:AgICAgICAgICAgIC6hWDUb163IdH6QP44SOFMhKF3OVBh/2COLgdDW39iUnenbGU+Kads5Hk';

// Produced by Ruby OpenSSL (Omni::SecretBox) and verified by omni-ai/tests/test_secret_box.py
// Key = SHA-256("vector-key-1"), fixed 12-byte nonce, JSON {"api_key":"sk-test-1234"}.
const RUBY_VECTOR =
  'v1:AQEBAQEBAQEBAQEBVPHoTy4PpKfZZDh4m/xQxyZUhOErSd0Ouw1mOaOsRm9Bq8LRt5p/o5Rd';

describe('SecretBox (AES-256-GCM compatible with Omni::SecretBox)', () => {
  it('decrypts the shared Ruby/Python cross-language vector', () => {
    const key = createHash('sha256').update('vector-key-1').digest();
    expect(JSON.parse(decryptString(RUBY_VECTOR, key))).toEqual({ api_key: 'sk-test-1234' });
  });

  it('keeps producing the envelope the Ruby and Python sides decrypt', () => {
    const key = createHash('sha256').update('vector-key-1').digest();
    expect(JSON.parse(decryptString(NODE_VECTOR, key))).toEqual({ api_key: 'sk-node-5678' });
  });

  it('round-trips UTF-8 strings and JSON payloads and detects tampering', () => {
    const key = resolveSecretsKey({ OMNI_SECRETS_KEY: 'unit-key' });
    const sealed = encryptString('سر مهم', key);
    expect(sealed.startsWith('v1:')).toBe(true);
    expect(decryptString(sealed, key)).toBe('سر مهم');

    const tampered = sealed.slice(0, -4) + (sealed.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect(() => decryptString(tampered, key)).toThrow(SecretBoxError);

    const otherKey = resolveSecretsKey({ OMNI_SECRETS_KEY: 'other-key' });
    expect(() => decryptString(sealed, otherKey)).toThrow(SecretBoxError);
    expect(() => decryptString('plain', key)).toThrow(/format/i);
    expect(() => decryptString('v1:AAAA', key)).toThrow(/truncated/i);
    expect(() => decryptString('v1:!!!not-base64!!!', key)).toThrow(SecretBoxError);
  });

  it('resolves key from file, env, or dev fallback and fails fast in production', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omni-flows-secret-'));
    try {
      const keyFile = join(dir, 'secret.key');
      writeFileSync(keyFile, 'file-key\n', 'utf8');

      expect(resolveSecretsKey({ OMNI_SECRETS_KEY_FILE: keyFile })).toEqual(
        createHash('sha256').update('file-key').digest(),
      );
      expect(resolveSecretsKey({ OMNI_SECRETS_KEY: ' env-key ' })).toEqual(
        createHash('sha256').update('env-key').digest(),
      );
      expect(resolveSecretsKey({}).length).toBe(32);

      expect(() => resolveSecretsKey({}, true)).toThrow(/production/i);
      expect(() =>
        resolveSecretsKey({ OMNI_SECRETS_KEY_FILE: join(dir, 'missing.key') }, true),
      ).toThrow(/not readable/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
