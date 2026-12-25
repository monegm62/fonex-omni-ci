/** The rules omni-flows applies to a function (`routes/functions.ts`, `code/schema.ts`), checked first here. */
import { ApiError } from '@/app/api';
import { KEY_PATTERN, parseTyped } from '../automationFormat';

export const MAX_CODE = 20_000;
export const MAX_DESCRIPTION = 2_000;
export const SCHEMA_ERROR_KEY = 'functions.schemaError';
const RESERVED = ['__proto__', 'constructor', 'prototype', 'then'];

/** The name is written as `functions.<name>`. */
export const validName = (name: string) => KEY_PATTERN.test(name) && !RESERVED.includes(name);

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseSchema(text: string): Json | null {
  try {
    const value = JSON.parse(text) as unknown;
    return isObject(value) && value.type === 'object' && isObject(value.properties) ? value : null;
  } catch {
    return null;
  }
}

export interface ArgField {
  name: string;
  /** A `parseTyped` type, or `json` when the schema does not name one. */
  type: string;
  required: boolean;
}

export function fieldsOf(schema: unknown): ArgField[] {
  if (!isObject(schema) || !isObject(schema.properties)) return [];
  const required = Array.isArray(schema.required) ? schema.required : [];
  return Object.entries(schema.properties).map(([name, property]) => {
    const type = isObject(property) ? property.type : undefined;
    const known = ['string', 'integer', 'number', 'boolean', 'array', 'object'].includes(type as string);
    return { name, type: known ? (type === 'string' ? 'text' : String(type)) : 'json', required: required.includes(name) };
  });
}

/** The typed values as the arguments of a run; an empty one is left out. */
export function argsFrom(fields: ArgField[], values: Record<string, string>) {
  const args: Json = {};
  const invalid: string[] = [];
  const missing: string[] = [];
  for (const { name, type, required } of fields) {
    const raw = Object.hasOwn(values, name) ? values[name] : '';
    if (raw === '') {
      if (required) missing.push(name);
      continue;
    }
    let parsed = parseTyped(type, raw);
    if (type === 'json') {
      try {
        parsed = { ok: true, value: JSON.parse(raw) as unknown };
      } catch {
        parsed = { ok: false };
      }
    }
    if (parsed.ok) args[name] = parsed.value;
    else invalid.push(name);
  }
  return { args, invalid, missing };
}

export interface FlowRef {
  id: number;
  name: string;
}

export const errorBody = (err: unknown) =>
  (err instanceof ApiError && isObject(err.body) ? err.body : {}) as { error?: string; logs?: string[]; flows?: FlowRef[] };

/** The flows of a `function_in_use` refusal (delete and rename), or null. */
export function flowsInUse(err: unknown): FlowRef[] | null {
  const body = errorBody(err);
  return body.error === 'function_in_use' ? (body.flows ?? []) : null;
}
