import { useEffect, useState } from 'react';
import { MessageSquareText, Send, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { InfoTip } from '@/design-system/InfoTip';
import { useAuthStore } from '@/stores/auth.store';
import { useInboxStore } from '@/stores/inbox.store';
import type { WhatsappTemplateItem } from '@/app/api';

export interface WhatsappTemplateModalProps {
  mode: 'in-thread' | 'outbound';
  channelId?: number | null;
  onClose: () => void;
  onSubmitInThread: (payload: {
    template_name: string;
    language: string;
    body_params: string[];
    consent_source?: string;
  }) => void;
  onSubmitOutbound: (payload: {
    channel_id: number;
    phone_number: string;
    contact_name: string;
    template_name: string;
    language: string;
    body_params: string[];
    consent_source?: string;
  }) => void;
}

export function WhatsappTemplateModal({
  mode,
  channelId,
  onClose,
  onSubmitInThread,
  onSubmitOutbound,
}: WhatsappTemplateModalProps) {
  const { t } = useTranslation();
  const channels = useInboxStore((s) => s.channels);
  const whatsappChannels = channels.filter((c) => c.channel_kind === 'whatsapp_cloud' && c.enabled);

  const [selectedChannelId, setSelectedChannelId] = useState<number | null>(
    channelId ?? whatsappChannels[0]?.id ?? null
  );
  const [phoneNumber, setPhoneNumber] = useState('');
  const [contactName, setContactName] = useState('');
  const [templates, setTemplates] = useState<WhatsappTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedTemplateName, setSelectedTemplateName] = useState('');
  const [bodyParams, setBodyParams] = useState<string[]>([]);
  const [consentSource, setConsentSource] = useState('');

  useEffect(() => {
    if (!selectedChannelId) return;
    let cancelled = false;
    async function loadTemplates(): Promise<void> {
      setLoading(true);
      try {
        const res = await useAuthStore.getState().api.listChannelTemplates(selectedChannelId!);
        if (cancelled) return;
        setTemplates(res.templates);
        const first = res.templates[0];
        setSelectedTemplateName(first?.name ?? '');
        setBodyParams(Array.from({ length: first?.variable_count || 0 }, () => ''));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadTemplates();
    return () => {
      cancelled = true;
    };
  }, [selectedChannelId]);

  const selectedTemplate = templates.find((tpl) => tpl.name === selectedTemplateName) || null;

  const isMarketing = selectedTemplate?.category.toUpperCase() === 'MARKETING';

  const previewText = selectedTemplate
    ? selectedTemplate.body_text.replace(/\{\{(\d+)\}\}/g, (match, num) => {
        const idx = Number(num) - 1;
        return bodyParams[idx] || match;
      })
    : '';

  const canSubmit = Boolean(
    selectedTemplate &&
      (mode === 'in-thread' || (selectedChannelId && phoneNumber.trim().startsWith('+')))
  );

  function handleTemplateSelect(name: string): void {
    setSelectedTemplateName(name);
    const tpl = templates.find((item) => item.name === name);
    setBodyParams(Array.from({ length: tpl?.variable_count || 0 }, () => ''));
  }

  function handleSubmit(): void {
    if (!selectedTemplate || !canSubmit) return;
    const consent = isMarketing && consentSource.trim() ? { consent_source: consentSource.trim() } : {};
    if (mode === 'outbound' && selectedChannelId) {
      onSubmitOutbound({
        channel_id: selectedChannelId,
        phone_number: phoneNumber.trim(),
        contact_name: contactName.trim(),
        template_name: selectedTemplate.name,
        language: selectedTemplate.language,
        body_params: [...bodyParams],
        ...consent,
      });
    } else {
      onSubmitInThread({
        template_name: selectedTemplate.name,
        language: selectedTemplate.language,
        body_params: [...bodyParams],
        ...consent,
      });
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="whatsapp-template-modal"
      ariaLabel={
        mode === 'outbound' ? t('inbox.outboundTemplate') : t('inbox.whatsappTemplateModalTitle')
      }
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-2xl rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <MessageSquareText className="h-4 w-4 text-emerald-600" />
          <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">
            {mode === 'outbound'
              ? t('inbox.outboundTemplate')
              : t('inbox.whatsappTemplateModalTitle')}
          </h3>
        </div>
        <button
          aria-label={t('common.close')}
          type="button"
          className="text-[var(--omni-text-muted)] hover:text-gray-700 cursor-pointer"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="space-y-3">
          {mode === 'outbound' && (
            <>
              <div>
                <label htmlFor="whatsapp-template-channel-label" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
                  {t('inbox.channelLabel')}
                </label>
                <select id="whatsapp-template-channel-label"
                  value={selectedChannelId ?? ''}
                  className="w-full h-9 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                  onChange={(e) => setSelectedChannelId(Number(e.target.value))}
                >
                  {whatsappChannels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="whatsapp-template-recipient-phone-label" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
                  {t('inbox.recipientPhoneLabel')}
                </label>
                <input id="whatsapp-template-recipient-phone-label"
                  value={phoneNumber}
                  type="tel"
                  data-testid="template-phone-input"
                  placeholder="+15550101001"
                  className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
                  onChange={(e) => setPhoneNumber(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="whatsapp-template-name" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
                  {t('inbox.profileFields.name')}
                </label>
                <input id="whatsapp-template-name"
                  value={contactName}
                  type="text"
                  className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
                  onChange={(e) => setContactName(e.target.value)}
                />
              </div>
            </>
          )}

          <div>
            <label htmlFor="whatsapp-template-select-template-label" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('inbox.selectTemplateLabel')}
            </label>
            {loading ? (
              <div className="text-xs text-[var(--omni-text-muted)]">{t('common.loading')}</div>
            ) : (
              <select id="whatsapp-template-select-template-label"
                value={selectedTemplateName}
                data-testid="template-select"
                className="w-full h-9 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                onChange={(e) => handleTemplateSelect(e.target.value)}
              >
                {templates.map((tpl) => (
                  <option key={tpl.name} value={tpl.name}>
                    {tpl.name} ({tpl.language} · {tpl.category})
                  </option>
                ))}
              </select>
            )}
          </div>

          {isMarketing && (
            <div>
              <div className="mb-1 flex items-center gap-1 text-xs font-medium text-[var(--omni-text-secondary)]">
                <label htmlFor="template-consent-source">{t('campaigns.audience.source')}</label>
                <InfoTip text={t('metaSafety.consentHelp')} />
              </div>
              <input
                id="template-consent-source"
                value={consentSource}
                type="text"
                maxLength={64}
                className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
                onChange={(e) => setConsentSource(e.target.value)}
              />
            </div>
          )}

          {bodyParams.length > 0 && (
            <div className="space-y-2 pt-1">
              <div className="text-xs font-semibold text-[var(--omni-text-secondary)]">
                {t('inbox.templateVariablesLabel')}
              </div>
              {bodyParams.map((paramVal, idx) => (
                <div key={`var-${idx + 1}`}>
                  <label htmlFor={`template-var-${idx + 1}`} className="block text-[11px] text-[var(--omni-text-muted)] mb-0.5">
                    {`{{${idx + 1}}}`}
                  </label>
                  <input
                    id={`template-var-${idx + 1}`}
                    value={paramVal}
                    type="text"
                    data-testid={`template-var-${idx + 1}`}
                    className="w-full h-8 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
                    onChange={(e) => {
                      const val = e.target.value;
                      setBodyParams((prev) => prev.map((v, i) => (i === idx ? val : v)));
                    }}
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Live WhatsApp Preview */}
        <div className="rounded-xl bg-[#EFEAE2] p-4 flex flex-col justify-between border border-[var(--omni-border)]">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-900/70 mb-2">
              {t('inbox.templateLivePreview')}
            </div>
            <div
              data-testid="template-live-preview"
              className="rounded-xl bg-white p-3.5 shadow-2xs text-xs text-slate-800 whitespace-pre-wrap leading-relaxed"
            >
              {previewText || t('inbox.noApprovedTemplates')}
            </div>
          </div>
          {selectedTemplate && (
            <div className="mt-3 text-[10.5px] text-slate-600 flex justify-between">
              <span>{selectedTemplate.category}</span>
              <span>{selectedTemplate.language}</span>
            </div>
          )}
        </div>
      </div>

      <div className="px-5 py-3 bg-[#F8FAFC] border-t border-[var(--omni-border)] flex justify-end gap-2">
        <button
          type="button"
          className="h-8 px-3.5 rounded-lg border border-[var(--omni-border)] bg-white text-xs font-medium cursor-pointer"
          onClick={onClose}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          data-testid="btn-send-whatsapp-template"
          disabled={!canSubmit}
          className="h-8 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          onClick={handleSubmit}
        >
          <Send className="h-3.5 w-3.5" />
          <span>{t('inbox.sendTemplateNow')}</span>
        </button>
      </div>
    </Modal>
  );
}
