import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { NavSectionItem } from '@/app/navigation';

const GAP = 10;
const EDGE = 12;

/**
 * The pages of a section beside the narrow sidebar. Drawn on the page itself: inside the sidebar, whose
 * list scrolls, it would be cut off.
 */
export function SidebarFlyout({
  section,
  anchor,
  isActive,
  onClose,
}: {
  section: NavSectionItem;
  anchor: HTMLElement;
  isActive: (to: string) => boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const children = section.children ?? [];

  useEffect(() => {
    box.current?.querySelector('a')?.focus();
  }, [section.id]);

  useEffect(() => {
    // The section buttons switch and close it themselves.
    const outside = (target: EventTarget | null) =>
      target instanceof Element && !box.current?.contains(target) && !target.closest('[data-nav-section]');
    const pointer = (event: PointerEvent) => outside(event.target) && onClose();
    const focus = (event: FocusEvent) => outside(event.target) && onClose();
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      onClose();
      anchor.focus();
    };
    document.addEventListener('pointerdown', pointer);
    document.addEventListener('focusin', focus);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('pointerdown', pointer);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose]);

  const button = anchor.getBoundingClientRect();
  const bar = (anchor.closest('aside') ?? anchor).getBoundingClientRect();
  const rtl = document.documentElement.dir === 'rtl';
  const height = 48 + children.length * 40;

  return createPortal(
    <div
      ref={box}
      role="group"
      aria-label={t(section.labelKey)}
      data-testid={`nav-flyout-${section.id}`}
      style={{
        top: Math.max(EDGE, Math.min(button.top, window.innerHeight - height - EDGE)),
        maxHeight: `calc(100vh - ${EDGE * 2}px)`,
        ...(rtl ? { right: window.innerWidth - bar.left + GAP } : { left: bar.right + GAP }),
      }}
      className="fixed z-50 w-56 overflow-y-auto rounded-[10px] border border-[var(--omni-border)] bg-white py-2 shadow-lg transition-[opacity,translate] duration-150 ease-out starting:-translate-x-1.5 starting:opacity-0 rtl:starting:translate-x-1.5 motion-reduce:transition-none"
    >
      <p className="px-4 py-1.5 text-xs font-semibold text-[var(--omni-text-secondary)]">{t(section.labelKey)}</p>
      {children.map((child) => (
        <Link
          key={child.id}
          to={child.to}
          data-testid={`nav-item-${child.id}`}
          className={clsx(
            'block px-4 py-2 text-[14.5px] transition-colors',
            isActive(child.to)
              ? 'bg-[var(--omni-badge-teal-bg)] text-[var(--omni-primary)] font-medium'
              : 'text-[var(--omni-text-primary)] hover:bg-gray-50'
          )}
          onClick={onClose}
        >
          {t(child.labelKey)}
        </Link>
      ))}
    </div>,
    document.body
  );
}
