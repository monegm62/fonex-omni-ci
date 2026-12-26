import { useState, type FormEvent } from 'react';
import { Mail, Send, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/shared/Modal';
import { useInboxStore } from '@/stores/inbox.store';

export interface SendEmailModalProps {
  onClose: () => void;
  onSubmit: (payload: {
    channel_id: number;
    to_email: string;
    contact_name: string;
    subject: string;
    body: string;
    cc_emails: string;
    bcc_emails: string;
  }) => void;
}

export function SendEmailModal({ onClose, onSubmit }: SendEmailModalProps) {
  const { t } = useTranslation();
  const channels = useInboxStore((s) => s.channels);
  const emailChannels = channels.filter((c) => c.channel_kind === 'email' && c.enabled);

  const [form, setForm] = useState({
    channel_id: emailChannels[0]?.id ?? 0,
    to_email: '',
    contact_name: '',
    subject: '',
    body: '',
    cc_emails: '',
    bcc_emails: '',
  });

  const canSubmit = Boolean(form.channel_id && form.to_email.includes('@') && form.body.trim());

  function handleSubmit(e: FormEvent): void {
    e.preventDefault();
    if (!canSubmit) return;
    onSubmit({ ...form });
  }

  return (
    <Modal
      open
      onClose={onClose}
      testId="send-email-modal"
      ariaLabel={t('inbox.outboundEmail')}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-lg rounded-2xl bg-white shadow-xl border border-[var(--omni-border)] overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-[var(--omni-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Mail className="h-4 w-4 text-[var(--omni-primary)]" />
          <h3 className="text-sm font-bold text-[var(--omni-text-primary)]">
            {t('inbox.outboundEmail')}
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

      <form className="p-5 space-y-3" onSubmit={handleSubmit}>
        <div>
          <label htmlFor="send-email-channel-label" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.channelLabel')}
          </label>
          <select id="send-email-channel-label"
            value={form.channel_id}
            className="w-full h-9 px-2.5 rounded-lg border border-[var(--omni-border)] text-xs"
            onChange={(e) => setForm((p) => ({ ...p, channel_id: Number(e.target.value) }))}
          >
            {emailChannels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="send-email-to-email-label" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('inbox.toEmailLabel')}
            </label>
            <input id="send-email-to-email-label"
              value={form.to_email}
              type="email"
              required
              data-testid="outbound-email-to"
              placeholder="customer@example.test"
              className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
              onChange={(e) => setForm((p) => ({ ...p, to_email: e.target.value }))}
            />
          </div>
          <div>
            <label htmlFor="send-email-name" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
              {t('inbox.profileFields.name')}
            </label>
            <input id="send-email-name"
              value={form.contact_name}
              type="text"
              className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
              onChange={(e) => setForm((p) => ({ ...p, contact_name: e.target.value }))}
            />
          </div>
        </div>

        <div>
          <label htmlFor="send-email-email-subject-label" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.emailSubjectLabel')}
          </label>
          <input id="send-email-email-subject-label"
            value={form.subject}
            type="text"
            data-testid="outbound-email-subject"
            className="w-full h-9 px-3 rounded-lg border border-[var(--omni-border)] text-xs"
            onChange={(e) => setForm((p) => ({ ...p, subject: e.target.value }))}
          />
        </div>

        <div>
          <label htmlFor="send-email-email-body-label" className="block text-xs font-medium text-[var(--omni-text-secondary)] mb-1">
            {t('inbox.emailBodyLabel')}
          </label>
          <textarea id="send-email-email-body-label"
            value={form.body}
            rows={4}
            required
            data-testid="outbound-email-body"
            className="w-full p-3 rounded-lg border border-[var(--omni-border)] text-xs"
            onChange={(e) => setForm((p) => ({ ...p, body: e.target.value }))}
          />
        </div>

        <div className="pt-2 flex justify-end gap-2">
          <button
            type="button"
            className="h-8 px-3.5 rounded-lg border border-[var(--omni-border)] bg-white text-xs font-medium cursor-pointer"
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            data-testid="btn-send-outbound-email"
            disabled={!canSubmit}
            className="h-8 px-4 rounded-lg bg-[var(--omni-primary)] hover:bg-[var(--omni-primary-dark)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{t('inbox.sendEmailNow')}</span>
          </button>
        </div>
      </form>
    </Modal>
  );
}
