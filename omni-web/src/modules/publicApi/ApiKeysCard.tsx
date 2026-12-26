import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniDataTable } from '@/design-system/OmniDataTable';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { publicApi, type ApiKey } from './api';
import { ApiKeyForm } from './ApiKeyForm';
import { SecretDialog } from './SecretDialog';

export interface CardProps {
  /** Runs a change, shows its error, and loads the page again. True when it worked. */
  act: (change: () => Promise<unknown>) => Promise<boolean>;
  busy: boolean;
}

export function ApiKeysCard({ keys, permissions, act, busy }: CardProps & { keys: ApiKey[]; permissions: string[] }) {
  const { t, i18n } = useTranslation();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString(i18n.language) : null);
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(i18n.language) : '—');

  function status(key: ApiKey) {
    if (key.live) return <OmniBadge tone="success">{t('publicApi.status.active')}</OmniBadge>;
    return <OmniBadge tone="neutral">{t(key.revoked_at ? 'publicApi.status.revoked' : 'publicApi.status.expired')}</OmniBadge>;
  }

  function cell(column: string, key: ApiKey) {
    switch (column) {
      case 'name':
        return (
          <>
            <p className="font-semibold">{key.name}</p>
            <bdi dir="ltr" className="font-mono text-xs text-[var(--omni-text-secondary)]">
              {key.prefix}…
            </bdi>
          </>
        );
      case 'permissions':
        return (
          <span className="flex flex-wrap gap-1">
            {key.permissions.map((permission) => {
              const [resource, level] = permission.split(':');
              return (
                <OmniBadge key={permission} tone={level === 'write' ? 'warning' : 'info'}>
                  {t(`publicApi.resources.${resource}`)}: {t(`publicApi.levels.${level}`)}
                </OmniBadge>
              );
            })}
          </span>
        );
      case 'created':
        return (
          <>
            {day(key.created_at)}
            <p className="text-xs text-[var(--omni-text-secondary)]">{key.created_by}</p>
          </>
        );
      case 'lastUsed':
        return key.last_used_at ? (
          <>
            {time(key.last_used_at)}
            <bdi dir="ltr" className="block font-mono text-xs text-[var(--omni-text-secondary)]">
              {key.last_used_ip}
            </bdi>
          </>
        ) : (
          t('publicApi.neverUsed')
        );
      case 'endDate':
        return day(key.expires_at);
      case 'status':
        return status(key);
      default:
        return (
          key.live && (
            <OmniButton variant="ghost" aria-label={`${t('publicApi.revoke')}: ${key.name}`} onClick={() => setRevoking(key)}>
              {t('publicApi.revoke')}
            </OmniButton>
          )
        );
    }
  }

  return (
    <OmniCard>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold">{t('publicApi.keys')}</h2>
        <OmniButton data-testid="add-api-key" onClick={() => setAdding(true)}>
          {t('publicApi.generateKey')}
        </OmniButton>
      </div>
      <OmniDataTable
        columns={['name', 'permissions', 'created', 'lastUsed', 'endDate', 'status', 'actions'].map((key) => ({
          key,
          label: t(`publicApi.columns.${key}`),
        }))}
        rows={keys as unknown as Record<string, unknown>[]}
        emptyText={t('publicApi.noKeys')}
        renderCell={(column, row) => cell(column, row as unknown as ApiKey)}
      />
      {adding && (
        <ApiKeyForm
          permissions={permissions}
          busy={busy}
          onClose={() => setAdding(false)}
          onCreate={(input) =>
            void act(async () => {
              const made = await publicApi.createKey(input);
              setAdding(false);
              setSecret(made.secret);
            })
          }
        />
      )}
      {secret && <SecretDialog title={t('publicApi.key')} value={secret} onClose={() => setSecret(null)} />}
      {revoking && (
        <ConfirmDialog
          testId="revoke-key"
          title={`${t('publicApi.revoke')}: ${revoking.name}`}
          confirmLabel={t('publicApi.revoke')}
          busy={busy}
          onCancel={() => setRevoking(null)}
          onConfirm={() => void act(() => publicApi.revokeKey(revoking.id)).then(() => setRevoking(null))}
        >
          <p>{t('publicApi.revokeBody')}</p>
        </ConfirmDialog>
      )}
    </OmniCard>
  );
}
