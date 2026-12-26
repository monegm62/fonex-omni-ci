import { describe, expect, it } from 'vitest';
import { operationsOf, parseSpec, requestFor, type SpecRequest } from '@/modules/automation-studio/functions/swagger';

const spec = (document: unknown) => parseSpec(JSON.stringify(document))!;
const first = (document: unknown): SpecRequest => {
  const parsed = spec(document);
  return requestFor(parsed, operationsOf(parsed)[0]);
};

const openapi = {
  openapi: '3.0.3',
  servers: [{ url: 'https://{region}.example.test/v1/', variables: { region: { default: 'eu' } } }],
  paths: {
    '/orders/{orderId}': {
      parameters: [
        { name: 'orderId', in: 'path', required: true, schema: { type: 'string' } },
        { name: 'lang', in: 'query', schema: { type: 'string', default: 'en' } },
      ],
      post: {
        summary: 'Update an order',
        parameters: [
          { name: 'lang', in: 'query', example: 'ar' },
          { $ref: '#/components/parameters/trace' },
          { name: 'session', in: 'cookie' },
          { name: 'X-Optional', in: 'header' },
          { name: 'page', in: 'query', schema: { type: 'integer' } },
        ],
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } },
      },
    },
  },
  components: {
    parameters: { trace: { name: 'X-Trace', in: 'header', required: true } },
    schemas: {
      Order: {
        type: 'object',
        properties: {
          note: { type: 'string', example: 'call first' },
          count: { type: 'integer' },
          paid: { type: 'boolean' },
          lines: { type: 'array', items: { type: 'object', properties: { sku: { type: 'string' } } } },
          parent: { $ref: '#/components/schemas/Order' },
        },
      },
    },
  },
};

describe('Load From Swagger', () => {
  it('reads only OpenAPI 3 and Swagger 2 documents', () => {
    for (const bad of ['', '{', '[]', '{"paths":{}}', '{"openapi":"3.0.0"}']) expect(parseSpec(bad)).toBeNull();
    expect(operationsOf(spec(openapi))).toEqual([
      { key: 'post /orders/{orderId}', method: 'POST', path: '/orders/{orderId}', summary: 'Update an order' },
    ]);
  });

  it('fills URL, method, query, headers and body from an OpenAPI 3 operation', () => {
    const request = first(openapi);
    expect(request.url).toBe('https://eu.example.test/v1/orders/{{params.orderId}}');
    expect(request.method).toBe('POST');
    expect(request.query).toEqual([['lang', 'ar']]);
    expect(request.headers).toEqual([
      ['X-Trace', ''],
      ['Content-Type', 'application/json'],
    ]);
    const body = JSON.parse(request.body) as Record<string, unknown>;
    expect(body).toMatchObject({ note: 'call first', count: 0, paid: false, lines: [{ sku: '' }] });
  });

  it('reads a Swagger 2 operation with a body and with form fields', () => {
    const swagger = {
      swagger: '2.0',
      host: 'api.example.test',
      basePath: '/base',
      schemes: ['http', 'https'],
      paths: {
        '/a': {
          put: {
            parameters: [{ name: 'body', in: 'body', schema: { $ref: '#/definitions/A' } }],
          },
        },
        '/b': {
          post: {
            consumes: ['application/x-www-form-urlencoded'],
            parameters: [
              { name: 'user name', in: 'formData', type: 'string', required: true },
              { name: 'nickname', in: 'formData', type: 'string' },
              { name: 'age', in: 'formData', type: 'integer', default: 3 },
            ],
          },
        },
      },
      definitions: { A: { properties: { id: { type: 'integer' } } } },
    };
    const parsed = spec(swagger);
    const [put, post] = operationsOf(parsed);
    expect(requestFor(parsed, put)).toMatchObject({ url: 'https://api.example.test/base/a', body: '{\n  "id": 0\n}' });
    expect(requestFor(parsed, post)).toMatchObject({
      body: 'user%20name=&age=3',
      headers: [['Content-Type', 'application/x-www-form-urlencoded']],
    });
  });

  it('gives no body to GET, follows no outside reference and survives reference loops', () => {
    const request = first({
      openapi: '3.1.0',
      paths: {
        '/x': {
          get: {
            parameters: [{ $ref: 'https://elsewhere.example.test/p.json' }, { $ref: '#/__proto__/x' }, { $ref: '#/a' }],
            requestBody: { content: { 'application/json': { example: { a: 1 } } } },
          },
        },
      },
      a: { $ref: '#/a' },
    });
    expect(request).toMatchObject({ url: '/x', body: '', query: [], headers: [] });
  });

  it('keeps the fields written beside allOf', () => {
    const request = first({
      openapi: '3.0.0',
      paths: {
        '/x': {
          post: {
            requestBody: {
              content: {
                'application/json': {
                  schema: { allOf: [{ properties: { id: { type: 'integer' } } }], properties: { note: { type: 'string' } } },
                },
              },
            },
          },
        },
      },
    });
    expect(JSON.parse(request.body)).toEqual({ id: 0, note: '' });
  });

  it('turns a path parameter into a name an expression can read', () => {
    const request = first({ openapi: '3.0.0', paths: { '/o/{order-id}/{a.b}/{user id}/{رقم}': { get: {} } } });
    expect(request.url).toBe('/o/{{params.order-id}}/{{params.a_b}}/{{params.user_id}}/{{params.رقم}}');
  });

  it('follows a reference through a list and one with an encoded name', () => {
    const body = (ref: string) =>
      first({
        openapi: '3.0.0',
        paths: { '/x': { post: { requestBody: { content: { 'application/json': { schema: { $ref: ref } } } } } } },
        components: { choices: [{ type: 'object', properties: { a: { type: 'integer' } } }], schemas: { 'My Order': { example: { b: 1 } } } },
      }).body;
    expect(JSON.parse(body('#/components/choices/0'))).toEqual({ a: 0 });
    expect(JSON.parse(body('#/components/schemas/My%20Order'))).toEqual({ b: 1 });
    expect(body('#/components/schemas/%E0%A4%A')).toBe('{}');
  });

  it('keeps a schema that refers to itself many times small', () => {
    const node = { $ref: '#/components/schemas/N' };
    const properties = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, node]));
    const started = Date.now();
    const request = first({
      openapi: '3.0.0',
      paths: { '/x': { post: { requestBody: { content: { 'application/json': { schema: node } } } } } },
      components: { schemas: { N: { type: 'object', properties } } },
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(request.body.length).toBeLessThanOrEqual(65_536);
  });
});
