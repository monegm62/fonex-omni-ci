/**
 * "Load From Swagger": an OpenAPI 3 or Swagger 2 document, read in the browser, as the fields of
 * the API step. Only references inside the document are followed; nothing is fetched.
 */
export const MAX_SPEC_CHARS = 2 * 1024 * 1024;

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
/** A schema can grow without end through its own references. */
const MAX_DEPTH = 6;
const MAX_NODES = 500;
/** What the API step accepts (omni-flows catalogue). */
const MAX = { url: 4_096, key: 200, value: 4_096, rows: 100, body: 65_536 };

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const object = (value: unknown): Json => (isObject(value) ? value : {});
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export interface Spec {
  root: Json;
}

export interface Operation {
  key: string;
  method: string;
  path: string;
  summary: string;
}

export interface SpecRequest {
  url: string;
  method: string;
  query: [string, string][];
  headers: [string, string][];
  body: string;
}

export function parseSpec(source: string): Spec | null {
  try {
    const root = JSON.parse(source) as unknown;
    if (!isObject(root) || !isObject(root.paths)) return null;
    return text(root.openapi).startsWith('3.') || root.swagger === '2.0' ? { root } : null;
  } catch {
    return null;
  }
}

/** A reference is a URI fragment, so a name in it may be percent-encoded. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The value behind `$ref`s that point inside the document; anything else is empty. */
function deref({ root }: Spec, value: unknown): Json {
  let node = object(value);
  for (let hops = 0; typeof node.$ref === 'string'; hops += 1) {
    if (hops > MAX_DEPTH || !node.$ref.startsWith('#/')) return {};
    let target: unknown = root;
    for (const part of node.$ref.slice(2).split('/')) {
      const key = decoded(part).replace(/~1/g, '/').replace(/~0/g, '~');
      // `Object.hasOwn` covers the positions of a list too.
      target = typeof target === 'object' && target !== null && Object.hasOwn(target, key) ? (target as Json)[key] : undefined;
    }
    node = object(target);
  }
  return node;
}

export function operationsOf(spec: Spec): Operation[] {
  return Object.entries(object(spec.root.paths)).flatMap(([path, item]) =>
    Object.entries(deref(spec, item))
      .filter(([method]) => METHODS.includes(method))
      .map(([method, operation]) => ({
        key: `${method} ${path}`,
        method: method.toUpperCase(),
        path,
        summary: text(object(operation).summary),
      })),
  );
}

function sample(spec: Spec, value: unknown, depth: number, budget: { left: number }): unknown {
  const schema = deref(spec, value);
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (array(schema.enum).length) return array(schema.enum)[0];
  if (depth > MAX_DEPTH || (budget.left -= 1) < 0) return null;
  const next = (child: unknown) => sample(spec, child, depth + 1, budget);
  if (array(schema.allOf).length) {
    // The fields written beside `allOf` belong to the same object.
    const parts = [...array(schema.allOf), ...(isObject(schema.properties) ? [{ properties: schema.properties }] : [])];
    return Object.assign({}, ...parts.map((part) => object(next(part)))) as Json;
  }
  const choice = array(schema.oneOf)[0] ?? array(schema.anyOf)[0];
  if (choice !== undefined) return next(choice);
  if (schema.type === 'object' || isObject(schema.properties)) {
    const filled: [string, unknown][] = [];
    for (const [key, child] of Object.entries(object(schema.properties))) {
      if (budget.left <= 0) break;
      filled.push([key, next(child)]);
    }
    return Object.fromEntries(filled);
  }
  if (schema.type === 'array') return [next(schema.items)];
  if (schema.type === 'integer' || schema.type === 'number') return 0;
  if (schema.type === 'boolean') return false;
  return schema.type === 'string' ? '' : null;
}

/** A parameter or form field the request needs: required, or with a value in the document. */
const wanted = (spec: Spec) => (p: Json) => p.required === true || fieldValue(spec, p) !== '';

/** A parameter's example or default as field text; empty when the document gives none. */
function fieldValue(spec: Spec, parameter: Json): string {
  const schema = deref(spec, parameter.schema);
  const value = parameter.example ?? schema.example ?? parameter.default ?? schema.default;
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function baseUrl({ root }: Spec, item: Json, operation: Json): string {
  if (root.swagger === '2.0') {
    const schemes = array(operation.schemes ?? root.schemes).map(text);
    const scheme = schemes.length && !schemes.includes('https') ? schemes[0] : 'https';
    const host = text(root.host);
    return `${host ? `${scheme}://${host}` : ''}${text(root.basePath)}`;
  }
  const server = object(array(operation.servers ?? item.servers ?? root.servers)[0]);
  const variables = object(server.variables);
  return text(server.url).replace(/\{([^{}]+)\}/g, (whole, name: string) => text(object(variables[name]).default) || whole);
}

const FORM = 'application/x-www-form-urlencoded';
const pretty = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));

/** The body and its content type, or null. */
function bodyFor(spec: Spec, operation: Json, parameters: Json[]): { type: string; body: string } | null {
  const budget = { left: MAX_NODES };
  if (spec.root.swagger === '2.0') {
    const whole = parameters.find((p) => p.in === 'body');
    if (whole) return { type: 'application/json', body: pretty(sample(spec, whole.schema, 0, budget) ?? {}) };
    const fields = parameters.filter((p) => p.in === 'formData' && p.type !== 'file').filter(wanted(spec));
    if (!fields.length) return null;
    const body = fields.map((p) => `${encodeURIComponent(text(p.name))}=${encodeURIComponent(fieldValue(spec, p))}`);
    return { type: FORM, body: body.join('&') };
  }
  const content = object(deref(spec, operation.requestBody).content);
  const type = Object.keys(content).find((key) => key.includes('json')) ?? (FORM in content ? FORM : undefined);
  if (!type) return null;
  const media = object(content[type]);
  const example = media.example ?? deref(spec, Object.values(object(media.examples))[0]).value;
  const value = example ?? sample(spec, media.schema, 0, budget) ?? {};
  const body =
    type === FORM && isObject(value)
      ? new URLSearchParams(Object.entries(value).map(([k, v]) => [k, v === null ? '' : String(v)])).toString()
      : pretty(value);
  return { type, body };
}

export function requestFor(spec: Spec, chosen: Operation): SpecRequest {
  const item = deref(spec, object(spec.root.paths)[chosen.path]);
  const operation = object(item[chosen.method.toLowerCase()]);
  // The operation's parameter replaces the path's one of the same name and place.
  const merged = new Map<string, Json>();
  for (const raw of [...array(item.parameters), ...array(operation.parameters)]) {
    const parameter = deref(spec, raw);
    if (text(parameter.name)) merged.set(`${text(parameter.in)}:${text(parameter.name)}`, parameter);
  }
  const parameters = [...merged.values()];
  const rows = (place: string): [string, string][] =>
    parameters.filter((p) => p.in === place).filter(wanted(spec)).map((p) => [text(p.name), fieldValue(spec, p)]);
  const fit = (list: [string, string][]): [string, string][] =>
    list.slice(0, MAX.rows).map(([key, value]) => [key.slice(0, MAX.key), value.slice(0, MAX.value)]);
  // A path value comes from the flow, so it becomes an expression the person can change.
  // The engine reads letters, numbers, `_`, `$` and `-` in a name; a dot would mean a field inside another.
  const path = chosen.path.replace(/\{([^{}]+)\}/g, (_whole, name: string) => `{{params.${name.replace(/[^\p{L}\p{N}_$-]/gu, '_')}}}`);
  const sends = chosen.method === 'GET' || chosen.method === 'HEAD' ? null : bodyFor(spec, operation, parameters);
  const headers = rows('header').filter(([name]) => name.toLowerCase() !== 'content-type' || !sends);
  if (sends) headers.push(['Content-Type', sends.type]);
  const body = sends?.body ?? '';
  return {
    url: `${baseUrl(spec, item, operation).replace(/\/+$/, '')}${path}`.slice(0, MAX.url),
    method: chosen.method,
    query: fit(rows('query')),
    headers: fit(headers),
    // Half a document is worse than none.
    body: body.length > MAX.body ? '' : body,
  };
}
