import { useId, useState, type Ref } from 'react';
import { Search } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { AiWhitespaceMode } from '@/app/aiApi';
import { OmniBadge } from '@/design-system/OmniBadge';
import { FIELD_CLASS, FieldError } from './AgenticAiParts';
import { COLUMN_ROLES, WHITESPACE_MODES, type ColumnRole, type ColumnSetup } from './columnRoles';

const ROLE_DOT: Record<ColumnRole, string> = {
  search: 'bg-[var(--omni-primary)]',
  match: 'bg-[#0E7490]',
  range: 'bg-[#F79009]',
  readonly: 'bg-[#667085]',
  ignore: 'bg-[#D0D5DD]',
};

function RoleName({ role }: { role: ColumnRole }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden="true" className={clsx('h-2 w-2 shrink-0 rounded-full', ROLE_DOT[role])} />
      <span>{t(`agenticAi.knowledgeBase.columns.roles.${role}`)}</span>
    </span>
  );
}

export interface ColumnRolesTableProps {
  columns: string[];
  setup: ColumnSetup;
  /** Preview rows, shown under the roles. */
  rows?: Array<Record<string, string>>;
  /** Without it the roles are read-only (a saved source: column setup is fixed). */
  onChange?: (next: ColumnSetup) => void;
  error?: string | null;
  /** The first role select, focused when no column is marked as Search. */
  firstSelectRef?: Ref<HTMLSelectElement>;
}

/**
 * Smart Search column roles, laid out like the reference: the five role cards, a column search,
 * then the columns across the top with each one's role under its name (Search / Match / Range /
 * Readonly / Ignore; for Match also how whitespace is compared) and the preview rows below.
 */
export function ColumnRolesTable({ columns, setup, rows, onChange, error, firstSelectRef }: ColumnRolesTableProps) {
  const { t } = useTranslation();
  const searchId = useId();
  const errorId = useId();
  const [query, setQuery] = useState('');
  const readOnly = onChange === undefined;
  const needle = query.trim().toLowerCase();
  const visible = needle ? columns.filter((c) => c.toLowerCase().includes(needle)) : columns;

  function setRole(column: string, role: ColumnRole): void {
    onChange?.({ ...setup, roles: { ...setup.roles, [column]: role } });
  }

  function setWhitespace(column: string, mode: AiWhitespaceMode): void {
    onChange?.({ ...setup, whitespace: { ...setup.whitespace, [column]: mode } });
  }

  return (
    <div className="space-y-3" aria-describedby={error ? errorId : undefined}>
      <ul data-testid="column-roles-legend" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {COLUMN_ROLES.map((role) => (
          <li
            key={role}
            className="rounded-[8px] border border-[var(--omni-border)] bg-[#F9FAFB] px-3 py-2.5 text-[var(--omni-text-primary)]"
          >
            <p className="text-[13px] font-semibold">
              <RoleName role={role} />
            </p>
            <p className="mt-1 text-[12px] text-[var(--omni-text-secondary)]">
              {t(`agenticAi.knowledgeBase.columns.roleDescription.${role}`)}
            </p>
            <p className="mt-0.5 text-[12px] text-[var(--omni-text-secondary)]">
              {t(`agenticAi.knowledgeBase.columns.roleExample.${role}`)}
            </p>
          </li>
        ))}
      </ul>

      <div className="relative">
        <label htmlFor={searchId} className="sr-only">
          {t('agenticAi.knowledgeBase.columns.search')}
        </label>
        <Search
          className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--omni-text-muted)]"
          aria-hidden="true"
        />
        <input
          id={searchId}
          type="search"
          value={query}
          data-testid="column-search"
          placeholder={t('agenticAi.knowledgeBase.columns.searchPlaceholder')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // The table sits inside the source form: Enter filters, it never submits.
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault();
          }}
          className={`${FIELD_CLASS} h-10 ps-9 border-[var(--omni-border-input)]`}
        />
      </div>

      <FieldError id={errorId} message={error} testId="column-roles-error" />

      <div className="overflow-x-auto rounded-[8px] border border-[var(--omni-border)]">
        <table data-testid="column-roles" className="min-w-full text-start text-[13px]">
          <thead className="bg-[var(--omni-tint-strong)] text-[var(--omni-text-primary)]">
            <tr>
              {visible.map((column) => (
                <th
                  key={column}
                  scope="col"
                  className="min-w-[160px] px-3 py-2.5 text-start font-semibold"
                  dir="auto"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td className="px-3 py-4 text-center text-[var(--omni-text-secondary)]">
                  {t('agenticAi.knowledgeBase.columns.noMatches')}
                </td>
              </tr>
            ) : (
              <tr className="border-t border-[var(--omni-border)]">
                {visible.map((column, index) => {
                  const role = setup.roles[column] ?? 'readonly';
                  return (
                    <td key={column} data-testid={`column-cell-${column}`} className="px-3 py-2 align-top">
                      {readOnly ? (
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <OmniBadge tone="neutral">
                            <RoleName role={role} />
                          </OmniBadge>
                          {role === 'match' && (
                            <span className="text-[12px] text-[var(--omni-text-secondary)]">
                              {t(`agenticAi.knowledgeBase.columns.whitespace.${setup.whitespace[column] ?? 'trim'}`)}
                            </span>
                          )}
                        </span>
                      ) : (
                        <div className="flex flex-col gap-2">
                          <select
                            ref={index === 0 ? firstSelectRef : undefined}
                            value={role}
                            aria-label={t('agenticAi.knowledgeBase.columns.roleFor', { column })}
                            data-testid={`column-role-${column}`}
                            onChange={(e) => setRole(column, e.target.value as ColumnRole)}
                            className={`${FIELD_CLASS} h-10 cursor-pointer border-[var(--omni-border-input)]`}
                          >
                            {COLUMN_ROLES.map((value) => (
                              <option key={value} value={value}>
                                {t(`agenticAi.knowledgeBase.columns.roles.${value}`)}
                              </option>
                            ))}
                          </select>
                          {role === 'match' && (
                            <select
                              value={setup.whitespace[column] ?? 'trim'}
                              aria-label={t('agenticAi.knowledgeBase.columns.whitespaceFor', { column })}
                              data-testid={`column-whitespace-${column}`}
                              onChange={(e) => setWhitespace(column, e.target.value as AiWhitespaceMode)}
                              className={`${FIELD_CLASS} h-10 cursor-pointer border-[var(--omni-border-input)]`}
                            >
                              {WHITESPACE_MODES.map((mode) => (
                                <option key={mode} value={mode}>
                                  {t(`agenticAi.knowledgeBase.columns.whitespace.${mode}`)}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            )}
            {visible.length > 0 &&
              (rows ?? []).map((row, rowIndex) => (
                // Read-only preview rows, in file order.
                <tr
                  key={`preview-${rowIndex}`}
                  className="border-t border-[var(--omni-border)] text-[var(--omni-text-secondary)]"
                >
                  {visible.map((column) => (
                    <td key={column} className="max-w-[240px] truncate px-3 py-2" dir="auto" title={row[column] ?? ''}>
                      {row[column] ?? ''}
                    </td>
                  ))}
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
