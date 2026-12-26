import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WhatsappTemplateItem } from '@/app/api';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { useAuthStore } from '@/stores/auth.store';
import { templateKey } from './campaignFormat';
import { inputClass } from './campaignUi';

const CATEGORIES = ['MARKETING', 'UTILITY'];

interface Props {
  channelId: number;
  selected: WhatsappTemplateItem | null;
  onPick: (tpl: WhatsappTemplateItem) => void;
}

/** The approved templates of one number. Mounted again (by key) for another number. */
export function TemplateList({ channelId, selected, onPick }: Props) {
  const { t } = useTranslation();
  const [templates, setTemplates] = useState<WhatsappTemplateItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const alive = useRef(true);

  const load = useCallback(() => {
    setFailed(false);
    useAuthStore
      .getState()
      .api.listChannelTemplates(channelId)
      .then((res) => {
        if (alive.current) setTemplates(res.templates.filter((tpl) => CATEGORIES.includes(tpl.category.toUpperCase())));
      })
      .catch(() => alive.current && setFailed(true));
  }, [channelId]);

  useEffect(() => {
    alive.current = true;
    load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  if (failed) {
    return (
      <div>
        <p role="alert" className="mb-3 text-sm text-[var(--omni-danger-dark)]">{t('campaigns.template.error')}</p>
        <OmniButton variant="secondary" onClick={load}>{t('campaigns.tryAgain')}</OmniButton>
      </div>
    );
  }
  if (!templates) return <p role="status" className="text-sm">{t('campaigns.template.loading')}</p>;
  if (templates.length === 0) return <p className="text-sm">{t('campaigns.template.none')}</p>;

  const needle = query.trim().toLocaleLowerCase();
  const shown = templates.filter((tpl) => tpl.name.toLocaleLowerCase().includes(needle));
  return (
    <>
      <input
        type="search"
        className={inputClass}
        aria-label={t('campaigns.template.search')}
        placeholder={t('campaigns.template.search')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <fieldset className="mt-3">
        <legend className="mb-2 text-sm font-medium">{t('campaigns.template.select')}</legend>
        <div className="max-h-56 overflow-y-auto divide-y divide-[var(--omni-border)] rounded-lg border border-[var(--omni-border)]">
          {shown.map((tpl) => (
            <label key={templateKey(tpl)} className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm hover:bg-[#F9FAFB]">
              <input
                type="radio"
                name="campaign-template"
                checked={selected !== null && templateKey(selected) === templateKey(tpl)}
                onChange={() => onPick(tpl)}
              />
              <span dir="ltr" className="truncate font-medium">{tpl.name}</span>
              <span dir="ltr" className="text-[var(--omni-text-secondary)]">{tpl.language}</span>
              <OmniBadge className="ms-auto" tone="neutral">
                {t(`campaigns.template.${tpl.category.toLowerCase()}`)}
              </OmniBadge>
            </label>
          ))}
          {shown.length === 0 && <p role="status" className="px-3 py-3 text-sm">{t('campaigns.template.noMatch')}</p>}
        </div>
      </fieldset>
    </>
  );
}
