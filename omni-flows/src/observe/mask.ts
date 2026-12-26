/** Design 13: secrets never reach a step log or the Debug output. */
import { MASK } from '../flows/transfer.js';

/** The names and rule of omni-ai's `app/privacy/secrets_mask.py`: keep the two alike. */
const SECRET_NAME =
  /(^|[-_.])((proxy-)?authorization|(x[-_]?)?api[-_]?key|(set-)?cookie|((client|x)[-_]?)?secret([-_]?key)?|(private|access)[-_]?key|password|(access|refresh|bearer|auth|x[-_]?auth|session|user|id|api|csrf|client)[-_]?token)$|(^|\.)token$/i;
/** `userPassword` reads as `user_Password`, `params.api_key` as secret as `api_key`. */
const secret = (name: string) => SECRET_NAME.test(name.trim().replace(/(?<=[a-z0-9])(?=[A-Z])/g, '_'));
/** A bearer token or one of our API keys inside any text. */
const IN_TEXT = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}|\bfxk_[A-Za-z0-9_-]{20,}/g;

export const scrub = (text: string): string =>
  text.replace(IN_TEXT, (_all, bearer?: string) => (bearer ? `Bearer ${MASK}` : MASK));

export function mask(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrub(value);
  if (typeof value !== 'object' || value === null || depth > 30) return value;
  if (Array.isArray(value)) return value.map((v) => mask(v, depth + 1));
  // A header written as { key, value }, as a node's settings keep it, or { name, value }.
  const { key: k, name } = value as { key?: unknown; name?: unknown };
  const pair = [k, name].some((n) => typeof n === 'string' && secret(n));
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key,
      secret(key) || (pair && key === 'value') ? MASK : mask(v, depth + 1),
    ]),
  );
}
