import { describe, expect, it } from 'vitest';
import { lookup, render } from '../src/engine/expressions.js';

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
