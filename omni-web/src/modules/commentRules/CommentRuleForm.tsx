import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '@/design-system/InfoTip';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';
import { commentRulesApi, type CommentRule, type CommentRuleInput, type RuleChannel, type RulePost } from './api';

const EMPTY: CommentRuleInput = {
  name: '',
  enabled: false,
  channel_config_ids: [],
  post_scope: 'all',
  posts: [],
  keywords: [],
  private_message: '',
  buttons: [],
  public_replies: [],
};

// The server's own limit: Omni::CommentRules::PublicReply::MIN_WORDINGS.
const MIN_PUBLIC_REPLIES = 5;
const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);
const INPUT = 'w-full rounded-lg border border-[var(--omni-border)] bg-white px-3 py-2 text-sm';
const BUTTON = 'min-h-9 rounded-lg border border-[var(--omni-border)] px-3 text-sm font-medium cursor-pointer';

interface Props {
  rule: CommentRule | null;
  channels: RuleChannel[];
  onSave: (input: CommentRuleInput) => Promise<void>;
  onCancel: () => void;
}

export function CommentRuleForm({ rule, channels, onSave, onCancel }: Props) {
  const { t } = useTranslation();
  const [form, setForm] = useState<CommentRuleInput>(() => (rule ? { ...rule } : EMPTY));
  const [keywords, setKeywords] = useState(() => (rule?.keywords ?? []).join('\n'));
  const [publicReplies, setPublicReplies] = useState(() => (rule?.public_replies ?? []).join('\n'));
  const [recent, setRecent] = useState<RulePost[]>([]);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState(false);
  const [saving, setSaving] = useState(false);

  const set = (patch: Partial<CommentRuleInput>) => setForm((prev) => ({ ...prev, ...patch }));
  const chosen = channels.filter((c) => form.channel_config_ids.includes(c.id));
  // Meta documents buttons in a private reply for Messenger only.
  const buttonsAllowed = chosen.length > 0 && chosen.every((c) => c.kind === 'facebook_comments');
  const channelKey = form.channel_config_ids.join(',');
  const specific = form.post_scope === 'specific';

  useEffect(() => {
    if (!specific || !channelKey) return;
    let cancelled = false;
    void Promise.all(channelKey.split(',').map((id) => commentRulesApi.posts(Number(id))))
      .then((all) => !cancelled && setRecent(all.flatMap((res) => res.posts)))
      .catch(() => !cancelled && setRecent([]));
    return () => {
      cancelled = true;
    };
  }, [specific, channelKey]);

  const has = (id: string) => form.posts.some((p) => p.post_id === id);
  const togglePost = (post: RulePost) =>
    set({ posts: has(post.post_id) ? form.posts.filter((p) => p.post_id !== post.post_id) : [...form.posts, post] });
  const options = [...form.posts, ...recent.filter((p) => !has(p.post_id))];

  async function addByLink(): Promise<void> {
    setLinkError(false);
    for (const channel of chosen) {
      try {
        const { post } = await commentRulesApi.findPost(channel.id, link);
        if (!has(post.post_id)) set({ posts: [...form.posts, { ...post, permalink: post.permalink || link }] });
        setLink('');
        return;
      } catch {
        // Try the next chosen channel.
      }
    }
    setLinkError(true);
  }

  // A rule saved before this limit keeps its replies until somebody edits them.
  const replies = lines(publicReplies);
  const tooFewReplies =
    replies.length > 0 &&
    replies.join('\n') !== (rule?.public_replies ?? []).join('\n') &&
    new Set(replies.map((text) => text.toLowerCase().replace(/\s+/g, ' '))).size < MIN_PUBLIC_REPLIES;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setSaving(true);
    try {
      await onSave({
        name: form.name,
        enabled: form.enabled,
        channel_config_ids: form.channel_config_ids,
        post_scope: form.post_scope,
        posts: specific ? form.posts : [],
        keywords: lines(keywords),
        private_message: form.private_message,
        buttons: buttonsAllowed ? form.buttons : [],
        public_replies: replies,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      data-testid="comment-rule-form"
      onSubmit={(e) => void submit(e)}
      className="space-y-4 rounded-[12px] border border-[#E5E7EB] bg-white p-5"
    >
      <label className="block space-y-1 text-sm font-medium">
        <span>{t('commentRules.name')}</span>
        <input className={INPUT} required maxLength={100} value={form.name} onChange={(e) => set({ name: e.target.value })} />
      </label>

      <h2 className="text-[15px] font-semibold">{t('commentRules.when')}</h2>
      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{t('commentRules.replyOn')}</legend>
        {channels.map((c) => (
          <label key={c.id} className="flex min-h-9 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.channel_config_ids.includes(c.id)}
              onChange={(e) =>
                set({
                  channel_config_ids: e.target.checked
                    ? [...form.channel_config_ids, c.id]
                    : form.channel_config_ids.filter((id) => id !== c.id),
                })
              }
            />
            {c.name}
          </label>
        ))}
      </fieldset>

      <div className="flex flex-wrap gap-4">
        {(['all', 'specific'] as const).map((scope) => (
          <label key={scope} className="flex min-h-9 items-center gap-2 text-sm">
            <input type="radio" name="post_scope" checked={form.post_scope === scope} onChange={() => set({ post_scope: scope })} />
            {t(scope === 'all' ? 'commentRules.allPosts' : 'commentRules.specificPosts')}
          </label>
        ))}
      </div>

      {specific && (
        <div className="space-y-2">
          <ul className="max-h-48 overflow-auto">
            {options.map((post) => (
              <li key={post.post_id} className="flex min-h-9 items-center gap-2 text-sm">
                <label className="flex min-w-0 flex-1 items-center gap-2">
                  <input type="checkbox" checked={has(post.post_id)} onChange={() => togglePost(post)} />
                  <span className="truncate">{post.text || post.post_id}</span>
                </label>
                {safeAttachmentHref(post.permalink) && (
                  <a
                    className="shrink-0 text-xs text-[var(--omni-primary)] underline"
                    href={safeAttachmentHref(post.permalink) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('commentRules.viewPost')}
                  </a>
                )}
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <input
              className={INPUT}
              type="url"
              dir="ltr"
              aria-label={t('commentRules.postLink')}
              placeholder={t('commentRules.postLink')}
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
            <button type="button" className={BUTTON} disabled={!link} onClick={() => void addByLink()}>
              {t('common.add')}
            </button>
          </div>
          {linkError && <p role="alert" className="text-xs text-red-700">{t('commentRules.postNotFound')}</p>}
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <label htmlFor="rule-keywords">{t('commentRules.keywords')}</label>
          <InfoTip text={t('commentRules.keywordsInfo')} />
        </div>
        <textarea
          id="rule-keywords"
          className={INPUT}
          rows={3}
          placeholder={t('commentRules.anyComment')}
          value={keywords}
          onChange={(e) => setKeywords(e.target.value)}
        />
      </div>

      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <label htmlFor="rule-message">{t('commentRules.privateMessage')}</label>
          <InfoTip text={t('commentRules.messageInfo', { name: '{name}' })} />
        </div>
        <textarea
          id="rule-message"
          className={INPUT}
          rows={4}
          required
          maxLength={buttonsAllowed && form.buttons.length > 0 ? 640 : 2000}
          value={form.private_message}
          onChange={(e) => set({ private_message: e.target.value })}
        />
      </div>

      {buttonsAllowed && (
        <div className="space-y-2">
          {form.buttons.map((button, index) => {
            const edit = (patch: Partial<typeof button>) =>
              set({ buttons: form.buttons.map((b, i) => (i === index ? { ...b, ...patch } : b)) });
            return (
              <div key={index} className="flex gap-2">
                <input
                  className={INPUT}
                  required
                  maxLength={20}
                  aria-label={t('commentRules.buttonTitle')}
                  placeholder={t('commentRules.buttonTitle')}
                  value={button.title}
                  onChange={(e) => edit({ title: e.target.value })}
                />
                <input
                  className={INPUT}
                  required
                  type="url"
                  pattern="https://.*"
                  dir="ltr"
                  aria-label={t('commentRules.buttonLink')}
                  placeholder="https://"
                  value={button.url}
                  onChange={(e) => edit({ url: e.target.value })}
                />
                <button type="button" className={BUTTON} onClick={() => set({ buttons: form.buttons.filter((_, i) => i !== index) })}>
                  {t('common.delete')}
                </button>
              </div>
            );
          })}
          {form.buttons.length < 3 && (
            <button type="button" className={BUTTON} onClick={() => set({ buttons: [...form.buttons, { title: '', url: '' }] })}>
              {t('commentRules.addButton')}
            </button>
          )}
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <label htmlFor="rule-public">{t('commentRules.publicReply')}</label>
          <InfoTip text={t('commentRules.publicReplyInfo')} />
        </div>
        <textarea
          id="rule-public"
          className={INPUT}
          rows={5}
          value={publicReplies}
          aria-invalid={tooFewReplies}
          aria-describedby={tooFewReplies ? 'rule-public-error' : undefined}
          onChange={(e) => setPublicReplies(e.target.value)}
        />
        {tooFewReplies && (
          <p id="rule-public-error" className="text-xs text-[var(--omni-danger)]">
            {t('metaSafety.publicReplyMin')}
          </p>
        )}
      </div>

      <p className="text-sm text-[var(--omni-text-secondary)]">{t('commentRules.oncePerPost')}</p>

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={saving || tooFewReplies || form.channel_config_ids.length === 0 || (specific && form.posts.length === 0)}
          className="min-h-9 rounded-lg bg-[var(--omni-primary)] px-4 text-sm font-semibold text-white disabled:opacity-60 cursor-pointer"
        >
          {t('common.save')}
        </button>
        <button type="button" className={BUTTON} onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
