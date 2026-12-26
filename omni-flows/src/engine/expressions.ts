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

type Part = string | { path: string };

/** The template cut into its own text and the values it asks for. */
function parts(template: unknown): Part[] {
  const text = stringify(template);
  const out: Part[] = [];
  let at = 0;
  for (const match of text.matchAll(EXPRESSION)) {
    out.push(text.slice(at, match.index), { path: match[1]! });
    at = match.index + match[0].length;
  }
  return [...out, text.slice(at)];
}

/** What the flow's author typed; everything else may come from a customer. */
const authored = (path: string) => /^(config|translate)\./.test(path);

/**
 * An address: a value stays inside the place the author gave it. It cannot choose the server, leave its
 * part of the path or add a parameter.
 */
export function renderAddress(template: unknown, scope: unknown): string {
  let address = '';
  let guarded = false;
  for (const part of parts(template)) {
    if (typeof part === 'string') address += part;
    else {
      const value = stringify(lookup(scope, part.path));
      if (authored(part.path)) address += value;
      else {
        if (!/^\s*[a-z][a-z0-9+.-]*:\/\/[^/?#\\]+[/?#]/i.test(address)) {
          throw new Error('Only a configuration value can set the server of the address');
        }
        guarded = true;
        address += encodeURIComponent(value);
      }
    }
  }
  const path = address.replace(/[?#].*$/s, '');
  if (guarded && path.split(/[/\\]/).some((piece) => /^(\.|%2e){1,2}$/i.test(piece.trim()))) {
    throw new Error('A value cannot leave its part of the address');
  }
  return address.slice(0, MAX_RENDERED).trim();
}

/** A JSON body: a value inside quotes is escaped, one outside them becomes one JSON value. */
export function renderJson(template: unknown, scope: unknown): string {
  let body = '';
  let quoted = false;
  for (const part of parts(template)) {
    if (typeof part === 'string') {
      for (let i = 0; i < part.length; i += 1) {
        if (quoted && part[i] === '\\') i += 1;
        else if (part[i] === '"') quoted = !quoted;
      }
      body += part;
    } else {
      const value = lookup(scope, part.path);
      body += quoted ? JSON.stringify(stringify(value)).slice(1, -1) : jsonValue(value);
    }
  }
  return body.slice(0, MAX_RENDERED);
}

/** A form body: `a={{params.a}}&b=1`. */
export const renderForm = (template: unknown, scope: unknown): string =>
  parts(template)
    .map((part) => {
      if (typeof part === 'string') return part;
      const value = stringify(lookup(scope, part.path));
      return authored(part.path) ? value : encodeURIComponent(value);
    })
    .join('')
    .slice(0, MAX_RENDERED);

/** Text that already is JSON (a number typed by the customer, a kept answer) goes in as it is. */
function jsonValue(value: unknown): string {
  if (typeof value !== 'string') return JSON.stringify(value ?? null);
  try {
    JSON.parse(value);
    return value;
  } catch {
    return JSON.stringify(value);
  }
}

export const render = (template: unknown, scope: unknown): string =>
  stringify(template)
    .replace(EXPRESSION, (_whole, path: string) => stringify(lookup(scope, path)))
    .slice(0, MAX_RENDERED);
