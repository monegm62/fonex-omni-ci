import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AiApiError,
  getAiApi,
  type SimRun,
  type SimScenario,
  type SimScenarioInput,
  type SimVersion,
} from '@/app/aiApi';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog, FIELD_CLASS, FieldError, InfoTip, LABEL_CLASS, SwitchField } from './AgenticAiParts';
import { runErrorText, sayServerError } from './serverMessages';

const POLL_MS = 3000;
const INPUT = `${FIELD_CLASS} h-11 w-full border-[var(--omni-border-input)]`;
const AREA = `${FIELD_CLASS} w-full py-2 border-[var(--omni-border-input)]`;

interface Draft {
  id?: number;
  name: string;
  language: 'ar' | 'en';
  persona: string;
  goal: string;
  facts: string;
  rules: string;
  turns: string;
}

const isOpen = (run: SimRun) => run.status === 'queued' || run.status === 'running';

/** The Simulations tab of an AI Agent: an AI plays the customer before the agent goes live. */
export function SimulationsPanel({ agentId }: { agentId: number }) {
  const { t, i18n } = useTranslation();
  const canWrite = useAuthStore((s) => s.role) === 'admin';
  const pushToast = useUiStore((s) => s.pushToast);
  const ids = useId();
  const [scenarios, setScenarios] = useState<SimScenario[]>([]);
  const [runs, setRuns] = useState<SimRun[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [open, setOpen] = useState(0);
  const [gate, setGate] = useState<boolean | null>(null);
  const [detail, setDetail] = useState<SimRun | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftError, setDraftError] = useState('');
  const [deleting, setDeleting] = useState<SimScenario | null>(null);
  const [version, setVersion] = useState<SimVersion>('draft');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  /** Older pages the person asked for stay under the refreshed first one. */
  const older = useRef<SimRun[]>([]);

  async function load(): Promise<void> {
    try {
      const api = getAiApi();
      const [list, page] = await Promise.all([api.listSimScenarios(agentId), api.listSimRuns(agentId)]);
      if (!alive.current) return;
      setScenarios(list.items);
      const first = new Set(page.items.map((r) => r.id));
      setRuns([...page.items, ...older.current.filter((r) => !first.has(r.id))]);
      if (older.current.length === 0) setNextBefore(page.next_before_id);
      setOpen(page.open);
      setFailed(false);
    } catch {
      if (alive.current) setFailed(true);
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    void load();
    getAiApi()
      .getAiQualitySettings()
      .then((res) => {
        if (alive.current && typeof res.simulation_gate === 'boolean') setGate(res.simulation_gate);
      })
      .catch(() => {
        // Without the settings the switch is not shown.
      });
    return () => {
      alive.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  // Re-read while something waits or runs.
  useEffect(() => {
    if (open === 0) return undefined;
    const timer = window.setTimeout(() => void load(), POLL_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, runs]);

  /** A 409 or 422 says why; anything else is generic. */
  async function act(action: () => Promise<unknown>, done?: string): Promise<boolean> {
    setBusy(true);
    try {
      await action();
      if (done) pushToast({ type: 'success', title: done });
      await load();
      return true;
    } catch (err) {
      const reason = err instanceof AiApiError && (err.status === 409 || err.status === 422);
      pushToast({ type: 'error', title: reason ? sayServerError(t, err, 'aiQuality.saveFailed') : t('aiQuality.saveFailed') });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const run = (scenarioIds?: number[]) =>
    act(() => getAiApi().startSimRuns(agentId, version, scenarioIds), t('aiQuality.sim.queued'));

  async function save(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!draft) return;
    const rules = draft.rules.split('\n').map((r) => r.trim()).filter(Boolean);
    if (!draft.name.trim() || !draft.persona.trim() || !draft.goal.trim() || rules.length === 0) {
      setDraftError(t('aiQuality.sim.required'));
      return;
    }
    const input: SimScenarioInput = {
      name: draft.name.trim(),
      language: draft.language,
      persona: draft.persona.trim(),
      goal: draft.goal.trim(),
      facts: draft.facts.trim(),
      success_rules: rules,
      max_turns: Number(draft.turns),
    };
    if (await act(() => getAiApi().saveSimScenario(agentId, input, draft.id), t('aiQuality.saved'))) {
      setDraft(null);
    }
  }

  async function loadMore(): Promise<void> {
    if (nextBefore === null) return;
    try {
      const page = await getAiApi().listSimRuns(agentId, nextBefore);
      older.current = [...older.current, ...page.items];
      setRuns((prev) => [...prev, ...page.items]);
      setNextBefore(page.next_before_id);
    } catch {
      pushToast({ type: 'error', title: t('aiQuality.sim.loadFailed') });
    }
  }

  async function show(runId: number): Promise<void> {
    try {
      setDetail(await getAiApi().getSimRun(agentId, runId));
    } catch {
      pushToast({ type: 'error', title: t('aiQuality.sim.loadFailed') });
    }
  }

  const edit = (s?: SimScenario) => {
    setDraftError('');
    setDraft({
      id: s?.id,
      name: s?.name ?? '',
      language: s?.language ?? 'ar',
      persona: s?.persona ?? '',
      goal: s?.goal ?? '',
      facts: s?.facts ?? '',
      rules: s?.success_rules.join('\n') ?? '',
      turns: String(s?.max_turns ?? 6),
    });
  };

  const field = (key: 'name' | 'persona' | 'goal' | 'facts' | 'rules', area: boolean, info?: string) => {
    const props = {
      id: `${ids}-${key}`,
      value: draft?.[key] ?? '',
      'data-testid': `sim-${key}`,
      dir: 'auto' as const,
      onChange: (e: { target: { value: string } }) =>
        setDraft((prev) => (prev ? { ...prev, [key]: e.target.value } : prev)),
    };
    return (
      <div>
        <div className="flex items-center gap-1.5">
          <label htmlFor={`${ids}-${key}`} className={LABEL_CLASS}>
            {t(`aiQuality.sim.${key}`)}
          </label>
          {info && <InfoTip text={info} />}
        </div>
        {area ? <textarea {...props} rows={3} className={AREA} /> : <input {...props} className={INPUT} />}
      </div>
    );
  };

  const outcome = (item: SimRun) =>
    item.status === 'completed' ? (
      <OmniBadge tone={item.passed ? 'success' : 'danger'}>
        {t(item.passed ? 'aiQuality.sim.passed' : 'aiQuality.sim.failed')}
      </OmniBadge>
    ) : (
      <OmniBadge tone={item.status === 'failed' ? 'danger' : 'neutral'}>
        {t(`aiQuality.sim.statuses.${item.status}`)}
      </OmniBadge>
    );

  if (loading) {
    return (
      <p role="status" className="py-8 text-center text-sm text-[var(--omni-text-secondary)]">
        {t('common.loading')}
      </p>
    );
  }
  if (failed) {
    return (
      <OmniCard data-testid="sim-load-failed">
        <p role="alert" className="text-sm text-[var(--omni-danger-dark)]">
          {t('aiQuality.sim.loadFailed')}
        </p>
        <OmniButton variant="secondary" className="mt-3" data-testid="sim-retry" onClick={() => void load()}>
          {t('agenticAi.common.retry')}
        </OmniButton>
      </OmniCard>
    );
  }

  return (
    <div className="space-y-4" data-testid="simulations-panel">
      <OmniCard>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold">{t('aiQuality.sim.title')}</h2>
          <InfoTip text={t('aiQuality.sim.info')} />
          {canWrite && (
            <div className="ms-auto flex flex-wrap items-center gap-2">
              <select
                aria-label={t('aiQuality.sim.version')}
                data-testid="sim-version"
                value={version}
                onChange={(e) => setVersion(e.target.value as SimVersion)}
                className={`${FIELD_CLASS} h-9 border-[var(--omni-border-input)]`}
              >
                <option value="draft">{t('aiQuality.sim.draft')}</option>
                <option value="published">{t('aiQuality.sim.published')}</option>
              </select>
              <OmniButton
                variant="secondary"
                disabled={busy}
                data-testid="sim-import"
                onClick={() =>
                  void act(
                    () => getAiApi().importSimPack(agentId, i18n.language.startsWith('en') ? 'en' : 'ar'),
                    t('aiQuality.saved')
                  )
                }
              >
                {t('aiQuality.sim.importPack')}
              </OmniButton>
              <OmniButton variant="secondary" data-testid="sim-add" onClick={() => edit()}>
                {t('aiQuality.sim.add')}
              </OmniButton>
              <OmniButton disabled={busy || scenarios.length === 0} data-testid="sim-run-all" onClick={() => void run()}>
                {t('aiQuality.sim.runAll')}
              </OmniButton>
            </div>
          )}
        </div>

        {canWrite && gate !== null && (
          <SwitchField
            label={t('aiQuality.sim.gate')}
            info={t('aiQuality.sim.gateInfo')}
            testId="sim-gate"
            checked={gate}
            disabled={busy}
            onChange={(next) =>
              void act(async () => {
                const saved = await getAiApi().updateAiQualitySettings({ simulation_gate: next });
                setGate(saved.simulation_gate);
              }, t('aiQuality.saved'))
            }
          />
        )}

        {draft && (
          <form noValidate onSubmit={(e) => void save(e)} className="mb-4 space-y-3" data-testid="sim-form">
            {field('name', false)}
            <div>
              <label htmlFor={`${ids}-language`} className={LABEL_CLASS}>
                {t('aiQuality.sim.language')}
              </label>
              <select
                id={`${ids}-language`}
                data-testid="sim-language"
                value={draft.language}
                onChange={(e) => setDraft({ ...draft, language: e.target.value as 'ar' | 'en' })}
                className={INPUT}
              >
                <option value="ar">{t('aiQuality.sim.arabic')}</option>
                <option value="en">{t('aiQuality.sim.english')}</option>
              </select>
            </div>
            {field('persona', false)}
            {field('goal', true)}
            {field('facts', true)}
            {field('rules', true, t('aiQuality.sim.rulesInfo'))}
            <div>
              <label htmlFor={`${ids}-turns`} className={LABEL_CLASS}>
                {t('aiQuality.sim.turns')}
              </label>
              <input
                id={`${ids}-turns`}
                type="number"
                min={1}
                max={12}
                data-testid="sim-turns"
                value={draft.turns}
                onChange={(e) => setDraft({ ...draft, turns: e.target.value })}
                className={INPUT}
              />
            </div>
            <FieldError id={`${ids}-error`} message={draftError} />
            <div className="flex gap-2">
              <OmniButton type="submit" disabled={busy} data-testid="sim-save">
                {t('aiQuality.save')}
              </OmniButton>
              <OmniButton variant="secondary" data-testid="sim-form-cancel" onClick={() => setDraft(null)}>
                {t('common.cancel')}
              </OmniButton>
            </div>
          </form>
        )}

        {scenarios.length === 0 ? (
          <p className="text-sm text-[var(--omni-text-secondary)]">{t('aiQuality.sim.none')}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {scenarios.map((s) => (
              <li key={s.id} data-testid={`sim-scenario-${s.id}`} className="flex flex-wrap items-center gap-2 py-2">
                <span dir="auto" className="text-sm font-medium">
                  {s.name}
                </span>
                <span dir="auto" className="text-xs text-[var(--omni-text-secondary)]">
                  {s.goal}
                </span>
                {canWrite && (
                  <div className="ms-auto flex gap-2">
                    <OmniButton variant="secondary" disabled={busy} data-testid={`sim-run-${s.id}`} onClick={() => void run([s.id])}>
                      {t('aiQuality.sim.run')}
                    </OmniButton>
                    <OmniButton variant="secondary" data-testid={`sim-edit-${s.id}`} onClick={() => edit(s)}>
                      {t('aiQuality.sim.edit')}
                    </OmniButton>
                    <OmniButton variant="secondary" data-testid={`sim-delete-${s.id}`} onClick={() => setDeleting(s)}>
                      {t('aiQuality.sim.delete')}
                    </OmniButton>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </OmniCard>

      <OmniCard>
        <h2 className="mb-3 text-base font-semibold">{t('aiQuality.sim.runs')}</h2>
        {runs.length === 0 ? (
          <p className="text-sm text-[var(--omni-text-secondary)]">{t('aiQuality.sim.noRuns')}</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {runs.map((item) => (
              <li key={item.id} data-testid={`sim-run-row-${item.id}`} className="flex flex-wrap items-center gap-2 py-2">
                <button
                  type="button"
                  dir="auto"
                  data-testid={`sim-open-${item.id}`}
                  onClick={() => void show(item.id)}
                  className="cursor-pointer text-sm font-medium text-[var(--omni-primary)] underline"
                >
                  {item.scenario.name}
                </button>
                {outcome(item)}
                <span className="text-xs text-[var(--omni-text-secondary)]">
                  {t(`aiQuality.sim.${item.version}`)}
                </span>
                {canWrite && isOpen(item) && (
                  <OmniButton
                    variant="secondary"
                    className="ms-auto"
                    disabled={busy}
                    data-testid={`sim-cancel-${item.id}`}
                    onClick={() => void act(() => getAiApi().cancelSimRun(agentId, item.id))}
                  >
                    {t('common.cancel')}
                  </OmniButton>
                )}
              </li>
            ))}
          </ul>
        )}
        {nextBefore !== null && runs.length > 0 && (
          <OmniButton variant="secondary" className="mt-3" data-testid="sim-more" onClick={() => void loadMore()}>
            {t('aiQuality.loadMore')}
          </OmniButton>
        )}
      </OmniCard>

      {detail && (
        <OmniCard data-testid="sim-detail">
          <div className="mb-3 flex items-center gap-2">
            <h2 dir="auto" className="text-base font-semibold">
              {detail.scenario.name}
            </h2>
            {outcome(detail)}
          </div>
          {detail.error && <p className="mb-2 text-sm text-[var(--omni-danger-dark)]">{runErrorText(t, detail)}</p>}
          <ul className="mb-4 space-y-2 text-sm">
            {(detail.results ?? []).map((r) => (
              <li key={r.rule}>
                <span dir="auto" className="font-medium">
                  {r.rule}
                </span>{' '}
                <OmniBadge tone={r.result === 'met' ? 'success' : 'danger'}>
                  {t(`evaluations.results.${r.result}`)}
                </OmniBadge>
                <p dir="auto" className="text-[var(--omni-text-secondary)]">
                  {t('aiQuality.sim.reason')}: {r.reason}
                </p>
                {r.quote && (
                  <blockquote dir="auto" className="border-s-2 border-[var(--omni-primary)] ps-2 text-xs">
                    {r.quote}
                  </blockquote>
                )}
              </li>
            ))}
          </ul>
          <ol className="space-y-1.5 text-sm">
            {(detail.transcript ?? []).map((m, i) => (
              <li key={i} dir="auto">
                <span className="font-medium">{t(`aiQuality.sim.roles.${m.role}`)}: </span>
                {m.text}
              </li>
            ))}
          </ol>
        </OmniCard>
      )}

      {deleting && (
        <ConfirmDialog
          title={t('aiQuality.sim.deleteTitle')}
          confirmLabel={t('aiQuality.sim.delete')}
          busy={busy}
          testId="sim-delete-dialog"
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            void act(() => getAiApi().deleteSimScenario(agentId, deleting.id)).then(() => setDeleting(null));
          }}
        >
          <p dir="auto">{deleting.name}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
