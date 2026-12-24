import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiAgent, type AiAgentVersion, type AiGateDecision } from '@/app/aiApi';
import { Modal } from '@/components/shared/Modal';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { formatDateTime } from '@/modules/reports/components/reportFormat';
import { useAuthStore } from '@/stores/auth.store';
import { InfoTip } from './AgenticAiParts';
import { gateText } from './format';

/** The failed cases of a decision, with the failed checks of its run once they are read. */
function FailedCases({ agentId, decision }: { agentId: number; decision: AiGateDecision }) {
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const cases = decision.failed_cases ?? [];
  const runId = cases.length > 0 ? decision.eval_run_id : null;

  useEffect(() => {
    let cancelled = false;
    setReasons({});
    if (!runId) return undefined;
    getAiApi()
      .getEvalRun(agentId, runId)
      .then((run) => {
        if (cancelled) return;
        setReasons(
          Object.fromEntries(
            (run.results ?? []).map((result) => [
              result.name,
              result.checks.filter((check) => !check.ok).map((check) => check.detail).join('; '),
            ])
          )
        );
      })
      .catch(() => {
        // The case names stand on their own.
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, runId]);

  if (cases.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1">
      {cases.map((failure) => (
        <li key={failure.name} dir="auto">
          <span className="font-medium">{failure.name}</span>
          {reasons[failure.name] && <span> — {reasons[failure.name]}</span>}
        </li>
      ))}
    </ul>
  );
}

export function GatePanel({
  agentId,
  decision,
  busy,
  onRetry,
  onReload,
}: {
  agentId: number;
  decision: AiGateDecision;
  busy: boolean;
  /** Absent for a stored notice: the draft's own Publish button runs it again. */
  onRetry?: () => void;
  onReload: () => void;
}) {
  const { t, i18n } = useTranslation();
  const waiting = decision.reason_code === 'eval_running';
  return (
    <div
      role={waiting ? 'status' : 'alert'}
      data-testid="gate-panel"
      className={`rounded-[8px] border px-4 py-3 text-sm ${
        waiting
          ? 'border-[var(--omni-border)] bg-white'
          : 'border-red-200 bg-[var(--omni-badge-danger-bg)] text-[var(--omni-danger-dark)]'
      }`}
    >
      <p className="font-semibold">{gateText(i18n.language, decision.messages, decision.message)}</p>
      <FailedCases agentId={agentId} decision={decision} />
      {decision.reason_code === 'draft_conflict' ? (
        <OmniButton variant="secondary" className="mt-3" data-testid="gate-reload" onClick={onReload}>
          {t('agenticAi.enable.reload')}
        </OmniButton>
      ) : (
        onRetry && (
          <OmniButton
            variant="secondary"
            className="mt-3"
            data-testid="gate-retry"
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={onRetry}
          >
            {t('agenticAi.enable.checkAgain')}
          </OmniButton>
        )
      )}
    </div>
  );
}

export function QualityDialog({
  agentId,
  decision,
  busy,
  onCancel,
  onConfirm,
}: {
  agentId: number;
  decision: AiGateDecision;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const [checked, setChecked] = useState(false);
  return (
    <Modal
      open
      onClose={onCancel}
      testId="gate-quality-dialog"
      ariaLabelledBy={titleId}
      overlayClassName="bg-black/45"
      panelClassName="w-full max-w-md rounded-2xl bg-white shadow-xl border border-[#E5E7EB] p-6"
    >
      <h2 id={titleId} className="text-sm font-semibold text-[var(--omni-text-primary)]">
        {gateText(i18n.language, decision.messages, decision.message)}
      </h2>
      <div className="text-sm">
        <FailedCases agentId={agentId} decision={decision} />
      </div>
      <label className="mt-4 flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={checked}
          data-testid="gate-ack"
          onChange={(e) => setChecked(e.target.checked)}
          className="mt-0.5 h-4 w-4"
        />
        <span>{gateText(i18n.language, decision.acknowledgement)}</span>
      </label>
      <div className="mt-5 flex justify-end gap-2">
        <OmniButton variant="secondary" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </OmniButton>
        <OmniButton
          data-testid="gate-confirm"
          disabled={!checked || busy}
          aria-busy={busy || undefined}
          onClick={onConfirm}
        >
          {t('agenticAi.enable.confirm')}
        </OmniButton>
      </div>
    </Modal>
  );
}

/** The draft (publish / discard) and the published versions (roll back). */
export function VersionsCard({
  agent,
  busy,
  onPublish,
  onDiscard,
  onRollback,
}: {
  agent: AiAgent;
  busy: boolean;
  onPublish: () => void;
  onDiscard: () => void;
  onRollback: (version: AiAgentVersion) => void;
}) {
  const { t } = useTranslation();
  const timeZone = useAuthStore((state) => state.activeWorkspace?.timezone);
  const [versions, setVersions] = useState<AiAgentVersion[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    getAiApi()
      .listAgentVersions(agent.id)
      .then((res) => {
        if (!cancelled) setVersions(res.items.filter((v) => v.status === 'published'));
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [agent.id, agent.revision]);

  return (
    <OmniCard data-testid="agent-versions">
      <div className="mb-4 flex items-center gap-1.5">
        <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">
          {t('agenticAi.versions.title')}
        </h2>
        <InfoTip text={t('agenticAi.versions.info')} />
      </div>
      {agent.draft && (
        <div data-testid="agent-draft" className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <OmniBadge tone="neutral">{t('agenticAi.versions.draft', { number: agent.draft.number })}</OmniBadge>
          <OmniButton data-testid="agent-publish" disabled={busy} onClick={onPublish}>
            {t('agenticAi.versions.publish')}
          </OmniButton>
          <OmniButton variant="secondary" data-testid="agent-discard-draft" disabled={busy} onClick={onDiscard}>
            {t('agenticAi.versions.discard')}
          </OmniButton>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-sm text-[var(--omni-danger-dark)]">
          {t('agenticAi.common.loadFailed')}
        </p>
      )}
      <ul className="divide-y divide-[var(--omni-border)] text-sm">
        {versions.map((version) => (
          <li key={version.id} className="flex flex-wrap items-center gap-3 py-2">
            <span className="font-medium">{t('agenticAi.versions.version', { number: version.number })}</span>
            {version.published_at && (
              <span className="tabular-nums text-[var(--omni-text-secondary)]">
                {formatDateTime(version.published_at, timeZone)}
              </span>
            )}
            {version.is_current ? (
              <OmniBadge tone="success">{t('agenticAi.versions.current')}</OmniBadge>
            ) : (
              <OmniButton
                variant="secondary"
                className="ms-auto"
                data-testid={`version-rollback-${version.id}`}
                disabled={busy}
                onClick={() => onRollback(version)}
              >
                {t('agenticAi.versions.rollback')}
              </OmniButton>
            )}
          </li>
        ))}
      </ul>
    </OmniCard>
  );
}
