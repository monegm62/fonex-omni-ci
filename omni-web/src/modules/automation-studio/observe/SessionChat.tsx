import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Send } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { FlowButton, FlowMessageItem } from '@/app/api';
import { OmniButton } from '@/design-system/OmniButton';
import { inputClass } from '../automationUi';

export type ChatEntry = { from: 'user'; text: string } | { from: 'bot'; item: FlowMessageItem };
export type SendReply = (text: string, payload: string | null) => void;

/** Only web links; anything else a flow holds is shown without being followed. */
const web = (url: string | undefined) => (url && /^https?:\/\//i.test(url) ? url : undefined);
const chip = 'cursor-pointer rounded-full border border-[var(--omni-primary)] px-3 py-1 text-xs font-medium text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] disabled:cursor-default disabled:opacity-50';

function Buttons({ buttons, onSend }: { buttons: FlowButton[] | undefined; onSend: SendReply | null }) {
  if (!buttons?.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {buttons.map((button, index) =>
        web(button.url) ? (
          <a key={index} dir="auto" className={chip} href={button.url} target="_blank" rel="noopener noreferrer">
            {button.title}
          </a>
        ) : (
          <button key={index} type="button" dir="auto" className={chip} disabled={!onSend} onClick={() => onSend?.(button.title, button.payload)}>
            {button.title}
          </button>
        ),
      )}
    </div>
  );
}

const Line = ({ text, strong }: { text: string | undefined; strong?: boolean }) =>
  text ? (
    <p dir="auto" className={`whitespace-pre-wrap break-words ${strong ? 'font-semibold' : ''}`}>
      {text}
    </p>
  ) : null;

function Bot({ item, onSend }: { item: FlowMessageItem; onSend: SendReply | null }) {
  switch (item.kind) {
    case 'text':
      return <Line text={item.text} />;
    case 'quick_replies':
      return (
        <>
          <Line text={item.text} />
          <Buttons buttons={item.buttons} onSend={onSend} />
        </>
      );
    case 'cards':
      return (
        <div className="flex gap-2 overflow-x-auto">
          {item.cards.map((card, index) => (
            <div key={index} className="w-48 shrink-0 rounded-lg border border-[var(--omni-border)] bg-white p-2">
              {web(card.media_url) && <img src={card.media_url} alt="" referrerPolicy="no-referrer" loading="lazy" className="mb-2 h-24 w-full rounded object-cover" />}
              <Line text={card.title} strong />
              <Line text={card.subtitle} />
              <Buttons buttons={card.buttons} onSend={onSend} />
            </div>
          ))}
        </div>
      );
    case 'list':
      return (
        <>
          <Line text={item.header} strong />
          <Line text={item.body} />
          <Line text={item.footer} />
          <Buttons buttons={item.rows} onSend={onSend} />
        </>
      );
    case 'buttons':
      return (
        <>
          <Line text={item.header?.text} strong />
          <Line text={item.body} />
          <Line text={item.footer} />
          <Buttons buttons={item.buttons} onSend={onSend} />
        </>
      );
    default:
      return null;
  }
}

/** The preview chat of a session. `onSend` is null when nothing can be answered. */
export function SessionChat({ entries, onSend }: { entries: ChatEntry[]; onSend: SendReply | null }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const seen = useRef(0);

  useEffect(() => {
    const list = log.current!;
    const last = list.lastElementChild;
    const before = list.children[seen.current - 1];
    const added = list.children.length > seen.current;
    seen.current = list.children.length;
    if (!added || !last) return;
    // The panel scrolls. A reader above the previous message is reading: leave them there.
    const box = list.closest('.overflow-y-auto') ?? list.parentElement!;
    // The last message out of view, below or above (the reader went on to the steps): stay there.
    const at = before?.getBoundingClientRect();
    const view = box.getBoundingClientRect();
    const readingElsewhere = at && entries.at(-1)!.from !== 'user' && (at.top >= view.bottom || at.bottom <= view.top);
    if (!readingElsewhere) last.scrollIntoView({ block: 'nearest' });
  }, [entries]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !onSend) return;
    onSend(text, null);
    setDraft('');
  }

  return (
    <div className="space-y-2">
      <div ref={log} role="log" aria-label={t('observe.chat')} className="space-y-2 text-sm">
        {entries.map((entry, index) =>
          entry.from === 'user' ? (
            <div key={index} className="ms-auto w-fit max-w-[85%] rounded-xl bg-[var(--omni-primary)] px-3 py-2 text-white">
              <Line text={entry.text} />
            </div>
          ) : entry.item.kind === 'typing' ? null : (
            <div key={index} className="w-fit max-w-[95%] rounded-xl bg-[#F2F4F7] px-3 py-2">
              <Bot item={entry.item} onSend={onSend} />
            </div>
          ),
        )}
      </div>
      {onSend && (
        <form onSubmit={submit} className="flex gap-2">
          <input dir="auto" aria-label={t('observe.message')} placeholder={t('observe.message')} maxLength={4000} className={inputClass} value={draft} onChange={(e) => setDraft(e.target.value)} />
          <OmniButton type="submit" aria-label={t('observe.send')}>
            <Send size={16} aria-hidden="true" className="rtl:-scale-x-100" />
          </OmniButton>
        </form>
      )}
    </div>
  );
}
