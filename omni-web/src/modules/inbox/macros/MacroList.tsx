import { Pencil, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { actionText, type Macro } from './macrosApi';

export function MacroActions({ macro }: { macro: Macro }) {
  const { t } = useTranslation();
  return (
    <ol className="list-decimal ps-4 text-xs text-[var(--omni-text-secondary)] space-y-0.5">
      {macro.actions.map((action, index) => (
        // The list is read-only and never reordered.
        <li key={index} className="break-words line-clamp-2">
          <bdi>{actionText(t, action)}</bdi>
        </li>
      ))}
    </ol>
  );
}

export function BrokenNotes({ macro }: { macro: Macro }) {
  const { t } = useTranslation();
  if (macro.broken.length === 0) return null;
  return (
    <p className="text-[11px] font-medium text-red-700">
      {macro.broken.map((code) => (
        <span key={code} className="block">
          {t(`macros.reasons.${code}`)}
        </span>
      ))}
    </p>
  );
}

export function RowButtons({ macro, onEdit, onDelete }: { macro: Macro; onEdit: () => void; onDelete: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0">
      <button
        type="button"
        aria-label={`${t('common.edit')}: ${macro.name}`}
        className="p-1.5 text-[var(--omni-text-muted)] hover:text-[var(--omni-primary)] cursor-pointer"
        onClick={onEdit}
      >
        <Pencil className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={`${t('common.delete')}: ${macro.name}`}
        className="p-1.5 text-[var(--omni-text-muted)] hover:text-red-600 cursor-pointer"
        onClick={onDelete}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
