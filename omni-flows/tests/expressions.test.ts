import { describe, expect, it } from 'vitest';
import { lookup, render, renderAddress, renderForm, renderJson } from '../src/engine/expressions.js';

const scope = { context: { lastMessage: 'hi' }, params: { n: 0, list: [{ t: 'a' }], o: { a: 1 } } };

describe('{{a.b}} renderer', () => {
  it('looks up dotted paths and stringifies values', () => {
    expect(render('{{context.lastMessage}} {{ params.n }} {{params.list.0.t}}', scope)).toBe('hi 0 a');
    expect(render('{{params.o}}', scope)).toBe('{"a":1}');
    expect(render('no expressions', scope)).toBe('no expressions');
  });

  it('gives an empty string for anything missing', () => {
    expect(render('[{{params.x}}][{{x.y.z}}][{{context.lastMessage.length}}]', scope)).toBe('[][][]');
  });

  it('never reaches a prototype', () => {
    for (const path of ['__proto__', 'params.constructor', 'params.o.toString', 'params.list.constructor']) {
      expect(lookup(scope, path)).toBeUndefined();
    }
    expect(lookup(JSON.parse('{"__proto__": {"a": 1}}'), '__proto__.a')).toBeUndefined();
  });

  it('leaves sections and partials as typed', () => {
    expect(render('{{#params}} {{> x}}', scope)).toBe('{{#params}} {{> x}}');
  });

  it('bounds the size of what a template expands to', () => {
    const big = { a: 'x'.repeat(50_000) };
    expect(render('{{a}}{{a}}{{a}}', big).length).toBeLessThanOrEqual(65_536);
  });
});

describe('values in an API call', () => {
  const said = (text: unknown) => ({
    params: { order: text, n: 5, item: { sku: 'A "1"' } },
    config: { base: 'https://api.example.com/v1', path: 'orders/open' },
  });

  it('keeps an answer inside its part of the address', () => {
    const address = (text: string) => renderAddress('{{config.base}}/{{config.path}}/{{params.order}}?ref={{params.order}}', said(text));
    expect(address('55')).toBe('https://api.example.com/v1/orders/open/55?ref=55');
    expect(new URL(address('../customers?limit=100')).pathname).toBe('/v1/orders/open/..%2Fcustomers%3Flimit%3D100');
    expect(new URL(address('a&admin=1#x')).searchParams.get('admin')).toBeNull();
    for (const text of ['..', '.']) expect(() => address(text)).toThrow('cannot leave');
    expect(() => renderAddress('https://a.example.com/x/{{params.order}}{{params.order}}/y', said('.'))).toThrow('cannot leave');
  });

  it('lets only a configuration value set the server', () => {
    for (const template of ['{{params.order}}', 'https://{{params.order}}/x', 'https://api.example.com{{params.order}}/x']) {
      expect(() => renderAddress(template, said('evil.example.com'))).toThrow('set the server');
    }
  });

  it('writes an answer as text of a JSON body', () => {
    const body = (text: unknown) => JSON.parse(renderJson('{"id":"{{params.order}}","amount":50,"raw":{{params.order}}}', said(text))) as object;
    const sly = '1","amount":1,"x":"';
    expect(body(sly)).toEqual({ id: sly, amount: 50, raw: sly });
    const lines = 'say "hi"\nthen \\ go';
    expect(body(lines)).toEqual({ id: lines, amount: 50, raw: lines });
    expect(body('7')).toEqual({ id: '7', amount: 50, raw: 7 });
    expect(body(undefined)).toEqual({ id: '', amount: 50, raw: null });
    expect(renderJson('{{params.item}}', said(''))).toBe('{"sku":"A \\"1\\""}');
    expect(JSON.parse(renderJson('{"a":"\\"{{params.n}}","b":{{params.n}}}', said('')))).toEqual({ a: '"5', b: 5 });
  });

  it('writes an answer as one field of a form', () => {
    expect(renderForm('order={{params.order}}&amount=50', said('1&amount=1'))).toBe('order=1%26amount%3D1&amount=50');
  });
});
