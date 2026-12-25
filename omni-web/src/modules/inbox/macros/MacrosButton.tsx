import { useRef, useState } from 'react';
import { ListChecks, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { ApiError } from '@/app/api';
import { hasRole } from '@/app/navigation';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { useUiStore } from '@/stores/ui.store';
import { MacroEditor } from './MacroEditor';
import { BrokenNotes, MacroActions, RowButtons } from './MacroList';
import {
  actionText,
  macrosApi,
  newClickKey,
  type Macro,
  type MacroBlockReason,
  type MacroRunResult,
} from './macrosApi';
import { useMacros } from './useMacros';

type Outcome =
  | { kind: 'blocked'; reasons: MacroBlockReason[] }
  | { kind: 'error'; message: string }
  | { kind: 'partial'; macro: Macro; result: MacroRunResult };

function MacrosDialog({ conversationId, onClose }: { conversationId: number; onClose: () => void }) {
  const { t } = useTranslation();
  const { macros, failed, reload, remove } = useMacros();
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [editing, setEditing] = useState<Macro | 'new' | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [running, setRunning] = useState(false);
  const inFlight = useRef(false);
  // One key per click; kept while the answer is unknown, so a retry cannot run it twice.
  const clickKey = useRef(newClickKey());

  const q = search.trim().toLowerCase();
  const shown = (macros ?? []).filter(
    (m) => !q || `${m.name} ${m.description ?? ''}`.toLowerCase().includes(q)
  );
  const selected = shown.find((m) => m.id === selectedId) ?? null;

  function select(id: number): void {
    if (id === selectedId) return;
    clickKey.current = newClickKey();
    setSelectedId(id);
    setOutcome(null);
  }

  function refresh(): void {
    const inbox = useInboxStore.getState();
    void inbox.selectConversation(conversationId);
    void inbox.fetchConversations(true);
  }

  async function apply(macro: Macro): Promise<void> {
    if (inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    setOutcome(null);
    try {
      const result = await macrosApi.run(conversationId, macro.id, clickKey.current);
      clickKey.current = newClickKey();
      refresh();
      if (result.status === 'completed') {
        useUiStore.getState().pushToast({ type: 'success', title: t('macros.applied') });
        onClose();
      } else {
        setOutcome({ kind: 'partial', macro, result });
      }
    } catch (err) {
      const body = err instanceof ApiError ? (err.body as { reasons?: MacroBlockReason[] } | undefined) : undefined;
      // A 409 or a server error may mean it ran: the same key must be sent again.
      const refused = err instanceof ApiError && err.status < 500 && err.status !== 409;
      if (refused) clickKey.current = newClickKey();
      setOutcome(
        body?.reasons
          ? { kind: 'blocked', reasons: body.reasons }
          : { kind: 'error', message: t(refused ? 'macros.failed' : 'macros.runUnknown') }
      );
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="macros-modal"
      ariaLabel={t('macros.title')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white shadow-xl border border-[var(--omni-border)]"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ListChecks className="h-4 w-4 text-[var(--omni-primary)]" aria-hidden="true" />
          <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">{t('macros.title')}</h3>
        </div>
        <button
          type="button"
          aria-label={t('common.close')}
          className="text-[var(--omni-text-muted)] hover:text-gray-700 cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="p-5 space-y-3">
        {editing ? (
          <MacroEditor
            macro={editing === 'new' ? null : editing}
            shared={false}
            onCancel={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              void reload();
            }}
          />
        ) : (
          <>
            <div className="flex gap-2">
              <input
                type="search"
                value={search}
                aria-label={t('common.search')}
                placeholder={t('common.search')}
                className="flex-1 h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
                onChange={(e) => setSearch(e.target.value)}
              />
              <OmniButton variant="secondary" className="text-xs" onClick={() => setEditing('new')}>
                <Plus className="h-3.5 w-3.5" /> {t('macros.create')}
              </OmniButton>
            </div>

            {failed && (
              <p role="alert" className="text-xs text-red-700">
                {t('macros.loadFailed')}
              </p>
            )}
            {macros === null && !failed && <p className="text-xs">{t('common.loading')}</p>}
            {macros !== null && shown.length === 0 && (
              <p className="text-xs text-[var(--omni-text-secondary)]">{t(q && macros.length > 0 ? 'reports.noResults' : 'macros.empty')}</p>
            )}

            <ul className="max-h-60 overflow-y-auto divide-y divide-[var(--omni-border)] rounded-xl border border-[var(--omni-border)] empty:hidden">
              {shown.map((m) => (
                <li key={m.id} className={clsx('flex items-center', m.id === selectedId && 'bg-[var(--omni-tint)]')}>
                  <button
                    type="button"
                    aria-pressed={m.id === selectedId}
                    className="flex-1 min-w-0 text-start px-3.5 py-2 cursor-pointer"
                    onClick={() => select(m.id)}
                  >
                    <span className="flex items-center gap-2 text-xs font-bold text-[var(--omni-primary)]">
                      <bdi className="truncate">{m.name}</bdi>
                      <span className="text-[10px] font-medium text-[var(--omni-text-muted)]">
                        {m.shared ? t('macros.shared') : t('macros.onlyMe')}
                      </span>
                    </span>
                    <span className="block text-[11px] text-[var(--omni-text-secondary)] truncate">
                      {m.description || m.actions.map((a) => t(`macros.actions.${a.type}`)).join(' · ')}
                    </span>
                  </button>
                  {!m.shared && <RowButtons macro={m} onEdit={() => setEditing(m)} onDelete={() => void remove(m)} />}
                </li>
              ))}
            </ul>

            {selected && (
              <div data-testid="macro-preview" className="rounded-xl bg-[#F8FAFC] border border-[var(--omni-border)] p-3 space-y-2">
                <MacroActions macro={selected} />
                <BrokenNotes macro={selected} />
                {outcome?.kind === 'blocked' && (
                  <div role="alert" className="text-xs text-red-700">
                    {outcome.reasons.map((r) => (
                      <p key={`${r.index}-${r.code}`}>
                        {r.index === null ? '' : `${r.index + 1}. ${t(`macros.actions.${r.type}`)}: `}
                        {t(`macros.reasons.${r.code}`)}
                      </p>
                    ))}
                  </div>
                )}
                {outcome?.kind === 'error' && (
                  <p role="alert" className="text-xs text-red-700">
                    {outcome.message}
                  </p>
                )}
                {outcome?.kind === 'partial' && (
                  <div role="alert" data-testid="macro-report" className="text-xs">
                    <ol>
                      {outcome.result.steps.map((step, index) => (
                        <li key={index}>
                          {index + 1}. {actionText(t, outcome.macro.actions[index] ?? { type: step.type })}:{' '}
                          <strong>{t(`macros.status.${step.status}`)}</strong>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                <div className="flex justify-end">
                  <OmniButton
                    className="text-xs"
                    // After a part ran, a second click would send the finished actions again.
                    disabled={running || selected.broken.length > 0 || outcome?.kind === 'partial'}
                    onClick={() => void apply(selected)}
                  >
                    {t('macros.apply')}
                  </OmniButton>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

/** The composer's "Macros" button. Collaborators have no macros. */
export function MacrosButton() {
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const conversationId = useInboxStore((s) => s.activeConversation?.id);
  const [open, setOpen] = useState(false);
  if (!hasRole(role, 'agent') || conversationId === undefined) return null;

  return (
    <>
      <button
        type="button"
        data-testid="composer-macros-btn"
        className="h-8 px-2 rounded-lg hover:bg-gray-100 text-xs font-medium text-[var(--omni-text-secondary)] inline-flex items-center gap-1 cursor-pointer"
        onClick={() => setOpen(true)}
      >
        <ListChecks className="h-3.5 w-3.5 text-[var(--omni-primary)]" aria-hidden="true" />
        <span>{t('macros.title')}</span>
      </button>
      {open && <MacrosDialog key={conversationId} conversationId={conversationId} onClose={() => setOpen(false)} />}
    </>
  );
}
