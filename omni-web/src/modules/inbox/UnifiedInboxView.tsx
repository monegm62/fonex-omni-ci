import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import clsx from 'clsx';
import { ArrowLeft, Bot, Eye, MessageSquare, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isNarrow, useNarrow } from '@/app/narrow';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { useInboxStore, type InboxMode } from '@/stores/inbox.store';
import { InboxApprovalPanel } from '@/modules/inbox/InboxApprovalPanel';
import { useInboxRealtime } from '@/modules/inbox/useInboxRealtime';
import { InboxLabelsBar } from '@/modules/inbox/InboxLabelsBar';
import { InboxConversationList } from '@/modules/inbox/InboxConversationList';
import { InboxConversationHeader } from '@/modules/inbox/InboxConversationHeader';
import { InboxMessageTimeline } from '@/modules/inbox/InboxMessageTimeline';
import { ConversationSummary } from '@/modules/inbox/ConversationSummary';
import {
  InboxComposer,
  type ComposerMode,
  type InboxComposerHandle,
} from '@/modules/inbox/InboxComposer';
import {
  InboxCustomer360Panel,
  type SaveContactPayload,
} from '@/modules/inbox/InboxCustomer360Panel';
import { TransferConversationModal } from '@/modules/inbox/TransferConversationModal';
import { WhatsappTemplateModal } from '@/modules/inbox/WhatsappTemplateModal';
import { templateRefusal } from '@/modules/inbox/marketingRefusal';
import { SendEmailModal } from '@/modules/inbox/SendEmailModal';
import {
  CreateTicketModal,
  type CreateTicketSubmitPayload,
} from '@/modules/inbox/CreateTicketModal';
import { InboxDiagnosticsDrawer } from '@/modules/inbox/InboxDiagnosticsDrawer';
import { CannedResponsesModal } from '@/modules/inbox/CannedResponsesModal';
import { hasRole } from '@/app/navigation';
import { HelpDrawer } from '@/modules/help-center/HelpDrawer';

/** Nothing open: what arrives now is not marked read by itself. */
function closeConversation(): void {
  useInboxStore.setState({ selectedId: null, activeConversation: null });
}

export interface UnifiedInboxViewProps {
  inboxMode?: InboxMode;
}

/** What a narrow screen shows; a wide one shows all three beside each other. */
type Pane = 'list' | 'conversation' | 'details';

/** A step a narrow screen took, kept with its page in the browser's history: Back undoes one. None is the list. */
interface Step {
  id: number;
  pane: Exclude<Pane, 'list'>;
}

const PANE_BUTTON =
  'inline-flex h-11 items-center gap-2 px-3 text-sm font-semibold text-[var(--omni-primary)] cursor-pointer';

function BackButton({ testId, onClick }: { testId: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" data-testid={testId} className={PANE_BUTTON} onClick={onClick}>
      <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
      {t('helpCenter.back')}
    </button>
  );
}

export function UnifiedInboxView({ inboxMode = 'live' }: UnifiedInboxViewProps) {
  const { pathname, state, key } = useLocation();
  const step = (state as { inboxStep?: Step } | null)?.inboxStep;
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { t } = useTranslation();

  const pushToast = useUiStore((s) => s.pushToast);
  const mode = useInboxStore((s) => s.mode);
  const activeConversation = useInboxStore((s) => s.activeConversation);

  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [templateModalMode, setTemplateModalMode] = useState<'in-thread' | 'outbound' | null>(null);
  const [sendEmailModalOpen, setSendEmailModalOpen] = useState(false);
  const [createTicketModal, setCreateTicketModal] = useState<{
    open: boolean;
    resolveOnSubmit: boolean;
  }>({ open: false, resolveOnSubmit: false });
  const [diagnosticsDrawer, setDiagnosticsDrawer] = useState<
    'troubleshoot' | 'flows-audit' | null
  >(null);
  const [cannedModalOpen, setCannedModalOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const composerRef = useRef<InboxComposerHandle | null>(null);
  const [wantedPane, setPane] = useState<Pane>('list');
  const pane: Pane = activeConversation ? wantedPane : 'list';

  useInboxRealtime();

  const queryConvParam = searchParams.get('conversation');
  const queryDisplayParam = searchParams.get('display_id');

  useEffect(() => {
    void useInboxStore.getState().loadCatalogs();
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function syncFromRoute(): Promise<void> {
      const store = useInboxStore.getState();
      store.setMode(inboxMode);
      await store.fetchConversations(true);
      if (cancelled) return;

      const latest = useInboxStore.getState();
      const queryConvId = Number(queryConvParam);
      const queryDisplayId = Number(queryDisplayParam);
      if (isNarrow()) {
        const linked = queryConvId || latest.conversations.find((c) => c.display_id === queryDisplayId)?.id;
        if (!linked) return;
        // The list takes the place of the link, so that Back from the conversation finds it.
        await navigate(pathname, { replace: true });
        await navigate(pathname, { state: { inboxStep: { id: linked, pane: 'conversation' } satisfies Step } });
      } else if (Number.isFinite(queryConvId) && queryConvId > 0) {
        await latest.selectConversation(queryConvId);
      } else if (Number.isFinite(queryDisplayId) && queryDisplayId > 0) {
        const match = latest.conversations.find((c) => c.display_id === queryDisplayId);
        if (match) await latest.selectConversation(match.id);
      } else if (latest.selectedId && latest.conversations.some((c) => c.id === latest.selectedId)) {
        await latest.selectConversation(latest.selectedId);
      } else if (latest.conversations.length > 0) {
        await latest.selectConversation(latest.conversations[0].id);
      } else {
        closeConversation();
      }
    }
    void syncFromRoute();
    return () => {
      cancelled = true;
    };
  }, [pathname, inboxMode, queryConvParam, queryDisplayParam, navigate]);

  const stepId = step?.id;
  const stepPane = step?.pane;
  useEffect(() => {
    if (!isNarrow()) return;
    setPane(stepPane ?? 'list');
    // A window over the conversation goes with its step.
    setTransferModalOpen(false);
    setTemplateModalMode(null);
    setCreateTicketModal({ open: false, resolveOnSubmit: false });
    setDiagnosticsDrawer(null);
    if (stepId === undefined) {
      // Only the list is on the screen: an open conversation would be marked read unseen.
      closeConversation();
    } else if (useInboxStore.getState().activeConversation?.id !== stepId) {
      void useInboxStore.getState().selectConversation(stepId);
    }
    // The key: the same press again after the conversation did not open.
  }, [pathname, stepId, stepPane, key]);

  // The window became narrow over an open conversation: the list would hide it, and what arrives would be read unseen.
  const narrow = useNarrow();
  const openId = activeConversation?.id;
  useEffect(() => {
    if (narrow && stepId === undefined && useInboxStore.getState().activeConversation) setPane('conversation');
  }, [narrow, openId, stepId]);

  // The pane that had the focus is gone: it moves on, and from the list back to the row that was open.
  const panesRef = useRef<HTMLDivElement | null>(null);
  const shown = useRef({ pane, openId });
  useEffect(() => {
    const before = shown.current;
    shown.current = { pane, openId: openId ?? before.openId };
    if (!narrow || before.pane === pane) return;
    const target = {
      list: `conversation-item-${before.openId}`,
      conversation: 'inbox-back-to-list',
      details: 'inbox-back-to-conversation',
    }[pane];
    panesRef.current?.querySelector<HTMLElement>(`[data-testid="${target}"]`)?.focus();
  }, [narrow, pane, openId]);

  // Read when a row is pressed, so that the function, and with it every row of the list, stays the same.
  const stepNow = useRef(step);
  useEffect(() => {
    stepNow.current = step;
  }, [step]);
  const takeStep = useCallback(
    (next: Step): void => {
      const now = stepNow.current;
      void navigate(pathname, { state: { inboxStep: next }, replace: now?.id === next.id && now.pane === next.pane });
    },
    [navigate, pathname],
  );

  const openConversation = useCallback(
    async (id: number): Promise<void> => {
      if (isNarrow()) return takeStep({ id, pane: 'conversation' });
      setPane('conversation');
      await useInboxStore.getState().selectConversation(id);
    },
    [takeStep],
  );

  /** Without a step (the window was wide a moment ago) there is nothing in the history to undo. */
  function goBack(without: () => void): void {
    if (step) void navigate(-1);
    else without();
  }

  const isInvestigate = mode === 'investigate';
  const isAiDesktop = mode === 'ai_desktop';

  async function handleLabelSelect(slug: string): Promise<void> {
    useInboxStore.setState({ selectedLabel: slug, page: 1 });
    await useInboxStore.getState().fetchConversations(true);
  }

  async function handleResetFilters(): Promise<void> {
    useInboxStore.setState({
      selectedLabel: 'all',
      selectedChannelId: '',
      searchQuery: '',
      includeOlder: false,
      slaFilter: '',
      scope: isAiDesktop ? 'with_bot' : 'all',
      page: 1,
    });
    await useInboxStore.getState().fetchConversations(false);
  }

  async function handleSendMessage(payload: {
    mode: ComposerMode;
    content: string;
    attachments: File[];
  }): Promise<void> {
    try {
      await useInboxStore.getState().sendMessage(payload);
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: err instanceof Error ? err.message : t('inbox.sendFailed'),
      });
    }
  }

  async function handleJoin(): Promise<void> {
    try {
      await useInboxStore.getState().joinActive();
      pushToast({ type: 'success', title: t('inbox.joinedSuccess') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: err instanceof Error ? err.message : '',
      });
    }
  }

  async function handleTransfer(payload: {
    target_type: 'agent' | 'workgroup';
    target_id: number;
    note: string;
  }): Promise<void> {
    try {
      await useInboxStore.getState().transferActive(payload);
      setTransferModalOpen(false);
      pushToast({ type: 'success', title: t('inbox.transferSuccess') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: err instanceof Error ? err.message : '',
      });
    }
  }

  async function handleSnooze(isoUntil: string): Promise<void> {
    try {
      await useInboxStore.getState().snoozeActive(isoUntil);
      pushToast({ type: 'info', title: t('inbox.snoozedSuccess') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: err instanceof Error ? err.message : '',
      });
    }
  }

  async function handleUnsnooze(): Promise<void> {
    await useInboxStore.getState().unsnoozeActive();
    pushToast({ type: 'success', title: t('inbox.unsnoozedSuccess') });
  }

  async function handleResolve(): Promise<void> {
    await useInboxStore.getState().resolveActive();
    pushToast({ type: 'success', title: t('inbox.resolvedSuccess') });
  }

  async function handleReopen(): Promise<void> {
    await useInboxStore.getState().reopenActive();
    pushToast({ type: 'info', title: t('inbox.reopenedSuccess') });
  }

  async function handleExport(
    fmt: 'txt' | 'json' | 'csv',
    includeInternal: boolean
  ): Promise<void> {
    const conv = useInboxStore.getState().activeConversation;
    if (!conv) return;
    try {
      const res = await useAuthStore
        .getState()
        .api.exportConversationTranscript(conv.id, fmt, includeInternal);
      const blob = new Blob([res.content], { type: res.contentType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = res.filename;
      link.click();
      URL.revokeObjectURL(url);
      pushToast({ type: 'success', title: t('inbox.exportReady') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: err instanceof Error ? err.message : '',
      });
    }
  }

  async function handleTicketSubmit(payload: CreateTicketSubmitPayload): Promise<void> {
    try {
      if (createTicketModal.resolveOnSubmit) {
        const ticket = await useInboxStore.getState().resolveActive(payload);
        pushToast({
          type: 'success',
          title: t('inbox.resolvedWithTicketSuccess', { num: ticket?.display_number ?? '' }),
        });
      } else {
        const conv = useInboxStore.getState().activeConversation;
        const res = await useAuthStore.getState().api.createTicket({
          conversation_id: conv?.id,
          contact_id: conv?.contact?.id,
          ...payload,
        });
        useInboxStore.setState((s) => ({ tickets: [res.ticket, ...s.tickets] }));
        pushToast({
          type: 'success',
          title: t('inbox.ticketCreatedSuccess', { num: res.ticket.display_number }),
        });
      }
      setCreateTicketModal({ open: false, resolveOnSubmit: false });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: err instanceof Error ? err.message : '',
      });
    }
  }

  async function handleTemplateInThread(payload: {
    template_name: string;
    language: string;
    body_params: string[];
    consent_source?: string;
  }): Promise<void> {
    try {
      await useInboxStore.getState().sendTemplate(payload);
      setTemplateModalMode(null);
      pushToast({ type: 'success', title: t('inbox.templateSentSuccess') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: templateRefusal(err, t),
      });
    }
  }

  async function handleOutboundTemplate(payload: {
    channel_id: number;
    phone_number: string;
    contact_name: string;
    template_name: string;
    language: string;
    body_params: string[];
    consent_source?: string;
  }): Promise<void> {
    try {
      const res = await useAuthStore.getState().api.startOutboundWhatsappTemplate(payload);
      setTemplateModalMode(null);
      await useInboxStore.getState().fetchConversations(true);
      await openConversation(res.conversation.id);
      pushToast({ type: 'success', title: t('inbox.templateSentSuccess') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: templateRefusal(err, t),
      });
    }
  }

  async function handleOutboundEmail(payload: {
    channel_id: number;
    to_email: string;
    contact_name: string;
    subject: string;
    body: string;
    cc_emails: string;
    bcc_emails: string;
  }): Promise<void> {
    try {
      const res = await useAuthStore.getState().api.startOutboundEmail(payload);
      setSendEmailModalOpen(false);
      await useInboxStore.getState().fetchConversations(true);
      await openConversation(res.conversation.id);
      pushToast({ type: 'success', title: t('inbox.emailSentSuccess') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: err instanceof Error ? err.message : '',
      });
    }
  }

  async function handleSaveContact(payload: SaveContactPayload): Promise<void> {
    try {
      await useInboxStore.getState().updateActiveContact(payload);
      pushToast({ type: 'success', title: t('inbox.contactSavedSuccess') });
    } catch (err) {
      pushToast({
        type: 'error',
        title: t('common.error'),
        message: err instanceof Error ? err.message : '',
      });
    }
  }

  return (
    <div
      data-testid="unified-inbox-view"
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[#F8FAFC]"
    >
      <h1 className="sr-only">{t('nav.unifiedInbox')}</h1>
      <div className={clsx('shrink-0', pane !== 'list' && 'max-lg:hidden')}>
        <InboxLabelsBar onSelectLabel={(slug) => void handleLabelSelect(slug)} />
      </div>

      {isInvestigate ? (
        <div
          data-testid="investigate-mode-banner"
          className="px-4 py-2 bg-amber-50 border-b border-amber-200 flex items-center gap-2 text-xs font-medium text-amber-900 shrink-0"
        >
          <Eye className="h-4 w-4 text-amber-700 shrink-0" />
          <span>{t('inbox.investigateBanner')}</span>
        </div>
      ) : isAiDesktop ? (
        <div
          data-testid="ai-desktop-mode-banner"
          className="px-4 py-2 bg-[var(--omni-tint-strong)] border-b border-[var(--omni-primary)]/20 flex items-center gap-2 text-xs font-medium text-[var(--omni-primary-dark)] shrink-0"
        >
          <Bot className="h-4 w-4 text-[var(--omni-primary)] shrink-0" />
          <span>{t('inbox.aiDesktopBanner')}</span>
        </div>
      ) : null}

      {/* 3-Pane Unified Inbox Workspace; one pane at a time below `lg` */}
      <div ref={panesRef} data-testid="inbox-panes" data-pane={pane} className="flex-1 min-h-0 flex overflow-hidden">
        <div className={clsx('flex min-h-0 max-lg:w-full', pane !== 'list' && 'max-lg:hidden')}>
          <InboxConversationList
            onSelect={(id) => void openConversation(id)}
            onFiltersChanged={() => void useInboxStore.getState().fetchConversations(true)}
            onResetFilters={() => void handleResetFilters()}
            onOpenOutboundEmail={() => setSendEmailModalOpen(true)}
            onOpenOutboundTemplate={() => setTemplateModalMode('outbound')}
          />
        </div>

        <section
          className={clsx(
            'flex-1 min-w-0 flex flex-col min-h-0 bg-[#F8FAFC]',
            pane !== 'conversation' && 'max-lg:hidden'
          )}
        >
          {activeConversation ? (
            <>
              <div className="flex shrink-0 justify-between border-b border-[var(--omni-border)] bg-white lg:hidden">
                <BackButton testId="inbox-back-to-list" onClick={() => goBack(closeConversation)} />
                <button
                  type="button"
                  data-testid="inbox-open-details"
                  className={PANE_BUTTON}
                  onClick={() => {
                    useInboxStore.setState({ panelCollapsed: false });
                    if (step) takeStep({ id: activeConversation.id, pane: 'details' });
                    else setPane('details');
                  }}
                >
                  <User className="h-4 w-4" aria-hidden="true" />
                  {t('inbox.customer360Title')}
                </button>
              </div>

              <InboxConversationHeader
                onJoin={() => void handleJoin()}
                onOpenTransfer={() => setTransferModalOpen(true)}
                onSnooze={(iso) => void handleSnooze(iso)}
                onUnsnooze={() => void handleUnsnooze()}
                onResolve={() => void handleResolve()}
                onResolveWithTicket={() =>
                  setCreateTicketModal({ open: true, resolveOnSubmit: true })
                }
                onReopen={() => void handleReopen()}
                onExport={(fmt, inc) => void handleExport(fmt, inc)}
                onOpenTroubleshoot={() => setDiagnosticsDrawer('troubleshoot')}
                onOpenFlowsAudit={() => setDiagnosticsDrawer('flows-audit')}
                onOpenCreateTicket={() =>
                  setCreateTicketModal({ open: true, resolveOnSubmit: false })
                }
              />

              <ConversationSummary key={`summary-${activeConversation.id}`} conversationId={activeConversation.id} />

              <InboxMessageTimeline />

              <InboxApprovalPanel
                key={`approval-${activeConversation.id}`}
                conversationId={activeConversation.id}
                // Investigate mode, and the composer's own read-only rule.
                readOnly={
                  isInvestigate ||
                  Boolean(
                    activeConversation.investigate_mode ||
                      (activeConversation.read_only && !activeConversation.requires_join),
                  )
                }
              />

              <InboxComposer
                key={activeConversation.id}
                composerRef={composerRef}
                onSend={(p) => void handleSendMessage(p)}
                onJoin={() => void handleJoin()}
                onUpdateLabels={(slugs) => void useInboxStore.getState().updateActiveLabels(slugs)}
                onOpenTemplate={() => setTemplateModalMode('in-thread')}
                onOpenCannedManager={() => setCannedModalOpen(true)}
                onOpenHelp={hasRole(useAuthStore.getState().role, 'agent') ? () => setHelpOpen(true) : undefined}
              />
            </>
          ) : (
            <div
              data-testid="inbox-center-empty"
              className="flex-1 flex flex-col items-center justify-center p-8 text-center"
            >
              <div className="h-16 w-16 rounded-2xl bg-white border border-[var(--omni-border)] shadow-2xs flex items-center justify-center text-[var(--omni-primary)] mb-4">
                <MessageSquare className="h-8 w-8" />
              </div>
              <h3 className="text-base font-bold text-[var(--omni-text-primary)] mb-1">
                {t('inbox.centerEmptyTitle')}
              </h3>
              <p className="text-xs text-[var(--omni-text-secondary)] max-w-sm">
                {t('inbox.centerEmptySubtitle')}
              </p>
            </div>
          )}
        </section>

        <div className={clsx('flex min-h-0 max-lg:w-full max-lg:flex-col', pane !== 'details' && 'max-lg:hidden')}>
          <div className="shrink-0 border-b border-[var(--omni-border)] bg-white lg:hidden">
            <BackButton testId="inbox-back-to-conversation" onClick={() => goBack(() => setPane('conversation'))} />
          </div>
          <InboxCustomer360Panel
            key={activeConversation?.id ?? 'none'}
            onSaveContact={(p) => void handleSaveContact(p)}
            onJumpConversation={(id) => void openConversation(id)}
            onOpenCreateTicket={() => setCreateTicketModal({ open: true, resolveOnSubmit: false })}
          />
        </div>
      </div>

      {/* Modals & Drawers */}
      {transferModalOpen && activeConversation && (
        <TransferConversationModal
          conversationId={activeConversation.id}
          onClose={() => setTransferModalOpen(false)}
          onSubmit={(p) => void handleTransfer(p)}
        />
      )}

      {templateModalMode && (
        <WhatsappTemplateModal
          mode={templateModalMode}
          channelId={templateModalMode === 'in-thread' ? activeConversation?.channel.id : null}
          onClose={() => setTemplateModalMode(null)}
          onSubmitInThread={(p) => void handleTemplateInThread(p)}
          onSubmitOutbound={(p) => void handleOutboundTemplate(p)}
        />
      )}

      {sendEmailModalOpen && (
        <SendEmailModal
          onClose={() => setSendEmailModalOpen(false)}
          onSubmit={(p) => void handleOutboundEmail(p)}
        />
      )}

      {createTicketModal.open && (
        <CreateTicketModal
          resolveOnSubmit={createTicketModal.resolveOnSubmit}
          defaultSubject={
            activeConversation ? t('agenticAi.analytics.conversationRef', { id: activeConversation.display_id }) : ''
          }
          onClose={() => setCreateTicketModal({ open: false, resolveOnSubmit: false })}
          onSubmit={(p) => void handleTicketSubmit(p)}
        />
      )}

      {diagnosticsDrawer && activeConversation && (
        <InboxDiagnosticsDrawer
          conversationId={activeConversation.id}
          kind={diagnosticsDrawer}
          onClose={() => setDiagnosticsDrawer(null)}
        />
      )}

      {helpOpen && <HelpDrawer onClose={() => setHelpOpen(false)} onInsert={(content) => composerRef.current?.insertDraft(content)} />}

      {cannedModalOpen && (
        <CannedResponsesModal
          onClose={() => setCannedModalOpen(false)}
          onInsert={(content) => composerRef.current?.insertDraft(content)}
        />
      )}
    </div>
  );
}
