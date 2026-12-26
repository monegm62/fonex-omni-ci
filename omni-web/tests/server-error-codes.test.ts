import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createInstance } from 'i18next';
import ar from '@/locales/ar.json';
import en from '@/locales/en.json';
import { AiApiError, aiErrorFrom } from '@/app/aiApi';
import { ERROR_KEYS, refusalOf, sayCoded, sayServerError } from '@/modules/agentic-ai/serverMessages';

/** What omni-ai refuses: code -> its English sentences. The service reads the same file. */
const CATALOGUE = JSON.parse(
  readFileSync(resolve(__dirname, '../../omni-ai/app/error_codes.json'), 'utf8')
) as Record<string, string[]>;

const words = (locale: unknown, key: string): unknown =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);
const names = (text: string): string[] => [...text.matchAll(/{(\w+)}/g)].map((m) => m[1]);

const arabic = createInstance();
void arabic.init({
  lng: 'ar',
  resources: { ar: { translation: ar } },
  interpolation: { prefix: '{', suffix: '}', escapeValue: false },
});

describe("omni-ai's error codes", () => {
  it('each have words in both languages, with values that the service sends', () => {
    const wrong: string[] = [];
    for (const [code, texts] of Object.entries(CATALOGUE)) {
      const key = ERROR_KEYS[code] ?? `agenticAi.errors.${code}`;
      for (const locale of [en, ar]) {
        const said = words(locale, key);
        if (typeof said !== 'string' || !said) wrong.push(`${code}: no words at ${key}`);
        else if (names(said).some((name) => texts.some((text) => !names(text).includes(name)))) {
          wrong.push(`${code}: a value that is not in every sentence: ${said}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('have no words left over for a code that is gone', () => {
    const known = [...Object.keys(ERROR_KEYS), ...Object.keys(en.agenticAi.errors)];
    expect(known.filter((code) => !(code in CATALOGUE))).toEqual([]);
  });

  it('say the code, also when the English sentence was improved, and keep the value', () => {
    const { t } = arabic;
    const renamed = aiErrorFrom(409, { detail: 'Another server has this name', code: 'duplicate_name', values: {} });
    expect(renamed.code).toBe('duplicate_name');
    expect(sayServerError(t, renamed, 'agenticAi.common.saveFailed')).toBe('الاسم مكرر');

    const moved = aiErrorFrom(422, { detail: 'x', code: 'store_redirects', values: { host: 'shop.example.com' } });
    expect(sayServerError(t, moved, 'agenticAi.common.saveFailed')).toContain('shop.example.com');

    const field = aiErrorFrom(422, { detail: [{ loc: ['body', 'x'], msg: 'Value error, m', type: 'value_error', code: 'column_one_role' }] });
    expect(field.fieldIssues[0].code).toBe('column_one_role');
    expect(refusalOf(t, field)).toBe('يمكن أن يكون للعمود دور واحد فقط');
  });

  it("show a provider's own answer as it was sent, and our words for an error of the browser", () => {
    const { t } = arabic;
    const own = aiErrorFrom(502, { detail: 'Azure said: quota', code: null, values: {} });
    expect(own).toBeInstanceOf(AiApiError);
    expect(refusalOf(t, own)).toBe('Azure said: quota');
    expect(sayCoded(t, { text: null })).toBe('');
    expect(refusalOf(t, new TypeError('Failed to fetch'))).toBeUndefined();
    expect(sayServerError(t, new TypeError('Failed to fetch'), 'agenticAi.common.saveFailed')).toBe('تعذّر الحفظ. حاول مرة أخرى.');
  });
});
