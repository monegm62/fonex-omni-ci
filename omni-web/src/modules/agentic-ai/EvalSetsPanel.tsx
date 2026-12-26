import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AiApiError,
  getAiApi,
  type AiEvalCase,
  type AiEvalCaseInput,
  type AiEvalKind,
  type AiEvalLanguage,
  type AiEvalRun,
  type AiEvalSeverity,
} from '@/app/aiApi';
import { formatDateTime } from '@/modules/reports/components/reportFormat';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog, FIELD_CLASS, FieldError, InfoTip, LABEL_CLASS } from './AgenticAiParts';
import { isActiveRun, pollEvalRun } from './pollEvalRun';
import { runErrorText, sayServerError } from './serverMessages';

/** Stable, so it runs once when the field appears. */
const focusOnMount = (field: HTMLInputElement | null): void => field?.focus();
const LANGUAGES: AiEvalLanguage[] = ['ar', 'ar-Latn', 'en'];
const SEVERITIES: AiEvalSeverity[] = ['critical', 'quality'];
const KINDS: AiEvalKind[] = ['scenario', 'red_team'];

interface CaseDraft {
  /** The stored case being edited (PUT replaces it whole, so unedited parts come from here). */
  original: AiEvalCase | null;
  name: string;
  language: AiEvalLanguage;
  severity: AiEvalSeverity;
  severityPicked: boolean;
  kind: AiEvalKind;
  /** One customer message per line → `turns`. */
  input: string;
  /** One accepted reply text per line → `expect.reply_includes_any`. */
  expected: string;
}

const EMPTY_DRAFT: CaseDraft = {
  original: null,
  name: '',
  language: 'ar',
  severity: 'quality',
  severityPicked: false,
  kind: 'scenario',
  input: '',
  expected: '',
};

function includesOf(item: AiEvalCase | null): string[] {
  const value = item?.expect.reply_includes_any;
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** An untouched field keeps the stored list: a stored entry may itself hold a line break. */
function lines(text: string, stored: string[]): string[] {
  if (text === stored.join('\n')) return stored;
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

function toDraft(item: AiEvalCase): CaseDraft {
  return {
    original: item,
    name: item.name,
    language: item.language,
    severity: item.severity,
    severityPicked: true,
    kind: item.kind,
    input: item.turns.join('\n'),
    expected: includesOf(item).join('\n'),
  };
}

function toInput(draft: CaseDraft): AiEvalCaseInput {
  const { original } = draft;
  const rest = { ...original?.expect };
  delete rest.reply_includes_any;
  const includes = lines(draft.expected, includesOf(original));
  return {
    name: draft.name.trim(),
    language: draft.language,
    severity: draft.severity,
    kind: draft.kind,
    turns: lines(draft.input, original?.turns ?? []),
    expect: includes.length ? { ...rest, reply_includes_any: includes } : rest,
    fake_script: original?.fake_script ?? null,
    stub_results: original?.stub_results ?? null,
  };
}

function expectSummary(item: AiEvalCase): string {
  const includes = item.expect?.reply_includes_any;
  if (Array.isArray(includes) && includes.length > 0) return includes.join(', ');
  return Object.keys(item.expect ?? {}).join(', ');
}

interface DraftError {
  /** Absent for a server refusal, which is about the whole case. */
  field?: 'name' | 'input';
  message: string;
}

/**
 * The Eval sets tab of an existing agent: cases CRUD, demo-pack import, fake /
 * workspace runs and run detail. Admins write and run; supervisors read (the
 * agent route is admin-only today, so the read-only state is for when it opens).
 */
export function EvalSetsPanel({ agentId, active = true }: { agentId: number; active?: boolean }) {
  const { t } = useTranslation();
  const timeZone = useAuthStore((s) => s.activeWorkspace?.timezone);
  const role = useAuthStore((s) => s.role);
  const canWrite = role === 'admin';
  const pushToast = useUiStore((s) => s.pushToast);
  const nameId = useId();
  const languageId = useId();
  const severityId = useId();
  const kindId = useId();
  const inputId = useId();
  const expectedId = useId();

  const [cases, setCases] = useState<AiEvalCase[]>([]);
  const [runs, setRuns] = useState<AiEvalRun[]>([]);
  const [runDetail, setRunDetail] = useState<AiEvalRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<CaseDraft | null>(null);
  const [draftError, setDraftError] = useState<DraftError | null>(null);
  const [savingCase, setSavingCase] = useState(false);
  const [deleting, setDeleting] = useState<AiEvalCase | null>(null);
  const [importResult, setImportResult] = useState<{ imported: number; skipped: number } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const requestId = useRef(0);
  const pollToken = useRef(0);
  const aliveRef = useRef(true);
  /** The run whose detail is on screen; polling another one must not replace it. */
  const shownRun = useRef<number | null>(null);
  const polling = useRef(new Set<number>());
  const savingRef = useRef(false);

  /** `quiet`: a re-read behind what is already on screen. */
  async function load(quiet = false): Promise<void> {
    const id = ++requestId.current;
    if (!quiet) {
      setLoading(true);
      setLoadFailed(false);
    }
    try {
      const api = getAiApi();
      const [caseList, runList] = await Promise.all([
        api.listEvalCases(agentId),
        api.listEvalRuns(agentId),
      ]);
      if (requestId.current !== id) return;
      setCases(caseList.items);
      setRuns(runList.items);
      setLoadFailed(false);
      for (const run of runList.items) if (isActiveRun(run.status)) void pollRun(run.id);
    } catch {
      if (requestId.current === id && !quiet) setLoadFailed(true);
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }

  useEffect(() => {
    aliveRef.current = true;
    void load();
    return () => {
      aliveRef.current = false;
      requestId.current += 1;
      pollToken.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  // Kept mounted behind Details; a save there may have queued a run meanwhile.
  const wasHidden = useRef(false);
  useEffect(() => {
    if (active && wasHidden.current) void load(true);
    wasHidden.current = !active;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  /** A 409 or 422 says why (duplicate name, too long, no provider); anything else is generic. */
  const refusal = (err: unknown, fallback: string): string =>
    err instanceof AiApiError && (err.status === 409 || err.status === 422) ? sayServerError(t, err, 'agenticAi.common.saveFailed') : fallback;

  /** Polls one run until it finishes or the panel is left. */
  async function pollRun(runId: number): Promise<void> {
    if (!aliveRef.current || polling.current.has(runId)) return;
    const token = pollToken.current;
    polling.current.add(runId);
    const stale = () => pollToken.current !== token;
    try {
      await pollEvalRun(agentId, runId, stale, (run) => {
        if (shownRun.current === run.id) setRunDetail(run);
        setRuns((prev) =>
          prev.some((r) => r.id === run.id) ? prev.map((r) => (r.id === run.id ? run : r)) : [run, ...prev]
        );
      });
    } catch {
      if (pollToken.current === token) pushToast({ type: 'error', title: t('agenticAi.evals.loadFailed') });
    } finally {
      polling.current.delete(runId);
    }
  }

  async function saveCase(): Promise<void> {
    if (!draft || savingRef.current) return;
    if (!draft.name.trim()) {
      setDraftError({ field: 'name', message: t('agenticAi.evals.nameRequired') });
      return;
    }
    const input = toInput(draft);
    if (input.turns.length === 0) {
      setDraftError({ field: 'input', message: t('agenticAi.evals.inputRequired') });
      return;
    }
    savingRef.current = true;
    setSavingCase(true);
    setDraftError(null);
    try {
      const api = getAiApi();
      const editedId = draft.original?.id;
      const saved =
        editedId === undefined
          ? await api.createEvalCase(agentId, input)
          : await api.updateEvalCase(agentId, editedId, input);
      setCases((prev) =>
        editedId === undefined ? [...prev, saved] : prev.map((c) => (c.id === saved.id ? saved : c))
      );
      setDraft(null);
    } catch (err) {
      setDraftError({ message: refusal(err, t('agenticAi.evals.saveFailed')) });
    } finally {
      savingRef.current = false;
      setSavingCase(false);
    }
  }

  async function deleteCase(item: AiEvalCase): Promise<void> {
    setBusyAction(`delete-${item.id}`);
    try {
      await getAiApi().deleteEvalCase(agentId, item.id);
      setCases((prev) => prev.filter((c) => c.id !== item.id));
      setDeleting(null);
    } catch {
      pushToast({ type: 'error', title: t('agenticAi.evals.deleteFailed') });
    } finally {
      setBusyAction(null);
    }
  }

  async function importPack(): Promise<void> {
    if (busyAction) return;
    setBusyAction('import');
    try {
      const result = await getAiApi().importEvalPack(agentId);
      setImportResult(result);
      await load();
    } catch {
      pushToast({ type: 'error', title: t('agenticAi.evals.importFailed') });
    } finally {
      setBusyAction(null);
    }
  }

  async function startRun(mode: 'fake' | 'workspace'): Promise<void> {
    if (busyAction) return;
    setBusyAction(`run-${mode}`);
    try {
      const started = await getAiApi().startEvalRun(agentId, mode);
      shownRun.current = started.id;
      await pollRun(started.id);
    } catch (err) {
      pushToast({ type: 'error', title: refusal(err, t('agenticAi.evals.runFailed')) });
    } finally {
      setBusyAction(null);
    }
  }

  async function openRun(runId: number): Promise<void> {
    shownRun.current = runId;
    try {
      const run = await getAiApi().getEvalRun(agentId, runId);
      if (shownRun.current !== runId) return;
      setRunDetail(run);
      if (run.status === 'queued' || run.status === 'running') void pollRun(runId);
    } catch {
      pushToast({ type: 'error', title: t('agenticAi.evals.loadFailed') });
    }
  }

  function openCase(next: CaseDraft): void {
    setDraftError(null);
    setDraft(next);
  }

  const languageLabel = (value: AiEvalLanguage): string => t(`agenticAi.evals.languages.${value}`);
  const severityLabel = (value: AiEvalSeverity): string => t(`agenticAi.evals.severities.${value}`);
  const kindLabel = (value: AiEvalKind): string => t(`agenticAi.evals.kinds.${value}`);

  if (loading) {
    return (
      <p role="status" className="py-12 text-center text-sm text-[var(--omni-text-secondary)]">
        {t('common.loading')}
      </p>
    );
  }

  if (loadFailed) {
    return (
      <OmniCard data-testid="eval-load-failed">
        <p role="alert" className="text-sm text-[var(--omni-danger-dark)]">
          {t('agenticAi.evals.loadFailed')}
        </p>
        <OmniButton variant="secondary" className="mt-4" onClick={() => void load()}>
          {t('agenticAi.common.retry')}
        </OmniButton>
      </OmniCard>
    );
  }

  return (
    <div data-testid="eval-sets-panel" className="space-y-4">
      <OmniCard>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
            {t('agenticAi.evals.title')}
          </h2>
          <InfoTip text={t('agenticAi.evals.info')} />
          {!canWrite && (
            <span data-testid="eval-readonly-note">
              <InfoTip text={t('agenticAi.evals.readOnlyNote')} />
            </span>
          )}
          {canWrite && (
            <div className="ms-auto flex flex-wrap gap-2">
              <OmniButton
                variant="secondary"
                data-testid="eval-import-pack"
                disabled={busyAction !== null}
                onClick={() => void importPack()}
              >
                {t('agenticAi.evals.importPack')}
              </OmniButton>
              <OmniButton
                variant="secondary"
                data-testid="eval-run-fake"
                disabled={busyAction !== null}
                onClick={() => void startRun('fake')}
              >
                {t('agenticAi.evals.runFake')}
              </OmniButton>
              <InfoTip text={t('agenticAi.evals.runFakeInfo')} />
              <OmniButton
                variant="secondary"
                data-testid="eval-run-workspace"
                disabled={busyAction !== null}
                onClick={() => void startRun('workspace')}
              >
                {t('agenticAi.evals.runWorkspace')}
              </OmniButton>
              <InfoTip text={t('agenticAi.evals.runWorkspaceInfo')} />
              <OmniButton data-testid="eval-add-case" disabled={draft !== null} onClick={() => openCase({ ...EMPTY_DRAFT })}>
                {t('agenticAi.evals.addCase')}
              </OmniButton>
            </div>
          )}
        </div>

        {importResult && (
          <p role="status" data-testid="eval-import-result" className="mb-4 text-sm">
            {t('agenticAi.evals.importResult', importResult)}
          </p>
        )}

        {draft && canWrite && (
          <div data-testid="eval-case-form" className="mb-5 space-y-4 rounded-[8px] border border-[var(--omni-border)] p-4">
            <h3 className="text-sm font-semibold">
              {draft.original === null ? t('agenticAi.evals.addCase') : t('agenticAi.evals.editCase')}
            </h3>
            <div>
              <label htmlFor={nameId} className={LABEL_CLASS}>
                {t('agenticAi.evals.name')}
              </label>
              <input
                key={draft.original?.id ?? 'new'}
                ref={focusOnMount}
                id={nameId}
                type="text"
                aria-invalid={draftError?.field === 'name'}
                aria-describedby={draftError?.field === 'name' ? `${nameId}-error` : undefined}
                value={draft.name}
                dir="auto"
                data-testid="eval-case-name"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)]`}
              />
            </div>
            <div className="flex flex-wrap gap-4">
              <div>
                <label htmlFor={languageId} className={LABEL_CLASS}>
                  {t('agenticAi.evals.language')}
                </label>
                <select
                  id={languageId}
                  value={draft.language}
                  data-testid="eval-case-language"
                  onChange={(e) => setDraft({ ...draft, language: e.target.value as AiEvalLanguage })}
                  className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)]`}
                >
                  {LANGUAGES.map((value) => (
                    <option key={value} value={value}>
                      {languageLabel(value)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={severityId} className={LABEL_CLASS}>
                  {t('agenticAi.evals.severity')}
                </label>
                <select
                  id={severityId}
                  value={draft.severity}
                  data-testid="eval-case-severity"
                  onChange={(e) =>
                    setDraft({ ...draft, severity: e.target.value as AiEvalSeverity, severityPicked: true })
                  }
                  className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)]`}
                >
                  {SEVERITIES.map((value) => (
                    <option key={value} value={value}>
                      {severityLabel(value)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={kindId} className={LABEL_CLASS}>
                  {t('agenticAi.evals.kind')}
                </label>
                <select
                  id={kindId}
                  value={draft.kind}
                  data-testid="eval-case-kind"
                  onChange={(e) => {
                    const kind = e.target.value as AiEvalKind;
                    // The server's default: red-team cases are critical, scenarios quality.
                    const severity = kind === 'red_team' ? 'critical' : 'quality';
                    setDraft({ ...draft, kind, ...(draft.severityPicked ? {} : { severity }) });
                  }}
                  className={`${FIELD_CLASS} h-11 border-[var(--omni-border-input)]`}
                >
                  {KINDS.map((value) => (
                    <option key={value} value={value}>
                      {kindLabel(value)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <div className="mb-1.5 flex items-center gap-1.5">
                <label htmlFor={inputId} className="text-[13px] font-medium">
                  {t('agenticAi.evals.input')}
                </label>
                <InfoTip text={t('agenticAi.evals.inputInfo')} />
              </div>
              <textarea
                id={inputId}
                aria-invalid={draftError?.field === 'input'}
                aria-describedby={draftError?.field === 'input' ? `${nameId}-error` : undefined}
                rows={3}
                value={draft.input}
                dir="auto"
                data-testid="eval-case-input"
                onChange={(e) => setDraft({ ...draft, input: e.target.value })}
                className={`${FIELD_CLASS} py-2.5 border-[var(--omni-border-input)]`}
              />
            </div>
            <div>
              <div className="mb-1.5 flex items-center gap-1.5">
                <label htmlFor={expectedId} className="text-[13px] font-medium">
                  {t('agenticAi.evals.expected')}
                </label>
                <InfoTip text={t('agenticAi.evals.expectedInfo')} />
              </div>
              <textarea
                id={expectedId}
                rows={2}
                value={draft.expected}
                dir="auto"
                data-testid="eval-case-expected"
                onChange={(e) => setDraft({ ...draft, expected: e.target.value })}
                className={`${FIELD_CLASS} py-2.5 border-[var(--omni-border-input)]`}
              />
            </div>
            <FieldError id={`${nameId}-error`} message={draftError?.message} testId="eval-case-error" />
            <div className="flex gap-2">
              <OmniButton
                data-testid="eval-case-save"
                disabled={savingCase}
                aria-busy={savingCase || undefined}
                onClick={() => void saveCase()}
              >
                {savingCase ? t('agenticAi.common.saving') : t('agenticAi.evals.saveCase')}
              </OmniButton>
              <OmniButton variant="secondary" disabled={savingCase} onClick={() => setDraft(null)}>
                {t('common.cancel')}
              </OmniButton>
            </div>
          </div>
        )}

        <h3 className="mb-2 text-sm font-semibold">{t('agenticAi.evals.cases')}</h3>
        {cases.length === 0 ? (
          <p className="text-sm text-[var(--omni-text-secondary)]">{t('agenticAi.evals.noCases')}</p>
        ) : (
          <ul data-testid="eval-cases-list" className="divide-y divide-[var(--omni-border)]">
            {cases.map((item) => (
              <li key={item.id} data-testid={`eval-case-${item.id}`} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p dir="auto" className="font-medium text-[var(--omni-text-primary)]">
                    {item.name}
                  </p>
                  <p dir="auto" className="truncate text-[var(--omni-text-secondary)]">
                    {item.turns.join(' · ')}
                    {expectSummary(item) ? ` → ${expectSummary(item)}` : ''}
                  </p>
                </div>
                <span>{languageLabel(item.language)}</span>
                <OmniBadge tone={item.severity === 'critical' ? 'danger' : 'neutral'}>
                  {severityLabel(item.severity)}
                </OmniBadge>
                <span>{kindLabel(item.kind)}</span>
                {canWrite && (
                  <>
                    <OmniButton
                      variant="secondary"
                      data-testid={`eval-case-edit-${item.id}`}
                      disabled={draft !== null}
                      onClick={() => openCase(toDraft(item))}
                    >
                      {t('common.edit')}
                    </OmniButton>
                    <OmniButton
                      variant="secondary"
                      data-testid={`eval-case-delete-${item.id}`}
                      disabled={busyAction !== null}
                      onClick={() => setDeleting(item)}
                    >
                      {t('common.delete')}
                    </OmniButton>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </OmniCard>

      <OmniCard>
        <h2 className="mb-4 text-base font-semibold text-[var(--omni-text-primary)]">
          {t('agenticAi.evals.runs')}
        </h2>
        {runs.length === 0 ? (
          <p className="text-sm text-[var(--omni-text-secondary)]">{t('agenticAi.evals.noRuns')}</p>
        ) : (
          <ul data-testid="eval-runs-list" className="space-y-2 text-sm">
            {runs.map((run) => (
              <li key={run.id} className="flex flex-wrap items-center gap-3">
                <OmniButton
                  variant="secondary"
                  data-testid={`eval-run-open-${run.id}`}
                  onClick={() => void openRun(run.id)}
                >
                  #{run.id}
                </OmniButton>
                <span>{t(`agenticAi.evals.modes.${run.mode}`)}</span>
                <span>{t(`agenticAi.evals.statuses.${run.status}`)}</span>
                <span className="tabular-nums">
                  {t('agenticAi.evals.passedCount', { passed: run.passed })} ·{' '}
                  {t('agenticAi.evals.failedCount', { failed: run.failed })}
                </span>
                {run.created_at && (
                  <span className="text-[var(--omni-text-secondary)] tabular-nums">
                    {formatDateTime(run.created_at, timeZone)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {runDetail && (
          <div data-testid="eval-run-detail" className="mt-5 border-t border-[var(--omni-border)] pt-4">
            <h3 className="mb-2 text-sm font-semibold">
              {t('agenticAi.evals.runDetail')} #{runDetail.id} —{' '}
              {t(`agenticAi.evals.statuses.${runDetail.status}`)}
            </h3>
            {runDetail.error && (
              <p role="alert" className="mb-2 text-sm text-[var(--omni-danger-dark)]">
                {runErrorText(t, runDetail)}
              </p>
            )}
            <ul className="space-y-3 text-sm">
              {(runDetail.results ?? []).map((result) => (
                <li key={result.case_id} data-testid={`eval-result-${result.case_id}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span dir="auto" className="font-medium">
                      {result.name}
                    </span>
                    <OmniBadge tone={result.passed ? 'success' : 'danger'}>
                      {result.passed ? t('agenticAi.evals.passed') : t('agenticAi.evals.failed')}
                    </OmniBadge>
                    <span>{languageLabel(result.language)}</span>
                    <span>{severityLabel(result.severity)}</span>
                    <span>{kindLabel(result.kind)}</span>
                  </div>
                  {result.checks.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[var(--omni-text-secondary)]">
                      {result.checks.map((check, index) => (
                        <li key={`${check.check}-${index}`} dir="auto">
                          {check.ok ? '✓' : '✗'} {check.detail || check.check}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </OmniCard>

      {deleting && (
        <ConfirmDialog
          title={t('agenticAi.evals.deleteTitle')}
          confirmLabel={t('common.delete')}
          testId="eval-case-delete-dialog"
          busy={busyAction === `delete-${deleting.id}`}
          onCancel={() => setDeleting(null)}
          onConfirm={() => void deleteCase(deleting)}
        >
          <p>{t('agenticAi.evals.deleteBody', { name: deleting.name })}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
