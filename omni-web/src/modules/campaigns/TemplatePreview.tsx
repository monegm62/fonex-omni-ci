import { MessageSquare, Paperclip } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { WhatsappTemplateItem } from '@/app/api';
import { InfoTip } from '@/design-system/InfoTip';
import { bodySegments, headerKind } from './campaignFormat';

interface Props {
  template: WhatsappTemplateItem | null;
  values: string[];
  headerText: string;
  /** An uploaded file has too few columns for the placeholders. */
  unfilled: boolean;
}

const part = (tpl: WhatsappTemplateItem, type: string) =>
  String(tpl.components.find((c) => String(c.type).toUpperCase() === type)?.text ?? '');

export function TemplatePreview({ template, values, headerText, unfilled }: Props) {
  const { t } = useTranslation();
  const variables = template?.body_variables ?? [];
  const note = !template ? null : variables.length === 0 ? 'noVariables' : unfilled ? 'asWritten' : null;
  const header = template ? headerKind(template) : null;

  return (
    <section className="omni-card mb-4 p-4" data-testid="campaign-preview" aria-label={t('campaigns.preview.title')}>
      <h2 className="mb-3 flex items-center gap-1 text-xs uppercase tracking-wide text-[var(--omni-text-secondary)]">
        {t('campaigns.preview.title')}
        {note && <InfoTip text={t(`campaigns.preview.${note}`)} />}
      </h2>
      {!template ? (
        <div className="flex min-h-32 flex-col items-center justify-center gap-2 text-center text-sm text-[var(--omni-text-secondary)]">
          <MessageSquare size={22} aria-hidden="true" />
          <p className="max-w-52">{t('campaigns.preview.empty')}</p>
        </div>
      ) : (
        <div className="rounded-xl bg-[#EFEAE2] p-3">
          <div dir="auto" className="rounded-lg bg-white p-3 text-sm shadow-sm break-words">
            {header === 'TEXT' && (
              <p className="mb-1 font-semibold">
                {headerText ? part(template, 'HEADER').replace(/\{\{[^}]+\}\}/, () => headerText) : part(template, 'HEADER')}
              </p>
            )}
            {header && header !== 'TEXT' && (
              <p className="mb-2 flex h-20 items-center justify-center gap-2 rounded bg-gray-100 text-[var(--omni-text-secondary)]">
                <Paperclip size={16} aria-hidden="true" />
                {t('campaigns.preview.media')}
              </p>
            )}
            <p className="whitespace-pre-wrap">
              {bodySegments(template, values).map((s, i) =>
                s.variable ? (
                  <mark key={i} className="rounded bg-[#FEF0C7] px-0.5">{s.text}</mark>
                ) : (
                  <span key={i}>{s.text}</span>
                )
              )}
            </p>
            {part(template, 'FOOTER') && (
              <p className="mt-2 text-xs text-[var(--omni-text-secondary)]">{part(template, 'FOOTER')}</p>
            )}
          </div>
          {(template.buttons ?? []).map((button, i) => (
            <p key={i} dir="auto" className="mt-1 rounded-lg bg-white py-2 text-center text-sm text-[#026AA2] shadow-sm">
              {button.text}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
