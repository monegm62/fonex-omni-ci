import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { MacroEditor } from './MacroEditor';
import { BrokenNotes, MacroActions, RowButtons } from './MacroList';
import type { Macro } from './macrosApi';
import { useMacros } from './useMacros';

/** Supervisor Hub: the shared macros of the workspace. */
export function MacrosView() {
  const { t } = useTranslation();
  const { macros, failed, reload, remove } = useMacros('manage');
  const [editing, setEditing] = useState<Macro | 'new' | null>(null);

  return (
    <div className="space-y-6" data-testid="macros-page">
      <OmniBreadcrumbCard
        items={[{ label: t('macros.title') }]}
        actions={
          editing ? undefined : (
            <OmniButton onClick={() => setEditing('new')}>
              <Plus className="h-4 w-4" /> {t('macros.create')}
            </OmniButton>
          )
        }
      />
      <section className="rounded-[12px] bg-white border border-[var(--omni-border)] p-6 shadow-xs">
        {editing ? (
          <div className="max-w-2xl">
            <MacroEditor
              macro={editing === 'new' ? null : editing}
              shared
              onCancel={() => setEditing(null)}
              onSaved={() => {
                setEditing(null);
                void reload();
              }}
            />
          </div>
        ) : failed ? (
          <p role="alert" className="text-sm text-red-700">
            {t('macros.loadFailed')}
          </p>
        ) : macros === null ? (
          <p className="text-sm">{t('common.loading')}</p>
        ) : macros.length === 0 ? (
          <OmniEmptyState title={t('macros.empty')} />
        ) : (
          <ul className="divide-y divide-[var(--omni-border)]">
            {macros.map((m) => (
              <li key={m.id} className="py-3 flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-semibold text-[var(--omni-text-primary)]">
                    <bdi>{m.name}</bdi>
                  </p>
                  {m.description && <p className="text-xs text-[var(--omni-text-secondary)]">{m.description}</p>}
                  <MacroActions macro={m} />
                  <BrokenNotes macro={m} />
                </div>
                <RowButtons macro={m} onEdit={() => setEditing(m)} onDelete={() => void remove(m)} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
