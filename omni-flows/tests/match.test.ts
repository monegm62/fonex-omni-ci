import { describe, expect, it } from 'vitest';
import { matchOption, matchPhrase, normalize, safeRegex, similar, type OfferedOption } from '../src/engine/match.js';

const options: OfferedOption[] = [
  { payload: 'o:s:a', title: 'الفاتورة', port: 'option:a', params: {} },
  { payload: 'o:s:b', title: 'Technical support', port: 'option:b', params: {} },
];

describe('normalize and similar', () => {
  it('applies the Phase 6/7 Arabic rule', () => {
    expect(normalize('الفَاتُورَة')).toBe('فاتوره');
    expect(normalize('  Hello,   WORLD! ')).toBe('hello world');
    expect(normalize('أإآٱىؤئ')).toBe('اااايوي');
    expect(normalize('٢')).toBe('2');
  });

  it('allows a typo in a long word and none in a short one', () => {
    expect(similar('technical suport', 'Technical support')).toBe(true);
    expect(similar('yes', 'yet')).toBe(false);
    expect(similar('', '')).toBe(false);
    expect(similar('completely different', 'Technical support')).toBe(false);
  });
});

describe('matchOption', () => {
  it('takes the payload, then the title, then the number', () => {
    expect(matchOption({ text: 'anything', payload: 'o:s:b' }, options)?.port).toBe('option:b');
    expect(matchOption({ text: 'فاتوره', payload: null }, options)?.port).toBe('option:a');
    expect(matchOption({ text: ' 2 ', payload: null }, options)?.port).toBe('option:b');
    expect(matchOption({ text: '١', payload: null }, options)?.port).toBe('option:a');
    expect(matchOption({ text: 'technical suport', payload: null }, options)?.port).toBe('option:b');
  });

  it('falls back to the text of a button from another step', () => {
    expect(matchOption({ text: 'الفاتورة', payload: 'o:old:z' }, options)?.port).toBe('option:a');
  });

  it('matches nothing for other words or a number out of range', () => {
    expect(matchOption({ text: '3', payload: null }, options)).toBeUndefined();
    expect(matchOption({ text: '0', payload: null }, options)).toBeUndefined();
    expect(matchOption({ text: 'weather', payload: null }, options)).toBeUndefined();
  });

  it('finds an intent phrase', () => {
    expect(matchPhrase('I want to by', ['cancel', 'i want to buy'])).toBe('i want to buy');
    expect(matchPhrase('hello', ['buy'])).toBeUndefined();
  });
});

describe('safeRegex', () => {
  it('is linear on a pattern that would hang RegExp', () => {
    const started = Date.now();
    expect(safeRegex('^(a+)+$')!.test('a'.repeat(4_000) + '!')).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('refuses what the engine cannot run', () => {
    expect(safeRegex('(?=a)')).toBeNull();
    expect(safeRegex('(a)\\1')).toBeNull();
    expect(safeRegex('[')).toBeNull();
    expect(safeRegex('^\\d{11}$')!.test('01012345678')).toBe(true);
  });

  it('keeps answering after many different patterns', () => {
    for (let i = 0; i < 260; i++) expect(safeRegex(`^x${i}$`)!.test(`x${i}`)).toBe(true);
    expect(safeRegex('^x0$')!.test('x0')).toBe(true);
  });
});
