/** `{{path.to.value}}` only (design 8.2): own properties, missing gives an empty string. */
const EXPRESSION = /\{\{\s*([\p{L}\p{N}_$.-]+)\s*\}\}/gu;
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_RENDERED = 65_536;

export function lookup(scope: unknown, path: string): unknown {
  let value = scope;
  for (const key of path.split('.')) {
    if (typeof value !== 'object' || value === null) return undefined;
    if (FORBIDDEN_KEYS.has(key) || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

export function stringify(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

export const render = (template: unknown, scope: unknown): string =>
  stringify(template)
    .replace(EXPRESSION, (_whole, path: string) => stringify(lookup(scope, path)))
    .slice(0, MAX_RENDERED);
