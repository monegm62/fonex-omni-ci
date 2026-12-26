import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Real answers of the servers against the types the web app reads them as. Request specs of omni-core
 * (`server_answers_spec.rb`) and omni-ai (`test_server_answers.py`) write the files, with made-up data. The
 * TypeScript compiler compares: a missing or unknown field, or an unknown value of a list, is an error.
 */
const TYPES: Record<string, string> = {
  'inbox-list': 'Api.InboxConversationsResponse',
  'inbox-conversation': 'Api.InboxConversationDetailResponse',
  contacts: "Awaited<ReturnType<Api.OmniApiClient['listContacts']>>",
  contact: 'Api.ContactDetailResponse',
  channels: 'Api.ChannelsListResponse',
  'channel-webchat': '{ channel: Api.ChannelDetail }',
  'channel-whatsapp': '{ channel: Api.ChannelDetail }',
  'ai-agents': "Awaited<ReturnType<Ai.OmniAiClient['listAgents']>>",
  'ai-agent': 'Ai.AiAgent',
};
const DIR = resolve(__dirname, 'server-answers');
const read = (name: string): unknown => JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8'));

/** What the compiler says about each value read as its type; all in one program, which takes seconds. */
function problems(values: Record<string, { type: string; value: unknown }>): Record<string, string[]> {
  const root = resolve(__dirname, '..');
  const { config } = ts.readConfigFile(join(root, 'tsconfig.json'), (path) => ts.sys.readFile(path));
  const { options } = ts.parseJsonConfigFileContent({ ...config, include: [], files: ['src/app/api.ts'] }, ts.sys, root);
  const files = new Map(
    Object.entries(values).map(([name, { type, value }]) => [
      join(root, 'tests', `__answer-${name}.ts`).replaceAll('\\', '/'),
      `import type * as Api from '@/app/api';\nimport type * as Ai from '@/app/aiApi';\n` +
        `export type Used = [Api.ChannelKind, Ai.AiAgent];\nexport const answer: ${type} = ${JSON.stringify(value, null, 2)};\n`,
    ])
  );
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.fileExists = (path) => files.has(path) || fileExists(path);
  host.readFile = (path) => files.get(path) ?? readFile(path);
  host.getSourceFile = (path, ...rest) =>
    files.has(path) ? ts.createSourceFile(path, files.get(path)!, options.target ?? ts.ScriptTarget.ES2022) : getSourceFile(path, ...rest);
  const program = ts.createProgram([...files.keys()], { ...options, noUnusedLocals: false }, host);
  return Object.fromEntries(
    [...files.keys()].map((path, i) => {
      const file = program.getSourceFile(path);
      return [
        Object.keys(values)[i],
        [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' ')),
      ];
    })
  );
}

describe("the servers' answers", () => {
  const lists = read('lists') as Record<string, string[]>;
  const answers = Object.fromEntries(Object.entries(TYPES).map(([name, type]) => [name, { type, value: read(name) }]));
  const agents = answers['ai-agents'].value as { items: Array<Record<string, unknown>> };
  const changed = (patch: Record<string, unknown>) => ({ type: TYPES['ai-agents'], value: { items: [{ ...agents.items[0], ...patch }] } });
  const found = problems({
    ...answers,
    lists: { type: `[${Object.keys(lists).map((type) => `Array<${type}>`).join(', ')}]`, value: Object.values(lists) },
    missing: changed({ soul: undefined }),
    unknown: changed({ colour: 'red' }),
    value: changed({ tools: [{ ...(agents.items[0].tools as object[])[0], kind: 'plugin' }] }),
  });

  it('have a type for every file', () => {
    const files = readdirSync(DIR).map((file) => file.replace('.json', ''));
    expect(files.sort()).toEqual([...Object.keys(TYPES), 'lists'].sort());
  });

  it.each([...Object.keys(TYPES), 'lists'])('%s is what the web app expects', (name) => expect(found[name]).toEqual([]));

  it('would show a missing field, an unknown one and an unknown value', () => {
    expect(found.missing.join()).toContain("'soul' is missing");
    expect(found.unknown.join()).toMatch(/colour.* does not exist/);
    expect(found.value.join()).toContain('"plugin"');
  });
});
