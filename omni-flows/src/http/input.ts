import type { FastifyRequest } from 'fastify';
import { HttpError, invalid } from './errors.js';

/** One limit for an import file and for a draft, so whatever was imported can be saved. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Room for the envelope around that content. */
export const LARGE_BODY_LIMIT = MAX_FILE_BYTES + 64 * 1024;
/** A bulk import takes this many flows, so a category export may not carry more. */
export const MAX_BULK_FLOWS = 200;

const ID_RE = /^[1-9][0-9]{0,17}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 40;

/** Postgres stores neither a null character nor half of a surrogate pair. */
const unstorable = (text: string) => text.includes('\u0000') || /\p{Surrogate}/u.test(text);

/** Refuses what Postgres cannot store and keys that reach object prototypes. */
export function assertSafe(value: unknown, depth = 0): void {
  if (depth > MAX_DEPTH) throw invalid('The content is nested too deeply');
  if (typeof value === 'string') {
    if (unstorable(value)) throw invalid('Text must not contain null or unpaired surrogate characters');
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key) || unstorable(key)) throw invalid('Forbidden property name');
      assertSafe(child, depth + 1);
    }
  }
}

/** A bigint id from the path, kept as text so large values are not rounded. */
export function pathId(request: FastifyRequest, param = 'id'): string {
  const value = (request.params as Record<string, string>)[param] ?? '';
  if (!ID_RE.test(value)) throw new HttpError(400, 'bad_request', 'Invalid id');
  return value;
}

export function trimmedName(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw invalid('Name is required');
  return trimmed;
}

const pageQuery = {
  page: { type: 'string', pattern: '^[1-9][0-9]{0,6}$' },
  per_page: { type: 'string', pattern: '^[1-9][0-9]{0,6}$' },
} as const;

export const querySchema = (properties: object = {}) => ({
  type: 'object',
  additionalProperties: false,
  properties: { ...properties, ...pageQuery },
});

export function paging(request: FastifyRequest, defaultPerPage: number) {
  const query = request.query as { page?: string; per_page?: string };
  const page = Number(query.page ?? 1);
  const perPage = Math.min(Number(query.per_page ?? defaultPerPage), 200);
  return { page, perPage, offset: (page - 1) * perPage };
}

export const body = (required: string[], properties: object, extra: object = {}) => ({
  type: 'object',
  required,
  additionalProperties: false,
  properties,
  ...extra,
});
