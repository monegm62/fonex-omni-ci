import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export interface BreadcrumbItem {
  label: string;
  to?: string;
}

export interface OmniBreadcrumbCardProps {
  items: BreadcrumbItem[];
  subtitle?: string;
  badge?: ReactNode;
  actions?: ReactNode;
}

export function OmniBreadcrumbCard({
  items,
  subtitle,
  badge,
  actions,
}: OmniBreadcrumbCardProps) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="omni-breadcrumb-card"
      className="omni-card px-6 py-5 mb-5 flex flex-wrap items-center justify-between gap-4"
    >
      <div className="min-w-0">
        <nav aria-label={t('nav.breadcrumb')} className="flex flex-wrap items-center gap-2">
          {items.map((item, idx) => (
            <Fragment key={`${item.label}-${item.to ?? 'leaf'}`}>
              {idx > 0 && (
                <ChevronRight className="h-4 w-4 text-[var(--omni-text-secondary)] shrink-0 rtl:rotate-180" />
              )}
              {item.to && idx < items.length - 1 ? (
                <Link
                  to={item.to}
                  className="text-[19px] font-medium text-[var(--omni-text-secondary)] hover:text-[var(--omni-primary)] transition-colors"
                >
                  {item.label}
                </Link>
              ) : (
                <h1 className="text-[19px] font-semibold text-[var(--omni-primary)] leading-snug">
                  {item.label}
                </h1>
              )}
            </Fragment>
          ))}
          {badge}
        </nav>
        {subtitle && (
          <p className="text-[13.5px] text-[var(--omni-text-secondary)] mt-1">{subtitle}</p>
        )}
      </div>

      {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
    </div>
  );
}
