import { useEffect, useState, type FormEvent } from 'react';
import { Clock, List, Plus, Search, Tag, Trash2, UserX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import type {
  ConversationLabelItem,
  LivechatSettingsConfig,
  NotReadyReasonItem,
} from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const INITIAL_SETTINGS: LivechatSettingsConfig = {
  agent_disconnect_timeout_sec: 0,
  livechat_history_duration_min: 1440,
  show_metadata: false,
  show_aggregated_sessions: false,
  show_all_filters: true,
  filter_by_assigned_workgroup: false,
  default_handover_timeout_sec: 60,
};

export function LivechatSettingsView() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);

  const [form, setForm] = useState<LivechatSettingsConfig>(INITIAL_SETTINGS);
  const [savedSnapshot, setSavedSnapshot] = useState(() => JSON.stringify(INITIAL_SETTINGS));
  const [saving, setSaving] = useState(false);
  const [reasons, setReasons] = useState<NotReadyReasonItem[]>([]);
  const [labels, setLabels] = useState<ConversationLabelItem[]>([]);

  const [newReason, setNewReason] = useState('');
  const [reasonSearch, setReasonSearch] = useState('');
  const [newLabelTitle, setNewLabelTitle] = useState('');
  const [newLabelColor, setNewLabelColor] = useState('#0C646E');
  const [labelSearch, setLabelSearch] = useState('');

  const isDirty = JSON.stringify(form) !== savedSnapshot;

  const filteredReasons = reasonSearch.trim()
    ? reasons.filter((r) => r.name.toLowerCase().includes(reasonSearch.trim().toLowerCase()))
    : reasons;

  const filteredLabels = labelSearch.trim()
    ? labels.filter((l) => l.title.toLowerCase().includes(labelSearch.trim().toLowerCase()))
    : labels;

  useEffect(() => {
    let cancelled = false;
    async function loadSettings(): Promise<void> {
      try {
        const res = await useAuthStore.getState().api.getLivechatSettings();
        if (cancelled) return;
        const merged = { ...INITIAL_SETTINGS, ...res.livechat_settings };
        setForm(merged);
        setSavedSnapshot(JSON.stringify(merged));
        setReasons(res.not_ready_reasons);
        setLabels(res.labels);
      } catch {
        if (!cancelled) pushToast({ type: 'error', title: t('livechatSettings.saveFailedToast') });
      }
    }
    void loadSettings();
    return () => {
      cancelled = true;
    };
  }, [pushToast, t]);

  async function handleSave(): Promise<void> {
    if (!isDirty) return;
    setSaving(true);
    try {
      const res = await useAuthStore.getState().api.updateLivechatSettings({ ...form });
      const merged = { ...form, ...res.livechat_settings };
      setForm(merged);
      setSavedSnapshot(JSON.stringify(merged));
      pushToast({ type: 'success', title: t('livechatSettings.savedToast') });
    } catch {
      pushToast({ type: 'error', title: t('livechatSettings.saveFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  async function addReason(e: FormEvent): Promise<void> {
    e.preventDefault();
    const name = newReason.trim();
    if (!name) return;
    try {
      const { reason } = await useAuthStore.getState().api.createNotReadyReason(name);
      setReasons((prev) => [...prev, reason]);
      setNewReason('');
      pushToast({ type: 'success', title: t('livechatSettings.reasonAddedToast') });
    } catch {
      pushToast({ type: 'error', title: t('livechatSettings.saveFailedToast') });
    }
  }

  async function removeReason(id: number): Promise<void> {
    try {
      await useAuthStore.getState().api.deleteNotReadyReason(id);
      setReasons((prev) => prev.filter((r) => r.id !== id));
      pushToast({ type: 'success', title: t('livechatSettings.reasonDeletedToast') });
    } catch {
      pushToast({ type: 'error', title: t('livechatSettings.saveFailedToast') });
    }
  }

  async function addLabel(e: FormEvent): Promise<void> {
    e.preventDefault();
    const title = newLabelTitle.trim();
    if (!title) return;
    try {
      const { label } = await useAuthStore
        .getState()
        .api.createConversationLabel(title, newLabelColor);
      setLabels((prev) => [...prev, label]);
      setNewLabelTitle('');
      pushToast({ type: 'success', title: t('livechatSettings.labelAddedToast') });
    } catch {
      pushToast({ type: 'error', title: t('livechatSettings.saveFailedToast') });
    }
  }

  async function removeLabel(id: number): Promise<void> {
    try {
      await useAuthStore.getState().api.deleteConversationLabel(id);
      setLabels((prev) => prev.filter((l) => l.id !== id));
      pushToast({ type: 'success', title: t('livechatSettings.labelDeletedToast') });
    } catch {
      pushToast({ type: 'error', title: t('livechatSettings.saveFailedToast') });
    }
  }

  const toggleItems: Array<{
    key:
      | 'show_metadata'
      | 'show_aggregated_sessions'
      | 'show_all_filters'
      | 'filter_by_assigned_workgroup';
    testId: string;
    labelKey: string;
    hintKey: string;
  }> = [
    {
      key: 'show_metadata',
      testId: 'toggle-show-metadata',
      labelKey: 'livechatSettings.showMetadata',
      hintKey: 'livechatSettings.showMetadataHint',
    },
    {
      key: 'show_aggregated_sessions',
      testId: 'toggle-show-aggregated-sessions',
      labelKey: 'livechatSettings.showAggregatedSessions',
      hintKey: 'livechatSettings.showAggregatedSessionsHint',
    },
    {
      key: 'show_all_filters',
      testId: 'toggle-show-all-filters',
      labelKey: 'livechatSettings.showAllFilters',
      hintKey: 'livechatSettings.showAllFiltersHint',
    },
    {
      key: 'filter_by_assigned_workgroup',
      testId: 'toggle-filter-by-assigned-workgroup',
      labelKey: 'livechatSettings.filterByAssignedWorkgroup',
      hintKey: 'livechatSettings.filterByAssignedWorkgroupHint',
    },
  ];

  return (
    <div className="space-y-6" data-testid="livechat-settings-page">
      <OmniBreadcrumbCard
        items={[{ label: t('livechatSettings.title') }]}
        subtitle={t('livechatSettings.subtitle')}
      />

      {/* GENERAL CONFIGURATION matching [06] */}
      <section className="rounded-[12px] bg-white border border-[var(--omni-border)] p-6 shadow-xs space-y-5">
        <h2 className="text-xs font-bold tracking-wider uppercase text-[var(--omni-text-secondary)]">
          {t('livechatSettings.generalConfig')}
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div>
            <label className="block text-sm font-medium text-[var(--omni-text-primary)] mb-2">
              {t('livechatSettings.agentDisconnectTimeout')}
            </label>
            <div className="flex items-center h-11 rounded-[8px] border border-[var(--omni-border)] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
              <span className="px-3.5 text-[var(--omni-text-secondary)] border-e border-[var(--omni-border)]">
                <Clock className="h-4 w-4" />
              </span>
              <input
                value={form.agent_disconnect_timeout_sec}
                data-testid="input-disconnect-timeout"
                type="number"
                min={0}
                className="flex-1 h-full px-3.5 text-sm text-[var(--omni-text-primary)] focus:outline-none"
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    agent_disconnect_timeout_sec: Number(e.target.value),
                  }))
                }
              />
              <span className="px-3.5 text-xs font-medium text-[var(--omni-text-secondary)]">
                {t('livechatSettings.unitSec')}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-[var(--omni-text-secondary)]">
              {t('livechatSettings.agentDisconnectTimeoutHint')}
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium text-[var(--omni-text-primary)] mb-2">
              {t('livechatSettings.historyDuration')}
            </label>
            <div className="flex items-center h-11 rounded-[8px] border border-[var(--omni-border)] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
              <span className="px-3.5 text-[var(--omni-text-secondary)] border-e border-[var(--omni-border)]">
                <List className="h-4 w-4" />
              </span>
              <input
                value={form.livechat_history_duration_min}
                data-testid="input-history-duration"
                type="number"
                min={0}
                className="flex-1 h-full px-3.5 text-sm text-[var(--omni-text-primary)] focus:outline-none"
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    livechat_history_duration_min: Number(e.target.value),
                  }))
                }
              />
              <span className="px-3.5 text-xs font-medium text-[var(--omni-text-secondary)]">
                {t('livechatSettings.unitMin')}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-[var(--omni-text-secondary)]">
              {t('livechatSettings.historyDurationHint')}
            </p>
          </div>
        </div>
      </section>

      {/* NOT READY REASONS + CONVERSATION LABELS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-[12px] bg-white border border-[var(--omni-border)] p-6 shadow-xs flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <UserX className="h-4 w-4 text-[var(--omni-primary)]" />
              <h2 className="text-xs font-bold tracking-wider uppercase text-[var(--omni-text-secondary)]">
                {t('livechatSettings.notReadyReasons')}
              </h2>
            </div>
            <span
              data-testid="reasons-count-badge"
              className="rounded-md bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-[var(--omni-text-secondary)]"
            >
              {t('livechatSettings.itemsCount', { count: reasons.length })}
            </span>
          </div>

          <form
            className="flex items-center h-11 rounded-[8px] border border-[var(--omni-border)] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]"
            onSubmit={(e) => void addReason(e)}
          >
            <input
              value={newReason}
              data-testid="new-reason-input"
              type="text"
              placeholder={t('livechatSettings.addNewReason')}
              className="flex-1 h-full px-3.5 text-sm text-[var(--omni-text-primary)] placeholder:text-[var(--omni-text-muted)] focus:outline-none"
              onChange={(e) => setNewReason(e.target.value)}
            />
            <button
              type="submit"
              data-testid="add-reason-btn"
              className="px-3.5 h-full text-[var(--omni-text-primary)] hover:bg-slate-50 cursor-pointer"
              aria-label={t('livechatSettings.addNewReason')}
            >
              <Plus className="h-4 w-4" />
            </button>
          </form>

          <div className="relative">
            <Search className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <input
              value={reasonSearch}
              data-testid="search-reasons-input"
              type="text"
              placeholder={t('livechatSettings.searchItems')}
              className="w-full h-9 ps-9 pe-3 rounded-[8px] bg-[#F8FAFC] border border-[var(--omni-border)] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
              onChange={(e) => setReasonSearch(e.target.value)}
            />
          </div>

          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
            {filteredReasons.length === 0 ? (
              <p className="py-4 text-xs text-[var(--omni-text-muted)] text-center">
                {t('livechatSettings.noReasons')}
              </p>
            ) : (
              filteredReasons.map((item) => (
                <div
                  key={item.id}
                  data-testid={`reason-item-${item.id}`}
                  className="py-2.5 px-1 flex items-center justify-between gap-2 text-sm text-[var(--omni-text-primary)] hover:bg-slate-50 rounded"
                >
                  <span>{item.name}</span>
                  <button
                    type="button"
                    data-testid={`delete-reason-${item.id}`}
                    className="text-[var(--omni-text-muted)] hover:text-[var(--omni-danger)] cursor-pointer p-1"
                    onClick={() => void removeReason(item.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="rounded-[12px] bg-white border border-[var(--omni-border)] p-6 shadow-xs flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Tag className="h-4 w-4 text-[var(--omni-primary)]" />
              <h2 className="text-xs font-bold tracking-wider uppercase text-[var(--omni-text-secondary)]">
                {t('livechatSettings.conversationLabels')}
              </h2>
            </div>
            <span
              data-testid="labels-count-badge"
              className="rounded-md bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-[var(--omni-text-secondary)]"
            >
              {t('livechatSettings.itemsCount', { count: labels.length })}
            </span>
          </div>

          <form
            className="flex items-center h-11 rounded-[8px] border border-[var(--omni-border)] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]"
            onSubmit={(e) => void addLabel(e)}
          >
            <input
              value={newLabelColor}
              type="color"
              className="h-7 w-7 ms-2.5 rounded border-0 bg-transparent cursor-pointer shrink-0"
              aria-label="Label color"
              onChange={(e) => setNewLabelColor(e.target.value)}
            />
            <input
              value={newLabelTitle}
              data-testid="new-label-input"
              type="text"
              placeholder={t('livechatSettings.addNewLabel')}
              className="flex-1 h-full px-3 text-sm text-[var(--omni-text-primary)] placeholder:text-[var(--omni-text-muted)] focus:outline-none"
              onChange={(e) => setNewLabelTitle(e.target.value)}
            />
            <button
              type="submit"
              data-testid="add-label-btn"
              className="px-3.5 h-full text-[var(--omni-text-primary)] hover:bg-slate-50 cursor-pointer"
              aria-label={t('livechatSettings.addNewLabel')}
            >
              <Plus className="h-4 w-4" />
            </button>
          </form>

          <div className="relative">
            <Search className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <input
              value={labelSearch}
              data-testid="search-labels-input"
              type="text"
              placeholder={t('livechatSettings.searchItems')}
              className="w-full h-9 ps-9 pe-3 rounded-[8px] bg-[#F8FAFC] border border-[var(--omni-border)] text-xs focus:outline-none focus:border-[var(--omni-primary)]"
              onChange={(e) => setLabelSearch(e.target.value)}
            />
          </div>

          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
            {filteredLabels.length === 0 ? (
              <p className="py-4 text-xs text-[var(--omni-text-muted)] text-center">
                {t('livechatSettings.noLabels')}
              </p>
            ) : (
              filteredLabels.map((lbl) => (
                <div
                  key={lbl.id}
                  data-testid={`label-item-${lbl.id}`}
                  className="py-2.5 px-1 flex items-center justify-between gap-2 text-sm text-[var(--omni-text-primary)] hover:bg-slate-50 rounded"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: lbl.color }}
                    />
                    <span>{lbl.title}</span>
                  </span>
                  <button
                    type="button"
                    data-testid={`delete-label-${lbl.id}`}
                    className="text-[var(--omni-text-muted)] hover:text-[var(--omni-danger)] cursor-pointer p-1"
                    onClick={() => void removeLabel(lbl.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* VISIBILITY & METADATA matching [49] */}
      <section
        data-testid="visibility-metadata-section"
        className="rounded-[12px] bg-white border border-[var(--omni-border)] p-6 shadow-xs space-y-5"
      >
        <h2 className="text-xs font-bold tracking-wider uppercase text-[var(--omni-text-secondary)]">
          {t('livechatSettings.visibilityAndMetadata')}
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-10 gap-y-6">
          {toggleItems.map((item) => {
            const checked = form[item.key];
            return (
              <div key={item.key} className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium text-[var(--omni-text-primary)]">
                    {t(item.labelKey)}
                  </p>
                  <p className="text-xs text-[var(--omni-text-secondary)] mt-0.5">
                    {t(item.hintKey)}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  data-testid={item.testId}
                  aria-checked={checked}
                  className={clsx(
                    'relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors cursor-pointer',
                    checked ? 'bg-[var(--omni-primary)]' : 'bg-slate-300'
                  )}
                  onClick={() => setForm((prev) => ({ ...prev, [item.key]: !prev[item.key] }))}
                >
                  <span
                    className={clsx(
                      'inline-block h-5 w-5 rounded-full bg-white shadow transform transition-transform mt-0.5',
                      checked
                        ? 'translate-x-5 rtl:-translate-x-5'
                        : 'translate-x-0.5 rtl:-translate-x-0.5'
                    )}
                  />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <div className="flex justify-end pt-1">
        <OmniButton
          variant="primary"
          data-testid="save-livechat-settings-btn"
          disabled={!isDirty || saving}
          onClick={() => void handleSave()}
        >
          {t('app.save')}
        </OmniButton>
      </div>
    </div>
  );
}
