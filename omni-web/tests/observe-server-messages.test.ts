/**
 * Every message the engine can put on a run or a step has words on the screen. The strings are
 * read from omni-flows' source, so that a new one without a translation fails here.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { i18n } from '@/app/i18n';
import { errorText } from '@/modules/automation-studio/observe/runFormat';

const SRC = resolve(process.cwd(), '../omni-flows/src');
const FILES = [
  ...['engine', 'code'].flatMap((dir) => readdirSync(resolve(SRC, dir)).map((file) => `${dir}/${file}`)),
  'observe/sessions.ts',
  'net.ts',
];
/** Strings that never reach a run: a request header, a health check, the engine's own lock. */
const INTERNAL = [/^Bearer /, /^Redis did not answer$/, /^Another activation has taken the run$/];

/** The sentences among a file's string literals, with a 7 in place of each `${…}`. */
function sentences(file: string): string[] {
  const texts: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node)) texts.push(node.text);
    else if (ts.isTemplateExpression(node)) texts.push(node.head.text + node.templateSpans.map((span) => `7${span.literal.text}`).join(''));
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, readFileSync(resolve(SRC, file), 'utf8'), ts.ScriptTarget.Latest));
  return texts.filter((text) => /^([A-Z][A-Za-z]*,? |omni-core: )/.test(text) && !INTERNAL.some((skip) => skip.test(text)));
}

const found = [...new Set(FILES.flatMap(sentences))];

beforeAll(async () => {
  await i18n.changeLanguage('ar');
});

describe("the engine's messages", () => {
  it('reads them from the source', () => {
    expect(found).toEqual(
      expect.arrayContaining([
        'The customer gave no valid answer',
        'The flow it ran 7',
        'The message was not sent: 7',
        'The request was interrupted and was not sent again',
        'The request timed out',
      ]),
    );
  });

  it.each(found)('has Arabic words: %s', (message) => {
    const shown = errorText(message, i18n.t);
    expect(shown).toMatch(/[\u0600-\u06FF]/);
    expect(shown).not.toContain('observe.serverMessage');
  });

  it('never shows the code of a message that could not be sent', () => {
    expect(errorText('The message was not sent: busy', i18n.getFixedT('en'))).toBe('The message was not sent');
  });
});
