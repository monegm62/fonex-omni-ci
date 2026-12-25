import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '@/app/api';
import { OmniButton } from '@/design-system/OmniButton';
import {
  ACTION_TYPES,
  PRIORITIES,
  macrosApi,
  type Macro,
  type MacroAction,
  type MacroActionType,
  type MacroDraft,
  type MacroOptions,
} from './macrosApi';

const MAX_ACTIONS = 10;
const INPUT =
  'w-full rounded-lg border border-[var(--omni-border)] bg-white px-2.5 py-1.5 text-xs focus:outline-none focus:border-[var(--omni-primary)]';
const UNITS = { minutes: 1, hours: 60, days: 1440 } as const;
type Unit = keyof typeof UNITS;

function blank(type: MacroActionType): MacroAction {
  if (type === 'reply' || type === 'note') return { type, text: '' };
  if (type === 'add_labels' || type === 'remove_labels') return { type, labels: [] };
  if (type === 'transfer') return { type, target_type: 'workgroup' };
  if (type === 'priority') return { type, priority: 'high' };
  if (type === 'snooze') return { type, minutes: 60 };
  return { type };
}

function complete(action: MacroAction): boolean {
  if (action.type === 'reply') return Boolean(action.canned_response_id || action.text?.trim());
  if (action.type === 'note') return Boolean(action.text?.trim());
  if (action.type === 'add_labels' || action.type === 'remove_labels') return Boolean(action.labels?.length);
  if (action.type === 'transfer') return Boolean(action.target_id);
  if (action.type === 'snooze') return Boolean(action.minutes && action.minutes <= 43_200);
  return true;
}

/** Drops what was deleted since the macro was saved, so the person can choose again. */
function withoutDeleted(action: MacroAction, options: MacroOptions): MacroAction {
  const next = { ...action };
  if (next.canned_response_id && !options.canned_responses.some((c) => c.id === next.canned_response_id)) {
    delete next.canned_response_id;
  }
  if (next.labels) next.labels = next.labels.filter((slug) => options.labels.some((l) => l.slug === slug));
  const targets = next.target_type === 'agent' ? options.agents : options.workgroups;
  if (next.target_id && !targets.some((x) => x.id === next.target_id)) delete next.target_id;
  return next;
}

function SnoozeFields({ minutes, onChange }: { minutes: number; onChange: (minutes: number) => void }) {
  const { t } = useTranslation();
  const [unit, setUnit] = useState<Unit>(
    minutes % 1440 === 0 ? 'days' : minutes % 60 === 0 ? 'hours' : 'minutes'
  );
  const amount = minutes / UNITS[unit];
  return (
    <div className="flex gap-2">
      <input
        type="number"
        min={1}
        aria-label={t('macros.actions.snooze')}
        className={INPUT}
        value={amount || ''}
        onChange={(e) => onChange(Math.round(Number(e.target.value) * UNITS[unit]))}
      />
      <select
        aria-label={t('macros.actions.snooze')}
        className={INPUT}
        value={unit}
        onChange={(e) => {
          const next = e.target.value as Unit;
          setUnit(next);
          onChange(Math.round(amount * UNITS[next]));
        }}
      >
        {(Object.keys(UNITS) as Unit[]).map((u) => (
          <option key={u} value={u}>
            {t(`macros.units.${u}`)}
          </option>
        ))}
      </select>
    </div>
  );
}

function ActionFields({
  action,
  options,
  onChange,
}: {
  action: MacroAction;
  options: MacroOptions;
  onChange: (action: MacroAction) => void;
}) {
  const { t } = useTranslation();
  const set = (patch: Partial<MacroAction>) => onChange({ ...action, ...patch });
  const name = t(`macros.actions.${action.type}`);

  if (action.type === 'reply' || action.type === 'note') {
    return (
      <div className="space-y-1.5">
        {action.type === 'reply' && options.canned_responses.length > 0 && (
          <select
            aria-label={t('inbox.cannedResponses')}
            className={INPUT}
            value={action.canned_response_id ?? ''}
            onChange={(e) =>
              onChange(
                e.target.value
                  ? { type: 'reply', canned_response_id: Number(e.target.value) }
                  : blank('reply')
              )
            }
          >
            <option value="">{t('macros.ownText')}</option>
            {options.canned_responses.map((c) => (
              <option key={c.id} value={c.id}>
                /{c.short_code}
              </option>
            ))}
          </select>
        )}
        {!action.canned_response_id && (
          <textarea
            aria-label={action.type === 'note' ? t('macros.noteText') : t('macros.replyText')}
            className={INPUT}
            rows={2}
            maxLength={4000}
            value={action.text ?? ''}
            onChange={(e) => set({ text: e.target.value })}
          />
        )}
      </div>
    );
  }
  if (action.type === 'add_labels' || action.type === 'remove_labels') {
    const chosen = action.labels ?? [];
    return (
      <div role="group" aria-label={name} className="flex flex-wrap gap-x-3 gap-y-1">
        {options.labels.map((label) => (
          <label key={label.slug} className="inline-flex items-center gap-1.5 text-xs">
            <input
              type="checkbox"
              checked={chosen.includes(label.slug)}
              onChange={(e) =>
                set({
                  labels: e.target.checked
                    ? [...chosen, label.slug]
                    : chosen.filter((slug) => slug !== label.slug),
                })
              }
            />
            <bdi>{label.title}</bdi>
          </label>
        ))}
      </div>
    );
  }
  if (action.type === 'transfer') {
    const targets = action.target_type === 'agent' ? options.agents : options.workgroups;
    return (
      <div className="flex gap-2">
        <select
          aria-label={name}
          className={INPUT}
          value={action.target_type}
          onChange={(e) => onChange({ type: 'transfer', target_type: e.target.value as 'agent' | 'workgroup' })}
        >
          <option value="workgroup">{t('inbox.transferToWorkgroup')}</option>
          <option value="agent">{t('inbox.transferToAgent')}</option>
        </select>
        <select
          aria-label={t('macros.actions.transfer')}
          className={INPUT}
          value={action.target_id ?? ''}
          onChange={(e) => set({ target_id: Number(e.target.value) || undefined })}
        >
          <option value="">{t('common.selectOption')}</option>
          {targets.map((target) => (
            <option key={target.id} value={target.id}>
              {target.name}
            </option>
          ))}
        </select>
      </div>
    );
  }
  if (action.type === 'priority') {
    return (
      <select
        aria-label={name}
        className={INPUT}
        value={action.priority}
        onChange={(e) => set({ priority: e.target.value as MacroAction['priority'] })}
      >
        {PRIORITIES.map((p) => (
          <option key={p} value={p}>
            {t(`inbox.ticketPriorities.${p}`)}
          </option>
        ))}
      </select>
    );
  }
  if (action.type === 'snooze') {
    return <SnoozeFields minutes={action.minutes ?? 0} onChange={(minutes) => set({ minutes })} />;
  }
  return null;
}

export function MacroEditor({
  macro,
  shared,
  onSaved,
  onCancel,
}: {
  macro: Macro | null;
  shared: boolean;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<MacroOptions | null>(null);
  const [name, setName] = useState(macro?.name ?? '');
  const [description, setDescription] = useState(macro?.description ?? '');
  const [workgroupIds, setWorkgroupIds] = useState<number[]>(macro?.workgroup_ids ?? []);
  // A row keeps its key while rows above it are removed.
  const [rows, setRows] = useState(() =>
    (macro?.actions ?? [blank('reply')]).map((saved, key) => {
      const action = { ...saved };
      delete action.detail;
      return { key, action };
    })
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let current = true;
    macrosApi
      .options()
      .then((res) => {
        if (!current) return;
        setRows((all) => all.map((r) => ({ ...r, action: withoutDeleted(r.action, res) })));
        setOptions(res);
      })
      .catch(() => current && setError(t('macros.loadFailed')));
    return () => {
      current = false;
    };
  }, [t]);

  const ready = Boolean(name.trim()) && rows.length > 0 && rows.every((r) => complete(r.action));

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    const draft: MacroDraft = {
      name: name.trim(),
      description: description.trim(),
      shared,
      // A deleted workgroup cannot be unticked, so it is dropped here.
      workgroup_ids: workgroupIds.filter((id) => options?.workgroups.some((w) => w.id === id)),
      actions: rows.map((r) => r.action),
    };
    try {
      await macrosApi.save(draft, macro?.id);
      onSaved();
    } catch (err) {
      const code = err instanceof ApiError ? (err.body as { error?: string } | undefined)?.error : undefined;
      if (code === 'limit_reached') setError(t('macros.reasons.limit_reached'));
      else setError(err instanceof Error ? err.message : t('common.error'));
      setSaving(false);
    }
  }

  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)}>
      <label className="block text-xs font-semibold space-y-1">
        <span>{t('macros.name')}</span>
        <input autoFocus className={INPUT} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block text-xs font-semibold space-y-1">
        <span>{t('macros.description')}</span>
        <input
          className={INPUT}
          value={description}
          maxLength={255}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>

      {shared && options && (
        <fieldset className="space-y-1">
          <legend className="text-xs font-semibold">
            {t('macros.availableFor')}
          </legend>
          <label className="inline-flex items-center gap-1.5 text-xs me-3">
            <input type="checkbox" checked={workgroupIds.length === 0} onChange={() => setWorkgroupIds([])} />
            {t('macros.allAgents')}
          </label>
          {options.workgroups.map((w) => (
            <label key={w.id} className="inline-flex items-center gap-1.5 text-xs me-3">
              <input
                type="checkbox"
                checked={workgroupIds.includes(w.id)}
                onChange={(e) =>
                  setWorkgroupIds((ids) => (e.target.checked ? [...ids, w.id] : ids.filter((id) => id !== w.id)))
                }
              />
              <bdi>{w.name}</bdi>
            </label>
          ))}
        </fieldset>
      )}

      {options &&
        rows.map((row, index) => (
          <div key={row.key} className="rounded-xl border border-[var(--omni-border)] bg-[#F8FAFC] p-2.5 space-y-1.5">
            <div className="flex gap-2">
              <select
                aria-label={t('macros.actionNumber', { n: index + 1 })}
                className={INPUT}
                value={row.action.type}
                onChange={(e) =>
                  setRows((all) =>
                    all.map((r) => (r.key === row.key ? { ...r, action: blank(e.target.value as MacroActionType) } : r))
                  )
                }
              >
                {ACTION_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {t(`macros.actions.${type}`)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label={t('macros.removeAction', { n: index + 1 })}
                className="p-1.5 text-[var(--omni-text-muted)] hover:text-red-600 cursor-pointer"
                onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <ActionFields
              action={row.action}
              options={options}
              onChange={(action) => setRows((all) => all.map((r) => (r.key === row.key ? { ...r, action } : r)))}
            />
          </div>
        ))}

      <button
        type="button"
        disabled={rows.length >= MAX_ACTIONS}
        className="text-xs font-semibold text-[var(--omni-primary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
        onClick={() =>
          setRows((all) => [...all, { key: Math.max(-1, ...all.map((r) => r.key)) + 1, action: blank('reply') }])
        }
      >
        <Plus className="h-3.5 w-3.5" /> {t('macros.addAction')}
      </button>

      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <OmniButton variant="secondary" onClick={onCancel}>
          {t('common.cancel')}
        </OmniButton>
        <OmniButton type="submit" disabled={!ready || !options || saving}>
          {t('common.save')}
        </OmniButton>
      </div>
    </form>
  );
}
