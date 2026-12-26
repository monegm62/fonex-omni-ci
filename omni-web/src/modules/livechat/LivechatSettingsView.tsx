import { useEffect, useState, type FormEvent } from 'react';
import { Clock, List, Plus, Search, Tag, Trash2, UserX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { InfoTip } from '@/design-system/InfoTip';
import { SwitchField } from '@/design-system/SwitchField';
import type {
  ConversationLabelItem,
  LivechatSettingsConfig,
  NotReadyReasonItem,
} from '@/app/api';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { getAiApi } from '@/app/aiApi';
import { CsatSurveySetting } from './CsatSurveySetting';

const DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

function parseDomains(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\s,;]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

const INITIAL_SETTINGS: LivechatSettingsConfig = {
  agent_disconnect_timeout_sec: 0,
  livechat_history_duration_min: 1440,
  show_metadata: false,
  show_aggregated_sessions: false,
  show_all_filters: true,
  filter_by_assigned_workgroup: false,
  default_handover_timeout_sec: 60,
  agent_assist_enabled: false,
  voice_note_transcription_enabled: false,
  mask_personal_data_enabled: false,
  mask_card_numbers_enabled: true,
  web_search_enabled: false,
  auto_web_search_enabled: false,
  web_search_allowed_domains: [],
  customer_sentiment_enabled: false,
  ai_evaluation_enabled: false,
  writing_assistant_enabled: false,
  contact_merge_enabled: false,
  csat_survey_enabled: false,
  csat_agent_request_enabled: false,
  comment_rules_enabled: false,
  bot_notice_enabled: false,
};

type WorkspaceSwitchKey =
  | 'agent_assist_enabled'
  | 'voice_note_transcription_enabled'
  | 'mask_personal_data_enabled'
  | 'mask_card_numbers_enabled'
  | 'web_search_enabled'
  | 'auto_web_search_enabled'
  | 'customer_sentiment_enabled'
  | 'ai_evaluation_enabled'
  | 'writing_assistant_enabled'
  | 'contact_merge_enabled'
  | 'comment_rules_enabled'
  | 'bot_notice_enabled';

/** Workspace On/Off switches (wayfinder #18): Admin-only, explained in an (i), never under the title. */
const WORKSPACE_SWITCHES: Array<{
  key: WorkspaceSwitchKey;
  testId: string;
  labelKey: string;
  infoKey: string;
  /** A sub-switch: its own row under the switch before it, indented. */
  sub?: boolean;
}> = [
  {
    key: 'agent_assist_enabled',
    testId: 'toggle-agent-assist',
    labelKey: 'livechatSettings.agentAssist',
    infoKey: 'livechatSettings.agentAssistInfo',
  },
  {
    key: 'web_search_enabled',
    testId: 'toggle-web-search',
    labelKey: 'livechatSettings.webSearch',
    infoKey: 'livechatSettings.webSearchInfo',
    sub: true,
  },
  {
    key: 'auto_web_search_enabled',
    testId: 'toggle-auto-web-search',
    labelKey: 'livechatSettings.autoWebSearch',
    infoKey: 'livechatSettings.autoWebSearchInfo',
    sub: true,
  },
  {
    key: 'contact_merge_enabled',
    testId: 'toggle-contact-merge',
    labelKey: 'contactMerge.title',
    infoKey: 'contactMerge.settingInfo',
  },
  {
    key: 'writing_assistant_enabled',
    testId: 'toggle-writing-assistant',
    labelKey: 'writing.title',
    infoKey: 'writing.settingInfo',
  },
  {
    key: 'comment_rules_enabled',
    testId: 'toggle-livechat-comment-rules',
    labelKey: 'commentRules.send',
    infoKey: 'commentRules.sendInfo',
  },
  {
    key: 'bot_notice_enabled',
    testId: 'toggle-bot-notice',
    labelKey: 'languageSettings.replyKeys.bot_notice',
    infoKey: 'metaSafety.botNoticeInfo',
  },
  {
    key: 'customer_sentiment_enabled',
    testId: 'toggle-customer-sentiment',
    labelKey: 'livechatSettings.customerSentiment',
    infoKey: 'livechatSettings.customerSentimentInfo',
  },
  {
    key: 'ai_evaluation_enabled',
    testId: 'toggle-ai-evaluation',
    labelKey: 'livechatSettings.aiEvaluation',
    infoKey: 'livechatSettings.aiEvaluationInfo',
  },
  {
    key: 'voice_note_transcription_enabled',
    testId: 'toggle-voice-note-transcription',
    labelKey: 'livechatSettings.voiceNoteTranscription',
    infoKey: 'livechatSettings.voiceNoteTranscriptionInfo',
  },
  {
    key: 'mask_personal_data_enabled',
    testId: 'toggle-mask-personal-data',
    labelKey: 'livechatSettings.maskPersonalData',
    infoKey: 'livechatSettings.maskPersonalDataInfo',
  },
  // Wayfinder #28: independent of Mask personal data (cards are masked whenever it is On).
  {
    key: 'mask_card_numbers_enabled',
    testId: 'toggle-mask-card-numbers',
    labelKey: 'livechatSettings.maskCardNumbers',
    infoKey: 'livechatSettings.maskCardNumbersInfo',
    sub: true,
  },
];

export function LivechatSettingsView() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const isAdmin = useAuthStore((s) => s.role) === 'admin';

  const [form, setForm] = useState<LivechatSettingsConfig>(INITIAL_SETTINGS);
  const [savedSnapshot, setSavedSnapshot] = useState(() => JSON.stringify(INITIAL_SETTINGS));
  const [saving, setSaving] = useState(false);
  const [reasons, setReasons] = useState<NotReadyReasonItem[]>([]);
  const [labels, setLabels] = useState<ConversationLabelItem[]>([]);

  const [newReason, setNewReason] = useState('');
  const [reasonSearch, setReasonSearch] = useState('');
  const [newLabelTitle, setNewLabelTitle] = useState('');
  const [newLabelColor, setNewLabelColor] = useState('#1B2559');
  const [labelSearch, setLabelSearch] = useState('');
  const [webSearchSupported, setWebSearchSupported] = useState(false);
  const [domainsInput, setDomainsInput] = useState('');
  const [domainsError, setDomainsError] = useState<string | null>(null);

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
        setDomainsInput((merged.web_search_allowed_domains ?? []).join(', '));
        setReasons(res.not_ready_reasons);
        setLabels(res.labels);
      } catch {
        if (!cancelled) pushToast({ type: 'error', title: t('livechatSettings.saveFailedToast') });
      }
    }
    void loadSettings();
    getAiApi()
      .webSearchStatus()
      .then((res) => {
        if (!cancelled) setWebSearchSupported(res.supported === true);
      })
      .catch(() => {
        if (!cancelled) setWebSearchSupported(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pushToast, t]);

  async function handleSave(): Promise<void> {
    if (!isDirty) return;
    if (isAdmin) {
      const invalidDomain = (form.web_search_allowed_domains ?? []).find((d) => !DOMAIN_PATTERN.test(d));
      if (invalidDomain) {
        setDomainsError(t('livechatSettings.webSearchDomainsInvalid'));
        return;
      }
    }
    setDomainsError(null);
    setSaving(true);
    try {
      const payload: Partial<LivechatSettingsConfig> = { ...form };
      // Only an Admin may write the workspace switches (omni-core refuses anyone else), and only a
      // switch that changed since the page loaded is sent: saving another field must never undo a
      // switch another Admin turned on meanwhile.
      const loaded = JSON.parse(savedSnapshot) as LivechatSettingsConfig;
      for (const item of WORKSPACE_SWITCHES) {
        if (!isAdmin || payload[item.key] === loaded[item.key]) delete payload[item.key];
      }
      // The workgroup limit binds supervisors, so omni-core takes it from an Admin only.
      // Like the switches above, it is sent only when this Admin changed it.
      if (!isAdmin || payload.filter_by_assigned_workgroup === loaded.filter_by_assigned_workgroup) {
        delete payload.filter_by_assigned_workgroup;
      }
      for (const key of ['csat_survey_enabled', 'csat_agent_request_enabled'] as const) {
        if (!isAdmin || payload[key] === loaded[key]) delete payload[key];
      }
      if (
        !isAdmin ||
        JSON.stringify(payload.web_search_allowed_domains ?? []) ===
          JSON.stringify(loaded.web_search_allowed_domains ?? [])
      ) {
        delete payload.web_search_allowed_domains;
      }
      const res = await useAuthStore.getState().api.updateLivechatSettings(payload);
      const merged = { ...form, ...res.livechat_settings };
      setForm(merged);
      setSavedSnapshot(JSON.stringify(merged));
      setDomainsInput((merged.web_search_allowed_domains ?? []).join(', '));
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
    /** Explained in the (i) next to the title (reference wording), nothing under it. */
    infoKey: string;
  }> = [
    {
      key: 'show_metadata',
      testId: 'toggle-show-metadata',
      labelKey: 'livechatSettings.showMetadata',
      infoKey: 'livechatSettings.showMetadataHint',
    },
    {
      key: 'show_aggregated_sessions',
      testId: 'toggle-show-aggregated-sessions',
      labelKey: 'livechatSettings.showAggregatedSessions',
      infoKey: 'livechatSettings.showAggregatedSessionsHint',
    },
    {
      key: 'show_all_filters',
      testId: 'toggle-show-all-filters',
      labelKey: 'livechatSettings.showAllFilters',
      infoKey: 'livechatSettings.showAllFiltersHint',
    },
    {
      key: 'filter_by_assigned_workgroup',
      testId: 'toggle-filter-by-assigned-workgroup',
      labelKey: 'livechatSettings.filterByAssignedWorkgroup',
      infoKey: 'livechatSettings.filterByAssignedWorkgroupHint',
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
            <div className="flex items-center gap-1.5 mb-2">
              <label htmlFor="input-disconnect-timeout" className="text-sm font-medium text-[var(--omni-text-primary)]">
                {t('livechatSettings.agentDisconnectTimeout')}
              </label>
              <InfoTip text={t('livechatSettings.agentDisconnectTimeoutHint')} testId="input-disconnect-timeout-info" />
            </div>
            <div className="flex items-center h-11 rounded-[8px] border border-[var(--omni-border)] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
              <span className="px-3.5 text-[var(--omni-text-secondary)] border-e border-[var(--omni-border)]">
                <Clock className="h-4 w-4" />
              </span>
              <input
                value={form.agent_disconnect_timeout_sec}
                id="input-disconnect-timeout"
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
          </div>

          <div>
            <div className="flex items-center gap-1.5 mb-2">
              <label htmlFor="input-history-duration" className="text-sm font-medium text-[var(--omni-text-primary)]">
                {t('livechatSettings.historyDuration')}
              </label>
              <InfoTip text={t('livechatSettings.historyDurationHint')} testId="input-history-duration-info" />
            </div>
            <div className="flex items-center h-11 rounded-[8px] border border-[var(--omni-border)] bg-white overflow-hidden focus-within:border-[var(--omni-primary)]">
              <span className="px-3.5 text-[var(--omni-text-secondary)] border-e border-[var(--omni-border)]">
                <List className="h-4 w-4" />
              </span>
              <input
                value={form.livechat_history_duration_min}
                id="input-history-duration"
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
              aria-label={t('livechatSettings.addNewReason')}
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
              aria-label={t('livechatSettings.searchItems')}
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
                    aria-label={`${t('common.delete')} ${item.name}`}
                    type="button"
                    data-testid={`delete-reason-${item.id}`}
                    className="text-[var(--omni-text-muted)] hover:text-[var(--omni-danger)] cursor-pointer p-[9px]"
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
              aria-label={t('agenticAi.knowledgeBase.testSearch.color')}
              onChange={(e) => setNewLabelColor(e.target.value)}
            />
            <input
              aria-label={t('livechatSettings.addNewLabel')}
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
              aria-label={t('livechatSettings.searchItems')}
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
                    aria-label={`${t('common.delete')} ${lbl.title}`}
                    type="button"
                    data-testid={`delete-label-${lbl.id}`}
                    className="text-[var(--omni-text-muted)] hover:text-[var(--omni-danger)] cursor-pointer p-[9px]"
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
          {toggleItems.map((item) => (
            <SwitchField
              key={item.key}
              layout="row"
              label={t(item.labelKey)}
              info={t(item.infoKey)}
              testId={item.testId}
              checked={form[item.key]}
              disabled={item.key === 'filter_by_assigned_workgroup' && !isAdmin}
              onChange={(next) => setForm((prev) => ({ ...prev, [item.key]: next }))}
            />
          ))}
        </div>
      </section>

      {/* Workspace On/Off switches (wayfinder #18), same row pattern as [49] */}
      <section
        data-testid="workspace-switches-section"
        aria-labelledby="workspace-switches-heading"
        className="rounded-[12px] bg-white border border-[var(--omni-border)] p-6 shadow-xs space-y-5"
      >
        <h2
          id="workspace-switches-heading"
          className="text-xs font-bold tracking-wider uppercase text-[var(--omni-text-secondary)]"
        >
          {t('livechatSettings.workspaceSwitches')}
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-10 gap-y-6">
          {WORKSPACE_SWITCHES.map((item) => {
            const isWebSearch = item.key === 'web_search_enabled';
            const isAutoWebSearch = item.key === 'auto_web_search_enabled';
            const lockedOff =
              (isWebSearch && !webSearchSupported) ||
              (isAutoWebSearch && (!webSearchSupported || form.web_search_enabled !== true));
            return (
              <div key={item.key} className={item.sub ? 'md:col-start-1 ps-6 space-y-3' : undefined}>
                <SwitchField
                  layout="row"
                  label={t(item.labelKey)}
                  info={isWebSearch && !webSearchSupported ? t('livechatSettings.webSearchUnsupportedInfo') : t(item.infoKey)}
                  testId={item.testId}
                  checked={form[item.key] === true}
                  disabled={!isAdmin || lockedOff}
                  onChange={(next) =>
                    setForm((prev) => ({
                      ...prev,
                      [item.key]: next,
                      ...(isWebSearch && !next ? { auto_web_search_enabled: false } : {}),
                    }))
                  }
                />
                {isWebSearch && (
                  <div>
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <label htmlFor="input-web-search-domains" className="text-xs font-medium text-[var(--omni-text-primary)]">
                        {t('livechatSettings.webSearchDomains')}
                      </label>
                      <InfoTip text={t('livechatSettings.webSearchDomainsInfo')} testId="input-web-search-domains-info" />
                    </div>
                    <input
                      id="input-web-search-domains"
                      data-testid="input-web-search-domains"
                      type="text"
                      dir="ltr"
                      disabled={!isAdmin || lockedOff}
                      value={domainsInput}
                      placeholder="example.com, docs.example.org"
                      className="w-full h-10 px-3 rounded-[8px] border border-[var(--omni-border)] bg-white text-xs text-[var(--omni-text-primary)] focus:outline-none focus:border-[var(--omni-primary)] disabled:opacity-50"
                      onChange={(e) => {
                        const raw = e.target.value;
                        setDomainsInput(raw);
                        setDomainsError(null);
                        setForm((prev) => ({ ...prev, web_search_allowed_domains: parseDomains(raw) }));
                      }}
                    />
                    {domainsError ? (
                      <p role="alert" data-testid="web-search-domains-error" className="mt-1 text-xs text-[var(--omni-danger)]">
                        {domainsError}
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <CsatSurveySetting
        checked={form.csat_survey_enabled === true}
        disabled={!isAdmin}
        onChange={(next) => setForm((prev) => ({ ...prev, csat_survey_enabled: next }))}
        agentRequest={form.csat_agent_request_enabled === true}
        onAgentRequestChange={(next) => setForm((prev) => ({ ...prev, csat_agent_request_enabled: next }))}
      />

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
