import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  MessageSquareQuote,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  getAiApi,
  type CriticalFlagStatus,
  type EvaluationCriterionResult,
  type EvaluationDetail,
} from '@/app/aiApi';
import type { WorkspaceMemberOption } from '@/app/api';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { InfoTip } from '@/design-system/InfoTip';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { FIELD_CLASS } from '@/modules/agentic-ai/AgenticAiParts';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';

const RESULT_OPTIONS: EvaluationCriterionResult[] = [
  'met',
  'partly',
  'not_met',
  'na',
  'not_enough_information',
];

// Compact fixed-width select so it sits cleanly beside the criterion name (never stretches full width).
const COMPACT_SELECT_CLASS =
  'h-9 w-44 shrink-0 rounded-[8px] border border-[var(--omni-border-input)] bg-white px-2.5 text-sm text-[var(--omni-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--omni-primary)]/25 focus:border-[var(--omni-primary)]';

export function EvaluationDetailView() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const role = useAuthStore((s) => s.role);
  const currentUser = useAuthStore((s) => s.user);
  const pushToast = useUiStore((s) => s.pushToast);
  const isSupervisor = role === 'supervisor' || role === 'admin';

  const [members, setMembers] = useState<WorkspaceMemberOption[]>([]);
  const [detail, setDetail] = useState<EvaluationDetail | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, EvaluationCriterionResult | ''>>({});
  const [criticalDecisions, setCriticalDecisions] = useState<Record<string, CriticalFlagStatus>>({});
  const [disputeComment, setDisputeComment] = useState('');
  const [resolutionNote, setResolutionNote] = useState('');

  useEffect(() => {
    // B0: /workspace-members requires Supervisor+; agents use their own signed-in profile.
    if (!isSupervisor) return undefined;
    let cancelled = false;
    useAuthStore
      .getState()
      .api.listWorkspaceMembers()
      .then((res) => {
        if (!cancelled) setMembers(res.members ?? []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isSupervisor]);

  const syncForm = (res: EvaluationDetail) => {
    const nextOverrides: Record<string, EvaluationCriterionResult | ''> = {};
    for (const c of res.active_criteria) nextOverrides[c.id] = c.result;
    setOverrides(nextOverrides);
    const nextFlags: Record<string, CriticalFlagStatus> = {};
    for (const f of res.critical_flags) nextFlags[f.rule] = f.status;
    setCriticalDecisions(nextFlags);
  };

  useEffect(() => {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId <= 0) {
      setNotFound(true);
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setLoading(true);
    setNotFound(false);
    getAiApi()
      .getEvaluation(numId, controller.signal)
      .then((res) => {
        setDetail(res);
        syncForm(res);
      })
      .catch(() => {
        if (!controller.signal.aborted) setNotFound(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [id]);

  // E6: a supervisor viewing their OWN evaluation is treated as the employee, not a reviewer.
  const isOwn = Boolean(detail?.is_own);
  const canReview = isSupervisor && !isOwn;

  const employeeName = useMemo(() => {
    if (!detail) return '';
    if (detail.ai_agent_id) return detail.ai_agent_name ?? t('aiQuality.aiAgent');
    if (isOwn || !isSupervisor || currentUser?.id === detail.agent_user_id) {
      return (
        currentUser?.name ||
        currentUser?.email ||
        t('evaluations.employeeFallback', { id: detail.agent_user_id })
      );
    }
    const found = members.find((m) => m.user_id === detail.agent_user_id);
    return found ? found.name || found.email : t('evaluations.employeeFallback', { id: detail.agent_user_id });
  }, [currentUser, detail, isOwn, isSupervisor, members, t]);

  const aiById = useMemo(() => {
    const map = new Map<string, EvaluationCriterionResult | ''>();
    for (const c of detail?.ai_criteria ?? []) map.set(c.id, c.result);
    return map;
  }, [detail]);

  const allSevenFilled = useMemo(() => {
    if (!detail) return false;
    // As many as the rubric has: seven for an employee, five for an AI Agent.
    return detail.active_criteria.every((c) => Boolean(overrides[c.id]));
  }, [detail, overrides]);

  const isDirty = useMemo(() => {
    if (!detail) return false;
    for (const c of detail.active_criteria) {
      if ((overrides[c.id] ?? '') !== c.result) return true;
    }
    for (const f of detail.critical_flags) {
      if ((criticalDecisions[f.rule] ?? f.status) !== f.status) return true;
    }
    return false;
  }, [detail, overrides, criticalDecisions]);

  async function saveReviewInternal(): Promise<EvaluationDetail | null> {
    if (!detail) return null;
    const filledCriteria = Object.entries(overrides)
      .filter(([, result]) => Boolean(result))
      .map(([cid, result]) => ({ id: cid, result: result as EvaluationCriterionResult }));
    const updated = await getAiApi().reviewEvaluation(detail.id, {
      criteria: filledCriteria,
      critical_decisions: Object.entries(criticalDecisions).map(([rule, status]) => ({
        rule,
        status,
      })),
    });
    setDetail(updated);
    syncForm(updated);
    return updated;
  }

  async function saveReview(): Promise<void> {
    if (!detail) return;
    setSaving(true);
    try {
      await saveReviewInternal();
      pushToast({ type: 'success', title: t('evaluations.reviewSavedToast') });
    } catch {
      pushToast({ type: 'error', title: t('evaluations.actionFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  // E2: save unsaved changes first; release ONLY if the save succeeded.
  async function release(): Promise<void> {
    if (!detail) return;
    setSaving(true);
    try {
      if (isDirty) {
        await saveReviewInternal();
      }
      const updated = await getAiApi().releaseEvaluation(detail.id);
      setDetail(updated);
      syncForm(updated);
      pushToast({
        type: 'success',
        title: t(updated.ai_agent_id ? 'aiQuality.releasedToast' : 'evaluations.releasedToast'),
      });
    } catch {
      pushToast({ type: 'error', title: t('evaluations.releaseBlockedToast') });
    } finally {
      setSaving(false);
    }
  }

  async function submitDispute(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!detail || disputeComment.trim().length < 3) return;
    setSaving(true);
    try {
      const updated = await getAiApi().disputeEvaluation(detail.id, disputeComment.trim());
      setDetail(updated);
      setDisputeComment('');
      pushToast({ type: 'success', title: t('evaluations.disputeSubmittedToast') });
    } catch {
      pushToast({ type: 'error', title: t('evaluations.actionFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  async function resolveDispute(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!detail || !resolutionNote.trim()) return;
    setSaving(true);
    try {
      const updated = await getAiApi().resolveEvaluationDispute(detail.id, resolutionNote.trim());
      setDetail(updated);
      setResolutionNote('');
      pushToast({ type: 'success', title: t('evaluations.disputeResolvedToast') });
    } catch {
      pushToast({ type: 'error', title: t('evaluations.actionFailedToast') });
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="p-6 text-sm text-[var(--omni-text-secondary)]">{t('app.loading')}</div>
    );
  }

  if (notFound || !detail) {
    return (
      <div className="space-y-4" data-testid="evaluation-not-found">
        <OmniBreadcrumbCard items={[{ label: t('evaluations.title') }]} />
        <OmniCard>
          <p className="text-sm text-[var(--omni-text-primary)] mb-3">
            {t('evaluations.notFound')}
          </p>
          <Link
            to="/service-desk/evaluations"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--omni-primary)] hover:underline"
          >
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            {t('evaluations.backToList')}
          </Link>
        </OmniCard>
      </div>
    );
  }

  const renderQuotes = (ids: number[]) =>
    ids
      .map((mid) => detail.evidence_quotes[String(mid)])
      .filter(Boolean)
      .map((q) => (
        <blockquote
          key={q.id}
          className="mt-1.5 rounded bg-slate-50 border-s-2 border-[var(--omni-primary)] px-2.5 py-1.5 text-xs text-[var(--omni-text-secondary)]"
        >
          <MessageSquareQuote className="h-3 w-3 inline me-1" aria-hidden="true" />
          {q.content}
        </blockquote>
      ));

  const blind = Boolean(detail.blind_review);

  return (
    <div className="space-y-5" data-testid="evaluation-detail-view">
      <OmniBreadcrumbCard
        items={[
          { label: t('evaluations.title'), to: '/service-desk/evaluations' },
          { label: `${t('evaluations.scorecard')} #${detail.display_id ?? detail.conversation_id}` },
        ]}
      />

      <OmniCard>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                className="text-base font-semibold text-[var(--omni-text-primary)]"
                data-testid="evaluation-employee-name"
              >
                {employeeName}
              </h2>
              <Link
                to={`/service-desk/inbox?conversation=${detail.conversation_id}`}
                data-testid="evaluation-conversation-link"
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--omni-primary)] hover:underline"
              >
                #{detail.display_id ?? detail.conversation_id}
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </Link>
              <OmniBadge tone={detail.status === 'released' ? 'success' : 'warning'}>
                {t(`evaluations.status.${detail.status}`)}
              </OmniBadge>
              {detail.resolution && (
                <span data-testid="evaluation-resolution">
                  <OmniBadge tone={detail.resolution === 'answered' ? 'success' : 'neutral'}>
                    {t(`aiQuality.resolution.${detail.resolution}`)}
                  </OmniBadge>
                </span>
              )}
              {canReview && blind && (
                <span
                  data-testid="blind-review-badge"
                  className="inline-flex items-center gap-1"
                >
                  <OmniBadge tone="warning">{t('evaluations.calibrationBadge')}</OmniBadge>
                  <InfoTip
                    text={t(detail.ai_agent_id ? 'aiQuality.blindBanner' : 'evaluations.blindBanner')}
                    testId="blind-review-info"
                  />
                </span>
              )}
            </div>
            <div className="text-xs text-[var(--omni-text-secondary)]">
              {t('evaluations.rubricLabel', { version: detail.rubric_version })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {!blind && (
              <div className="text-end">
                <div className="text-xs text-[var(--omni-text-secondary)]">
                  {t('evaluations.score')}
                </div>
                <div
                  className="text-2xl font-bold text-[var(--omni-text-primary)]"
                  data-testid="evaluation-effective-score"
                >
                  {detail.effective_score !== null
                    ? `${detail.effective_score}%`
                    : t('evaluations.notEnoughInfo')}
                </div>
              </div>
            )}

            {canReview && (
              <div className="flex flex-wrap gap-2">
                <OmniButton
                  variant="secondary"
                  disabled={saving || (blind && !allSevenFilled)}
                  data-testid="evaluation-save-review-btn"
                  onClick={() => void saveReview()}
                >
                  {t('evaluations.saveReview')}
                </OmniButton>
                {detail.status !== 'released' && (
                  <OmniButton
                    variant="primary"
                    disabled={saving || (blind && !allSevenFilled)}
                    data-testid="evaluation-release-btn"
                    onClick={() => void release()}
                  >
                    {t(detail.ai_agent_id ? 'aiQuality.release' : 'evaluations.release')}
                  </OmniButton>
                )}
              </div>
            )}
          </div>
        </div>
      </OmniCard>

      {detail.critical_flags.length > 0 && (
        <OmniCard data-testid="evaluation-critical-section">
          <div className="flex items-center gap-2 mb-3">
            <AlertTriangle className="h-4 w-4 text-red-600" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[var(--omni-text-primary)]">
              {t('evaluations.criticalTitle')}
            </h3>
          </div>
          <div className="space-y-3">
            {detail.critical_flags.map((flag) => (
              <div
                key={flag.rule}
                className="rounded-lg border border-red-200 bg-red-50/40 p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-[var(--omni-text-primary)]">
                    {t(`evaluations.criticalRules.${flag.rule}`, flag.rule)}
                  </span>
                  {canReview ? (
                    <select
                      aria-label={t(`evaluations.criticalRules.${flag.rule}`, flag.rule)}
                      data-testid={`critical-select-${flag.rule}`}
                      value={criticalDecisions[flag.rule] ?? flag.status}
                      onChange={(e) =>
                        setCriticalDecisions((prev) => ({
                          ...prev,
                          [flag.rule]: e.target.value as CriticalFlagStatus,
                        }))
                      }
                      className={COMPACT_SELECT_CLASS}
                    >
                      <option value="pending_review">{t('evaluations.criticalPending')}</option>
                      <option value="confirmed">{t('evaluations.criticalConfirmed')}</option>
                      <option value="dismissed">{t('evaluations.criticalDismissed')}</option>
                    </select>
                  ) : (
                    <OmniBadge tone="danger">{t('evaluations.criticalConfirmed')}</OmniBadge>
                  )}
                </div>
                {renderQuotes(flag.evidence_message_ids)}
              </div>
            ))}
          </div>
        </OmniCard>
      )}

      <OmniCard data-testid="evaluation-criteria-section">
        <h3 className="text-sm font-semibold text-[var(--omni-text-primary)] mb-3">
          {t('evaluations.criteriaTitle')}
        </h3>
        <div className="divide-y divide-slate-100">
          {detail.active_criteria.map((c) => {
            const aiRes = aiById.get(c.id);
            return (
              <div key={c.id} className="py-3 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-[var(--omni-text-primary)]">
                      {t(`evaluations.criteria.${c.id}`, c.id)}
                    </span>
                    {canReview && !blind && aiRes && (
                      <span data-testid={`ai-comparison-${c.id}`}>
                        <OmniBadge tone="neutral">
                          {t('evaluations.aiLabel')}: {t(`evaluations.results.${aiRes}`)}
                        </OmniBadge>
                      </span>
                    )}
                  </div>
                  {canReview ? (
                    <select
                      aria-label={t(`evaluations.criteria.${c.id}`, c.id)}
                      data-testid={`criterion-select-${c.id}`}
                      value={overrides[c.id] ?? ''}
                      onChange={(e) =>
                        setOverrides((prev) => ({
                          ...prev,
                          [c.id]: e.target.value as EvaluationCriterionResult | '',
                        }))
                      }
                      className={COMPACT_SELECT_CLASS}
                    >
                      {blind && <option value="">{t('evaluations.selectPlaceholder')}</option>}
                      {RESULT_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {t(`evaluations.results.${opt}`)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <OmniBadge
                      tone={
                        c.result === 'met'
                          ? 'success'
                          : c.result === 'not_met'
                            ? 'danger'
                            : c.result === 'partly'
                              ? 'warning'
                              : 'neutral'
                      }
                    >
                      {c.result ? t(`evaluations.results.${c.result}`) : '—'}
                    </OmniBadge>
                  )}
                </div>
                {c.reason && (
                  <p className="text-xs text-[var(--omni-text-secondary)]">{c.reason}</p>
                )}
                {renderQuotes(c.evidence_message_ids)}
              </div>
            );
          })}
        </div>
      </OmniCard>

      {!blind && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <OmniCard data-testid="evaluation-went-well">
            <div className="flex items-center gap-2 mb-3">
              <ThumbsUp className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-[var(--omni-text-primary)]">
                {t('evaluations.wentWell')}
              </h3>
            </div>
            {detail.went_well.length === 0 ? (
              <p className="text-xs text-[var(--omni-text-secondary)]">—</p>
            ) : (
              <ul className="space-y-3">
                {detail.went_well.map((item, idx) => (
                  <li key={idx} className="text-sm text-[var(--omni-text-primary)]">
                    <div>{item.text}</div>
                    {renderQuotes(item.evidence_message_ids)}
                  </li>
                ))}
              </ul>
            )}
          </OmniCard>

          <OmniCard data-testid="evaluation-to-improve">
            <div className="flex items-center gap-2 mb-3">
              <ThumbsDown className="h-4 w-4 text-amber-600" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-[var(--omni-text-primary)]">
                {t('evaluations.toImprove')}
              </h3>
            </div>
            {detail.to_improve.length === 0 ? (
              <p className="text-xs text-[var(--omni-text-secondary)]">—</p>
            ) : (
              <ul className="space-y-3">
                {detail.to_improve.map((item, idx) => (
                  <li key={idx} className="text-sm text-[var(--omni-text-primary)]">
                    <div>{item.text}</div>
                    {item.suggestion && (
                      <div className="text-xs text-[var(--omni-text-secondary)] mt-0.5">
                        {item.suggestion}
                      </div>
                    )}
                    {renderQuotes(item.evidence_message_ids)}
                  </li>
                ))}
              </ul>
            )}
          </OmniCard>
        </div>
      )}

      {(isOwn || detail.dispute_comment) && (
        <OmniCard data-testid="evaluation-dispute-section">
          <div className="flex items-center gap-2 mb-3">
            <CheckCircle2 className="h-4 w-4 text-[var(--omni-primary)]" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-[var(--omni-text-primary)]">
              {t('evaluations.disputeTitle')}
            </h3>
          </div>

          {detail.dispute_comment && (
            <div className="mb-3 rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm text-[var(--omni-text-primary)]">
              <div className="text-xs font-semibold mb-1">
                {detail.dispute_status === 'resolved'
                  ? t('evaluations.disputeResolved')
                  : t('evaluations.disputeOpen')}
              </div>
              <p>{detail.dispute_comment}</p>
              {detail.dispute_resolution_note && (
                <p className="mt-2 text-xs text-[var(--omni-text-secondary)]">
                  {detail.dispute_resolution_note}
                </p>
              )}
            </div>
          )}

          {isOwn && detail.status === 'released' && detail.dispute_status === null && (
            <form className="space-y-3" onSubmit={(e) => void submitDispute(e)}>
              <textarea
                aria-label={t('evaluations.disputePlaceholder')}
                data-testid="evaluation-dispute-input"
                rows={3}
                value={disputeComment}
                onChange={(e) => setDisputeComment(e.target.value)}
                placeholder={t('evaluations.disputePlaceholder')}
                className={`${FIELD_CLASS} py-2 border-[var(--omni-border-input)]`}
              />
              <div className="flex justify-end">
                <OmniButton
                  type="submit"
                  variant="primary"
                  disabled={saving || disputeComment.trim().length < 3}
                  data-testid="evaluation-dispute-submit"
                >
                  {t('evaluations.disputeSubmit')}
                </OmniButton>
              </div>
            </form>
          )}

          {canReview && detail.dispute_status === 'open' && (
            <form className="space-y-3" onSubmit={(e) => void resolveDispute(e)}>
              <textarea
                aria-label={t('evaluations.disputeResolvePlaceholder')}
                data-testid="evaluation-dispute-resolve-input"
                rows={2}
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
                placeholder={t('evaluations.disputeResolvePlaceholder')}
                className={`${FIELD_CLASS} py-2 border-[var(--omni-border-input)]`}
              />
              <div className="flex justify-end">
                <OmniButton
                  type="submit"
                  variant="primary"
                  disabled={saving || !resolutionNote.trim()}
                  data-testid="evaluation-dispute-resolve-btn"
                >
                  {t('evaluations.disputeResolveSubmit')}
                </OmniButton>
              </div>
            </form>
          )}
        </OmniCard>
      )}
    </div>
  );
}
