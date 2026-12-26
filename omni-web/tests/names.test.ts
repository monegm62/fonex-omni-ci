import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** Fields without a name for a screen reader: no aria-label, no id for a label, and no label around them. */
function namelessFields(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && /^(input|select|textarea)$/.test(node.tagName.getText())) {
      const names = node.attributes.properties.map((a) => (a.name ? a.name.getText() : '...'));
      const quiet = node.attributes.properties.some((a) => /^(className|type)=.*\bhidden\b/.test(a.getText()));
      let wrapped = false;
      for (let up: ts.Node = node.parent; up; up = up.parent) {
        if (ts.isJsxElement(up) && /^(label|Field)$/.test(up.openingElement.tagName.getText())) wrapped = true;
      }
      if (!wrapped && !quiet && !names.some((name) => ['aria-label', 'aria-labelledby', 'aria-hidden', 'id', '...'].includes(name))) {
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found;
}

describe('names for a screen reader', () => {
  const files = (readdirSync('src', { recursive: true }) as string[]).filter((file) => file.endsWith('.tsx'));

  it('every field has one', () => {
    expect(files.flatMap((file) => namelessFields(`src/${file}`))).toEqual([]);
  });
});
