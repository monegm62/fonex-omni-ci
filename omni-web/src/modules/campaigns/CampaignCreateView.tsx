import { useCallback, useRef, useState } from 'react';
import { ArrowLeft, Megaphone, MessageCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import type {
  CampaignAudienceUpload, CampaignCreatePayload, CampaignStatus, ChannelRestriction, WhatsappTemplateItem,
} from '@/app/api';
import { ApiError } from '@/app/api';
import { Modal } from '@/components/shared/Modal';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { useUnsavedChangesGuard } from '@/modules/agentic-ai/useUnsavedChangesGuard';
import { useAuthStore } from '@/stores/auth.store';
import { AudienceStep } from './AudienceStep';
import { errorKey, restrictionFor, staticFields, templateKey, tooFewColumns } from './campaignFormat';
import { inputClass } from './campaignUi';
import { ChannelStep } from './ChannelStep';
import { SendDialog, UNKNOWN_RESULT } from './SendDialog';
import { SkipReasons } from './SkipReasons';
import { StepCard } from './StepCard';
import { TemplatePreview } from './TemplatePreview';
import { TemplateList } from './TemplateStep';

// randomUUID only exists on HTTPS; getRandomValues is everywhere.
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export function CampaignCreateView() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [nameLeft, setNameLeft] = useState(false);
  const [channelId, setChannelId] = useState<number | null>(null);
  const [restriction, setRestriction] = useState<ChannelRestriction | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const [template, setTemplate] = useState<WhatsappTemplateItem | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [audience, setAudience] = useState<CampaignAudienceUpload | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string[] | null>(null);
  const [done, setDone] = useState<{ id: number; status: CampaignStatus; taken?: number; skipped: Record<string, number> } | null>(null);
  const inFlight = useRef(false);
  // One key per campaign as filled in: a retry of the same one reuses it, a changed one gets another.
  const attempt = useRef({ body: '', key: '', lost: false });

  // After a lost answer the way to the list is open: that is where to look.
  const unknown = error?.[0] === UNKNOWN_RESULT;
  const blocker = useUnsavedChangesGuard(!done && !unknown && (name !== '' || channelId !== null));

  const needs = template ? staticFields(template) : null;
  const problems = needs?.fields.map((f) => ({ ...f, value: values[f.key] ?? '', issue: f.problem(values[f.key] ?? '') })) ?? [];
  const misfit = audience !== null && template !== null && tooFewColumns(template, audience.columns);
  const held = restrictionFor(restriction, template?.category);
  const lift = held?.confirmable === true;
  const ready =
    name.trim() !== '' && channelId !== null && needs !== null && needs.supported &&
    problems.every((p) => !p.issue) && audience !== null && audience.valid_count > 0 && !misfit && (lift || !held?.active);

  function pickChannel(id: number, held: ChannelRestriction | null) {
    if (id === channelId) return;
    setRestriction(held);
    setChannelId(id);
    setLeft(null);
    setTemplate(null);
    setValues({});
    setAudience(null);
  }

  function pickTemplate(tpl: WhatsappTemplateItem) {
    if (template && templateKey(template) === templateKey(tpl)) return;
    setTemplate(tpl);
    setValues({});
  }

  const onLeft = useCallback((value: number | null) => setLeft(value), []);

  async function send(scheduledAt?: string, lifted?: boolean) {
    if (inFlight.current || !ready || !template || !audience || channelId === null) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    const staticParams: Record<string, string | number> = {};
    for (const p of problems) staticParams[p.key] = p.value.trim();
    if (staticParams.button_url_param !== undefined) staticParams.button_index = needs?.buttonIndex ?? 0;
    const campaign: Omit<CampaignCreatePayload, 'idempotency_key'> = {
      name: name.trim(),
      channel_id: channelId,
      template_name: template.name,
      language: template.language,
      audience_upload_id: audience.id,
      static_params: staticParams,
      ...(scheduledAt ? { scheduled_at: scheduledAt } : {}),
    };
    const body = JSON.stringify(campaign);
    if (attempt.current.body !== body) attempt.current = { body, key: newKey(), lost: false };
    try {
      const created = await useAuthStore
        .getState()
        // Not part of the key: the server does not count the confirmation as a change of campaign.
        .api.createCampaign({
          idempotency_key: attempt.current.key,
          ...campaign,
          ...(lifted ? { confirm_restriction_lifted: true } : {}),
        });
      setConfirming(false);
      setDone({
        id: created.id,
        status: created.status,
        taken: created.counters?.total,
        skipped: created.skipped ?? {},
      });
    } catch (err) {
      const known = errorKey(err);
      // No answer, or a server failure: it may have been made. A retry here keeps the key, so it is not sent twice.
      // A rate limit or a refused sign-in on that retry says nothing about the first try.
      const lost = !(err instanceof ApiError) || err.status >= 500 || (attempt.current.lost && [401, 403, 429].includes(err.status));
      if (lost) attempt.current.lost = true;
      setError(lost ? [UNKNOWN_RESULT] : ['campaigns.send.failed', ...(known ? [known] : [])]);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const openCampaign = () => navigate(`/setup/campaigns/${done?.id}`);
  const nameMissing = nameLeft && name.trim() === '';

  return (
    <div className="p-6" data-testid="campaign-create">
      <div className="omni-card mb-4 p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h1 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--omni-success)]" />
            {t('campaigns.create.title')}
          </h1>
          <Link to="/setup/campaigns" className="flex items-center gap-2 text-sm text-[var(--omni-primary)]">
            <ArrowLeft size={16} aria-hidden="true" className="rtl:rotate-180" />
            {t('campaigns.create.back')}
          </Link>
        </div>
        <label htmlFor="campaign-name" className="mb-1 block text-xs uppercase text-[var(--omni-text-secondary)]">
          {t('campaigns.create.name')}
        </label>
        <div className="relative">
          <Megaphone size={16} aria-hidden="true" className="pointer-events-none absolute start-3 top-3 text-[var(--omni-text-secondary)] rtl:-scale-x-100" />
          <input
            id="campaign-name"
            dir="auto"
            className={`${inputClass} ps-10`}
            maxLength={255}
            placeholder={t('campaigns.create.namePlaceholder')}
            aria-invalid={nameMissing}
            aria-describedby={nameMissing ? 'campaign-name-error' : undefined}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => setNameLeft(true)}
          />
        </div>
        <div className="mt-1 flex justify-between text-xs text-[var(--omni-text-secondary)]">
          <span id="campaign-name-error" role={nameMissing ? 'alert' : undefined} className="text-[#B54708]">
            {nameMissing ? t('campaigns.create.nameRequired') : ''}
          </span>
          <span dir="ltr">{name.length}/255</span>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div>
          <ChannelStep channelId={channelId} onPick={pickChannel} onLeft={onLeft} />

          <StepCard number={2} title={t('campaigns.template.title')} caption={t('campaigns.template.caption')} done={template !== null}>
            {channelId === null ? (
              <p className="text-sm text-[var(--omni-text-secondary)]">{t('campaigns.template.pickChannel')}</p>
            ) : (
              <TemplateList key={channelId} channelId={channelId} selected={template} onPick={pickTemplate} />
            )}
            {template && (
              <div className="mt-4">
                <p className="mb-1 text-sm font-medium">{t('campaigns.template.content')}</p>
                <p dir="auto" className="whitespace-pre-wrap rounded-lg bg-[#F9FAFB] p-3 text-sm">{template.body_text}</p>
                {needs && !needs.supported && (
                  <p role="alert" className="mt-2 text-sm text-[var(--omni-danger-dark)]">{t('campaigns.template.unsupported')}</p>
                )}
                {needs?.supported &&
                  problems.map((p) => (
                    <div key={p.key} className="mt-3">
                      <label htmlFor={`campaign-${p.key}`} className="mb-1 block text-sm font-medium">{t(p.labelKey)}</label>
                      <input
                        id={`campaign-${p.key}`}
                        dir="auto"
                        className={inputClass}
                        aria-required="true"
                        aria-invalid={p.issue !== null}
                        value={p.value}
                        onChange={(e) => setValues((prev) => ({ ...prev, [p.key]: e.target.value }))}
                      />
                      {p.issue && p.value !== '' && (
                        <p role="alert" className="mt-1 text-xs text-[#B54708]">{t(`campaigns.field.${p.issue}`)}</p>
                      )}
                    </div>
                  ))}
              </div>
            )}
          </StepCard>

          <StepCard
            number={3}
            title={t('campaigns.audience.title')}
            caption={t('campaigns.audience.caption')}
            done={audience !== null && audience.valid_count > 0 && !misfit}
          >
            <AudienceStep key={channelId ?? 'none'} channelId={channelId} template={template} onChange={setAudience} />
          </StepCard>
        </div>

        <div className="lg:sticky lg:top-4">
          <TemplatePreview
            template={template}
            values={audience?.first_row?.values ?? []}
            headerText={values.header_text ?? ''}
            unfilled={misfit}
          />
          <div className="flex items-center gap-2">
            {/* Before the button: after it, the popover would open past the edge of the page. */}
            {!ready && <InfoTip text={t('campaigns.send.incomplete')} />}
            <OmniButton
              className="h-11 w-full"
              disabled={!ready}
              onClick={() => {
                setError(null);
                setConfirming(true);
              }}
            >
              <MessageCircle size={18} aria-hidden="true" />
              {t('campaigns.send.button')}
            </OmniButton>
          </div>
        </div>
      </div>

      {confirming && audience && (
        <SendDialog
          people={audience.valid_count}
          left={left}
          busy={sending}
          error={error}
          lift={lift}
          onSend={(at, lifted) => void send(at, lifted)}
          onCancel={() => {
            setError(null);
            setConfirming(false);
          }}
        />
      )}

      <Modal
        open={done !== null}
        onClose={openCampaign}
        ariaLabelledBy="campaign-done-title"
        panelClassName="w-full max-w-md rounded-2xl bg-white p-6 space-y-4 shadow-xl"
      >
        <h2 id="campaign-done-title" className="text-base font-semibold">
          {t(
            done?.taken === 0 ? 'campaigns.send.nobodyTitle'
              : done?.status === 'scheduled' ? 'campaigns.send.scheduledTitle' : `campaigns.status.${done?.status ?? 'running'}`
          )}
        </h2>
        {done && done.taken !== 0 && done.status === 'running' && <p className="text-sm">{t('campaigns.send.runningBody')}</p>}
        {done?.taken !== undefined && (
          <div className="text-sm">
            <p>{t('campaigns.audience.valid')}: <strong>{new Intl.NumberFormat(i18n.language).format(done.taken)}</strong></p>
            <SkipReasons skipped={done.skipped} />
          </div>
        )}
        <div className="flex justify-end">
          <OmniButton onClick={openCampaign}>{t('campaigns.create.view')}</OmniButton>
        </div>
      </Modal>

      {blocker.state === 'blocked' && (
        <ConfirmDialog
          title={t('campaigns.create.leave')}
          confirmLabel={t('campaigns.create.leaveConfirm')}
          cancelLabel={t('campaigns.create.stay')}
          onConfirm={() => blocker.proceed()}
          onCancel={() => blocker.reset()}
        />
      )}
    </div>
  );
}
