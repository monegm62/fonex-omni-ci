/** Data from outside, made safe to keep: Postgres takes no NUL or half a surrogate pair. */
import { FORBIDDEN_KEYS } from './expressions.js';
import { StepError } from './ports.js';

const UNSTORABLE = /\0|\p{Surrogate}/gu;
const MAX_DEPTH = 30;

export function clean(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.replace(UNSTORABLE, '');
  if (typeof value !== 'object' || value === null) return value;
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) return value.map((v) => clean(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !FORBIDDEN_KEYS.has(key))
      .map(([key, v]) => [key.replace(UNSTORABLE, ''), clean(v, depth + 1)]),
  );
}

/** Cuts by characters, so a pair is never split. */
export const cut = (text: string, max: number) =>
  text.length <= max ? text : [...text].slice(0, max).join('');

/** `name` or `params.name.inner`, written only as own properties. */
export function assignParam(params: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.trim().replace(/^params\./, '').split('.');
  if (keys.some((k) => !k || FORBIDDEN_KEYS.has(k))) throw new StepError(`Invalid variable name: ${cut(path, 64)}`);
  let target = params;
  for (const key of keys.slice(0, -1)) {
    const inner = Object.hasOwn(target, key) ? target[key] : undefined;
    target =
      typeof inner === 'object' && inner !== null
        ? (inner as Record<string, unknown>)
        : ((target[key] = {}) as Record<string, unknown>);
  }
  target[keys[keys.length - 1]] = clean(value);
}
