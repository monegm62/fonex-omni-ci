import { useEffect, useState, type FormEvent } from 'react';
import { Plus, SquarePen, Tag, Trash2, X } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import type { ContactTagItem } from '@/app/api';
import { hasRole } from '@/app/navigation';
import { useAuthStore } from '@/stores/auth.store';
import { useContactsStore } from '@/stores/contacts.store';

export interface ContactTagsModalProps {
  onClose: () => void;
}

const COLOR_SWATCHES = ['#1B2559', '#1AB296', '#3B82F6', '#FE7312', '#DC3545', '#7C3AED'];

export function ContactTagsModal({ onClose }: ContactTagsModalProps) {
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const tags = useContactsStore((s) => s.tags);
  const canManage = hasRole(role, 'supervisor');

  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState('#1B2559');
  const [newDesc, setNewDesc] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState('#1B2559');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void useContactsStore.getState().fetchTags();
  }, []);

  async function createTag(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!newName.trim()) return;
    setError(null);
    try {
      await useAuthStore
        .getState()
        .api.createContactTag({
          name: newName.trim(),
          color: newColor,
          description: newDesc.trim(),
        });
      setNewName('');
      setNewDesc('');
      await useContactsStore.getState().fetchTags();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agenticAi.common.saveFailed'));
    }
  }

  function startEdit(tag: ContactTagItem): void {
    setEditingId(tag.id);
    setEditName(tag.title);
    setEditColor(tag.color);
  }

  async function saveEdit(tagId: number): Promise<void> {
    setError(null);
    try {
      await useAuthStore
        .getState()
        .api.updateContactTag(tagId, { name: editName.trim(), color: editColor });
      setEditingId(null);
      await useContactsStore.getState().fetchTags();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agenticAi.common.saveFailed'));
    }
  }

  async function removeTag(tagId: number): Promise<void> {
    setError(null);
    try {
      await useAuthStore.getState().api.deleteContactTag(tagId);
      await useContactsStore.getState().fetchTags();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('agenticAi.common.deleteFailed'));
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="contact-tags-modal"
      ariaLabel={t('contacts.contactTags')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-lg max-h-[85vh] flex flex-col rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Tag className="h-4 w-4 text-[var(--omni-primary)]" />
          <h3 className="text-sm font-semibold text-[var(--omni-primary)]">
            {t('contacts.contactTags')}
          </h3>
        </div>
        <button
          aria-label={t('common.close')}
          type="button"
          className="text-[#6B7280] hover:text-[#111827] cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="p-5 space-y-4 overflow-y-auto">
        {error && (
          <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        {canManage && (
          <form
            className="p-3.5 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] space-y-2.5"
            onSubmit={(e) => void createTag(e)}
          >
            <div className="flex gap-2">
              <input
                aria-label={t('contacts.tagNamePlaceholder')}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                type="text"
                required
                data-testid="input-new-contact-tag"
                placeholder={t('contacts.tagNamePlaceholder')}
                className="flex-1 h-9 px-3 rounded-lg border border-[#D1D5DB] bg-white text-xs"
              />
              <button
                type="submit"
                data-testid="btn-add-contact-tag"
                disabled={!newName.trim()}
                className="h-9 px-3.5 rounded-lg bg-[var(--omni-primary)] text-white text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('common.add')}</span>
              </button>
            </div>
            <div className="flex items-center gap-2">
              {COLOR_SWATCHES.map((swatch) => (
                <button
                  aria-label={swatch}
                  key={swatch}
                  type="button"
                  className={clsx(
                    'h-5 w-5 rounded-full cursor-pointer border-2',
                    newColor === swatch ? 'border-[#111827] scale-110' : 'border-transparent'
                  )}
                  style={{ backgroundColor: swatch }}
                  onClick={() => setNewColor(swatch)}
                />
              ))}
            </div>
          </form>
        )}

        <div className="divide-y divide-[#F1F5F9]">
          {tags.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#6B7280]">{t('contacts.noTags')}</div>
          ) : (
            tags.map((tag) => (
              <div
                key={tag.id}
                data-testid={`contact-tag-row-${tag.id}`}
                className="py-2.5 flex items-center justify-between gap-2"
              >
                {editingId === tag.id ? (
                  <div className="flex-1 flex items-center gap-2">
                    <input
                      aria-label={`${t('common.edit')} ${tag.title}`}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      type="text"
                      className="flex-1 h-8 px-2.5 rounded border border-[#D1D5DB] text-xs"
                    />
                    <button
                      type="button"
                      className="h-8 px-2.5 rounded bg-[var(--omni-primary)] text-white text-xs cursor-pointer"
                      onClick={() => void saveEdit(tag.id)}
                    >
                      {t('common.save')}
                    </button>
                    <button
                      type="button"
                      className="h-8 px-2 rounded border text-xs cursor-pointer"
                      onClick={() => setEditingId(null)}
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="h-3 w-3 rounded-full shrink-0"
                        style={{ backgroundColor: tag.color }}
                      />
                      <span className="text-xs font-semibold text-[#111827] truncate">
                        {tag.title}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-[#F3F4F6] text-[11px] text-[#4B5563] tabular-nums">
                        {tag.contacts_count}
                      </span>
                    </div>
                    {canManage && (
                      <div className="flex items-center gap-1">
                        <button
                          aria-label={`${t('common.edit')} ${tag.title}`}
                          type="button"
                          data-testid={`btn-edit-tag-${tag.id}`}
                          className="p-1.5 rounded text-[var(--omni-primary)] hover:bg-[var(--omni-tint-strong)] cursor-pointer"
                          onClick={() => startEdit(tag)}
                        >
                          <SquarePen className="h-3.5 w-3.5" />
                        </button>
                        <button
                          aria-label={`${t('common.delete')} ${tag.title}`}
                          type="button"
                          data-testid={`btn-delete-tag-${tag.id}`}
                          className="p-[9px] rounded text-[#DC3545] hover:bg-red-50 cursor-pointer"
                          onClick={() => void removeTag(tag.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}
