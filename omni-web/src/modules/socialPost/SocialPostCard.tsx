import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';
import { useUiStore } from '@/stores/ui.store';
import { MutedUntil } from './MutedUntil';
import { refusalText, socialPostApi, type SocialPost } from './api';

const BUTTON =
  'min-h-9 rounded-lg border border-[var(--omni-border)] bg-white px-3 text-xs font-medium cursor-pointer disabled:opacity-60';

/** What the comments of this conversation are about, and "Mute post" for whom the server allows it. */
export function SocialPostCard({ conversationId, post: given }: { conversationId: number; post: SocialPost }) {
  const { t } = useTranslation();
  const [post, setPost] = useState(given);
  const [broken, setBroken] = useState(false);
  const [asking, setAsking] = useState(false);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);

  const image = safeAttachmentHref(post.image_url);
  const link = safeAttachmentHref(post.url);

  async function change(work: () => Promise<{ post: SocialPost }>) {
    setBusy(true);
    try {
      setPost((await work()).post);
      setAsking(false);
    } catch (error) {
      useUiStore.getState().pushToast({ type: 'error', title: refusalText(error, t) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      data-testid="social-post-card"
      className="rounded-lg border border-indigo-100 bg-white p-2.5 text-start text-xs text-[var(--omni-text-primary)]"
    >
      <div className="font-semibold">{t(post.ad_id ? 'adSource.ad' : 'adSource.post')}</div>
      {post.ad_title && <bdi className="mt-1 block font-semibold break-words">{post.ad_title}</bdi>}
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
      {post.body && <bdi className="mt-1 block max-h-32 overflow-y-auto whitespace-pre-wrap break-words">{post.body}</bdi>}
      {link && (
        <a
          href={link}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
          className="mt-2 inline-block text-[var(--omni-primary)] underline"
        >
          {t('commentRules.viewPost')}
        </a>
      )}
      {post.muted && <MutedUntil until={post.muted_until} />}
      {post.can_mute && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {post.muted ? (
            <button type="button" className={BUTTON} disabled={busy} onClick={() => void change(() => socialPostApi.unmute(conversationId))}>
              {t('mutedPosts.unmute')}
            </button>
          ) : asking ? (
            <>
              <label className="flex items-center gap-1.5">
                <span>{t('mutedPosts.endDate')}</span>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="min-h-9 rounded-lg border border-[var(--omni-border)] px-2"
                />
              </label>
              <button type="button" className={BUTTON} disabled={busy} onClick={() => void change(() => socialPostApi.mute(conversationId, date))}>
                {t('mutedPosts.mute')}
              </button>
              <button type="button" className={BUTTON} onClick={() => setAsking(false)}>
                {t('common.cancel')}
              </button>
            </>
          ) : (
            <>
              <button type="button" className={BUTTON} onClick={() => setAsking(true)}>
                {t('mutedPosts.mute')}
              </button>
              <InfoTip text={t('mutedPosts.info')} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
