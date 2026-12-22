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
import { configValueToRaw, parseTyped } from './automationFormat';
import { DialogShell, inputClass, labelClass } from './automationUi';

/** Table Data of one Table configuration (supervisors edit it). */
export function TableDataView() {
  const { t } = useTranslation();
  const { id, tableKey = '' } = useParams();
  const flowId = Number(id);
  const [flow, setFlow] = useState<AutomationFlow | null>(null);
  const [rows, setRows] = useState<FlowTableRow[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'notFound' | 'failed'>('loading');
  /** `row: null` adds a new entry. */
  const [entry, setEntry] = useState<{ row: FlowTableRow | null; values: Record<string, string> } | null>(null);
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
    setEntry({ row, values: Object.fromEntries(values) });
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
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const api = useAuthStore.getState().api;
    const pushToast = useUiStore.getState().pushToast;
    const editing = entry.row;
    setBusy(true);
    try {
      if (editing) await api.updateFlowTableRow(flowId, tableKey, editing.id, data);
      else await api.createFlowTableRow(flowId, tableKey, data);
      pushToast({ type: 'success', title: t(editing ? 'automation.entryUpdated' : 'automation.entryAdded') });
      setEntry(null);
      await load();
    } catch {
      pushToast({ type: 'error', title: t(editing ? 'automation.updateEntryError' : 'automation.addEntryError') });
    } finally {
      setBusy(false);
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
                <tr className="bg-[#E0F2F5]">
                  {columns.map((column) => (
                    <th key={column.key} className="p-3 text-start">
                      {column.name}
                    </th>
                  ))}
                  <th className="p-3 text-start">{t('automation.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-t">
                    {columns.map((column) => (
                      <td key={column.key} className="p-3">
                        <bdi>{cell(column, row.data[column.key])}</bdi>
                      </td>
                    ))}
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
