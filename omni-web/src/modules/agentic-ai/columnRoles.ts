import type { AiColumnConfig, AiWhitespaceMode } from '@/app/aiApi';

export type ColumnRole = 'search' | 'match' | 'range' | 'readonly' | 'ignore';

export const COLUMN_ROLES: readonly ColumnRole[] = ['search', 'match', 'range', 'readonly', 'ignore'];
export const WHITESPACE_MODES: readonly AiWhitespaceMode[] = ['preserve', 'trim', 'remove'];

/** The role of every column, and the whitespace mode of the Match ones. */
export interface ColumnSetup {
  roles: Record<string, ColumnRole>;
  whitespace: Record<string, AiWhitespaceMode>;
}

/** New tables start with every column Readonly (the API's default for an unlisted column). */
export function initialSetup(columns: string[]): ColumnSetup {
  return {
    roles: Object.fromEntries(columns.map((c) => [c, 'readonly' as ColumnRole])),
    whitespace: Object.fromEntries(columns.map((c) => [c, 'trim' as AiWhitespaceMode])),
  };
}

/** The `column_config` body of `POST /knowledge-bases/structured`, in column order. */
export function toColumnConfig(columns: string[], setup: ColumnSetup): AiColumnConfig {
  const having = (role: ColumnRole) => columns.filter((c) => setup.roles[c] === role);
  return {
    embedding_columns: having('search'),
    enum_columns: having('match').map((column) => ({
      column,
      whitespace_mode: setup.whitespace[column] ?? 'trim',
    })),
    range_columns: having('range').map((column) => ({ column })),
    skip_columns: having('ignore'),
  };
}

/** A saved source's roles, read back from its `column_config`. */
export function setupFromConfig(columns: string[], config: AiColumnConfig | null): ColumnSetup {
  const setup = initialSetup(columns);
  if (!config) return setup;
  for (const c of config.embedding_columns) setup.roles[c] = 'search';
  for (const c of config.enum_columns) {
    setup.roles[c.column] = 'match';
    setup.whitespace[c.column] = c.whitespace_mode;
  }
  for (const c of config.range_columns) setup.roles[c.column] = 'range';
  for (const c of config.skip_columns) setup.roles[c] = 'ignore';
  return setup;
}
