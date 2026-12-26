import { useEffect, useState } from 'react';
import { ShoppingBag } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import type { InboxMessageItem } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { catalogueApi, priceText } from '@/modules/catalogue/catalogueApi';
import { useInboxStore } from '@/stores/inbox.store';
import { registerStoreReset } from '@/stores/resetAllStores';

const FIRST_LINES = 5;
const NAMES_AT_ONCE = 30;

interface Line {
  retailer_id: string;
  name?: string;
  quantity?: number;
  price?: string;
  currency?: string;
}
interface Order {
  items: Line[];
  more?: number;
  total?: string;
  currency?: string;
  note?: string;
}
interface Sent {
  kind: 'product' | 'products' | 'catalogue';
  header?: string;
  body?: string;
  sections?: { title?: string; items: Line[] }[];
}
interface Referred {
  retailer_id: string;
  question?: string;
}

const attrsOf = (message: InboxMessageItem) =>
  message.content_attributes as { omni_order?: Order; omni_catalogue?: Sent; omni_referred_product?: Referred };

export function hasCatalogueCard(message: InboxMessageItem): boolean {
  const attrs = attrsOf(message);
  return Boolean(attrs?.omni_order || attrs?.omni_catalogue || attrs?.omni_referred_product);
}

/** A cart, a question about a product, or what the agent sent from the catalogue. */
export function CatalogueMessageCard({ message }: { message: InboxMessageItem }) {
  const { omni_order: order, omni_catalogue: sent, omni_referred_product: referred } = attrsOf(message);
  if (order) return <OrderCard order={order} />;
  if (sent) return <SentCard sent={sent} />;
  return referred ? <ReferredCard referred={referred} /> : null;
}

const boxClass = 'rounded-xl border border-[var(--omni-border)] bg-white p-2.5 text-xs text-[var(--omni-text-primary)] min-w-52';

function Title({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-1.5 font-bold">
      <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

// A webhook names products by id only. The cards of a chat appear together, so their ids are collected and
// asked for once, a few at a time; the id stays when that fails.
const useNameStore = create<{ names: Record<string, string> }>(() => ({ names: {} }));
const asked = new Set<string>();
const waiting = new Map<number, string[]>();

registerStoreReset(() => {
  asked.clear();
  waiting.clear();
  useNameStore.setState({ names: {} });
});

async function askNames(conversationId: number) {
  const ids = waiting.get(conversationId) ?? [];
  waiting.delete(conversationId);
  for (let at = 0; at < ids.length; at += NAMES_AT_ONCE) {
    const part = ids.slice(at, at + NAMES_AT_ONCE);
    try {
      const { products } = await catalogueApi.byIds(conversationId, part);
      const found = Object.fromEntries(products.map((p) => [`${conversationId}:${p.retailer_id}`, p.name]));
      useNameStore.setState((s) => ({ names: { ...s.names, ...found } }));
    } catch {
      for (const id of part) asked.delete(`${conversationId}:${id}`);
    }
  }
}

function useProductNames(ids: string[]) {
  const conversationId = useInboxStore((s) => s.activeConversation?.id);
  const catalogued = useInboxStore((s) => s.activeConversation?.channel?.product_catalog === true);
  const names = useNameStore((s) => s.names);
  const wanted = JSON.stringify(ids.slice(0, NAMES_AT_ONCE));
  useEffect(() => {
    if (!catalogued || conversationId === undefined) return;
    const fresh = (JSON.parse(wanted) as string[]).filter((id) => !asked.has(`${conversationId}:${id}`));
    if (!fresh.length) return;
    for (const id of fresh) asked.add(`${conversationId}:${id}`);
    const queue = waiting.get(conversationId);
    if (queue) queue.push(...fresh);
    else {
      waiting.set(conversationId, fresh);
      setTimeout(() => void askNames(conversationId), 0);
    }
  }, [wanted, catalogued, conversationId]);
  return (id: string) => names[`${conversationId}:${id}`] ?? id;
}

function OrderCard({ order }: { order: Order }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const nameOf = useProductNames(order.items.map((line) => line.retailer_id));
  const lines = all ? order.items : order.items.slice(0, FIRST_LINES);
  return (
    <div className={boxClass} data-testid="catalogue-order-card">
      <Title text={t('catalogue.order')} />
      <ul className="mt-1.5 space-y-1">
        {lines.map((line, index) => (
          <li key={index} className="flex justify-between gap-3">
            <span className="min-w-0 break-words" dir="auto">
              {nameOf(line.retailer_id)}
              <span className="block text-[var(--omni-text-muted)]">
                {t('catalogue.quantity')}: {line.quantity ?? '?'}
              </span>
            </span>
            <bdi className="shrink-0">{[line.price, line.currency].filter(Boolean).join(' ')}</bdi>
          </li>
        ))}
      </ul>
      {all && Boolean(order.more) && <p className="text-[var(--omni-text-muted)]">+{order.more}</p>}
      {(order.items.length > FIRST_LINES || Boolean(order.more)) && !all && (
        <button type="button" className="mt-1 text-[var(--omni-primary)] underline cursor-pointer" onClick={() => setAll(true)}>
          {t('catalogue.viewDetails')}
        </button>
      )}
      {order.total && (
        <div className="mt-1.5 flex items-center gap-1 border-t border-[var(--omni-border)] pt-1.5 font-semibold">
          <span>
            {t('catalogue.total')}: {order.total} {order.currency}
          </span>
          <InfoTip text={t('catalogue.totalInfo')} testId="catalogue-total-info" placement="above-end" />
        </div>
      )}
      {order.note && (
        <p className="mt-1.5 whitespace-pre-wrap break-words" dir="auto">
          {order.note}
        </p>
      )}
    </div>
  );
}

function ReferredCard({ referred }: { referred: Referred }) {
  const { t } = useTranslation();
  const nameOf = useProductNames([referred.retailer_id]);
  return (
    <div className="space-y-1.5">
      <div className={boxClass}>
        <Title text={t('catalogue.product')} />
        <p dir="auto">{nameOf(referred.retailer_id)}</p>
      </div>
      {referred.question && (
        <p className="text-[13px] whitespace-pre-wrap break-words" dir="auto">
          {referred.question}
        </p>
      )}
    </div>
  );
}

function SentCard({ sent }: { sent: Sent }) {
  const { t } = useTranslation();
  return (
    <div className={boxClass} data-testid="catalogue-sent-card">
      <Title text={sent.kind === 'catalogue' ? t('catalogue.title') : (sent.header ?? t('catalogue.product'))} />
      {sent.body && (
        <p className="mt-1 whitespace-pre-wrap break-words" dir="auto">
          {sent.body}
        </p>
      )}
      {sent.sections?.map((section, index) => (
        <div key={index} className="mt-1.5">
          {sent.kind === 'products' && section.title && <p className="font-semibold">{section.title}</p>}
          <ul>
            {section.items.map((item) => (
              <li key={item.retailer_id} className="flex justify-between gap-3">
                <span dir="auto">{item.name || item.retailer_id}</span>
                <bdi className="shrink-0">{priceText(item.price, item.currency)}</bdi>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
