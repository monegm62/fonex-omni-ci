import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';
import { useUiStore } from '@/stores/ui.store';
import { MutedUntil } from './MutedUntil';
import { refusalText, socialPostApi, type MutedPost } from './api';

const INPUT = 'w-full rounded-lg border border-[var(--omni-border)] bg-white px-3 py-2 text-sm';

/** The muted posts of a comment channel, in its settings. */
export function MutedPostsCard({ channelId }: { channelId: number }) {
  const { t } = useTranslation();
  const [posts, setPosts] = useState<MutedPost[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [link, setLink] = useState('');
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);

  const act = useCallback(
    async (work: () => Promise<void>) => {
      setBusy(true);
      try {
        await work();
      } catch (error) {
        useUiStore.getState().pushToast({ type: 'error', title: refusalText(error, t) });
      } finally {
        setBusy(false);
      }
    },
    [t]
  );

  const load = useCallback(
    async (wanted: number) => {
      const found = await socialPostApi.list(channelId, wanted);
      setPosts((before) => (wanted === 1 ? found.posts : [...before, ...found.posts]));
      setMore(found.more);
      setPage(wanted);
    },
    [channelId]
  );

  useEffect(() => {
    void act(() => load(1));
  }, [act, load]);

  function add(event: FormEvent) {
    event.preventDefault();
    void act(async () => {
      await socialPostApi.add(channelId, link.trim(), date);
      setLink('');
      setDate('');
      await load(1);
    });
  }

  return (
    <OmniCard>
      <h2 className="flex items-center gap-1.5 text-base font-semibold">
        {t('mutedPosts.title')}
        <InfoTip text={t('mutedPosts.info')} />
      </h2>
      <form onSubmit={add} className="mt-4 flex flex-wrap items-end gap-3">
        <label className="min-w-60 flex-1 text-sm font-medium">
          <span className="mb-1 block">{t('commentRules.postLink')}</span>
          <input required type="url" dir="ltr" value={link} onChange={(e) => setLink(e.target.value)} className={INPUT} />
        </label>
        <label className="text-sm font-medium">
          <span className="mb-1 block">{t('mutedPosts.endDate')}</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={INPUT} />
        </label>
        <OmniButton type="submit" variant="primary" disabled={busy}>
          {t('mutedPosts.mute')}
        </OmniButton>
      </form>
      <ul className="mt-4 divide-y divide-[var(--omni-border)]">
        {posts.map((post) => {
          const href = safeAttachmentHref(post.url);
          return (
            <li key={post.id} data-testid="muted-post" className="flex items-center justify-between gap-3 py-3 text-sm">
              <div className="min-w-0">
                <bdi className="block break-words">{post.ad_title || post.body?.slice(0, 120) || post.post_id}</bdi>
                {href && (
                  <a href={href} target="_blank" rel="noopener noreferrer" className="text-xs text-[var(--omni-primary)] underline">
                    {t('commentRules.viewPost')}
                  </a>
                )}
                <div className="text-xs">
                  <MutedUntil until={post.muted_until} />
                  <span className="text-[var(--omni-text-muted)]">{t('mutedPosts.skipped', { count: post.skipped_comments })}</span>
                </div>
              </div>
              <OmniButton
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await socialPostApi.remove(channelId, post.id);
                    await load(1);
                  })
                }
              >
                {t('mutedPosts.unmute')}
              </OmniButton>
            </li>
          );
        })}
      </ul>
      {more && (
        <OmniButton variant="secondary" disabled={busy} onClick={() => void act(() => load(page + 1))}>
          {t('mutedPosts.showMore')}
        </OmniButton>
      )}
    </OmniCard>
  );
}
