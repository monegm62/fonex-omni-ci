import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { useUiStore } from '@/stores/ui.store';

export function OmniToastContainer() {
  const { t } = useTranslation();
  const toasts = useUiStore((s) => s.toasts);
  const dismissToast = useUiStore((s) => s.dismissToast);

  return (
    <div
      className="fixed top-[72px] end-6 z-50 flex flex-col gap-3 w-80 pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={clsx('pointer-events-auto omni-card p-4 flex items-start gap-3 border-s-4', {
            'border-s-[var(--omni-success)]': toast.type === 'success',
            'border-s-[var(--omni-danger)]': toast.type === 'error',
            'border-s-[var(--omni-warning)]': toast.type === 'warning',
            'border-s-[var(--omni-primary)]': toast.type === 'info',
          })}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-5 w-5 text-[var(--omni-success)] shrink-0 mt-0.5" />
          ) : toast.type === 'error' || toast.type === 'warning' ? (
            <AlertCircle className="h-5 w-5 text-[var(--omni-danger)] shrink-0 mt-0.5" />
          ) : (
            <Info className="h-5 w-5 text-[var(--omni-primary)] shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-[var(--omni-text-primary)]">{toast.title}</p>
            {toast.message && (
              <p className="text-xs text-[var(--omni-text-secondary)] mt-0.5">{toast.message}</p>
            )}
          </div>
          <button
            type="button"
            className="text-gray-400 hover:text-gray-600 cursor-pointer"
            aria-label={t('app.close')}
            onClick={() => dismissToast(toast.id)}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
