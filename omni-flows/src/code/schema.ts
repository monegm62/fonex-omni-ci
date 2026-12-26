/**
 * A function's parameters: JSON Schema, checked with a fresh validator each time so one
 * workspace's `$id` can never meet another's. Validation runs in the API process, so only listed
 * keywords are accepted (no user regular expressions, recursion or pairwise comparison) and the
 * arguments are bounded first.
 */
import { Ajv } from 'ajv';

export const SCHEMA_ERROR = 'Invalid schema: expected an object with properties';
const MAX_SCHEMA_CHARS = 16 * 1024;
const MAX_ARGUMENT_CHARS = 64 * 1024;
const MAX_ARRAY_ITEMS = 1_000;

/** Keywords whose value holds schemas, and how. */
const SCHEMA_MAPS = new Set(['properties']);
const SCHEMAS = new Set(['items', 'additionalProperties', 'not', 'allOf', 'anyOf', 'oneOf']);
/** Keywords whose value is plain data, never read as a schema. */
const VALUES = new Set([
  'type', 'required', 'enum', 'const', 'default', 'examples', 'title', 'description', '$comment', '$id',
  '$schema', 'format', 'nullable', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum',
  'exclusiveMaximum', 'multipleOf', 'minItems', 'maxItems', 'minProperties', 'maxProperties',
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The first keyword that is not on the list, looking only where a schema can be. */
function refusedKeyword(schema: unknown): string | undefined {
  if (Array.isArray(schema)) return schema.map(refusedKeyword).find(Boolean);
  if (!isObject(schema)) return undefined; // `true`, `false`, or something ajv refuses itself
  for (const [key, child] of Object.entries(schema)) {
    let found: string | undefined;
    if (SCHEMA_MAPS.has(key)) found = isObject(child) ? refusedKeyword(Object.values(child)) : key;
    else if (SCHEMAS.has(key)) found = refusedKeyword(child);
    else if (!VALUES.has(key)) found = key;
    if (found) return found;
  }
  return undefined;
}

function longArray(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  if (Array.isArray(value) && value.length > MAX_ARRAY_ITEMS) return true;
  return Object.values(value).some(longArray);
}

const compile = (schema: object) => new Ajv({ strict: false, logger: false }).compile(schema);

/** Why the schema cannot be used, or null. */
export function schemaError(schema: unknown): string | null {
  if (!isObject(schema) || schema.type !== 'object' || !isObject(schema.properties)) return SCHEMA_ERROR;
  if (JSON.stringify(schema).length > MAX_SCHEMA_CHARS) return 'Invalid schema: it is too large';
  const refused = refusedKeyword(schema);
  if (refused) return `Invalid schema: "${refused}" is not supported`;
  try {
    compile(schema);
    return null;
  } catch (err) {
    return `Invalid schema: ${(err as Error).message}`;
  }
}

/** Why the arguments do not fit the schema, or null. */
export function argumentsError(schema: unknown, args: unknown): string | null {
  const bad = schemaError(schema);
  if (bad) return bad;
  if ((JSON.stringify(args)?.length ?? 0) > MAX_ARGUMENT_CHARS) return 'Invalid arguments: they are too large';
  if (longArray(args)) return 'Invalid arguments: an array is too long';
  const validate = compile(schema as object);
  if (validate(args)) return null;
  const [error] = validate.errors!;
  return `Invalid arguments: ${error.instancePath.slice(1).replaceAll('/', '.') || 'args'} ${error.message}`;
}
