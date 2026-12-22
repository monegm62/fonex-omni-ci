/** What `{{...}}` can reach in one activation: the run's context plus live flow data. */
import type { Store } from './store.js';
import type { FlowVersion, Run } from './types.js';

export const MAX_TABLE_ROWS = 1_000;

export type Scope = Run['context'] & {
  config: Record<string, unknown>;
  translate: Record<string, string>;
};

/** The exact language, its base (`ar-EG` → `ar`), English, then whatever there is. */
export function pickTranslations(translations: FlowVersion['translations'], language: string) {
  const byName = new Map(Object.entries(translations).map(([name, texts]) => [name.toLowerCase(), texts]));
  const wanted = language.toLowerCase();
  const found = byName.get(wanted) ?? byName.get(wanted.split(/[-_]/)[0]) ?? byName.get('en');
  return found ?? byName.values().next().value ?? {};
}

/** Script only, no network. Nothing for a text without letters (digits, emoji). */
export function detectLanguage(text: string): 'ar' | 'en' | undefined {
  if (/\p{Script=Arabic}/u.test(text)) return 'ar';
  return /\p{Script=Latin}/u.test(text) ? 'en' : undefined;
}

/**
 * Loaded per activation and never stored in the run: a table row switched off must stop showing
 * at once (B1-B3).
 */
export async function loadScope(
  store: Store, run: Run, version: FlowVersion, now: Date, log?: (line: string) => void,
): Promise<Scope> {
  const tableKeys = version.configurationSchema.filter((e) => e.type === 'table').map((e) => e.key);
  const tables = await store.tableRows(run.accountId, version.flowId, tableKeys, now);
  for (const [key, rows] of Object.entries(tables)) {
    if (rows.length <= MAX_TABLE_ROWS) continue;
    tables[key] = rows.slice(0, MAX_TABLE_ROWS);
    log?.(`flow ${version.flowId}: table ${key} has more than ${MAX_TABLE_ROWS} rows; the rest are left out`);
  }
  return {
    ...run.context,
    config: { ...version.configurations, ...tables },
    translate: pickTranslations(version.translations, run.context.context.language),
  };
}
