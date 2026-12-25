import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AutomationColumn, AutomationConfiguration, AutomationFlow } from '@/app/api';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { InfoTip } from '@/design-system/InfoTip';
import { ConfirmDialog, LINK_BUTTON_SECONDARY, FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import type { SaveDraft } from './FlowDetailsView';
import {
  COLUMN_TYPES,
  CONFIG_TYPES,
  DYNAMIC_SOURCES,
  configTypeLabelKey,
  configValuePreview,
  configValueToRaw,
  isSelectType,
  keyError,
  newId,
  parseTyped,
} from './automationFormat';
import { DialogShell, inputClass, labelClass } from './automationUi';

const MAX_COLUMNS = 5;

interface OptionRow {
  id: number;
  text: string;
}
interface ColumnDraft {
  id: number;
  name: string;
  key: string;
  type: string;
  options: OptionRow[];
}

const toOptions = (values: unknown): OptionRow[] =>
  Array.isArray(values) && values.length > 0
    ? values.map((v) => ({ id: newId(), text: String(v) }))
    : [{ id: newId(), text: '' }];
const fromOptions = (rows: OptionRow[]) => [...new Set(rows.map((r) => r.text.trim()).filter(Boolean))];
const toColumn = (c?: AutomationColumn): ColumnDraft => ({
  id: newId(),
  name: c?.name ?? '',
  key: c?.key ?? '',
  type: c?.type ?? 'text',
  options: toOptions(c?.options),
});

interface Form {
  editingKey: string | null;
  key: string;
  type: string;
  value: string;
  dynamic: boolean;
  dynamicSource: string;
  columns: ColumnDraft[];
  options: OptionRow[];
}

const toForm = (config?: AutomationConfiguration, value?: unknown): Form => ({
  editingKey: config?.key ?? null,
  key: config?.key ?? '',
  type: config?.type ?? 'text',
  value: configValueToRaw(value),
  dynamic: Boolean(config?.dynamic),
  dynamicSource: config?.dynamic_source ?? '',
  columns: config?.columns?.length ? config.columns.map(toColumn) : [toColumn()],
  options: toOptions(config?.options),
});

/** The picked option(s): a multi select keeps them as JSON in the text value. */
function chosenOptions(form: Form): string[] {
  if (form.type !== 'multi_select') return form.value ? [form.value] : [];
  const parsed = parseTyped('array', form.value);
  return parsed.ok && Array.isArray(parsed.value) ? parsed.value.map(String) : [];
}

function OptionsEditor({
  label,
  rows,
  onChange,
}: {
  label: string;
  rows: OptionRow[];
  onChange: (rows: OptionRow[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <div>
      <p className={labelClass}>{t('automation.options')}</p>
      <div className="flex flex-col gap-2">
        {rows.map((row, i) => (
          <input
            key={row.id}
            aria-label={`${label} ${i + 1}`}
            maxLength={200}
            className={inputClass}
            value={row.text}
            onChange={(e) => onChange(rows.map((o) => (o.id === row.id ? { ...o, text: e.target.value } : o)))}
          />
        ))}
      </div>
      <OmniButton variant="secondary" className="mt-2" onClick={() => onChange([...rows, { id: newId(), text: '' }])}>
        <Plus size={16} /> {t('automation.addOption')}
      </OmniButton>
    </div>
  );
}

export function FlowConfigurations({
  flow,
  canEdit,
  saveDraft,
  onDirty,
}: {
  flow: AutomationFlow;
  canEdit: boolean;
  saveDraft: SaveDraft;
  onDirty: (dirty: boolean) => void;
}) {
  const { t } = useTranslation();
  const entries = flow.draft_configuration_schema ?? [];
  const values = flow.draft_configurations ?? {};
  const find = (key: string) => entries.find((e) => e.key === key);
  const [form, setForm] = useState<Form | null>(null);
  const [opened, setOpened] = useState('');
  const dirty = form !== null && JSON.stringify(form) !== opened;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = (config?: AutomationConfiguration) => {
    setErrors({});
    const next = toForm(config, config && values[config.key]);
    setOpened(JSON.stringify(next));
    setForm(next);
  };
  const patch = (next: Partial<Form>) => setForm((prev) => prev && { ...prev, ...next });
  const patchColumn = (id: number, next: Partial<ColumnDraft>) =>
    form && patch({ columns: form.columns.map((c) => (c.id === id ? { ...c, ...next } : c)) });

  function columnError(columns: ColumnDraft[]): string {
    const names = columns.map((c) => c.name.trim());
    const keys = columns.map((c) => c.key.trim());
    if (columns.length === 0) return 'automation.atLeastOneColumn';
    if (names.includes('')) return 'automation.columnNameEmpty';
    if (new Set(names).size !== names.length) return 'automation.columnNameExists';
    const invalid = keys.map(keyError).find(Boolean);
    if (invalid) return invalid;
    if (new Set(keys).size !== keys.length) return 'automation.keyExists';
    if (columns.some((c) => !c.type)) return 'automation.selectType';
    return columns.length > MAX_COLUMNS ? 'automation.maxColumns' : '';
  }

  /** Would this change leave saved table rows behind? */
  function orphansRows(original: AutomationConfiguration, next: AutomationConfiguration): boolean {
    if (original.type !== 'table') return false;
    if (next.key !== original.key || next.type !== 'table') return true;
    return (original.columns ?? []).some(
      (old) => !next.columns?.some((c) => c.key === old.key && c.type === old.type),
    );
  }

  /** Why the rows of a table forbid a change; empty when there are none. */
  async function rowsProblem(tableKey: string, failed: string): Promise<string> {
    try {
      const rows = await useAuthStore.getState().api.listFlowTableRows(flow.id, tableKey);
      return rows.length > 0 ? 'automation.tableHasData' : '';
    } catch {
      return failed;
    }
  }

  async function save() {
    if (!form) return;
    const next: Record<string, string> = {};
    const key = form.key.trim();
    if (keyError(key)) next.key = t(keyError(key));
    else if (key !== form.editingKey && find(key)) next.key = t('automation.keyExists');
    if (!form.type) next.type = t('automation.selectType');
    if (form.dynamic && !form.dynamicSource) next.dynamic = t('automation.dynamicTypeRequired');

    const config: AutomationConfiguration = {
      key,
      type: form.type,
      ...(form.dynamic ? { dynamic: true, dynamic_source: form.dynamicSource } : {}),
    };
    let value: unknown = null;
    if (form.type === 'table') {
      const problem = columnError(form.columns);
      if (problem) next.columns = t(problem);
      config.columns = form.columns.map((c) => ({
        name: c.name.trim(),
        key: c.key.trim(),
        type: c.type,
        ...(isSelectType(c.type) ? { options: fromOptions(c.options) } : {}),
      }));
    } else if (isSelectType(form.type)) {
      config.options = fromOptions(form.options);
      const chosen = chosenOptions(form).filter((o) => config.options?.includes(o));
      value = form.type === 'multi_select' ? chosen : (chosen[0] ?? null);
    } else {
      const parsed = parseTyped(form.type, form.value);
      if (parsed.ok) value = parsed.value;
      else if (!form.dynamic) next.value = t('automation.invalidValue');
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    const original = form.editingKey ? find(form.editingKey) : undefined;
    if (original && orphansRows(original, config)) {
      const problem = await rowsProblem(original.key, 'automation.saveConfigurationError');
      if (problem) {
        setErrors({ form: t(problem) });
        setBusy(false);
        return;
      }
    }
    const all = { ...values };
    if (form.editingKey) delete all[form.editingKey];
    if (config.type !== 'table') all[key] = value;
    const result = await saveDraft({
      draft_configuration_schema: original
        ? entries.map((e) => (e === original ? config : e))
        : [...entries, config],
      draft_configurations: all,
    });
    setBusy(false);
    const { pushToast } = useUiStore.getState();
    if (result === 'saved') {
      setForm(null);
      pushToast({ type: 'success', title: t('automation.configurationSaved') });
    } else if (result === 'conflict') {
      // The form holds the old values; reopening shows the current ones.
      setForm(null);
      pushToast({ type: 'error', title: t('automation.draftConflictClosed') });
    } else {
      setErrors({
        form: t(result === 'hasRows' ? 'automation.tableHasData' : 'automation.saveConfigurationError'),
      });
    }
  }

  async function deleteConfig() {
    if (!deleteTarget) return;
    const all = { ...values };
    delete all[deleteTarget];
    setBusy(true);
    const problem =
      find(deleteTarget)?.type === 'table'
        ? await rowsProblem(deleteTarget, 'automation.deleteConfigurationError')
        : '';
    if (problem) {
      setBusy(false);
      setDeleteTarget(null);
      useUiStore.getState().pushToast({ type: 'error', title: t(problem) });
      return;
    }
    const result = await saveDraft({
      draft_configuration_schema: entries.filter((e) => e.key !== deleteTarget),
      draft_configurations: all,
    });
    setBusy(false);
    setDeleteTarget(null);
    useUiStore.getState().pushToast(
      result === 'saved'
        ? { type: 'success', title: t('automation.deletedSuccessfully') }
        : {
            type: 'error',
            title: t(
              result === 'conflict'
                ? 'automation.draftConflictClosed'
                : result === 'hasRows'
                  ? 'automation.tableHasData'
                  : 'automation.deleteConfigurationError',
            ),
          },
    );
  }

  return (
    <div>
      {canEdit && (
        <div className="mb-4 flex justify-end">
          <OmniButton onClick={() => open()}>
            <Plus size={16} /> {t('automation.addConfiguration')}
          </OmniButton>
        </div>
      )}
      {entries.length === 0 ? (
        <OmniEmptyState
          title={t('automation.noConfigurations')}
          subtitle={canEdit ? t('automation.addFirstConfiguration') : undefined}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-start">
            <thead>
              <tr className="bg-[var(--omni-tint-strong)]">
                <th className="p-3 text-start">{t('automation.key')}</th>
                <th className="p-3 text-start">{t('automation.keyType')}</th>
                <th className="p-3 text-start">{t('automation.value')}</th>
                <th className="p-3 text-start">{t('automation.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((config) => (
                <tr key={config.key} className="border-t">
                  <td className="p-3 font-medium">{config.key}</td>
                  <td className="p-3">
                    <span className="flex items-center gap-2">
                      <OmniBadge tone="info">{t(configTypeLabelKey(config.type))}</OmniBadge>
                      {config.dynamic && <OmniBadge tone="warning">{t('automation.dynamic')}</OmniBadge>}
                    </span>
                  </td>
                  <td className="p-3">
                    <bdi>{configValuePreview(config, values[config.key])}</bdi>
                  </td>
                  <td className="p-3">
                    <span className="flex flex-wrap gap-2">
                      {config.type === 'table' && (
                        <Link
                          to={`/setup/automation/flows/${flow.id}/tables/${encodeURIComponent(config.key)}`}
                          className={LINK_BUTTON_SECONDARY}
                        >
                          {t('automation.viewEditTableData')}
                        </Link>
                      )}
                      {canEdit && (
                        <>
                          <OmniButton variant="secondary" onClick={() => open(config)}>
                            {t('automation.edit')}
                          </OmniButton>
                          <OmniButton variant="ghost" onClick={() => setDeleteTarget(config.key)}>
                            {t('automation.delete')}
                          </OmniButton>
                        </>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {form && (
        <DialogShell
          open
          title={form.editingKey ? t('automation.editConfiguration') : t('automation.addConfiguration')}
          info={<InfoTip text={t('automation.configurationHint')} testId="configuration-hint" />}
          onClose={() => setForm(null)}
        >
          <form
            noValidate
            className="mt-4 flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div>
              <label htmlFor="config-key" className={labelClass}>
                {t('automation.keyRequiredLabel')}
              </label>
              <input
                id="config-key"
                aria-describedby={errors.key ? 'FlowConfigurations-key-error' : undefined}
                className={inputClass}
                placeholder={t('automation.enterKey')}
                value={form.key}
                onChange={(e) => patch({ key: e.target.value })}
              />
              <FieldError id={'FlowConfigurations-key-error'} message={errors.key} />
            </div>
            <div>
              <label htmlFor="config-type" className={labelClass}>
                {t('automation.keyType')}
              </label>
              <select
                id="config-type"
                aria-describedby={errors.type ? 'FlowConfigurations-type-error' : undefined}
                className={inputClass}
                value={form.type}
                onChange={(e) => patch({ type: e.target.value, value: '' })}
              >
                <option value="">{t('automation.selectType')}</option>
                {CONFIG_TYPES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {t(c.labelKey)}
                  </option>
                ))}
              </select>
              <FieldError id={'FlowConfigurations-type-error'} message={errors.type} />
            </div>
            {form.type === 'table' ? (
              <div>
                <p className={labelClass}>{t('automation.defineTableColumns')}</p>
                <div className="flex flex-col gap-3">
                  {form.columns.map((column, i) => (
                    <div key={column.id} className="flex flex-col gap-2 rounded-lg border border-[var(--omni-border)] p-3">
                      <div className="grid grid-cols-3 gap-2">
                        <input
                          aria-label={`${t('automation.columnName')} ${i + 1}`}
                          maxLength={120}
                          className={inputClass}
                          placeholder={t('automation.enterColumnName')}
                          value={column.name}
                          onChange={(e) => patchColumn(column.id, { name: e.target.value })}
                        />
                        <input
                          aria-label={`${t('automation.key')} ${i + 1}`}
                          className={inputClass}
                          placeholder={t('automation.key')}
                          value={column.key}
                          onChange={(e) => patchColumn(column.id, { key: e.target.value })}
                        />
                        <select
                          aria-label={`${t('automation.type')} ${i + 1}`}
                          className={inputClass}
                          value={column.type}
                          onChange={(e) => patchColumn(column.id, { type: e.target.value })}
                        >
                          {COLUMN_TYPES.map((c) => (
                            <option key={c.value} value={c.value}>
                              {t(c.labelKey)}
                            </option>
                          ))}
                        </select>
                      </div>
                      {isSelectType(column.type) && (
                        <OptionsEditor
                          label={`${t('automation.options')} ${i + 1}`}
                          rows={column.options}
                          onChange={(options) => patchColumn(column.id, { options })}
                        />
                      )}
                      <OmniButton
                        variant="ghost"
                        className="self-end"
                        aria-label={`${t('automation.delete')} ${i + 1}`}
                        onClick={() => patch({ columns: form.columns.filter((c) => c.id !== column.id) })}
                      >
                        {t('automation.delete')}
                      </OmniButton>
                    </div>
                  ))}
                </div>
                <FieldError id={'FlowConfigurations-columns-error'} message={errors.columns} />
                <OmniButton
                  variant="secondary"
                  className="mt-2"
                  disabled={form.columns.length >= MAX_COLUMNS}
                  onClick={() => patch({ columns: [...form.columns, toColumn()] })}
                >
                  <Plus size={16} /> {t('automation.addColumn')}
                </OmniButton>
              </div>
            ) : isSelectType(form.type) ? (
              <>
                <OptionsEditor
                  label={t('automation.options')}
                  rows={form.options}
                  onChange={(options) => patch({ options })}
                />
                {form.type === 'single_select' ? (
                  <div>
                    <label htmlFor="config-value" className={labelClass}>
                      {t('automation.value')}
                    </label>
                    <select
                      id="config-value"
                    aria-describedby={errors.value ? 'FlowConfigurations-value-error' : undefined}
                      className={inputClass}
                      value={form.value}
                      onChange={(e) => patch({ value: e.target.value })}
                    >
                      <option value="">{t('automation.selectAnOption')}</option>
                      {fromOptions(form.options).map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <fieldset>
                    <legend className={labelClass}>{t('automation.value')}</legend>
                    {fromOptions(form.options).map((o) => {
                      const chosen = chosenOptions(form);
                      return (
                        <label key={o} className="me-4 inline-flex cursor-pointer items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={chosen.includes(o)}
                            onChange={(e) =>
                              patch({
                                value: JSON.stringify(
                                  e.target.checked ? [...chosen, o] : chosen.filter((c) => c !== o),
                                ),
                              })
                            }
                          />
                          {o}
                        </label>
                      );
                    })}
                  </fieldset>
                )}
              </>
            ) : (
              <div>
                <label htmlFor="config-value" className={labelClass}>
                  {t('automation.value')}
                </label>
                {form.type === 'boolean' ? (
                  <select
                    id="config-value"
                    aria-describedby={errors.value ? 'FlowConfigurations-value-error' : undefined}
                    className={inputClass}
                    value={form.value}
                    onChange={(e) => patch({ value: e.target.value })}
                  >
                    <option value="">{t('automation.enterValue')}</option>
                    <option value="true">{t('automation.true')}</option>
                    <option value="false">{t('automation.false')}</option>
                  </select>
                ) : (
                  <input
                    id="config-value"
                    aria-describedby={errors.value ? 'FlowConfigurations-value-error' : undefined}
                    dir="auto"
                    className={inputClass}
                    placeholder={t('automation.enterValue')}
                    value={form.value}
                    onChange={(e) => patch({ value: e.target.value })}
                  />
                )}
                <FieldError id={'FlowConfigurations-value-error'} message={errors.value} />
              </div>
            )}
            <div>
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={form.dynamic}
                  onChange={(e) => patch({ dynamic: e.target.checked })}
                />
                {t('automation.makeDynamic')}
              </label>
              {form.dynamic && (
                <div className="mt-2">
                  <label htmlFor="config-dynamic-source" className={labelClass}>
                    {t('automation.selectDynamicType')}
                  </label>
                  <select
                    id="config-dynamic-source"
                    aria-describedby={errors.dynamic ? 'FlowConfigurations-dynamic-error' : undefined}
                    className={inputClass}
                    value={form.dynamicSource}
                    onChange={(e) => patch({ dynamicSource: e.target.value })}
                  >
                    <option value="">{t('automation.selectDynamicType')}</option>
                    {DYNAMIC_SOURCES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {t(s.labelKey)}
                      </option>
                    ))}
                  </select>
                  <FieldError id={'FlowConfigurations-dynamic-error'} message={errors.dynamic} />
                </div>
              )}
            </div>
            <FieldError id={'FlowConfigurations-form-error'} message={errors.form} />
            <div className="flex justify-end gap-2">
              <OmniButton variant="secondary" onClick={() => setForm(null)}>
                {t('automation.cancel')}
              </OmniButton>
              <OmniButton disabled={busy} type="submit">
                {t('automation.save')}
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
          onConfirm={() => void deleteConfig()}
          onCancel={() => setDeleteTarget(null)}
        >
          <p>{`${t('automation.deleteConfigurationConfirm')} ${deleteTarget}`}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
