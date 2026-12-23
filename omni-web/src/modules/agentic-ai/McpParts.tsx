import { AlertCircle, CheckCircle2, Clock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AiMcpServer } from '@/app/aiApi';
import { OmniBadge } from '@/design-system/OmniBadge';
import { mcpStatus, type McpStatusWord } from './format';

const STATUS_TONE: Record<McpStatusWord, 'success' | 'warning' | 'danger'> = {
  ready: 'success',
  requiresSync: 'warning',
  failed: 'danger',
};

/** "Ready" / "Requires Sync" / "Sync Failed": text and icon, never colour alone. */
export function McpStatusBadge({ server }: { server: Pick<AiMcpServer, 'sync_status' | 'synced_at' | 'built_in'> }) {
  const { t } = useTranslation();
  const status = mcpStatus(server);
  const Icon = status === 'ready' ? CheckCircle2 : status === 'failed' ? AlertCircle : Clock;
  return (
    <OmniBadge tone={STATUS_TONE[status]}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{t(`agenticAi.mcps.status.${status}`)}</span>
    </OmniBadge>
  );
}

/** "Built-in" (filled, like the reference) or "External". */
export function McpKindBadge({ builtIn }: { builtIn: boolean }) {
  const { t } = useTranslation();
  return builtIn ? (
    <span className="inline-flex items-center rounded-md bg-[var(--omni-primary)] px-2.5 py-0.5 text-xs font-medium text-white">
      {t('agenticAi.mcps.builtIn')}
    </span>
  ) : (
    <OmniBadge tone="warning">{t('agenticAi.mcps.external')}</OmniBadge>
  );
}
