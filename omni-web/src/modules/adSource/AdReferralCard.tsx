import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Megaphone } from 'lucide-react';
import type { AdReferral } from '@/app/api';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';

const kindKey = (ad: AdReferral) => {
  if (ad.source_type === 'post') return 'adSource.post';
  if (ad.source_type === 'link') return 'adSource.link';
  if (ad.platform === 'whatsapp') return 'adSource.clickToWhatsapp';
  return ad.platform === 'messenger' ? 'adSource.messengerAd' : 'adSource.ad';
};

/** The ad a conversation started from. Its texts, picture and link are the ad's: untrusted. */
export function AdReferralCard({ referral }: { referral: AdReferral | null | undefined }) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  if (!referral) return null;

  const image = safeAttachmentHref(referral.image_url);
  const link = safeAttachmentHref(referral.url) ?? safeAttachmentHref(referral.video_url);

  return (
    <div
      data-testid="ad-referral-card"
      className="max-w-sm rounded-xl border border-[var(--omni-border)] bg-white p-3 text-start text-xs text-[var(--omni-text-primary)]"
    >
      <div className="flex items-center gap-1.5 font-semibold">
        <Megaphone className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{t('adSource.started')}</span>
      </div>
      <div className="mt-1 text-[var(--omni-text-muted)]">{t(kindKey(referral))}</div>
      {image && !broken && (
        <img
          src={image}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="mt-2 max-h-40 rounded-lg object-cover"
        />
      )}
      {referral.title && <bdi className="mt-2 block font-semibold break-words">{referral.title}</bdi>}
      {referral.body && <bdi className="mt-1 block whitespace-pre-wrap break-words">{referral.body}</bdi>}
      {(referral.ad_id || referral.ref) && (
        <div className="mt-1 text-[var(--omni-text-muted)]" dir="ltr">
          {referral.ad_id || referral.ref}
        </div>
      )}
      {link && (
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          className="mt-2 inline-block text-[var(--omni-primary)] underline"
        >
          {t('adSource.view')}
        </a>
      )}
    </div>
  );
}
