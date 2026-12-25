/** The Actions panel: search over name and description; click, Enter or drag a card onto the canvas. */
import { useState } from 'react';
import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { DRAG_TYPE } from './FlowCanvas';
import { NODE_TYPES } from './graph';
import { nodeIcon } from './nodeMeta';

export function Palette({
  allowed,
  onAdd,
  onRetry,
}: {
  /** The types the channel may use; null when the list could not be loaded. */
  allowed: string[] | null;
  onAdd: (type: string) => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLocaleLowerCase();
  const types = NODE_TYPES.filter(
    (type) =>
      allowed?.includes(type) &&
      `${t(`flowEditor.node.${type}`)} ${t(`flowEditor.nodeDesc.${type}`)}`.toLocaleLowerCase().includes(needle),
  );
  return (
    <div className="nokey flex max-h-full w-[300px] flex-col rounded-xl border border-[var(--omni-border)] bg-white p-3 shadow-xl">
      <div className="relative mb-2">
        <Search size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-3 text-[var(--omni-text-secondary)]" />
        <input
          autoFocus
          aria-label={t('flowEditor.searchNodes')}
          placeholder={t('flowEditor.searchNodes')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-10 w-full rounded-lg border border-[#D1D5DB] ps-9 pe-3 text-sm focus:border-[var(--omni-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/25"
        />
      </div>
      {allowed === null ? (
        <OmniButton variant="secondary" onClick={onRetry}>
          {t('automation.tryAgain')}
        </OmniButton>
      ) : types.length === 0 ? (
        <p role="status" className="p-2 text-sm text-[var(--omni-text-secondary)]">
          {t('flowEditor.noVersions')}
        </p>
      ) : (
        <ul className="space-y-2 overflow-y-auto">
          {types.map((type) => {
            const [Icon, color] = nodeIcon(type);
            return (
              <li key={type}>
                <button
                  type="button"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(DRAG_TYPE, type);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onClick={() => onAdd(type)}
                  className="flex w-full cursor-grab items-center gap-3 rounded-lg border border-[var(--omni-border)] p-3 text-start hover:border-[var(--omni-primary)] focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
                >
                  <Icon size={22} aria-hidden="true" color={color} className="shrink-0" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-[var(--omni-text-primary)]">{t(`flowEditor.node.${type}`)}</span>
                    {/* The reference's own card text, part of the card rather than a hint under it. */}
                    <span className="block text-xs text-[var(--omni-text-secondary)]">{t(`flowEditor.nodeDesc.${type}`)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
