import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { SwitchField } from '@/design-system/SwitchField';
import { safeAttachmentHref } from '@/modules/inbox/urlSafety';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { CommentRuleForm } from './CommentRuleForm';
import { commentRulesApi, type CommentRule, type CommentRuleInput, type RuleChannel, type RuleRun } from './api';
import { formatDateTime } from '@/lib/dates';
import { LoadFailed } from '@/design-system/LoadFailed';

const BUTTON = 'min-h-9 rounded-lg border border-[var(--omni-border)] px-3 text-sm font-medium cursor-pointer';

/** Auto private replies: the workspace switch, the rules and what they did lately. Admin only. */
export function CommentRulesView() {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const [enabled, setEnabled] = useState(false);
  const [rules, setRules] = useState<CommentRule[]>([]);
  const [channels, setChannels] = useState<RuleChannel[]>([]);
  const [runs, setRuns] = useState<RuleRun[]>([]);
  // undefined: no form; null: a new rule.
  const [editing, setEditing] = useState<CommentRule | null | undefined>(undefined);

  const [loadFailed, setLoadFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const failed = useCallback(
    (error: unknown) =>
      pushToast({ type: 'error', title: error instanceof Error ? error.message : t('common.error') }),
    [pushToast, t]
  );

  const load = useCallback(async () => {
    try {
      const [list, recent] = await Promise.all([commentRulesApi.list(), commentRulesApi.runs()]);
      setEnabled(list.enabled);
      setRules(list.rules);
      setChannels(list.channels);
      setRuns(recent.runs);
      setLoadFailed(false);
      setLoaded(true);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
      await load();
    } catch (error) {
      failed(error);
    }
  }

  async function save(input: CommentRuleInput): Promise<void> {
    await act(async () => {
      if (editing) await commentRulesApi.update(editing.id, input);
      else await commentRulesApi.create(input);
      setEditing(undefined);
    });
  }

  const reasonText = (run: RuleRun) =>
    run.reason ? t(`commentRules.reasons.${run.reason}`) + (run.meta_code ? ` (${run.meta_code})` : '') : '';

  const title = <OmniBreadcrumbCard items={[{ label: t('nav.setup') }, { label: t('commentRules.title') }]} />;
  // Once something was here, a rule may be half typed: then the failure is told above it.
  if (loadFailed && !loaded) {
    return (
      <div className="space-y-5">
        {title}
        <LoadFailed className="omni-card p-6" onRetry={() => void load()} />
      </div>
    );
  }

  return (
    <div data-testid="comment-rules-view" className="space-y-5">
      {title}
      {loadFailed && <LoadFailed className="omni-card p-4" onRetry={() => void load()} />}

      <div className="rounded-[12px] border border-[#E5E7EB] bg-white p-5">
        <SwitchField
          layout="row"
          testId="toggle-comment-rules"
          label={t('commentRules.send')}
          checked={enabled}
          onChange={(next) =>
            void act(() => useAuthStore.getState().api.updateLivechatSettings({ comment_rules_enabled: next }))
          }
        />
      </div>

      {editing === undefined ? (
        <button type="button" data-testid="btn-add-rule" className={BUTTON} onClick={() => setEditing(null)}>
          {t('commentRules.addRule')}
        </button>
      ) : (
        <CommentRuleForm
          key={editing?.id ?? 'new'}
          rule={editing}
          channels={channels}
          onSave={save}
          onCancel={() => setEditing(undefined)}
        />
      )}

      <ul className="space-y-2">
        {rules.map((rule) => (
          <li key={rule.id} data-testid={`comment-rule-${rule.id}`} className="rounded-[12px] border border-[#E5E7EB] bg-white p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <SwitchField
                  label={rule.name}
                  checked={rule.enabled && !rule.paused_reason}
                  // Turning a paused rule on again goes through Off, which clears the pause.
                  onChange={(next) =>
                    void act(async () => {
                      if (next && rule.enabled) await commentRulesApi.update(rule.id, { enabled: false });
                      await commentRulesApi.update(rule.id, { enabled: next });
                    })
                  }
                />
              </div>
              <button type="button" className={BUTTON} onClick={() => setEditing(rule)}>
                {t('common.edit')}
              </button>
              <button
                type="button"
                className={BUTTON}
                onClick={() => {
                  if (window.confirm(t('commentRules.deleteConfirm'))) void act(() => commentRulesApi.remove(rule.id));
                }}
              >
                {t('common.delete')}
              </button>
            </div>
            {rule.paused_reason && (
              <p role="alert" data-testid={`rule-paused-${rule.id}`} className="mt-2 text-sm text-red-700">
                {t('commentRules.paused')}: <bdi>{rule.paused_reason}</bdi> ({rule.paused_code})
              </p>
            )}
            {!rule.paused_reason &&
              (rule.paused_channels ?? []).map((page) => (
                <p key={page.channel_id} role="alert" className="mt-2 text-sm text-red-700">
                  <bdi>{channels.find((channel) => channel.id === page.channel_id)?.name}</bdi>: {t('commentRules.paused')}:{' '}
                  <bdi>{page.reason}</bdi> ({page.code})
                </p>
              ))}
          </li>
        ))}
      </ul>

      <section className="space-y-2">
        <h2 className="text-[15px] font-semibold">{t('commentRules.recentRuns')}</h2>
        <ul data-testid="comment-rule-runs" className="divide-y divide-[#E5E7EB] rounded-[12px] border border-[#E5E7EB] bg-white">
          {runs.map((run) => (
            <li key={run.id} className="flex flex-wrap items-center gap-3 px-4 py-2 text-sm">
              <span className="font-semibold">{t(`commentRules.statuses.${run.status}`)}</span>
              <span className="min-w-0 flex-1 truncate">
                <bdi>{run.commenter_name}</bdi>: <bdi>{run.comment}</bdi>
              </span>
              <span className="text-[var(--omni-text-secondary)]">{reasonText(run)}</span>
              <span>{run.rule_name}</span>
              <time dateTime={run.created_at}>{formatDateTime(run.created_at)}</time>
              {safeAttachmentHref(run.permalink_url) && (
                <a
                  className="text-[var(--omni-primary)] underline"
                  href={safeAttachmentHref(run.permalink_url) ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('commentRules.viewPost')}
                </a>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
