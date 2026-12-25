import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { publicApi, type Webhook } from './api';
import type { CardProps } from './ApiKeysCard';
import { SecretDialog } from './SecretDialog';
import { WebhookDeliveries } from './WebhookDeliveries';
import { WebhookForm } from './WebhookForm';

type Question = { webhook: Webhook; about: 'rotate' | 'remove' };

export function WebhooksCard({
  webhooks,
  events,
  enabled,
  act,
  busy,
}: CardProps & { webhooks: Webhook[]; events: string[]; enabled: boolean }) {
  const { t } = useTranslation();
  // undefined: no form; null: a new webhook.
  const [editing, setEditing] = useState<Webhook | null | undefined>(undefined);
  const [secret, setSecret] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  // Changes with every test, so that the log reads itself again.
  const [tested, setTested] = useState(false);

  function answer({ webhook, about }: Question) {
    void act(async () => {
      if (about === 'remove') await publicApi.removeWebhook(webhook.id);
      else setSecret((await publicApi.rotateSecret(webhook.id)).secret);
    }).then(() => setQuestion(null));
  }

  function badge(webhook: Webhook) {
    if (webhook.paused) return <OmniBadge tone={webhook.pause_reason === 'manual' ? 'neutral' : 'danger'}>{t('publicApi.status.paused')}</OmniBadge>;
    if (webhook.failing) return <OmniBadge tone="warning">{t('publicApi.results.failed')}</OmniBadge>;
    return <OmniBadge tone="success">{t('publicApi.status.active')}</OmniBadge>;
  }

  return (
    <OmniCard>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-1.5 text-[15px] font-semibold">
          {t('publicApi.webhooks')}
          <InfoTip text={t('publicApi.webhooksInfo')} />
        </h2>
        <OmniButton data-testid="add-webhook" onClick={() => setEditing(null)}>
          {t('publicApi.addWebhook')}
        </OmniButton>
      </div>
      <ul className="divide-y divide-[var(--omni-border)]">
        {webhooks.map((webhook) => (
          <li key={webhook.id} data-testid={`webhook-${webhook.id}`} className="py-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <p dir="ltr" className="truncate text-start font-mono text-sm">
                  {webhook.url}
                </p>
                <p className="text-xs text-[var(--omni-text-secondary)]">
                  {webhook.events.map((event) => t(`publicApi.eventNames.${event.replace('.', '_')}`)).join(' · ')}
                </p>
              </div>
              {badge(webhook)}
              <OmniButton variant="ghost" onClick={() => void act(() => publicApi.updateWebhook(webhook.id, { paused: !webhook.paused }))}>
                {t(webhook.paused ? 'publicApi.resume' : 'publicApi.pause')}
              </OmniButton>
              <OmniButton
                variant="ghost"
                disabled={!enabled || busy}
                onClick={() =>
                  void act(() => publicApi.test(webhook.id)).then((worked) => {
                    if (!worked) return;
                    setOpen(webhook.id);
                    setTested((before) => !before);
                  })
                }
              >
                {t('publicApi.sendTest')}
              </OmniButton>
              <OmniButton variant="ghost" aria-expanded={open === webhook.id} onClick={() => setOpen(open === webhook.id ? null : webhook.id)}>
                {t('publicApi.deliveries')}
              </OmniButton>
              <OmniButton variant="ghost" onClick={() => setQuestion({ webhook, about: 'rotate' })}>
                {t('channels.rotateHmac')}
              </OmniButton>
              <OmniButton variant="ghost" onClick={() => setEditing(webhook)}>
                {t('common.edit')}
              </OmniButton>
              <OmniButton variant="ghost" onClick={() => setQuestion({ webhook, about: 'remove' })}>
                {t('common.delete')}
              </OmniButton>
            </div>
            {open === webhook.id && <WebhookDeliveries webhookId={webhook.id} testing={tested} />}
          </li>
        ))}
      </ul>
      {editing !== undefined && (
        <WebhookForm
          webhook={editing}
          events={events}
          busy={busy}
          onClose={() => setEditing(undefined)}
          onSave={(input) =>
            void act(async () => {
              if (editing) await publicApi.updateWebhook(editing.id, input);
              else setSecret((await publicApi.createWebhook(input)).secret);
              setEditing(undefined);
            })
          }
        />
      )}
      {secret && <SecretDialog title={t('publicApi.signingSecret')} value={secret} onClose={() => setSecret(null)} />}
      {question && (
        <ConfirmDialog
          testId="webhook-question"
          title={t(question.about === 'rotate' ? 'channels.rotateHmac' : 'common.delete')}
          confirmLabel={t(question.about === 'rotate' ? 'channels.rotateHmac' : 'common.delete')}
          busy={busy}
          onCancel={() => setQuestion(null)}
          onConfirm={() => answer(question)}
        >
          <p dir="ltr" className="break-all text-start">
            {question.webhook.url}
          </p>
          {question.about === 'rotate' && <p>{t('publicApi.rotateBody')}</p>}
        </ConfirmDialog>
      )}
    </OmniCard>
  );
}
