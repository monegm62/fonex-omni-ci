import { useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { AlertCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiTask } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { SwitchField } from '@/design-system/SwitchField';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog, FIELD_CLASS, InfoTip, LABEL_CLASS } from './AgenticAiParts';
import { SyncAnnouncer, TaskProgressBar } from './KnowledgeBaseParts';
import { SourceDetailsFields } from './SourceDetailsFields';
import { validateSourceText, type SourceText, type SourceTextErrors } from './sourceForm';
import { isTaskRunning, useTaskProgress } from './useTaskProgress';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';
import { runErrorText, sayServerError } from './serverMessages';

const INPUT_CLASS = `${FIELD_CLASS} h-10 border-[var(--omni-border-input)]`;

/**
 * `/agentic-ai/knowledge-base/new/website` (Phase 11 C6): crawl any public website as a
 * Knowledge Base source (respects robots.txt, same host only, extracts readable text and
 * schema.org Product JSON-LD).
 */
export function NewWebsiteSourceView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);
  const sectionId = useId();
  const urlId = useId();
  const maxPagesId = useId();
  const intervalId = useId();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const descriptionRef = useRef<HTMLTextAreaElement | null>(null);
  const urlRef = useRef<HTMLInputElement | null>(null);
  const createdId = useRef<number | null>(null);

  const [text, setText] = useState<SourceText>({ name: '', description: '' });
  const [url, setUrl] = useState('');
  const [maxPages, setMaxPages] = useState('50');
  const [intervalMinutes, setIntervalMinutes] = useState('1440');
  const [periodicSync, setPeriodicSync] = useState(true);
  const [agentDesktop, setAgentDesktop] = useState(false);
  const [errors, setErrors] = useState<SourceTextErrors & { url?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const { task, follow } = useTaskProgress((settled: AiTask) => {
    const ok = settled.status === 'completed';
    const message = ok ? t('agenticAi.knowledgeBase.synced') : t('agenticAi.knowledgeBase.syncFailed');
    setAnnouncement(message);
    pushToast({
      type: ok ? 'success' : 'error',
      title: message,
      message: ok ? undefined : runErrorText(t, settled),
    });
    void navigate(ok ? '/agentic-ai/knowledge-base' : `/agentic-ai/knowledge-base/${createdId.current}`);
  });

  const dirty = Boolean(text.name.trim() || text.description.trim() || url.trim());
  const blocker = useUnsavedChangesGuard(dirty && !saving && !created);
  const busy = saving || created;

  function changeText(field: keyof SourceText, value: string): void {
    const next = { ...text, [field]: value };
    setText(next);
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: validateSourceText(t, next)[field] }));
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (busy) return;
    const found: SourceTextErrors & { url?: string } = { ...validateSourceText(t, text) };
    const cleanUrl = url.trim();
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
      found.url = t('agenticAi.knowledgeBase.website.urlInvalid');
    }
    setErrors(found);
    setFormError(null);
    if (found.name) return nameRef.current?.focus();
    if (found.description) return descriptionRef.current?.focus();
    if (found.url) return urlRef.current?.focus();

    setSaving(true);
    try {
      const res = await getAiApi().createWebsiteSource({
        name: text.name.trim(),
        description: text.description.trim(),
        url: cleanUrl,
        max_pages: Math.max(1, Math.min(200, Number(maxPages) || 50)),
        sync_interval_minutes: Math.max(60, Math.min(1440, Number(intervalMinutes) || 1440)),
        periodic_sync: periodicSync,
        agent_desktop: agentDesktop,
      });
      createdId.current = res.id;
      setCreated(true);
      pushToast({ type: 'success', title: t('agenticAi.knowledgeBase.created') });
      follow(res.task);
    } catch (err) {
      setFormError(sayServerError(t, err, 'agenticAi.common.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-testid="new-website-source-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={[
          { label: t('agenticAi.knowledgeBase.title'), to: '/agentic-ai/knowledge-base' },
          { label: t('agenticAi.knowledgeBase.website.newTitle') },
        ]}
        badge={<InfoTip text={t('agenticAi.knowledgeBase.website.info')} testId="website-source-info" />}
      />

      <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4" data-testid="website-source-form">
        {formError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[8px] border border-red-200 bg-[var(--omni-badge-danger-bg)] px-4 py-3 text-sm text-[var(--omni-danger-dark)]"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}

        <OmniCard aria-labelledby={`${sectionId}-details`}>
          <h2 id={`${sectionId}-details`} className="mb-5 text-base font-semibold text-[var(--omni-text-primary)]">
            {t('agenticAi.knowledgeBase.manage.detailsTitle')}
          </h2>
          <div className="space-y-5">
            <SourceDetailsFields
              values={text}
              errors={errors}
              onChange={changeText}
              nameRef={nameRef}
              descriptionRef={descriptionRef}
              disabled={busy}
            />

            <div>
              <div className="flex items-center gap-1.5 mb-1.5">
                <label htmlFor={urlId} className={`${LABEL_CLASS} mb-0`}>
                  {t('agenticAi.knowledgeBase.website.urlLabel')}
                </label>
                <InfoTip text={t('agenticAi.knowledgeBase.website.urlInfo')} testId="website-url-info" />
              </div>
              <input
                ref={urlRef}
                id={urlId}
                data-testid="website-source-url"
                type="url"
                dir="ltr"
                placeholder="https://example.com"
                value={url}
                disabled={busy}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (errors.url) setErrors((prev) => ({ ...prev, url: undefined }));
                }}
                className={INPUT_CLASS}
              />
              {errors.url && (
                <p role="alert" className="mt-1 text-xs text-[var(--omni-danger-dark)]">
                  {errors.url}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center gap-1.5 mb-1.5">
                  <label htmlFor={maxPagesId} className={`${LABEL_CLASS} mb-0`}>
                    {t('agenticAi.knowledgeBase.website.maxPages')}
                  </label>
                  <InfoTip text={t('agenticAi.knowledgeBase.website.maxPagesInfo')} />
                </div>
                <input
                  id={maxPagesId}
                  data-testid="website-source-max-pages"
                  type="number"
                  min={1}
                  max={200}
                  value={maxPages}
                  disabled={busy}
                  onChange={(e) => setMaxPages(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label htmlFor={intervalId} className={LABEL_CLASS}>
                  {t('agenticAi.knowledgeBase.website.syncInterval')}
                </label>
                <select
                  id={intervalId}
                  data-testid="website-source-interval"
                  value={intervalMinutes}
                  disabled={busy}
                  onChange={(e) => setIntervalMinutes(e.target.value)}
                  className={INPUT_CLASS}
                >
                  <option value="60">{t('agenticAi.knowledgeBase.website.intervals.hourly')}</option>
                  <option value="360">{t('agenticAi.knowledgeBase.website.intervals.every6h')}</option>
                  <option value="720">{t('agenticAi.knowledgeBase.website.intervals.every12h')}</option>
                  <option value="1440">{t('agenticAi.knowledgeBase.website.intervals.daily')}</option>
                </select>
              </div>
            </div>

            <SwitchField
              checked={periodicSync}
              onChange={setPeriodicSync}
              disabled={busy}
              label={t('agenticAi.knowledgeBase.manage.periodicSync')}
              info={t('agenticAi.knowledgeBase.website.periodicSyncInfo')}
              testId="website-source-periodic"
            />

            <SwitchField
              checked={agentDesktop}
              onChange={setAgentDesktop}
              disabled={busy}
              label={t('agenticAi.knowledgeBase.manage.agentDesktop')}
              info={t('agenticAi.knowledgeBase.manage.agentDesktopInfo')}
              testId="website-source-agent-desktop"
            />
          </div>
        </OmniCard>

        {task && isTaskRunning(task) && (
          <OmniCard>
            <TaskProgressBar task={task} label={text.name} testId="source-task-progress" />
          </OmniCard>
        )}

        <div className="flex items-center gap-2.5">
          <OmniButton type="submit" disabled={busy} aria-busy={saving || undefined} data-testid="source-create">
            {saving ? t('agenticAi.common.saving') : t('agenticAi.knowledgeBase.form.create')}
          </OmniButton>
          <OmniButton
            type="button"
            variant="secondary"
            disabled={saving}
            onClick={() => void navigate('/agentic-ai/knowledge-base')}
          >
            {t('app.cancel')}
          </OmniButton>
        </div>
      </form>

      <SyncAnnouncer message={announcement} />

      {blocker.state === 'blocked' && (
        <ConfirmDialog
          title={t('agenticAi.common.discardTitle')}
          confirmLabel={t('agenticAi.common.discard')}
          cancelLabel={t('agenticAi.common.keepEditing')}
          testId="source-discard-dialog"
          onCancel={() => blocker.reset?.()}
          onConfirm={() => blocker.proceed?.()}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
