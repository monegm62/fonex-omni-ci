import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

/**
 * AES-256-GCM secrets helper, byte-compatible with omni-core's Omni::SecretBox
 * and omni-ai's app/secret_box.py.
 *
 * Envelope: "v1:" + base64(nonce[12] + authTag[16] + ciphertext)
 * Key: SHA-256 of OMNI_SECRETS_KEY_FILE content (trimmed) or OMNI_SECRETS_KEY (trimmed).
 */

export const SECRET_BOX_PREFIX = 'v1:';
const CIPHER_ALGO = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const DEV_FALLBACK = 'omni_secret_box:omni-dev-ephemeral-secret-key';
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export class SecretBoxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretBoxError';
  }
}

export interface MaskedSecret {
  configured: boolean;
  last4: string | null;
}

function sha256(input: string): Buffer {
  return createHash('sha256').update(input, 'utf8').digest();
}

export function resolveSecretsKey(
  env: NodeJS.ProcessEnv = process.env,
  production = false,
): Buffer {
  const keyFile = (env.OMNI_SECRETS_KEY_FILE ?? '').trim();
  if (keyFile) {
    try {
      const content = readFileSync(keyFile, 'utf8').trim();
      if (content) {
        return sha256(content);
      }
    } catch {
      if (production) {
        throw new SecretBoxError(`OMNI_SECRETS_KEY_FILE is not readable: ${keyFile}`);
      }
    }
    if (production) {
      throw new SecretBoxError(`OMNI_SECRETS_KEY_FILE is not readable: ${keyFile}`);
    }
  }

  const rawKey = (env.OMNI_SECRETS_KEY ?? '').trim();
  if (rawKey) {
    return sha256(rawKey);
  }

  if (production) {
    throw new SecretBoxError(
      'OMNI_SECRETS_KEY_FILE or OMNI_SECRETS_KEY must be set in production',
    );
  }

  return sha256(DEV_FALLBACK);
}

export function encryptString(plaintext: string, key: Buffer): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER_ALGO, key, nonce, { authTagLength: TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([nonce, tag, encrypted]);
  return `${SECRET_BOX_PREFIX}${payload.toString('base64')}`;
}

export function decryptString(encoded: string, key: Buffer): string {
  if (!encoded.startsWith(SECRET_BOX_PREFIX)) {
    throw new SecretBoxError('Unsupported ciphertext format');
  }
  const b64 = encoded.slice(SECRET_BOX_PREFIX.length);
  if (b64.length === 0 || b64.length % 4 !== 0 || !STRICT_BASE64_RE.test(b64)) {
    throw new SecretBoxError('Invalid ciphertext encoding');
  }
  const blob = Buffer.from(b64, 'base64');
  if (blob.length < NONCE_BYTES + TAG_BYTES) {
    throw new SecretBoxError('Ciphertext payload truncated');
  }

  const nonce = blob.subarray(0, NONCE_BYTES);
  const tag = blob.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
  const data = blob.subarray(NONCE_BYTES + TAG_BYTES);

  try {
    const decipher = createDecipheriv(CIPHER_ALGO, key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'unknown error';
    throw new SecretBoxError(`Secret decryption failed: ${detail}`);
  }
}

export function encryptJson(value: Record<string, unknown>, key: Buffer): string {
  return encryptString(JSON.stringify(value), key);
}

export function decryptJson(
  encoded: string | null | undefined,
  key: Buffer,
): Record<string, unknown> {
  if (!encoded) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(decryptString(encoded, key));
  } catch (err) {
    if (err instanceof SecretBoxError) throw err;
    const detail = err instanceof Error ? err.message : 'invalid JSON';
    throw new SecretBoxError(`Invalid JSON payload: ${detail}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new SecretBoxError('Secret payload is not an object');
  }
  return parsed as Record<string, unknown>;
}

export function maskSecret(secret: string | null | undefined): MaskedSecret {
  if (!secret) {
    return { configured: false, last4: null };
  }
  return {
    configured: true,
    last4: secret.length >= 4 ? secret.slice(-4) : '****',
  };
}
