import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type Ref,
} from 'react';
import {
  AlertTriangle,
  EyeOff,
  Lock,
  MessageSquare,
  MessageSquareText,
  Paperclip,
  Plus,
  Send,
  Smile,
  Sparkles,
  StickyNote,
  UserPlus,
  X,
  Zap,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import clsx from 'clsx';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { InfoTip } from '@/design-system/InfoTip';
import { SwitchField } from '@/design-system/SwitchField';
import { AgentAssistCard } from '@/modules/inbox/AgentAssistCard';
import { WebSearchCard } from '@/modules/inbox/WebSearchCard';
import { useAgentAssist } from '@/modules/inbox/useAgentAssist';
import { WritingAssistantMenu } from '@/modules/inbox/WritingAssistantMenu';
import { useDismissable } from '@/modules/reports/components/useDismissable';
import { mentionQuery, mentionText, withMentions } from '@/modules/inbox/mentions';
import { useTypingSignal } from '@/modules/inbox/useTypingSignal';
import type { MentionableMember } from '@/app/api';
import { MacrosButton } from '@/modules/inbox/macros/MacrosButton';
import { SendProductButton } from '@/modules/catalogue/SendProductButton';

export type ComposerMode = 'message' | 'whisper' | 'note';

export interface InboxComposerHandle {
  insertDraft: (content: string) => void;
}

export interface InboxComposerProps {
  composerRef?: Ref<InboxComposerHandle>;
  onSend: (payload: { mode: ComposerMode; content: string; attachments: File[] }) => void;
  onJoin: () => void;
  onUpdateLabels: (slugs: string[]) => void;
  onOpenTemplate: () => void;
  onOpenCannedManager: () => void;
  onOpenHelp?: () => void;
}

const QUICK_EMOJIS = ['😊', '👍', '🙏', '✅', '📦', '🎉', '❤️', '👋'];

export function InboxComposer({
  composerRef,
  onSend,
  onJoin,
  onUpdateLabels,
  onOpenTemplate,
  onOpenCannedManager,
  onOpenHelp,
}: InboxComposerProps) {
  const { t } = useTranslation();

  const { conv, labels, cannedResponses, messages, typing } = useInboxStore(
    useShallow((s) => ({
      conv: s.activeConversation,
      labels: s.labels,
      cannedResponses: s.cannedResponses,
      messages: s.messages,
      typing: s.typing,
    }))
  );
  const workspaceKey = useAuthStore((s) => s.activeWorkspace?.id ?? 0);

  const defaultTab: ComposerMode = conv && !conv.can_write && conv.can_whisper ? 'whisper' : 'message';
  // One composer belongs to one conversation: what was begun there comes back with it.
  const [begun] = useState(() => (conv ? useInboxStore.getState().draftOf(conv.id) : undefined));
  const [selectedTab, setActiveTab] = useState<ComposerMode>(begun?.tab ?? defaultTab);
  // A Collaborator may only add notes: no Reply or Whisper tab, and nothing to join.
  const canNote = Boolean(conv && (conv.can_note ?? conv.can_whisper));
  const noteOnly = canNote && !conv?.can_whisper && !conv?.can_write;
  const activeTab: ComposerMode = noteOnly ? 'note' : selectedTab;
  const [draft, setDraft] = useState(begun?.text ?? '');
  const [pendingFiles, setPendingFiles] = useState<File[]>(begun?.files ?? []);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [labelMenuOpen, setLabelMenuOpen] = useState(false);
  const emoji = useDismissable(emojiOpen, () => setEmojiOpen(false));
  const labelMenu = useDismissable(labelMenuOpen, () => setLabelMenuOpen(false));
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeRole = useAuthStore((s) => s.activeWorkspace?.role ?? null);
  const assist = useAgentAssist({ conv, messages, workspaceKey, draft, onScreen: activeTab === 'message' });

  const typingSignal = useTypingSignal(conv?.id ?? 0, activeTab);

  // People to mention are read once per conversation, when the first "@" is typed.
  const [members, setMembers] = useState<MentionableMember[] | null>(null);
  const [chosen, setChosen] = useState<MentionableMember[]>(begun?.mentions ?? []);
  const mentionFor = activeTab === 'message' ? null : mentionQuery(draft);
  const needsMembers = mentionFor !== null && members === null;
  const convId = conv?.id;
  useEffect(() => {
    if (!needsMembers || convId === undefined) return;
    let current = true;
    useAuthStore
      .getState()
      .api.listMentionable(convId)
      .then((res) => current && setMembers(res.members))
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [needsMembers, convId]);

  useEffect(() => {
    if (convId !== undefined) {
      useInboxStore.getState().keepDraft(convId, { tab: selectedTab, text: draft, files: pendingFiles, mentions: chosen });
    }
  }, [convId, selectedTab, draft, pendingFiles, chosen]);

  useImperativeHandle(composerRef, () => ({
    insertDraft: (content: string) => {
      setDraft((prev) => (prev ? `${prev} ${content}` : content));
    },
  }));

  if (!conv) return null;

  const isInvestigateLock = Boolean(
    conv.investigate_mode || (conv.read_only && !conv.requires_join)
  );
  const requiresJoin = Boolean(conv.requires_join) && !noteOnly;
  const isWindowExpired = !conv.can_reply;
  const isWhatsapp = conv.channel.kind === 'whatsapp_cloud';
  const activeSlugs = new Set((conv.labels || []).map((l) => l.slug));

  const canTypeCurrentTab =
    !isInvestigateLock &&
    (activeTab === 'message'
      ? conv.can_write && conv.can_reply
      : activeTab === 'note'
        ? canNote
        : conv.can_whisper);

  const slashMatch = draft.match(/(?:^|\s)\/([a-zA-Z0-9_-]*)$/);
  const slashQuery = slashMatch ? slashMatch[1].toLowerCase() : null;
  const matchingCanned =
    slashQuery === null
      ? []
      : cannedResponses
          .filter(
            (c) =>
              c.short_code.toLowerCase().includes(slashQuery) ||
              c.content.toLowerCase().includes(slashQuery)
          )
          .slice(0, 6);

  const matchingMembers =
    mentionFor === null
      ? []
      : (members ?? []).filter((m) => m.name.toLowerCase().includes(mentionFor)).slice(0, 6);

  function chooseMember(member: MentionableMember): void {
    setChosen((prev) => [...prev, member]);
    setDraft((prev) => prev.replace(/@[^\s@]*$/, mentionText(member)));
    textareaRef.current?.focus();
  }

  function applyCannedResponse(content: string): void {
    if (slashQuery !== null) {
      setDraft((prev) => prev.replace(/\/[a-zA-Z0-9_-]*$/, content));
    } else {
      setDraft((prev) => (prev ? `${prev} ${content}` : content));
    }
  }

  // Insert and Close remove the card and the button that had the focus.
  function insertSuggestion(): void {
    const text = assist.insert();
    if (text) applyCannedResponse(text);
    textareaRef.current?.focus();
  }

  function dismissSuggestion(): void {
    assist.dismiss();
    textareaRef.current?.focus();
  }

  function appendEmoji(emoji: string): void {
    setDraft((prev) => prev + emoji);
    setEmojiOpen(false);
  }

  function toggleLabel(slug: string): void {
    if (!conv?.can_write) return;
    const next = new Set(activeSlugs);
    if (next.has(slug)) next.delete(slug);
    else next.add(slug);
    onUpdateLabels(Array.from(next));
  }

  function onFilesSelected(event: ChangeEvent<HTMLInputElement>): void {
    if (!event.target.files) return;
    // Now: the next line empties the browser's list, and React may ask for it later.
    const files = Array.from(event.target.files);
    setPendingFiles((prev) => [...prev, ...files]);
    event.target.value = '';
  }

  function removeFile(idx: number): void {
    setPendingFiles((prev) => prev.filter((_, i) => i !== idx));
  }

  function submitMessage(): void {
    if (!canTypeCurrentTab) return;
    const trimmed = draft.trim();
    if (!trimmed && pendingFiles.length === 0) return;
    const content = activeTab === 'message' ? trimmed : withMentions(trimmed, chosen);
    onSend({ mode: activeTab, content, attachments: [...pendingFiles] });
    typingSignal.stop();
    if (activeTab === 'message') assist.reportSent(trimmed);
    setDraft('');
    setChosen([]);
    setPendingFiles([]);
  }

  function handleKeydown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // Enter that confirms an IME word is not a send; Shift+Enter is a new line.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canTypeCurrentTab && matchingMembers.length > 0) chooseMember(matchingMembers[0]);
    else if (canTypeCurrentTab && matchingCanned.length > 0) applyCannedResponse(matchingCanned[0].content);
    else submitMessage();
  }

  const sendButtonClass =
    activeTab === 'whisper'
      ? 'bg-amber-600 hover:bg-amber-700 text-white'
      : activeTab === 'note'
        ? 'bg-violet-600 hover:bg-violet-700 text-white'
        : 'bg-[var(--omni-accent)] hover:brightness-95 text-[var(--omni-on-accent)]';

  return (
    <footer
      data-testid="inbox-composer"
      className="bg-white border-t border-[var(--omni-border)] shrink-0"
    >
      {typing.length > 0 && (
        <div
          data-testid="typing-indicator"
          role="status"
          className="px-4 pt-1.5 text-[11.5px] text-[var(--omni-text-secondary)]"
        >
          {typing.slice(0, 2).map((person) => (
            <p key={person.id} className="truncate">
              {t('inbox.typing', { name: person.name })}
            </p>
          ))}
        </div>
      )}
      {isInvestigateLock ? (
        <div
          data-testid="composer-investigate-lock"
          className="px-4 py-3 bg-amber-50 border-b border-amber-200 flex items-center gap-2 text-xs font-medium text-amber-900"
        >
          <Lock className="h-4 w-4 shrink-0 text-amber-700" />
          <span>{t('inbox.investigateReadOnlyLock')}</span>
        </div>
      ) : (
        <>
          {requiresJoin && (
            <div
              data-testid="composer-join-banner"
              className="px-4 py-2.5 bg-[var(--omni-tint)] border-b border-[var(--omni-primary)]/20 flex items-center justify-between gap-3"
            >
              <span className="text-xs font-medium text-[var(--omni-text-primary)]">
                {t('inbox.joinToReplyHint')}
              </span>
              {conv.can_join && (
                <button
                  type="button"
                  data-testid="composer-join-btn"
                  className="h-7 px-3 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  onClick={onJoin}
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>{t('inbox.joinConversation')}</span>
                </button>
              )}
            </div>
          )}

          {isWindowExpired && activeTab === 'message' && (
            <div
              data-testid="composer-window-expired-banner"
              className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-amber-900">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                <span>{t('inbox.windowExpiredNotice')}</span>
              </div>
              {isWhatsapp && conv.can_write && (
                <button
                  type="button"
                  data-testid="btn-send-template-expired"
                  className="h-7 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  onClick={onOpenTemplate}
                >
                  <MessageSquareText className="h-3.5 w-3.5" />
                  <span>{t('inbox.sendApprovedTemplate')}</span>
                </button>
              )}
            </div>
          )}

          {activeTab === 'message' && assist.available && (
            <>
              <AgentAssistCard
                suggestion={assist.visible}
                loading={assist.loading}
                notice={assist.notice}
                noticeSourceId={assist.noticeSourceId}
                noticeQuiet={assist.noticeQuiet}
                isAdmin={activeRole === 'admin'}
                onRetry={assist.retry}
                feedback={assist.feedback}
                onInsert={insertSuggestion}
                onDismiss={dismissSuggestion}
                onFeedback={assist.giveFeedback}
                canWebSearch={assist.webSearch.available}
                onWebSearch={assist.webSearch.openEditor}
              />
              <WebSearchCard
                open={assist.webSearch.open}
                query={assist.webSearch.query}
                preparing={assist.webSearch.preparing}
                searching={assist.webSearch.searching}
                result={assist.webSearch.result}
                notice={assist.webSearch.notice}
                onQueryChange={assist.webSearch.setQuery}
                onSubmit={assist.webSearch.submit}
                onDismiss={assist.webSearch.dismiss}
              />
            </>
          )}

          {/* Composer Tabs + Inline Label Picker */}
          <div className="px-4 pt-2 flex max-lg:relative items-center justify-between gap-3 border-b border-[var(--omni-border)] flex-wrap">
            <div className="flex items-center gap-1">
              {!noteOnly && (
                <>
                <button
                  type="button"
                  data-testid="composer-tab-message"
                  className={clsx(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer',
                    activeTab === 'message'
                      ? 'border-[var(--omni-primary)] text-[var(--omni-primary)]'
                      : 'border-transparent text-[var(--omni-text-secondary)] hover:text-[var(--omni-text-primary)]'
                  )}
                  onClick={() => setActiveTab('message')}
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>{t('inbox.composerTabs.message')}</span>
                </button>

                <button
                  type="button"
                  data-testid="composer-tab-whisper"
                  disabled={!conv.can_whisper}
                  className={clsx(
                    'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer disabled:opacity-40',
                    activeTab === 'whisper'
                      ? 'border-amber-600 text-amber-700 bg-amber-50/70 rounded-t-md'
                      : 'border-transparent text-[var(--omni-text-secondary)] hover:text-amber-700'
                  )}
                  onClick={() => setActiveTab('whisper')}
                >
                  <EyeOff className="h-3.5 w-3.5" />
                  <span>{t('inbox.composerTabs.whisper')}</span>
                </button>
                </>
              )}

              <button
                type="button"
                data-testid="composer-tab-note"
                disabled={!canNote}
                className={clsx(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer disabled:opacity-40',
                  activeTab === 'note'
                    ? 'border-violet-600 text-violet-700 bg-violet-50/70 rounded-t-md'
                    : 'border-transparent text-[var(--omni-text-secondary)] hover:text-violet-700'
                )}
                onClick={() => setActiveTab('note')}
              >
                <StickyNote className="h-3.5 w-3.5" />
                <span>{t('inbox.composerTabs.note')}</span>
              </button>
            </div>

            <div
              className="flex items-center gap-1.5 pb-1.5 flex-wrap lg:relative"
              data-testid="composer-inline-labels"
            >
              {conv.can_write && (
                <div ref={labelMenu.containerRef} className="lg:relative">
                  <button
                    ref={labelMenu.triggerRef}
                    aria-label={t('inbox.manageConvLabels')}
                    type="button"
                    aria-expanded={labelMenuOpen}
                    data-testid="conv-add-label-btn"
                    title={t('inbox.manageConvLabels')}
                    className="h-6 w-6 rounded-md border border-[var(--omni-border)] bg-white hover:bg-[var(--omni-tint)] text-[var(--omni-primary)] inline-flex items-center justify-center cursor-pointer"
                    onClick={() => setLabelMenuOpen((v) => !v)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>

                  {labelMenuOpen && (
                    <div
                      data-testid="conv-labels-popover"
                      className="absolute bottom-[calc(100%+6px)] end-0 max-lg:end-4 w-52 rounded-lg bg-white border border-[var(--omni-border)] shadow-lg p-2 z-40 space-y-1"
                    >
                      {labels.map((lbl) => (
                        <label
                          key={lbl.slug}
                          className="flex items-center gap-2 px-2 py-1 rounded hover:bg-gray-50 text-xs cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={activeSlugs.has(lbl.slug)}
                            className="rounded border-gray-300 text-[var(--omni-primary)]"
                            onChange={() => toggleLabel(lbl.slug)}
                          />
                          <span
                            className="h-2 w-2 rounded-full shrink-0"
                            style={{ backgroundColor: lbl.color }}
                          />
                          <span className="truncate">{lbl.title}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {conv.labels.map((lbl) => (
                <span
                  key={lbl.slug}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border border-[var(--omni-border)] bg-[#F8FAFC] text-[var(--omni-text-primary)]"
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: lbl.color }}
                  />
                  <span>{lbl.title}</span>
                  {conv.can_write && (
                    <button
                      aria-label={t('agenticAi.common.removeItem', { name: lbl.title })}
                      type="button"
                      data-testid={`remove-label-${lbl.slug}`}
                      className="text-[var(--omni-text-muted)] hover:text-red-600 cursor-pointer"
                      onClick={() => toggleLabel(lbl.slug)}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          </div>

          {/* Composer Body */}
          <div
            className={clsx(
              'p-3 relative transition-colors',
              activeTab === 'whisper'
                ? 'bg-amber-50/40'
                : activeTab === 'note'
                  ? 'bg-violet-50/40'
                  : 'bg-white'
            )}
          >
            {matchingMembers.length > 0 && canTypeCurrentTab && (
              <div
                data-testid="mention-popup"
                className="absolute bottom-[calc(100%-6px)] start-3 max-lg:end-3 w-64 max-lg:w-auto rounded-lg bg-white border border-[var(--omni-border)] shadow-lg p-1.5 z-30 space-y-0.5"
              >
                {matchingMembers.map((member) => (
                  <button
                    key={member.id}
                    type="button"
                    className="w-full flex items-center gap-2 text-start px-2 py-1.5 rounded hover:bg-[var(--omni-tint)] cursor-pointer"
                    // Keeps the focus (and the caret) in the text box.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => chooseMember(member)}
                  >
                    <span
                      aria-hidden="true"
                      className="h-6 w-6 rounded-full bg-[var(--omni-primary)] text-white text-[10px] font-bold inline-flex items-center justify-center shrink-0"
                    >
                      {member.initials}
                    </span>
                    <span className="text-xs font-medium text-[var(--omni-text-primary)] truncate">
                      <bdi>{member.name}</bdi>
                    </span>
                  </button>
                ))}
              </div>
            )}

            {matchingCanned.length > 0 && canTypeCurrentTab && (
              <div
                data-testid="canned-autocomplete-popup"
                className="absolute bottom-[calc(100%-6px)] start-3 max-lg:end-3 w-80 max-lg:w-auto rounded-lg bg-white border border-[var(--omni-border)] shadow-lg p-1.5 z-30 space-y-0.5"
              >
                {matchingCanned.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="w-full text-start px-2.5 py-1.5 rounded hover:bg-[var(--omni-tint)] cursor-pointer"
                    onClick={() => applyCannedResponse(item.content)}
                  >
                    <div className="text-xs font-bold text-[var(--omni-primary)]">
                      /{item.short_code}
                    </div>
                    <div dir="auto" className="text-[11px] text-[var(--omni-text-secondary)] truncate">
                      {item.content}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {pendingFiles.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mb-2">
                {pendingFiles.map((file, idx) => (
                  <span
                    key={`${file.name}-${file.size}-${file.lastModified}`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 text-xs text-slate-700"
                  >
                    <Paperclip className="h-3 w-3" />
                    <span dir="auto" className="truncate max-w-[140px]">{file.name}</span>
                    <button
                      aria-label={t('agenticAi.common.removeItem', { name: file.name })}
                      type="button"
                      className="hover:text-red-600 cursor-pointer"
                      onClick={() => removeFile(idx)}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              value={draft}
              // The words decide; the example text of an empty box follows the screen.
              dir={draft ? 'auto' : undefined}
              data-testid="composer-textarea"
              rows={3}
              disabled={!canTypeCurrentTab}
              aria-label={t(`inbox.${activeTab === 'whisper' || activeTab === 'note' ? activeTab : 'message'}Placeholder`)}
              placeholder={
                activeTab === 'whisper'
                  ? t('inbox.whisperPlaceholder')
                  : activeTab === 'note'
                    ? t('inbox.notePlaceholder')
                    : t('inbox.messagePlaceholder')
              }
              className="w-full resize-none bg-transparent text-sm text-[var(--omni-text-primary)] placeholder:text-[var(--omni-text-muted)] focus:outline-none disabled:opacity-50"
              onChange={(e) => {
                setDraft(e.target.value);
                typingSignal.typed(e.target.value);
              }}
              onBlur={typingSignal.stop}
              onKeyDown={handleKeydown}
            />

            <div className="flex items-center gap-2 pt-2 border-t border-[var(--omni-border)]/70 lg:flex-wrap">
              {/* Below `lg` a button with an icon shows only the icon; its words stay for screen readers. */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 relative lg:min-w-[240px] max-lg:[&_button>svg+span]:sr-only">
                <input
                  ref={fileInputRef}
                  type="file"
                  data-testid="composer-file-input"
                  multiple
                  className="hidden"
                  onChange={onFilesSelected}
                />
                <button
                  aria-label={t('inbox.attachFile')}
                  type="button"
                  data-testid="composer-attach-btn"
                  disabled={!canTypeCurrentTab}
                  title={t('inbox.attachFile')}
                  className="h-8 w-8 rounded-lg hover:bg-gray-100 text-[var(--omni-text-secondary)] inline-flex items-center justify-center cursor-pointer disabled:opacity-40"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Paperclip className="h-4 w-4" />
                </button>

                <div ref={emoji.containerRef} className="lg:relative">
                  <button
                    aria-label={t('inbox.insertEmoji')}
                    ref={emoji.triggerRef}
                    type="button"
                    aria-expanded={emojiOpen}
                    data-testid="composer-emoji-btn"
                    disabled={!canTypeCurrentTab}
                    title={t('inbox.insertEmoji')}
                    className="h-8 w-8 rounded-lg hover:bg-gray-100 text-[var(--omni-text-secondary)] inline-flex items-center justify-center cursor-pointer disabled:opacity-40"
                    onClick={() => setEmojiOpen((v) => !v)}
                  >
                    <Smile className="h-4 w-4" />
                  </button>

                  {emojiOpen && (
                    <div data-testid="composer-emoji-menu" className="absolute bottom-full mb-1 start-0 bg-white border border-[var(--omni-border)] shadow-lg rounded-lg p-1.5 flex items-center gap-1 z-30">
                      {QUICK_EMOJIS.map((em) => (
                        <button
                          aria-label={em}
                          key={em}
                          type="button"
                          className="h-7 w-7 rounded hover:bg-gray-100 text-base cursor-pointer"
                          onClick={() => appendEmoji(em)}
                        >
                          {em}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="composer-canned-btn"
                  disabled={!canTypeCurrentTab}
                  className="h-8 px-2 rounded-lg hover:bg-gray-100 text-xs font-medium text-[var(--omni-text-secondary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                  onClick={onOpenCannedManager}
                >
                  <Zap className="h-3.5 w-3.5 text-[var(--omni-primary)]" />
                  <span>{t('inbox.cannedResponses')}</span>
                </button>
                {onOpenHelp && (
                  <button type="button" data-testid="btn-open-help" className="h-8 px-2 rounded-lg hover:bg-gray-100 text-xs font-medium text-[var(--omni-text-secondary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40" onClick={onOpenHelp}>
                    {t('helpCenter.articles')}
                  </button>
                )}

                <MacrosButton />
                <WritingAssistantMenu conversationId={conv.id} mode={activeTab} draft={draft} onReplace={setDraft} disabled={!canTypeCurrentTab} />

                {activeTab === 'message' && assist.available && !assist.visible && (
                  <button
                    type="button"
                    data-testid="assist-suggest-btn"
                    disabled={assist.loading}
                    className="h-8 px-2 rounded-lg hover:bg-gray-100 text-xs font-medium text-[var(--omni-text-secondary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                    onClick={assist.requestOnDemand}
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--omni-primary)]" aria-hidden="true" />
                    <span>{t('inbox.assist.suggest')}</span>
                  </button>
                )}

                {activeTab === 'message' && assist.available && assist.auto !== null && (
                  <span className="inline-flex items-center gap-1 px-2 [&>div]:min-h-8 [&>div]:gap-1.5 [&_label]:text-xs [&_label]:font-medium [&_label]:text-[var(--omni-text-secondary)]">
                    <SwitchField
                      label={t('inbox.assist.auto')}
                      testId="assist-auto"
                      checked={assist.auto}
                      onChange={assist.toggleAuto}
                    />
                    <InfoTip text={t('inbox.assist.autoInfo')} testId="assist-auto-info" placement="above-end" />
                  </span>
                )}

                {isWhatsapp && conv.can_write && (
                  <button
                    type="button"
                    data-testid="composer-template-btn"
                    className="h-8 px-2 rounded-lg hover:bg-emerald-50 text-xs font-medium text-emerald-700 inline-flex items-center gap-1 cursor-pointer"
                    onClick={onOpenTemplate}
                  >
                    <MessageSquareText className="h-3.5 w-3.5" />
                    <span>{t('inbox.templateBtn')}</span>
                  </button>
                )}

                {activeTab === 'message' && isWhatsapp && conv.can_write && conv.channel.product_catalog && (
                  <SendProductButton conversationId={conv.id} disabled={isWindowExpired} />
                )}
              </div>

              <button
                type="button"
                data-testid="composer-send-btn"
                disabled={!canTypeCurrentTab || (!draft.trim() && pendingFiles.length === 0)}
                className={clsx(
                  'ms-auto h-8 px-4 shrink-0 whitespace-nowrap rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors max-lg:[&>span]:sr-only',
                  sendButtonClass
                )}
                onClick={submitMessage}
              >
                <Send className="h-3.5 w-3.5 rtl:-scale-x-100" />
                <span>{t(`inbox.sendAction.${activeTab}`)}</span>
              </button>
            </div>
          </div>
        </>
      )}
    </footer>
  );
}
