import { build } from 'vite';
import { expect, it } from 'vitest';

// The script tag bundle assigns its exports to window.FonexOmniWidget after the module has run,
// so what a page can call is what the built file leaves there, not what the source sets.
it('leaves init and version on window.FonexOmniWidget in the built script', async () => {
  const result = await build({ configFile: 'vite.config.ts', logLevel: 'silent', build: { write: false } });
  const chunks = (Array.isArray(result) ? result : [result]).flatMap((r) => ('output' in r ? r.output : []));
  const iife = chunks.find((c) => c.type === 'chunk' && c.fileName.includes('.iife.'));
  if (iife?.type !== 'chunk') throw new Error('no iife bundle');

  const api = new Function(`${iife.code}; return FonexOmniWidget;`)() as Record<string, unknown>;

  expect(api.init).toBeTypeOf('function');
  expect(api.version).toBeTypeOf('string');
});
