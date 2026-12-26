import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { AlertCircle, Zap } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AiApiError, getAiApi, type AiTablePreview, type AiTask } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { SwitchField } from '@/design-system/SwitchField';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog, InfoTip } from './AgenticAiParts';
import { ColumnRolesTable } from './ColumnRolesTable';
import { initialSetup, toColumnConfig, type ColumnSetup } from './columnRoles';
import { FileDropZone } from './FileDropZone';
import { isTableFile, issueKey, SOURCE_EXTENSIONS, type IssueKeys } from './format';
import { SyncAnnouncer, TaskProgressBar } from './KnowledgeBaseParts';
import { SourceDetailsFields } from './SourceDetailsFields';
import { validateSourceText, type SourceText, type SourceTextErrors } from './sourceForm';
import { TopKField } from './TopKField';
import { isTaskRunning, useTaskProgress } from './useTaskProgress';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';
import { runErrorText, sayCoded, sayServerError } from './serverMessages';

const DEFAULT_TOP_K = 5;

type FormErrors = SourceTextErrors & Partial<Record<'file' | 'columns', string>>;

const ISSUE_KEYS: Record<keyof SourceText, IssueKeys> = {
  name: {
    required: 'agenticAi.knowledgeBase.form.errors.nameRequired',
    tooLong: 'agenticAi.knowledgeBase.form.errors.nameTooLong',
  },
  description: { tooLong: 'agenticAi.knowledgeBase.form.errors.descriptionTooLong' },
};

/**
 * `/agentic-ai/knowledge-base/new` ("New File Source"). The chosen file decides the flow: a
 * document (PDF, DOCX, TXT, MD) is chunked text; a spreadsheet (CSV, XLSX) is previewed and
 * its columns get Smart Search roles. After "Create source" the page follows the sync task,
 * then returns to the list.
 */
export function NewSourceView() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pushToast = useUiStore((s) => s.pushToast);

  const sectionId = useId();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const descriptionRef = useRef<HTMLTextAreaElement | null>(null);
  const fileButtonRef = useRef<HTMLButtonElement | null>(null);
  const firstRoleRef = useRef<HTMLSelectElement | null>(null);
  /** The preview in flight: a newer file or leaving the page drops and aborts it. */
  const previewRequest = useRef<{ id: number; controller: AbortController } | null>(null);
  const createdId = useRef<number | null>(null);

  const [text, setText] = useState<SourceText>({ name: '', description: '' });
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<AiTablePreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [setup, setSetup] = useState<ColumnSetup>(() => initialSetup([]));
  const [topK, setTopK] = useState(DEFAULT_TOP_K);
  const [agentDesktop, setAgentDesktop] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  /** A spreadsheet makes this a Smart Search source. */
  const smart = file !== null && isTableFile(file.name);

  useEffect(
    () => () => {
      previewRequest.current?.controller.abort();
      previewRequest.current = null;
    },
    []
  );

  const { task, follow } = useTaskProgress((settled: AiTask) => {
    if (settled.status === 'completed') {
      setAnnouncement(t('agenticAi.knowledgeBase.synced'));
      pushToast({ type: 'success', title: t('agenticAi.knowledgeBase.synced') });
      void navigate('/agentic-ai/knowledge-base');
      return;
    }
    setAnnouncement(t('agenticAi.knowledgeBase.syncFailed'));
    pushToast({
      type: 'error',
      title: t('agenticAi.knowledgeBase.syncFailed'),
      message: runErrorText(t, settled),
    });
    void navigate(`/agentic-ai/knowledge-base/${createdId.current}`);
  });

  const dirty = Boolean(text.name.trim() || text.description.trim() || file);
  const blocker = useUnsavedChangesGuard(dirty && !saving && !created);
  const busy = saving || created;

  function hasSearchColumn(next: ColumnSetup): boolean {
    return Object.values(next.roles).includes('search');
  }

  function changeText(field: keyof SourceText, value: string): void {
    const next = { ...text, [field]: value };
    setText(next);
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: validateSourceText(t, next)[field] }));
  }

  async function selectFile(next: File): Promise<void> {
    setFile(next);
    setErrors((prev) => ({ ...prev, file: undefined, columns: undefined }));
    previewRequest.current?.controller.abort();
    setPreview(null);
    if (!isTableFile(next.name)) {
      previewRequest.current = null;
      setPreviewing(false);
      return;
    }
    const request = { id: (previewRequest.current?.id ?? 0) + 1, controller: new AbortController() };
    previewRequest.current = request;
    setPreviewing(true);
    try {
      const table = await getAiApi().previewTable(next, request.controller.signal);
      if (previewRequest.current !== request) return;
      setPreview(table);
      setSetup(initialSetup(table.columns));
    } catch (err) {
      if (previewRequest.current !== request) return;
      setErrors((prev) => ({
        ...prev,
        file: sayServerError(t, err, 'agenticAi.knowledgeBase.form.errors.uploadFailed'),
      }));
    } finally {
      if (previewRequest.current === request) setPreviewing(false);
    }
  }

  /**
   * Server refusals go next to the field they are about: name/description by the 422 field,
   * a 413 or a `file_…` code on the file, any other 422 on a previewed table on the
   * column roles (the file already parsed), and on a document on the file.
   */
  function showServerError(err: unknown): void {
    if (!(err instanceof AiApiError)) {
      setFormError(t('agenticAi.common.saveFailed'));
      return;
    }
    if (err.status === 422 && err.fieldIssues.length > 0) {
      const next: FormErrors = {};
      for (const issue of err.fieldIssues) {
        const field = (['name', 'description'] as const).find((f) => f === issue.field);
        if (field) {
          const key = issueKey(ISSUE_KEYS[field], issue.type);
          next[field] = key ? t(key) : sayCoded(t, { text: issue.message, code: issue.code });
        }
      }
      if (next.name || next.description) {
        setErrors(next);
        (next.name ? nameRef : descriptionRef).current?.focus();
        return;
      }
    }
    const message = sayServerError(t, err, 'agenticAi.common.saveFailed');
    if (err.status === 413 || (err.status === 422 && (!smart || err.code?.startsWith('file_')))) {
      setErrors({ file: message });
      fileButtonRef.current?.focus();
      return;
    }
    if (err.status === 422) {
      setErrors({ columns: message });
      firstRoleRef.current?.focus();
      return;
    }
    setFormError(message);
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (busy || previewing) return;
    const found: FormErrors = validateSourceText(t, text);
    if (!file) found.file = t('agenticAi.knowledgeBase.form.errors.fileRequired');
    // A table that could not be previewed keeps its error on the file field.
    else if (smart && !preview && errors.file) found.file = errors.file;
    if (smart && preview && !hasSearchColumn(setup)) {
      found.columns = t('agenticAi.knowledgeBase.form.errors.searchRequired');
    }
    setErrors(found);
    setFormError(null);
    if (found.name) return nameRef.current?.focus();
    if (found.description) return descriptionRef.current?.focus();
    if (found.file || !file || (smart && !preview)) return fileButtonRef.current?.focus();
    if (found.columns) return firstRoleRef.current?.focus();

    setSaving(true);
    const api = getAiApi();
    const name = text.name.trim();
    const description = text.description.trim();
    try {
      const res =
        smart && preview
          ? await api.createTableSource({
              file,
              name,
              description,
              top_k: topK,
              column_config: toColumnConfig(preview.columns, setup),
              agent_desktop: agentDesktop,
            })
          : await api.createDocumentSource({ file, name, description, agent_desktop: agentDesktop });
      createdId.current = res.id;
      setCreated(true);
      pushToast({ type: 'success', title: t('agenticAi.knowledgeBase.created') });
      follow(res.task);
    } catch (err) {
      showServerError(err);
    } finally {
      setSaving(false);
    }
  }

  const breadcrumbs = [
    { label: t('agenticAi.knowledgeBase.title'), to: '/agentic-ai/knowledge-base' },
    { label: t('agenticAi.knowledgeBase.form.newFileTitle') },
  ];

  return (
    <div data-testid="new-source-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={breadcrumbs}
        badge={
          <>
            {smart && (
              <OmniBadge tone="teal">
                <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('agenticAi.knowledgeBase.smartSearch')}</span>
              </OmniBadge>
            )}
            <InfoTip text={t('agenticAi.knowledgeBase.form.headerInfo')} />
          </>
        }
      />

      <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4" data-testid="source-form">
        {formError && (
          <div
            role="alert"
            data-testid="source-form-error"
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
            <SwitchField
              checked={agentDesktop}
              onChange={setAgentDesktop}
              disabled={busy}
              label={t('agenticAi.knowledgeBase.manage.agentDesktop')}
              info={t('agenticAi.knowledgeBase.manage.agentDesktopInfo')}
              testId="new-source-agent-desktop"
            />
            <FileDropZone
              label={t('agenticAi.knowledgeBase.form.file')}
              info={smart ? t('agenticAi.knowledgeBase.form.tableFileInfo') : undefined}
              accept={SOURCE_EXTENSIONS}
              file={file}
              onSelect={(next) => void selectFile(next)}
              onReject={(message) => setErrors((prev) => ({ ...prev, file: message }))}
              error={errors.file}
              disabled={busy}
              buttonRef={fileButtonRef}
              testId="source-file"
            />
            {previewing && (
              <p role="status" className="text-sm text-[var(--omni-text-secondary)]">
                {t('common.loading')}
              </p>
            )}
          </div>
        </OmniCard>

        {smart && preview && file && (
          <OmniCard aria-labelledby={`${sectionId}-columns`}>
            <div className="mb-4 flex items-center gap-2">
              <h2
                id={`${sectionId}-columns`}
                className="text-base font-semibold text-[var(--omni-text-primary)] break-all"
              >
                {t('agenticAi.knowledgeBase.columns.title', { file: file.name })}
              </h2>
              <InfoTip
                text={`${t('agenticAi.knowledgeBase.columns.assignInfo')} ${t('agenticAi.knowledgeBase.columns.fixedOnCreate')}`}
              />
            </div>
            <div className="mb-5">
              <TopKField value={topK} onChange={setTopK} disabled={busy} />
            </div>
            <ColumnRolesTable
              columns={preview.columns}
              rows={preview.rows}
              setup={setup}
              error={errors.columns}
              firstSelectRef={firstRoleRef}
              onChange={
                busy
                  ? undefined
                  : (next) => {
                      setSetup(next);
                      if (errors.columns && hasSearchColumn(next)) {
                        setErrors((prev) => ({ ...prev, columns: undefined }));
                      }
                    }
              }
            />
          </OmniCard>
        )}

        {task && isTaskRunning(task) && (
          <OmniCard>
            <TaskProgressBar task={task} label={file?.name ?? text.name} testId="source-task-progress" />
          </OmniCard>
        )}

        <div className="flex items-center gap-2.5">
          <OmniButton
            type="submit"
            disabled={busy || previewing}
            aria-busy={saving || undefined}
            data-testid="source-create"
          >
            {saving ? t('agenticAi.common.saving') : t('agenticAi.knowledgeBase.form.create')}
          </OmniButton>
          <OmniButton variant="secondary" onClick={() => void navigate('/agentic-ai/knowledge-base')}>
            {t('common.cancel')}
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
          onCancel={() => blocker.reset()}
          onConfirm={() => blocker.proceed()}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
