import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { PenLine, Undo2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { useWritingEnabled, useWritingRequest } from '@/modules/inbox/useWritingAssistant';
import { WritingStatus } from '@/modules/inbox/WritingStatus';

interface Choice {
  id: string;
  label: string;
  body: Record<string, string>;
}

const GROUPS: Array<{ label?: string; items: Choice[] }> = [
  { items: [{ id: 'fix', label: 'writing.fix', body: { action: 'fix' } }] },
  {
    label: 'writing.changeTone',
    items: ['professional', 'friendly', 'casual'].map((tone) => ({
      id: tone,
      label: `writing.${tone}`,
      body: { action: 'tone', tone },
    })),
  },
  {
    items: [
      { id: 'expand', label: 'writing.expand', body: { action: 'expand' } },
      { id: 'shorten', label: 'writing.shorten', body: { action: 'shorten' } },
    ],
  },
  {
    label: 'writing.translate',
    items: [
      { id: 'to-ar', label: 'writing.arabic', body: { action: 'translate', language: 'ar' } },
      { id: 'to-en', label: 'writing.english', body: { action: 'translate', language: 'en' } },
    ],
  },
];

/** Help with the typed draft. It only replaces the text in the box; the agent sends it. */
export function WritingAssistantMenu({
  conversationId,
  mode,
  draft,
  onReplace,
  disabled,
}: {
  conversationId: number;
  mode: 'message' | 'whisper' | 'note';
  draft: string;
  onReplace: (text: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const enabled = useWritingEnabled();
  const { busy, error, setError, run, cancel } = useWritingRequest();
  const [open, setOpen] = useState(false);
  const [previous, setPrevious] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const latest = useRef(draft);
  latest.current = draft;
  const empty = !draft.trim();

  // A sent or cleared box has nothing to bring back.
  useEffect(() => {
    if (draft === '') {
      setPrevious(null);
      setError(null);
      cancel();
    }
  }, [draft, setError, cancel]);

  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
  }, [open]);

  if (!enabled) return null;

  function close(): void {
    setOpen(false);
    trigger.current?.focus();
  }

  async function choose(choice: Choice): Promise<void> {
    close();
    const sent = latest.current;
    const text = await run('draft', { conversation_id: conversationId, mode, text: sent, ...choice.body });
    if (text === null) return;
    // Never write over what was typed while waiting.
    if (latest.current !== sent) {
      setError('draft_changed');
      return;
    }
    setPrevious(sent);
    onReplace(text);
  }

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = {
      ArrowDown: (at + 1) % items.length,
      ArrowUp: (at - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next].focus();
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span
        className="lg:relative"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
        }}
      >
        <button
          ref={trigger}
          type="button"
          data-testid="writing-menu-btn"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled || empty || busy}
          className="h-8 px-2 rounded-lg hover:bg-gray-100 text-xs font-medium text-[var(--omni-text-secondary)] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
          onClick={() => setOpen((v) => !v)}
        >
          <PenLine className="h-3.5 w-3.5 text-[var(--omni-primary)]" aria-hidden="true" />
          <span>{t('writing.title')}</span>
        </button>
        {open && !disabled && !empty && (
          <div
            ref={menu}
            role="menu"
            tabIndex={-1}
            aria-label={t('writing.title')}
            className="absolute bottom-full mb-1 start-0 w-56 max-h-80 overflow-y-auto rounded-lg bg-white border border-[var(--omni-border)] shadow-lg p-1.5 z-40"
            onKeyDown={onMenuKey}
          >
            {GROUPS.map((group, index) => (
              <div key={index} role="group" aria-label={group.label ? t(group.label) : undefined}>
                {group.label && (
                  <div aria-hidden="true" className="px-2 pt-1.5 pb-0.5 text-[11px] font-semibold text-[var(--omni-text-muted)]">
                    {t(group.label)}
                  </div>
                )}
                {group.items.map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    data-testid={`writing-${choice.id}`}
                    className="block w-full text-start px-2 py-1.5 rounded text-xs hover:bg-[var(--omni-tint)] focus:bg-[var(--omni-tint)] cursor-pointer"
                    onClick={() => void choose(choice)}
                  >
                    {t(choice.label)}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </span>
      <WritingStatus busy={busy} error={error} onCancel={cancel} />
      {previous !== null && !busy && (
        <>
          <button
            type="button"
            data-testid="writing-undo"
            className="h-8 px-2 rounded-lg hover:bg-gray-100 text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
            onClick={() => {
              onReplace(previous);
              setPrevious(null);
              trigger.current?.focus();
            }}
          >
            <Undo2 className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
            <span>{t('writing.undo')}</span>
          </button>
          <InfoTip text={t('writing.disclaimer')} testId="writing-disclaimer" placement="above-end" />
        </>
      )}
    </span>
  );
}
