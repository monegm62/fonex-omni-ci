import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError, type FlowTrigger } from '@/app/api';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { newId, SYSTEM_EVENTS, TRIGGER_KEYS } from './automationFormat';
import { inputClass, labelClass } from './automationUi';

/** `priority` stays text until save, so "-5" can be typed. */
export type TriggerRow = Omit<FlowTrigger, 'priority'> & { priority: string; localId: number };
/** `saved` is null until first loaded; `draft` is null while unedited. */
export interface TriggerState {
  saved: TriggerRow[] | null;
  draft: TriggerRow[] | null;
  /** The flow's draft revision these triggers belong to. */
  revision: number;
}

export function FlowTriggers({
  flowId,
  value,
  onChange,
  onReload,
  onSaved,
  saving,
  setSaving,
}: {
  flowId: number;
  value: TriggerState;
  onChange: Dispatch<SetStateAction<TriggerState>>;
  onReload: () => void;
  onSaved: (sent: number, revision: number) => void;
  saving: boolean;
  setSaving: (saving: boolean) => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [conflict, setConflict] = useState(false);
  const loaded = value.saved !== null;
  const rows = value.draft ?? value.saved ?? [];

  const load = useCallback(async () => {
    setError(false);
    try {
      const { items, draft_revision } = await useAuthStore.getState().api.getFlowTriggers(flowId);
      const saved = items.map((item) => ({ ...item, priority: String(item.priority), localId: newId() }));
      onChange((prev) => ({ ...prev, saved, revision: draft_revision }));
    } catch {
      setError(true);
    }
  }, [flowId, onChange]);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const setRows = (draft: TriggerRow[]) => {
    setSaveError('');
    onChange((prev) => ({ ...prev, draft }));
  };
  const patchRow = (localId: number, patch: Partial<TriggerRow>) =>
    setRows(rows.map((r) => (r.localId === localId ? { ...r, ...patch } : r)));

  async function save() {
    if (rows.some((r) => !r.trigger_key)) return setSaveError(t('automation.chooseTriggerRequired'));
    const needsValue = ['INTENT', 'REMINDER_EXPIRATION', 'SYSTEM_EVENT'];
    if (rows.some((r) => needsValue.includes(r.trigger_key) && !r.trigger_value.trim())) {
      return setSaveError(t('automation.valueRequired'));
    }
    const pairs = rows.map((r) => `${r.trigger_key} ${r.trigger_value.trim()}`);
    if (new Set(pairs).size !== pairs.length) return setSaveError(t('automation.triggerExists'));
    if (rows.some((r) => !/^-?\d+$/.test(r.priority) || Math.abs(Number(r.priority)) > 1000)) {
      return setSaveError(t('automation.invalidValue'));
    }
    setSaveError('');
    setSaving(true);
    const pushToast = useUiStore.getState().pushToast;
    try {
      const sent = value.revision;
      const { draft_revision } = await useAuthStore.getState().api.saveFlowTriggers(
        flowId,
        rows.map((r) => ({
          trigger_key: r.trigger_key,
          trigger_value: r.trigger_value.trim(),
          priority: Number(r.priority),
        })),
        sent,
      );
      onChange({ saved: rows, draft: null, revision: draft_revision });
      onSaved(sent, draft_revision);
      pushToast({ type: 'success', title: t('automation.triggersSaved') });
    } catch (err) {
      // A whole-set replace cannot be merged: the user reloads, nothing is overwritten.
      if (err instanceof ApiError && err.status === 409) {
        setConflict(true);
        setSaveError(t('automation.reloadConflict'));
      } else {
        pushToast({ type: 'error', title: t('automation.saveTriggersError') });
      }
    } finally {
      setSaving(false);
    }
  }

  if (error) {
    return (
      <div>
        <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">
          {t('automation.loadTriggersError')}
        </p>
        <OmniButton variant="secondary" onClick={() => void load()}>
          {t('automation.tryAgain')}
        </OmniButton>
      </div>
    );
  }
  if (!loaded) return <p role="status">{t('automation.loading')}</p>;

  return (
    <fieldset disabled={saving} className="contents">
      <div className="mb-4 flex justify-end">
        <OmniButton
          onClick={() =>
            setRows([
              ...rows,
              { localId: newId(), trigger_key: '', trigger_value: '', priority: String(rows.length + 1) },
            ])
          }
        >
          <Plus size={16} /> {t('automation.createNewTriggers')}
        </OmniButton>
      </div>
      {rows.length === 0 && <OmniEmptyState title={t('automation.noTriggers')} />}
      <div className="flex flex-col gap-3">
        {rows.map((trigger) => (
          <div key={trigger.localId} className="flex flex-wrap items-end gap-2">
            <div className="min-w-44 flex-1">
              <label htmlFor={`trigger-key-${trigger.localId}`} className={labelClass}>
                {t('automation.selectTrigger')}
              </label>
              <select
                id={`trigger-key-${trigger.localId}`}
                className={inputClass}
                value={trigger.trigger_key}
                onChange={(e) =>
                  patchRow(trigger.localId, {
                    trigger_key: e.target.value,
                    // A system event takes a listed value, nothing typed before carries over.
                    ...(e.target.value === 'SYSTEM_EVENT' || trigger.trigger_key === 'SYSTEM_EVENT'
                      ? { trigger_value: '' }
                      : {}),
                  })
                }
              >
                <option value="">{t('automation.chooseTrigger')}</option>
                {TRIGGER_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {key}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-44 flex-[2]">
              <label htmlFor={`trigger-value-${trigger.localId}`} className={labelClass}>
                {t('automation.value')}
              </label>
              {trigger.trigger_key === 'SYSTEM_EVENT' ? (
                <select
                  id={`trigger-value-${trigger.localId}`}
                  className={inputClass}
                  value={trigger.trigger_value}
                  onChange={(e) => patchRow(trigger.localId, { trigger_value: e.target.value })}
                >
                  <option value="">{t('automation.enterValue')}</option>
                  {SYSTEM_EVENTS.map((event) => (
                    <option key={event} value={event}>
                      {event}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`trigger-value-${trigger.localId}`}
                  dir="auto"
                  maxLength={200}
                  placeholder={t('automation.enterValue')}
                  className={inputClass}
                  value={trigger.trigger_value}
                  onChange={(e) => patchRow(trigger.localId, { trigger_value: e.target.value })}
                />
              )}
            </div>
            <div className="w-28">
              <label htmlFor={`trigger-priority-${trigger.localId}`} className={labelClass}>
                {t('automation.priority')}
              </label>
              <input
                id={`trigger-priority-${trigger.localId}`}
                inputMode="numeric"
                className={inputClass}
                value={trigger.priority}
                onChange={(e) => patchRow(trigger.localId, { priority: e.target.value })}
              />
            </div>
            <OmniButton variant="ghost" onClick={() => setRows(rows.filter((r) => r.localId !== trigger.localId))}>
              {t('automation.deleteTrigger')}
            </OmniButton>
          </div>
        ))}
        <FieldError id={'FlowTriggers-save-error'} message={saveError} />
        {conflict && (
          <OmniButton
            variant="secondary"
            className="self-start"
            onClick={() => {
              setConflict(false);
              setSaveError('');
              onReload();
            }}
          >
            {t('automation.reload')}
          </OmniButton>
        )}
        <div className="flex justify-end">
          <OmniButton disabled={value.draft === null} onClick={() => void save()}>
            {t('automation.save')}
          </OmniButton>
        </div>
      </div>
    </fieldset>
  );
}
