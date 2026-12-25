import { useCallback, useEffect, useState } from 'react';
import { ShoppingBag, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { catalogueApi, catalogueError, priceText, type CatalogueProduct, type SendProductsPayload } from '@/modules/catalogue/catalogueApi';
import { useInboxStore } from '@/stores/inbox.store';

const MAX_PRODUCTS = 30;
const MAX_SECTIONS = 10;
const inputClass = 'w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs';
const labelClass = 'block text-xs font-medium text-[var(--omni-text-secondary)] mb-1';

interface Section {
  title: string;
  ids: string[];
}

/** The composer's button and its product picker. */
export function SendProductButton({ conversationId, disabled }: { conversationId: number; disabled: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        data-testid="composer-product-btn"
        disabled={disabled}
        className="h-8 px-2 rounded-lg hover:bg-emerald-50 text-xs font-medium text-emerald-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
        onClick={() => setOpen(true)}
      >
        <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{t('catalogue.sendProduct')}</span>
      </button>
      {open && <ProductPicker conversationId={conversationId} onClose={() => setOpen(false)} />}
    </>
  );
}

function ProductPicker({ conversationId, onClose }: { conversationId: number; onClose: () => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CatalogueProduct[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [sections, setSections] = useState<Section[]>([{ title: '', ids: [] }]);
  const [header, setHeader] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const search = useCallback(
    async (text: string) => {
      setError('');
      try {
        const res = await catalogueApi.search(conversationId, text);
        setResults(res.products);
        setNames((known) => ({ ...known, ...Object.fromEntries(res.products.map((p) => [p.retailer_id, p.name])) }));
      } catch (err) {
        setResults([]);
        setError(catalogueError(err, t));
      }
    },
    [conversationId, t],
  );

  useEffect(() => {
    void search('');
  }, [search]);

  const chosen = sections.flatMap((s) => s.ids);
  const used = sections.filter((s) => s.ids.length > 0);
  const several = chosen.length > 1;
  const incomplete =
    chosen.length === 0 || (several && (!body.trim() || (used.length > 1 && used.some((s) => !s.title.trim()))));

  const remove = (id: string) =>
    setSections((all) => all.map((s) => ({ ...s, ids: s.ids.filter((one) => one !== id) })));

  // A new product joins the last section.
  function toggle(id: string) {
    if (chosen.includes(id)) return remove(id);
    if (chosen.length >= MAX_PRODUCTS) return setError(t('catalogue.errors.too_many_products'));
    setSections((all) => all.map((s, i) => (i === all.length - 1 ? { ...s, ids: [...s.ids, id] } : s)));
  }

  async function send(payload: SendProductsPayload) {
    setBusy(true);
    setError('');
    try {
      const { message } = await catalogueApi.send(conversationId, payload);
      useInboxStore.setState((s) =>
        s.activeConversation?.id !== conversationId || s.messages.some((m) => m.id === message.id)
          ? s
          : { messages: [...s.messages, message] },
      );
      onClose();
    } catch (err) {
      setError(catalogueError(err, t));
      setBusy(false);
    }
  }

  const sendChosen = () =>
    send({
      kind: 'products',
      header: header.trim(),
      body: body.trim(),
      sections: used.map((s) => ({ title: s.title.trim(), retailer_ids: s.ids })),
    });

  return (
    <Modal
      open
      onClose={onClose}
      testId="product-picker"
      ariaLabel={t('catalogue.selectProducts')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white shadow-xl border border-[var(--omni-border)]"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">{t('catalogue.selectProducts')}</h3>
        <button type="button" aria-label={t('catalogue.close')} className="cursor-pointer" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="space-y-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void search(query.trim());
            }}
          >
            <input
              type="search"
              dir="auto"
              aria-label={t('catalogue.search')}
              placeholder={t('catalogue.search')}
              className={inputClass}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </form>
          {results === null && <p className="text-xs text-[var(--omni-text-muted)]">{t('common.loading')}</p>}
          {results?.length === 0 && !error && (
            <p className="text-xs text-[var(--omni-text-muted)]">{t('catalogue.noProducts')}</p>
          )}
          <ul className="max-h-72 overflow-y-auto space-y-1">
            {results?.map((product) => (
              <li key={product.retailer_id}>
                <label className="flex items-start gap-2 rounded-lg border border-[var(--omni-border)] p-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={chosen.includes(product.retailer_id)}
                    onChange={() => toggle(product.retailer_id)}
                  />
                  <span className="min-w-0">
                    <span className="block font-semibold">{product.name}</span>
                    <span className="block text-[var(--omni-text-muted)]">
                      <bdi>{product.retailer_id}</bdi> · <bdi>{priceText(product.price, product.currency)}</bdi>
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-3">
          {sections.map((section, index) => (
            <div key={index} className="rounded-lg bg-[#F9FAFB] p-2 space-y-1">
              {sections.length > 1 && (
                <input
                  dir="auto"
                  maxLength={24}
                  aria-label={t('catalogue.sectionTitle')}
                  placeholder={t('catalogue.sectionTitle')}
                  className={inputClass}
                  value={section.title}
                  onChange={(e) =>
                    setSections((all) => all.map((s, i) => (i === index ? { ...s, title: e.target.value } : s)))
                  }
                />
              )}
              {section.ids.map((id) => (
                <div key={id} className="flex items-center justify-between gap-2 text-xs">
                  <span dir="auto">{names[id] ?? id}</span>
                  <button
                    type="button"
                    aria-label={`${t('catalogue.remove')} ${id}`}
                    className="cursor-pointer"
                    onClick={() => remove(id)}
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
          ))}
          {chosen.length > 0 && sections.length < MAX_SECTIONS && sections[sections.length - 1].ids.length > 0 && (
            <OmniButton variant="ghost" onClick={() => setSections((all) => [...all, { title: '', ids: [] }])}>
              {t('catalogue.addSection')}
            </OmniButton>
          )}
          {several && (
            <div>
              <label htmlFor="product-header" className={labelClass}>
                {t('catalogue.header')}
              </label>
              <input
                id="product-header"
                dir="auto"
                maxLength={60}
                className={inputClass}
                value={header}
                onChange={(e) => setHeader(e.target.value)}
              />
            </div>
          )}
          <div>
            <label htmlFor="product-body" className={labelClass}>
              {t('catalogue.message')}
            </label>
            <textarea
              id="product-body"
              dir="auto"
              rows={3}
              maxLength={1024}
              className="w-full px-3 py-2 rounded-lg border border-[var(--omni-border)] text-xs"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </div>
        </div>
      </div>

      {error && (
        <p role="alert" className="px-5 pb-2 text-xs text-[var(--omni-danger)]">
          {error}
        </p>
      )}
      <div className="px-5 py-4 border-t border-[var(--omni-border)] flex flex-wrap justify-end gap-2">
        <OmniButton
          variant="secondary"
          disabled={busy || !body.trim()}
          onClick={() => void send({ kind: 'catalogue', body: body.trim() })}
        >
          {t('catalogue.sendFull')}
        </OmniButton>
        <OmniButton disabled={busy || incomplete} onClick={() => void sendChosen()}>
          {t(several ? 'catalogue.sendProducts' : 'catalogue.sendProduct')}
        </OmniButton>
      </div>
    </Modal>
  );
}
