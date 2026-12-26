import { useState, type FormEvent } from 'react';
import { Plus, Trash2, X, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import { hasRole } from '@/app/navigation';

export interface CannedResponsesModalProps {
  onClose: () => void;
  onInsert: (content: string) => void;
}

export function CannedResponsesModal({ onClose, onInsert }: CannedResponsesModalProps) {
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const cannedResponses = useInboxStore((s) => s.cannedResponses);

  const canManage = hasRole(role, 'supervisor');
  const [search, setSearch] = useState('');
  const [shortCode, setShortCode] = useState('');
  const [content, setContent] = useState('');

  const q = search.trim().toLowerCase();
  const filtered = cannedResponses.filter(
    (r) => !q || r.short_code.toLowerCase().includes(q) || r.content.toLowerCase().includes(q)
  );

  async function createItem(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!shortCode.trim() || !content.trim()) return;
    const res = await useAuthStore.getState().api.createCannedResponse({
      short_code: shortCode.trim(),
      content: content.trim(),
    });
    useInboxStore.setState((s) => ({
      cannedResponses: [res.canned_response, ...s.cannedResponses],
    }));
    setShortCode('');
    setContent('');
  }

  async function deleteItem(id: number): Promise<void> {
    await useAuthStore.getState().api.deleteCannedResponse(id);
    useInboxStore.setState((s) => ({
      cannedResponses: s.cannedResponses.filter((r) => r.id !== id),
    }));
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="canned-responses-modal"
      ariaLabel={t('inbox.cannedResponses')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-lg rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-[var(--omni-primary)]" />
          <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">
            {t('inbox.cannedResponses')}
          </h3>
        </div>
        <button
          aria-label={t('common.close')}
          type="button"
          className="text-[var(--omni-text-muted)] hover:text-gray-700 cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="p-5 space-y-4">
        <input
          aria-label={t('common.search')}
          value={search}
          type="search"
          placeholder={t('common.search')}
          className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
          onChange={(e) => setSearch(e.target.value)}
        />

        {canManage && (
          <form
            className="p-3 rounded-xl bg-[#F8FAFC] border border-[var(--omni-border)] space-y-2"
            onSubmit={(e) => void createItem(e)}
          >
            <div className="flex gap-2">
              <input
                aria-label="short_code"
                value={shortCode}
                type="text"
                placeholder="short_code"
                className="w-36 h-8 px-2.5 rounded-lg border border-[var(--omni-border)] bg-white text-xs"
                onChange={(e) => setShortCode(e.target.value)}
              />
              <input
                aria-label={t('inbox.cannedContentPlaceholder')}
                value={content}
                type="text"
                placeholder={t('inbox.cannedContentPlaceholder')}
                className="flex-1 h-8 px-2.5 rounded-lg border border-[var(--omni-border)] bg-white text-xs"
                onChange={(e) => setContent(e.target.value)}
              />
              <button
                type="submit"
                className="h-8 px-3 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> {t('common.add')}
              </button>
            </div>
          </form>
        )}

        <div className="max-h-60 overflow-y-auto divide-y divide-[var(--omni-border)] rounded-xl border border-[var(--omni-border)]">
          {filtered.map((item) => (
            <div
              key={item.id}
              className="px-3.5 py-2.5 flex items-start justify-between gap-2 hover:bg-gray-50"
            >
              <button
                type="button"
                className="text-start flex-1 cursor-pointer"
                onClick={() => {
                  onInsert(item.content);
                  onClose();
                }}
              >
                <div className="text-xs font-bold text-[var(--omni-primary)]">
                  /{item.short_code}
                </div>
                <div className="text-xs text-[var(--omni-text-secondary)] mt-0.5">
                  {item.content}
                </div>
              </button>
              {canManage && (
                <button
                  aria-label={`${t('common.delete')} ${item.short_code}`}
                  type="button"
                  className="text-[var(--omni-text-muted)] hover:text-red-600 p-1 cursor-pointer"
                  onClick={() => void deleteItem(item.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}
