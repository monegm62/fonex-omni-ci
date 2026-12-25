import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Folder, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AutomationCategory } from '@/app/api';
import { hasRole } from '@/app/navigation';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { ActionsMenu, ConfirmDialog, LINK_BUTTON_SECONDARY, FieldError } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { CreateNewMenu } from './CreateNewMenu';
import { downloadJson, writeErrorKey } from './automationFormat';
import { DialogShell, inputClass, labelClass } from './automationUi';

/** Automation Studio Center. "Flows Audit" joins the header with its page (S7). */
export function StudioCenterView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isAdmin = hasRole(useAuthStore((s) => s.role), 'admin');
  const [categories, setCategories] = useState<AutomationCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [search, setSearch] = useState('');
  const [renameTarget, setRenameTarget] = useState<AutomationCategory | null>(null);
  const [categoryName, setCategoryName] = useState('');
  const [categoryError, setCategoryError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<AutomationCategory | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setCategories(await useAuthStore.getState().api.listAutomationCategories());
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = categories.filter((c) => c.name.toLowerCase().includes(search.trim().toLowerCase()));

  async function rename() {
    if (!renameTarget) return;
    if (categoryName.trim() === '') {
      setCategoryError(t('automation.categoryRequired'));
      return;
    }
    setBusy(true);
    try {
      await useAuthStore.getState().api.renameAutomationCategory(renameTarget.id, categoryName.trim());
      setRenameTarget(null);
      await load();
    } catch (err) {
      setCategoryError(t(writeErrorKey(err, 'automation.saveCategoryError')));
    } finally {
      setBusy(false);
    }
  }

  async function exportCategory(category: AutomationCategory) {
    try {
      const data = await useAuthStore.getState().api.exportAutomationCategory(category.id);
      downloadJson(`${category.name}.json`, data);
    } catch {
      useUiStore.getState().pushToast({ type: 'error', title: t('automation.exportCategoryError') });
    }
  }

  async function deleteCategory() {
    if (!deleteTarget) return;
    const pushToast = useUiStore.getState().pushToast;
    setBusy(true);
    try {
      await useAuthStore.getState().api.deleteAutomationCategory(deleteTarget.id);
      pushToast({ type: 'success', title: t('automation.deletedSuccessfully') });
      await load();
    } catch {
      pushToast({ type: 'error', title: t('automation.deleteCategoryError') });
    } finally {
      setDeleteTarget(null);
      setBusy(false);
    }
  }

  return (
    <div className="p-6" data-testid="automation-studio-center">
      <OmniBreadcrumbCard
        items={[{ label: t('automation.studioTitle') }]}
        actions={
          <>
            <Link to="/setup/automation/flows-audit" className={LINK_BUTTON_SECONDARY}>
              {t('observe.audit')}
            </Link>
            {isAdmin && (
            <>
              <Link to="/setup/automation/profile-settings" className={LINK_BUTTON_SECONDARY}>
                {t('automation.profileSettings')}
              </Link>
              <CreateNewMenu onImported={() => void load()} />
            </>
            )}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <p className="me-auto text-sm text-[var(--omni-text-primary)]">{t('automation.studioSubtitle')}</p>
        <div className="relative w-56">
          <Search
            size={16}
            aria-hidden="true"
            className="pointer-events-none absolute start-3 top-3 text-[var(--omni-text-secondary)]"
          />
          <input
            aria-label={t('automation.searchCategory')}
            className={`${inputClass} ps-9`}
            placeholder={t('automation.searchCategory')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <OmniButton onClick={() => navigate('/setup/automation/flows')}>{t('automation.allFlows')}</OmniButton>
      </div>

      {loading ? (
        <p role="status">{t('automation.loading')}</p>
      ) : error ? (
        <div className="text-center">
          <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">
            {t('automation.loadCategoriesError')}
          </p>
          <OmniButton
            variant="secondary"
            onClick={() => {
              setLoading(true);
              void load();
            }}
          >
            {t('automation.tryAgain')}
          </OmniButton>
        </div>
      ) : visible.length === 0 ? (
        <OmniEmptyState title={t('automation.noFolders')} />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((category) => (
            <div
              key={category.id}
              className="flex items-start justify-between rounded-xl border border-[var(--omni-border)] bg-white p-4"
            >
              <button
                type="button"
                className="flex cursor-pointer items-center gap-3 text-start"
                onClick={() => navigate(`/setup/automation/flows?category=${category.id}`)}
              >
                <Folder size={28} className="text-[var(--omni-primary)]" aria-hidden="true" />
                <span>
                  <span dir="auto" className="block font-medium text-[var(--omni-text-primary)]">
                    {category.name}
                  </span>
                  <span className="block text-sm text-[var(--omni-text-secondary)]">
                    {t('automation.flowsCount', { count: category.flow_count ?? 0 })}
                  </span>
                </span>
              </button>
              {isAdmin && (
                <ActionsMenu
                  label={`${t('common.moreActions')} ${category.name}`}
                  items={[
                    {
                      id: 'rename',
                      label: t('automation.rename'),
                      onSelect: () => {
                        setRenameTarget(category);
                        setCategoryName(category.name);
                        setCategoryError('');
                      },
                    },
                    { id: 'export', label: t('automation.export'), onSelect: () => void exportCategory(category) },
                    // Delete only an empty folder.
                    ...((category.flow_count ?? 0) > 0
                      ? []
                      : [
                          {
                            id: 'delete',
                            label: t('automation.delete'),
                            danger: true,
                            onSelect: () => setDeleteTarget(category),
                          },
                        ]),
                  ]}
                />
              )}
            </div>
          ))}
        </div>
      )}

      <DialogShell
        open={renameTarget !== null}
        title={t('automation.renameCategory')}
        onClose={() => setRenameTarget(null)}
      >
        <form
          noValidate
          className="mt-4 flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void rename();
          }}
        >
          <div>
            <label htmlFor="category-name" className={labelClass}>
              {t('automation.categoryName')}
            </label>
            <input
              id="category-name"
              aria-describedby={categoryError ? 'StudioCenterView-category-error' : undefined}
              maxLength={120}
              className={inputClass}
              value={categoryName}
              onChange={(e) => setCategoryName(e.target.value)}
            />
            <FieldError id={'StudioCenterView-category-error'} message={categoryError} />
          </div>
          <div className="flex justify-end gap-2">
            <OmniButton variant="secondary" onClick={() => setRenameTarget(null)}>
              {t('automation.cancel')}
            </OmniButton>
            <OmniButton disabled={busy} type="submit">
              {t('automation.save')}
            </OmniButton>
          </div>
        </form>
      </DialogShell>

      {deleteTarget && (
        <ConfirmDialog
          title={t('automation.delete')}
          confirmLabel={t('automation.delete')}
          busy={busy}
          onConfirm={() => void deleteCategory()}
          onCancel={() => setDeleteTarget(null)}
        >
          <p>{`${t('automation.deleteCategoryConfirm')} ${deleteTarget.name}`}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
