import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ApiError, type AutomationCategory, type AutomationDraftPatch, type AutomationFlow } from '@/app/api';
import { hasRole } from '@/app/navigation';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniPillTabs } from '@/design-system/OmniPillTabs';
import { PageStateCard } from '@/modules/agentic-ai/PageStateCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { FlowConfigurations } from './FlowConfigurations';
import { FlowTranslations, type TranslationDrafts } from './FlowTranslations';
import { FlowTriggers, type TriggerState } from './FlowTriggers';
import { FlowVersions } from './FlowVersions';
import { channelLabelKey, downloadJson, formatDate } from './automationFormat';
import { ActivationSwitch, LeaveGuard } from './automationUi';

export type SaveDraft = (patch: AutomationDraftPatch) => Promise<'saved' | 'conflict' | 'hasRows' | 'error'>;

const NO_TRIGGERS: TriggerState = { saved: null, draft: null, revision: 0 };

export function FlowDetailsView() {
  const { id } = useParams();
  // Drafts belong to one flow.
  return <FlowDetails key={id} flowId={Number(id)} />;
}

/** Flow Details, tabs Details / Configurations / Translations / Triggers (layout Q8-01). */
function FlowDetails({ flowId }: { flowId: number }) {
  const { t } = useTranslation();
  const isAdmin = hasRole(useAuthStore((s) => s.role), 'admin');
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [flow, setFlow] = useState<AutomationFlow | null>(null);
  const [categories, setCategories] = useState<AutomationCategory[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'notFound' | 'failed'>('loading');
  const [toggling, setToggling] = useState(false);
  // Unsaved edits live above the tabs so switching tab or language keeps them.
  const [translationDrafts, setTranslationDrafts] = useState<TranslationDrafts>({});
  const [triggers, setTriggers] = useState<TriggerState>(NO_TRIGGERS);
  const [configDirty, setConfigDirty] = useState(false);
  // Above the tabs too: inputs stay held if the user switches tab during a save.
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setState('loading');
    try {
      setFlow(await useAuthStore.getState().api.getAutomationFlow(flowId));
      setState('ready');
    } catch (err) {
      setState(err instanceof ApiError && err.status === 404 ? 'notFound' : 'failed');
    }
  }, [flowId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void useAuthStore
      .getState()
      .api.listAutomationCategories()
      .then(setCategories)
      .catch(() => setCategories([]));
  }, []);

  const home = { label: t('automation.dashboard'), to: '/setup/automation' };

  if (state !== 'ready' || !flow) {
    return (
      <div className="p-6">
        <PageStateCard
          breadcrumbs={[home, { label: t('automation.flowDetails') }]}
          state={state === 'ready' ? 'loading' : state}
          testIdPrefix="automation-flow"
          onRetry={() => void load()}
        />
      </div>
    );
  }

  const saveDraft: SaveDraft = async (patch) => {
    const api = useAuthStore.getState().api;
    const sent = flow.draft_revision;
    try {
      const { draft_revision } = await api.saveAutomationFlowDraft(flow.id, sent, patch);
      setFlow((prev) => prev && { ...prev, ...patch, draft_revision });
      // Our own draft save did not touch the triggers.
      setTriggers((prev) => (prev.revision === sent ? { ...prev, revision: draft_revision } : prev));
      return 'saved';
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 409)) return 'error';
      if ((err.body as { error?: string } | undefined)?.error === 'table_has_rows') return 'hasRows';
      // Take the newer draft and revision; the user's unsaved edits stay on screen.
      try {
        setFlow(await api.getAutomationFlow(flow.id));
      } catch {
        return 'error';
      }
      return 'conflict';
    }
  };

  /** A trigger save bumps the revision; if the flow on screen was older, take the newer one whole. */
  async function onTriggersSaved(sent: number, revision: number) {
    if (flow?.draft_revision === sent) {
      setFlow((prev) => prev && { ...prev, draft_revision: revision });
      return;
    }
    try {
      setFlow(await useAuthStore.getState().api.getAutomationFlow(flowId));
    } catch {
      // The next draft save gets a 409 and refetches.
    }
  }

  async function toggleActive() {
    if (!flow) return;
    const previous = flow.active;
    const setActive = (active: boolean) => setFlow((current) => current && { ...current, active });
    setToggling(true);
    setActive(!previous);
    try {
      await useAuthStore.getState().api.setAutomationFlowActivation(flow.id, !previous);
    } catch (err) {
      setActive(previous);
      const key = err instanceof ApiError && err.status === 409 ? 'noPublishedVersion' : 'updateFlowError';
      useUiStore.getState().pushToast({ type: 'error', title: t(`automation.${key}`) });
    } finally {
      setToggling(false);
    }
  }

  async function exportFlow() {
    if (!flow) return;
    try {
      downloadJson(`${flow.name}.json`, await useAuthStore.getState().api.exportAutomationFlow(flow.id));
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('automation.exportFlowError') });
    }
  }

  const tabs = ['details', 'configurations', 'translations', ...(isAdmin ? ['triggers'] : []), 'versions'];
  const tabLabel = (tabId: string) => t(tabId === 'versions' ? 'flowEditor.version' : `automation.${tabId}`);
  const requested = params.get('tab') ?? '';
  const tab = tabs.includes(requested) ? requested : 'details';
  const status = flow.active ? t('automation.active') : t('automation.inactive');
  const fields: { label: string; value: string }[] = [
    { label: t('automation.flowName'), value: flow.name },
    { label: t('automation.category'), value: categories.find((c) => c.id === flow.category_id)?.name ?? '—' },
    { label: t('automation.channel'), value: t(channelLabelKey(flow.type)) },
    { label: t('automation.version'), value: flow.version_label },
    { label: t('automation.description'), value: flow.description || '—' },
    { label: t('automation.status'), value: status },
    { label: t('automation.created'), value: formatDate(flow.created_at) },
  ];
  const dirty = configDirty || Object.keys(translationDrafts).length > 0 || triggers.draft !== null;

  return (
    <div className="p-6" data-testid="automation-flow-details">
      <OmniBreadcrumbCard
        items={[home, { label: flow.name }]}
        actions={
          <>
            <OmniButton onClick={() => navigate(`/setup/automation/flows/${flow.id}/canvas`)}>{t('flowEditor.goToCanvas')}</OmniButton>
            {isAdmin && (
              <>
                <span className="flex items-center gap-2 text-sm font-medium">
                  {t('automation.activation')}
                  <ActivationSwitch
                    checked={flow.active}
                    disabled={toggling}
                    label={t('automation.activation')}
                    onToggle={() => void toggleActive()}
                  />
                </span>
                <OmniButton variant="secondary" onClick={() => void exportFlow()}>
                  {t('automation.export')}
                </OmniButton>
              </>
            )}
          </>
        }
      />

      <OmniCard>
        <div className="mb-4">
          <OmniPillTabs
            tabs={tabs.map((id) => ({ id, label: tabLabel(id) }))}
            value={tab}
            onChange={(value) => setParams({ tab: value }, { replace: true })}
          />
        </div>
        {tab === 'details' && (
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {fields.map((field) => (
              <div key={field.label}>
                <dt className="text-sm text-[var(--omni-text-secondary)]">{field.label}</dt>
                <dd className="mt-1 font-medium text-[var(--omni-text-primary)]">
                  <bdi>{field.value}</bdi>
                </dd>
              </div>
            ))}
          </dl>
        )}
        {tab === 'configurations' && (
          <FlowConfigurations flow={flow} canEdit={isAdmin} saveDraft={saveDraft} onDirty={setConfigDirty} />
        )}
        {tab === 'translations' && (
          <FlowTranslations
            flow={flow}
            canEdit={isAdmin}
            drafts={translationDrafts}
            setDrafts={setTranslationDrafts}
            saveDraft={saveDraft}
            saving={saving}
            setSaving={setSaving}
          />
        )}
        {tab === 'triggers' && (
          <FlowTriggers
            flowId={flow.id}
            value={triggers}
            onChange={setTriggers}
            onReload={() => setTriggers(NO_TRIGGERS)}
            onSaved={onTriggersSaved}
            saving={saving}
            setSaving={setSaving}
          />
        )}
        {tab === 'versions' && (
          <FlowVersions
            flowId={flow.id}
            revision={flow.draft_revision}
            canRestore={isAdmin}
            unsaved={dirty}
            onRestored={() => {
              // The draft was replaced: drop what was typed against the old one and read it again.
              setTranslationDrafts({});
              setTriggers(NO_TRIGGERS);
              setConfigDirty(false);
              void load();
            }}
          />
        )}
      </OmniCard>
      <LeaveGuard dirty={dirty} />
    </div>
  );
}
