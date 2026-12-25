import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError, type AutomationColumn, type AutomationFlow, type FlowTableRow } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { ConfirmDialog, FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { PageStateCard } from '@/modules/agentic-ai/PageStateCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { SwitchField } from '@/design-system/SwitchField';
import { configValueToRaw, parseTyped } from './automationFormat';
import { DialogShell, inputClass, labelClass } from './automationUi';

/** `datetime-local` shows and returns the browser's own time; the API takes an instant. */
const toLocal = (iso: string | null | undefined) => {
  if (!iso) return '';
  const at = new Date(iso);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const toInstant = (local: string) => (local ? new Date(local).toISOString() : null);
const DATES = [
  { key: 'starts_at', label: 'automation.startDate' },
  { key: 'ends_at', label: 'automation.endDate' },
] as const;

/** Table Data of one Table configuration (supervisors edit it). */
export function TableDataView() {
  const { t } = useTranslation();
  const { id, tableKey = '' } = useParams();
  const flowId = Number(id);
  const [flow, setFlow] = useState<AutomationFlow | null>(null);
  const [rows, setRows] = useState<FlowTableRow[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'notFound' | 'failed'>('loading');
  /** `row: null` adds a new entry. */
  const [entry, setEntry] = useState<{
    row: FlowTableRow | null;
    values: Record<string, string>;
    starts_at: string;
    ends_at: string;
  } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [deleteTarget, setDeleteTarget] = useState<FlowTableRow | null>(null);
  const [busy, setBusy] = useState(false);
  const columns = flow?.draft_configuration_schema?.find((e) => e.key === tableKey)?.columns ?? [];

  const load = useCallback(async () => {
    const api = useAuthStore.getState().api;
    try {
      const loaded = await api.getAutomationFlow(flowId);
      const isTable = loaded.draft_configuration_schema?.some((e) => e.key === tableKey && e.type === 'table');
      if (!isTable) return setState('notFound');
      setRows(await api.listFlowTableRows(flowId, tableKey));
      setFlow(loaded);
      setState('ready');
    } catch (err) {
      setState(err instanceof ApiError && err.status === 404 ? 'notFound' : 'failed');
    }
  }, [flowId, tableKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const home = { label: t('automation.dashboard'), to: '/setup/automation' };

  if (state !== 'ready' || !flow) {
    return (
      <div className="p-6">
        <PageStateCard
          breadcrumbs={[home, { label: t('automation.tableData') }]}
          state={state === 'ready' ? 'loading' : state}
          testIdPrefix="automation-table"
          onRetry={() => {
            setState('loading');
            void load();
          }}
        />
      </div>
    );
  }

  function open(row: FlowTableRow | null) {
    setErrors({});
    const values = columns.map((c) => {
      const value = row?.data[c.key];
      return [c.key, configValueToRaw(value)];
    });
    setEntry({ row, values: Object.fromEntries(values), starts_at: toLocal(row?.starts_at), ends_at: toLocal(row?.ends_at) });
  }

  const setValue = (key: string, value: string) =>
    setEntry((prev) => prev && { ...prev, values: { ...prev.values, [key]: value } });

  async function saveEntry() {
    if (!entry) return;
    const data: Record<string, unknown> = {};
    const next: Record<string, string> = {};
    for (const column of columns) {
      const parsed = parseTyped(column.type === 'multi_select' ? 'array' : column.type, entry.values[column.key] ?? '');
      if (parsed.ok) data[column.key] = parsed.value;
      else next[column.key] = t('automation.invalidValue');
    }
    const window = { starts_at: toInstant(entry.starts_at), ends_at: toInstant(entry.ends_at) };
    if (window.starts_at && window.ends_at && window.ends_at <= window.starts_at) next.ends_at = t('automation.invalidValue');
    // A half typed date reads as empty, which would save as "no date".
    for (const { key } of DATES) {
      const input = document.getElementById(`table-entry-${key}`) as HTMLInputElement | null;
      if (input?.validity.badInput) next[key] = t('automation.invalidValue');
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const api = useAuthStore.getState().api;
    const pushToast = useUiStore.getState().pushToast;
    const editing = entry.row;
    setBusy(true);
    try {
      if (editing) {
        const change = { data, ...window, updated_at: editing.updated_at };
        await api.updateFlowTableRow(flowId, tableKey, editing.id, change);
      }
      else await api.createFlowTableRow(flowId, tableKey, { data, ...window });
      pushToast({ type: 'success', title: t(editing ? 'automation.entryUpdated' : 'automation.entryAdded') });
      setEntry(null);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        pushToast({ type: 'error', title: t('automation.entryConflict') });
        setEntry(null);
        await load();
      } else {
        pushToast({ type: 'error', title: t(editing ? 'automation.updateEntryError' : 'automation.addEntryError') });
      }
    } finally {
      setBusy(false);
    }
  }

  /** On or off at once: the next customer message already sees it. */
  async function setActive(row: FlowTableRow, active: boolean) {
    const mark = (value: boolean) => setRows((all) => all.map((r) => (r.id === row.id ? { ...r, active: value } : r)));
    mark(active);
    try {
      const saved = await useAuthStore.getState().api.updateFlowTableRow(flowId, tableKey, row.id, { active });
      // Keeps `updated_at` current, so that editing the entry next is not taken for a clash.
      setRows((all) => all.map((r) => (r.id === row.id ? { ...r, ...saved } : r)));
    } catch {
      mark(!active);
      useUiStore.getState().pushToast({ type: 'error', title: t('automation.updateEntryError') });
    }
  }

  async function deleteEntry() {
    if (!deleteTarget) return;
    const pushToast = useUiStore.getState().pushToast;
    setBusy(true);
    try {
      await useAuthStore.getState().api.deleteFlowTableRow(flowId, tableKey, deleteTarget.id);
      pushToast({ type: 'success', title: t('automation.entryDeleted') });
      await load();
    } catch {
      pushToast({ type: 'error', title: t('automation.deleteEntryError') });
    } finally {
      setDeleteTarget(null);
      setBusy(false);
    }
  }

  const cell = (column: AutomationColumn, value: unknown) => {
    if (column.type === 'boolean' && typeof value === 'boolean') return t(value ? 'automation.true' : 'automation.false');
    return Array.isArray(value) ? value.join(', ') : configValueToRaw(value);
  };

  function field(column: AutomationColumn) {
    const value = entry?.values[column.key] ?? '';
    const inputId = `table-entry-${column.key}`;
    const describedBy = errors[column.key] ? `entry-${column.key}-error` : undefined;
    if (column.type === 'multi_select') {
      const chosen = value ? (JSON.parse(value) as string[]) : [];
      return (
        <fieldset aria-describedby={describedBy}>
          <legend className={labelClass}>{column.name}</legend>
          {(column.options ?? []).map((option) => (
            <label key={option} className="me-4 inline-flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={chosen.includes(option)}
                onChange={(e) =>
                  setValue(
                    column.key,
                    JSON.stringify(e.target.checked ? [...chosen, option] : chosen.filter((o) => o !== option)),
                  )
                }
              />
              {option}
            </label>
          ))}
        </fieldset>
      );
    }
    const choices =
      column.type === 'boolean'
        ? [
            { value: 'true', label: t('automation.true') },
            { value: 'false', label: t('automation.false') },
          ]
        : column.type === 'single_select'
          ? (column.options ?? []).map((o) => ({ value: o, label: o }))
          : null;
    return (
      <>
        <label htmlFor={inputId} className={labelClass}>
          {column.name}
        </label>
        {choices ? (
          <select id={inputId} aria-describedby={describedBy} className={inputClass} value={value} onChange={(e) => setValue(column.key, e.target.value)}>
            <option value="">{t('automation.selectAnOption')}</option>
            {choices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            id={inputId}
            aria-describedby={describedBy}
            dir="auto"
            className={inputClass}
            value={value}
            onChange={(e) => setValue(column.key, e.target.value)}
          />
        )}
      </>
    );
  }

  return (
    <div className="p-6" data-testid="automation-table-data">
      <OmniBreadcrumbCard
        items={[
          home,
          { label: flow.name, to: `/setup/automation/flows/${flow.id}?tab=configurations` },
          { label: t('automation.tableData') },
        ]}
        actions={
          <OmniButton onClick={() => open(null)}>
            <Plus size={16} /> {t('automation.addNewEntry')}
          </OmniButton>
        }
      />
      <OmniCard>
        <h2 className="mb-4 text-base font-semibold text-[var(--omni-text-primary)]">
          <bdi>{tableKey}</bdi>
        </h2>
        {rows.length === 0 ? (
          <OmniEmptyState
            title={t('automation.noEntries')}
            action={
              <OmniButton onClick={() => open(null)}>
                <Plus size={16} /> {t('automation.addNewRow')}
              </OmniButton>
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start">
              <thead>
                <tr className="bg-[var(--omni-tint-strong)]">
                  {columns.map((column) => (
                    <th key={column.key} className="p-3 text-start">
                      {column.name}
                    </th>
                  ))}
                  {[...DATES.map((d) => d.label), 'automation.active', 'automation.actions'].map((key) => (
                    <th key={key} className="p-3 text-start">
                      {t(key)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-t">
                    {columns.map((column, index) => (
                      <td key={column.key} id={index === 0 ? `entry-row-${row.id}` : undefined} className="p-3">
                        <bdi>{cell(column, row.data[column.key])}</bdi>
                      </td>
                    ))}
                    {DATES.map((date) => (
                      <td key={date.key} className="p-3 whitespace-nowrap">
                        <bdi dir="ltr">{toLocal(row[date.key]).replace('T', ' ')}</bdi>
                      </td>
                    ))}
                    <td className="p-3">
                      <SwitchField
                        label={t(row.active ? 'automation.active' : 'automation.inactive')}
                        alsoLabelledBy={`entry-row-${row.id}`}
                        checked={row.active}
                        onChange={(next) => void setActive(row, next)}
                      />
                    </td>
                    <td className="p-3">
                      <span className="flex gap-2">
                        <OmniButton variant="secondary" onClick={() => open(row)}>
                          {t('automation.edit')}
                        </OmniButton>
                        <OmniButton variant="ghost" onClick={() => setDeleteTarget(row)}>
                          {t('automation.delete')}
                        </OmniButton>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </OmniCard>

      {entry && (
        <DialogShell
          open
          title={entry.row ? t('automation.edit') : t('automation.addNewEntry')}
          onClose={() => setEntry(null)}
        >
          <form
            noValidate
            className="mt-4 flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void saveEntry();
            }}
          >
            {columns.map((column) => (
              <div key={column.key}>
                {field(column)}
                <FieldError id={`entry-${column.key}-error`} message={errors[column.key]} />
              </div>
            ))}
            {DATES.map((date) => (
              <div key={date.key}>
                <label htmlFor={`table-entry-${date.key}`} className={labelClass}>
                  {t(date.label)}
                </label>
                <input
                  id={`table-entry-${date.key}`}
                  type="datetime-local"
                  className={inputClass}
                  aria-describedby={errors[date.key] ? `entry-${date.key}-error` : undefined}
                  value={entry[date.key]}
                  onChange={(e) => setEntry((prev) => prev && { ...prev, [date.key]: e.target.value })}
                />
                <FieldError id={`entry-${date.key}-error`} message={errors[date.key]} />
              </div>
            ))}
            <div className="flex justify-end gap-2">
              <OmniButton variant="secondary" onClick={() => setEntry(null)}>
                {t('automation.cancel')}
              </OmniButton>
              <OmniButton disabled={busy} type="submit">
                {t('automation.saveEntry')}
              </OmniButton>
            </div>
          </form>
        </DialogShell>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title={t('automation.delete')}
          confirmLabel={t('automation.delete')}
          busy={busy}
          onConfirm={() => void deleteEntry()}
          onCancel={() => setDeleteTarget(null)}
        >
          <p>{t('automation.deleteEntryConfirm')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
