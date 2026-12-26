import { useEffect, useId, useState, type FormEvent } from 'react';
import { Globe, Mail, MessageCircle, MessagesSquare, Phone, Search, Unlink } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { ChannelKind, ChannelSummary } from '@/app/api';
import { getAiApi, type AiAgent, type AiChannelAssignment } from '@/app/aiApi';
import { Modal } from '@/components/shared/Modal';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { metaForKind } from '@/modules/channels/channelMeta';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog, FIELD_CLASS, FieldError, InfoTip, LABEL_CLASS } from './AgenticAiParts';
import { useProductName } from './useProductName';
import { refusalOf, sayServerError } from './serverMessages';

/** omni-core pages its channels by at most 50. */
const CHANNEL_PAGE = 50;

const KIND_ICON: Record<ChannelKind, typeof MessageCircle> = {
  messenger: MessageCircle,
  facebook_comments: MessagesSquare,
  instagram_dm: MessageCircle,
  instagram_comments: MessagesSquare,
  whatsapp_cloud: Phone,
  webchat: Globe,
  email: Mail,
};

/** Every channel of the workspace, read page by page from omni-core's channels API. */
async function loadAllChannels(): Promise<ChannelSummary[]> {
  const api = useAuthStore.getState().api;
  const all: ChannelSummary[] = [];
  for (let page = 1; ; page += 1) {
    const res = await api.listChannels({ page, per_page: CHANNEL_PAGE });
    all.push(...res.channels);
    if (res.channels.length === 0 || all.length >= res.meta.total) return all;
  }
}

/** The channel's platform as an icon with its name (the reference shows only the icon). */
function KindIcon({ kind, decorative = false }: { kind: ChannelKind; decorative?: boolean }) {
  const { t } = useTranslation();
  const Icon = KIND_ICON[kind] ?? Globe;
  if (decorative) {
    return <Icon className="h-3.5 w-3.5 shrink-0" style={{ color: metaForKind(kind).badgeColor }} aria-hidden="true" />;
  }
  return (
    <span role="img" aria-label={t(`agenticAi.aiChannels.types.${kind}`)} className="inline-flex shrink-0">
      <Icon className="h-4 w-4" style={{ color: metaForKind(kind).badgeColor }} aria-hidden="true" />
    </span>
  );
}

interface AssignDialogProps {
  channel: ChannelSummary;
  current: AiChannelAssignment | null;
  agents: AiAgent[];
  onClose: () => void;
  onSaved: (saved: AiChannelAssignment) => void;
  onUnassign: () => void;
}

/** "Connect an agent to channel": the agent and its routing percentage (1–100). */
function AssignDialog({ channel, current, agents, onClose, onSaved, onUnassign }: AssignDialogProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const agentId = useId();
  const percentId = useId();
  const [agent, setAgent] = useState(current ? String(current.agent_id) : '');
  const [percent, setPercent] = useState(String(current?.routing_percentage ?? 100));
  const [agentError, setAgentError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** The percentage within 1–100 (a whole number). */
  function clamp(value: string): number {
    const n = Math.round(Number(value));
    return Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : 100;
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!agent) {
      setAgentError(t('agenticAi.aiChannels.selectAgent'));
      return;
    }
    const routing = clamp(percent);
    setPercent(String(routing));
    setSaving(true);
    setFormError(null);
    try {
      onSaved(
        await getAiApi().assignAiChannel(channel.inbox_id, {
          agent_id: Number(agent),
          routing_percentage: routing,
          is_active: current?.is_active ?? true,
        })
      );
    } catch (err) {
      setFormError(sayServerError(t, err, 'agenticAi.common.saveFailed'));
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={saving ? () => undefined : onClose}
      ariaLabelledBy={titleId}
      testId="ai-channel-assign-dialog"
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
    >
      <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4">
        <div>
          <h2 id={titleId} className="text-base font-semibold text-[var(--omni-text-primary)]">
            {t('agenticAi.aiChannels.dialogTitle')}
          </h2>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-[var(--omni-text-secondary)]" dir="auto">
            <KindIcon kind={channel.channel_kind} decorative />
            {channel.name}
          </p>
        </div>
        {formError && (
          <p role="alert" className="text-sm text-[var(--omni-danger-dark)]">
            {formError}
          </p>
        )}
        <div>
          <label htmlFor={agentId} className={LABEL_CLASS}>
            {t('agenticAi.aiChannels.agentLabel')}
          </label>
          <select
            id={agentId}
            value={agent}
            aria-invalid={Boolean(agentError)}
            aria-describedby={agentError ? `${agentId}-error` : undefined}
            onChange={(e) => {
              setAgent(e.target.value);
              if (e.target.value) setAgentError(null);
            }}
            className={`${FIELD_CLASS} h-11 cursor-pointer ${agentError ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
          >
            <option value="">{t('agenticAi.aiChannels.selectAgent')}</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <FieldError id={`${agentId}-error`} message={agentError} testId="ai-channel-agent-error" />
        </div>
        <div className="max-w-[12rem]">
          <div className="mb-1.5 flex items-center gap-1.5">
            <label htmlFor={percentId} className="text-[13px] font-medium text-[var(--omni-text-primary)]">
              {t('agenticAi.aiChannels.routing')}
            </label>
            <InfoTip text={t('agenticAi.aiChannels.routingInfo')} />
          </div>
          <div className="relative">
            <input
              id={percentId}
              type="number"
              inputMode="numeric"
              min={1}
              max={100}
              step={1}
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
              onBlur={() => setPercent(String(clamp(percent)))}
              className={`${FIELD_CLASS} h-11 pe-8 tabular-nums border-[var(--omni-border-input)]`}
            />
            <span aria-hidden="true" className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-sm text-[var(--omni-text-secondary)]">
              %
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {current && (
            <OmniButton variant="danger" disabled={saving} onClick={onUnassign}>
              {t('agenticAi.aiChannels.unassign')}
            </OmniButton>
          )}
          <div className="ms-auto flex gap-2">
            <OmniButton variant="secondary" disabled={saving} onClick={onClose}>
              {t('common.cancel')}
            </OmniButton>
            <OmniButton type="submit" disabled={saving} aria-busy={saving || undefined}>
              {saving ? t('agenticAi.common.saving') : t('agenticAi.aiChannels.save')}
            </OmniButton>
          </div>
        </div>
      </form>
    </Modal>
  );
}

/**
 * `/agentic-ai/channels` (reference "Channels"): every channel of the workspace with its
 * status, the AI agent that answers it (and its routing percentage), a preview and "Assign".
 * A disconnected channel cannot be edited.
 */
export function AiChannelsView() {
  const { t } = useTranslation();
  const product = useProductName();
  const pushToast = useUiStore((s) => s.pushToast);
  const searchId = useId();
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [assignments, setAssignments] = useState<Map<number, AiChannelAssignment>>(new Map());
  const [agents, setAgents] = useState<AiAgent[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reloadKey, setReloadKey] = useState(0);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<ChannelSummary | null>(null);
  const [unassigning, setUnassigning] = useState<ChannelSummary | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load(): Promise<void> {
      setLoadState('loading');
      try {
        const ai = getAiApi();
        const [list, links, agentList] = await Promise.all([
          loadAllChannels(),
          ai.listAiChannels(controller.signal),
          ai.listAgents({}),
        ]);
        if (controller.signal.aborted) return;
        setChannels(list);
        setAssignments(new Map(links.items.map((a) => [a.inbox_id, a])));
        setAgents(agentList.items);
        setLoadState('ready');
      } catch {
        if (!controller.signal.aborted) setLoadState('failed');
      }
    }
    void load();
    return () => controller.abort();
  }, [reloadKey]);

  function store(saved: AiChannelAssignment): void {
    setAssignments((prev) => new Map(prev).set(saved.inbox_id, saved));
  }

  async function unassign(): Promise<void> {
    if (!unassigning) return;
    setRemoving(true);
    try {
      await getAiApi().unassignAiChannel(unassigning.inbox_id);
      setAssignments((prev) => {
        const next = new Map(prev);
        next.delete(unassigning.inbox_id);
        return next;
      });
      setUnassigning(null);
      setEditing(null);
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('agenticAi.common.deleteFailed'),
        message: refusalOf(t, err),
      });
    } finally {
      setRemoving(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const visible = needle ? channels.filter((c) => c.name.toLowerCase().includes(needle)) : channels;

  return (
    <div data-testid="ai-channels-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[{ label: t('agenticAi.aiChannels.title') }]}
        badge={<InfoTip text={t('agenticAi.aiChannels.info')} />}
      />

      <div className="relative">
        <label htmlFor={searchId} className="sr-only">
          {t('agenticAi.aiChannels.searchPlaceholder')}
        </label>
        <Search
          className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
          aria-hidden="true"
        />
        <input
          id={searchId}
          type="search"
          value={query}
          placeholder={t('agenticAi.aiChannels.searchPlaceholder')}
          onChange={(e) => setQuery(e.target.value)}
          className={`${FIELD_CLASS} h-11 ps-9 border-[var(--omni-border)]`}
        />
      </div>

      {loadState === 'loading' ? (
        <p role="status" className="py-12 text-center text-sm text-[var(--omni-text-secondary)]">
          {t('common.loading')}
        </p>
      ) : loadState === 'failed' ? (
        <OmniCard>
          <OmniEmptyState
            title={t('agenticAi.common.loadFailed')}
            action={
              <OmniButton variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
                {t('agenticAi.common.retry')}
              </OmniButton>
            }
          />
        </OmniCard>
      ) : channels.length === 0 ? (
        <OmniCard data-testid="ai-channels-empty">
          <OmniEmptyState
            title={t('agenticAi.aiChannels.emptyTitle')}
            subtitle={t('agenticAi.aiChannels.emptyBody', { product })}
          />
        </OmniCard>
      ) : (
        <OmniCard padded={false} className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-start text-[13px]">
            <thead className="bg-[var(--omni-tint-strong)] text-[var(--omni-text-primary)]">
              <tr>
                <th scope="col" className="px-4 py-3 text-start font-semibold">{t('agenticAi.aiChannels.colName')}</th>
                <th scope="col" className="px-4 py-3 text-start font-semibold">{t('agenticAi.aiChannels.colStatus')}</th>
                <th scope="col" className="px-4 py-3 text-start font-semibold">{t('agenticAi.aiChannels.colAgent')}</th>
                <th scope="col" className="px-4 py-3 text-start font-semibold">{t('agenticAi.aiChannels.colPreview')}</th>
                <th scope="col" className="px-4 py-3 text-end font-semibold">{t('agenticAi.aiChannels.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-[var(--omni-text-secondary)]">
                    {t('agenticAi.aiChannels.noMatches')}
                  </td>
                </tr>
              ) : (
                visible.map((channel) => {
                  const link = assignments.get(channel.inbox_id) ?? null;
                  const disconnected = channel.connection_status === 'disconnected';
                  return (
                    <tr
                      key={channel.id}
                      data-testid={`ai-channel-${channel.inbox_id}`}
                      className="border-t border-[var(--omni-border)]"
                    >
                      <th scope="row" className="px-4 py-3 text-start font-medium text-[var(--omni-text-primary)]">
                        <span className="inline-flex items-center gap-2" dir="auto">
                          <KindIcon kind={channel.channel_kind} />
                          {channel.name}
                        </span>
                      </th>
                      <td className="px-4 py-3">
                        <OmniBadge tone={channel.enabled ? 'success' : 'warning'}>
                          {channel.enabled ? t('agenticAi.aiChannels.active') : t('agenticAi.aiChannels.inactive')}
                        </OmniBadge>
                      </td>
                      <td className="px-4 py-3">
                        {link ? (
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <OmniBadge tone={link.is_active && link.agent_is_active ? 'teal' : 'neutral'}>
                              <span dir="auto">{link.agent_name}</span>
                            </OmniBadge>
                            <span className="tabular-nums text-[12px] text-[var(--omni-text-secondary)]" dir="ltr">
                              {`${link.routing_percentage}%`}
                            </span>
                          </span>
                        ) : (
                          <OmniBadge tone="neutral">{t('agenticAi.aiChannels.noAgent')}</OmniBadge>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {(channel.brand_label || channel.tag) && (
                          <span
                            className={clsx(
                              'inline-flex max-w-[220px] items-center gap-1.5 rounded-md border px-2 py-0.5 text-[12px]',
                              channel.channel_kind === 'whatsapp_cloud'
                                ? 'border-[var(--omni-border)] bg-white text-[var(--omni-text-primary)]'
                                : 'border-transparent bg-[var(--omni-badge-teal-bg)] text-[var(--omni-primary)]'
                            )}
                          >
                            <KindIcon kind={channel.channel_kind} decorative />
                            <span className="truncate" dir="auto" title={channel.brand_label || channel.tag}>
                              {channel.brand_label || channel.tag}
                            </span>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-end">
                        {disconnected ? (
                          <span className="inline-flex items-center gap-1">
                            <OmniBadge tone="danger">
                              <Unlink className="h-3 w-3" aria-hidden="true" />
                              {t('agenticAi.aiChannels.disconnected')}
                            </OmniBadge>
                            <InfoTip text={t('agenticAi.aiChannels.disconnectedInfo')} />
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setEditing(channel)}
                            className="min-h-9 rounded-md px-2 text-[13px] font-medium text-[var(--omni-primary)] hover:bg-[#F2F4F7] hover:underline cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
                          >
                            {t('agenticAi.aiChannels.assign')}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </OmniCard>
      )}

      {editing && !unassigning && (
        <AssignDialog
          channel={editing}
          current={assignments.get(editing.inbox_id) ?? null}
          agents={agents}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            store(saved);
            setEditing(null);
          }}
          onUnassign={() => setUnassigning(editing)}
        />
      )}

      {unassigning && (
        <ConfirmDialog
          title={t('agenticAi.aiChannels.unassign')}
          confirmLabel={t('agenticAi.aiChannels.unassign')}
          busy={removing}
          cancelDisabled={removing}
          testId="ai-channel-unassign-dialog"
          onCancel={() => setUnassigning(null)}
          onConfirm={() => void unassign()}
        >
          <p>
            {t('agenticAi.aiChannels.unassignBody', {
              name: assignments.get(unassigning.inbox_id)?.agent_name ?? '',
            })}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
