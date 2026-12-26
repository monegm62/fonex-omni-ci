import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AlertCircle, MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  AiApiError,
  getAiApi,
  type AiAgent,
  type AiAgentInput,
  type AiAgentTool,
  type AiAgentVersion,
  type AiGateDecision,
  type AiSkill,
  type AiSource,
  type AiTeamGraph,
} from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { OmniEmptyState } from '@/design-system/OmniEmptyState';
import { useUiStore } from '@/stores/ui.store';
import { CapabilitySection, ItemPicker, type PickerOption } from './AgentCapabilities';
import { AgentTeamTree } from './AgentTeamTree';
import { GatePanel, QualityDialog, VersionsCard } from './AgentVersioning';
import { EvalSetsPanel } from './EvalSetsPanel';
import { SimulationsPanel } from './SimulationsPanel';
import { AgentToolsSection } from './AgentToolsSection';
import { isActiveRun, pollEvalRun, waitRunPoll } from './pollEvalRun';
import { useProductName } from './useProductName';
import {
  ConfirmDialog,
  FIELD_CLASS,
  FieldError,
  InfoTip,
  LABEL_CLASS,
  LINK_BUTTON_SECONDARY,
  SwitchField,
} from './AgenticAiParts';
import { gateText, issueKey, LIMITS, routeId, type IssueKeys } from './format';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';

/**
 * The reference form has no Description field (and the design's `agents` table none): the
 * description an agent may have from the API is kept as loaded and sent back unchanged.
 */
type TextField = 'name' | 'soul';
type ErrorField = TextField | 'sources' | 'skills' | 'team' | 'tools';

/** The form keeps each tool's name and server for its row; the API takes `AiAgentToolInput`. */
type AgentForm = Omit<AiAgentInput, 'tools'> & { tools: AiAgentTool[] };
type FormErrors = Partial<Record<ErrorField, string>>;

const TEXT_FIELDS: readonly TextField[] = ['name', 'soul'];

/** The error slot of each id list the form edits. */
const ID_FIELD_ERRORS = { skill_ids: 'skills', sub_agent_ids: 'team', source_ids: 'sources' } as const;

/** The form's own words for a server 422 on a text field (same as its checks before saving). */
const ISSUE_KEYS: Record<TextField, IssueKeys> = {
  name: {
    required: 'agenticAi.agents.form.errors.nameRequired',
    tooLong: 'agenticAi.agents.form.errors.nameTooLong',
  },
  soul: {
    required: 'agenticAi.agents.form.errors.soulRequired',
    tooLong: 'agenticAi.agents.form.errors.soulTooLong',
  },
};

/** What the gate answered, and how to ask it again (absent for a stored notice). */
interface GateState {
  decision: AiGateDecision;
  retry?: GateAction;
}

/** `afterRun`: a run was already waited for, so another pending answer is only shown. */
type GateAction = (acknowledge: boolean, afterRun: boolean) => Promise<void>;

/** Answers that come with a queued run worth waiting for. */
const PENDING_RUN = ['eval_running', 'config_changed', 'eval_incomplete'];

const EMPTY_FORM: AgentForm = {
  name: '',
  description: '',
  soul: '',
  is_active: true,
  is_attachment_aware: false,
  skill_ids: [],
  sub_agent_ids: [],
  source_ids: [],
  tools: [],
};

function toForm(agent: AiAgent): AgentForm {
  return {
    name: agent.name,
    description: agent.description ?? '',
    soul: agent.soul,
    is_active: agent.is_active,
    is_attachment_aware: agent.is_attachment_aware,
    skill_ids: [...agent.skill_ids],
    sub_agent_ids: [...agent.sub_agent_ids],
    source_ids: [...agent.source_ids],
    tools: (agent.tools ?? []).map((tool) => ({ ...tool })),
  };
}

function snapshot(form: AgentForm): string {
  return JSON.stringify({
    ...form,
    skill_ids: [...form.skill_ids].sort((a, b) => a - b),
    sub_agent_ids: [...form.sub_agent_ids].sort((a, b) => a - b),
    source_ids: [...form.source_ids].sort((a, b) => a - b),
  });
}

/** The server's copy, except the fields changed since `base` (typed while the request ran). */
function keepTyped(server: AgentForm, typed: AgentForm, base: AgentForm): AgentForm {
  const changed = (Object.keys(server) as Array<keyof AgentForm>).filter(
    (key) => snapshot({ ...base, [key]: typed[key] }) !== snapshot(base)
  );
  return { ...server, ...Object.fromEntries(changed.map((key) => [key, typed[key]])) };
}

/** True when `start` is `target` or hands work to it at any depth (follows saved teams). */
function reaches(children: Map<number, number[]>, start: number, target: number): boolean {
  const seen = new Set<number>();
  const stack = [start];
  while (stack.length > 0) {
    const current = stack.pop() as number;
    if (current === target) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    stack.push(...(children.get(current) ?? []));
  }
  return false;
}

/** `/agentic-ai/agents/new` and `/agentic-ai/agents/:id`: create or update one agent. */
export function AgentFormView() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const params = useParams();
  const isNew = params.id === undefined;
  const agentId = isNew ? null : routeId(params.id);
  /** `/agentic-ai/agents/abc`: nothing to load, the page says "not found". */
  const invalidId = !isNew && agentId === null;
  const pushToast = useUiStore((s) => s.pushToast);

  const nameId = useId();
  const soulId = useId();
  const soulCountId = useId();
  const teamErrorId = useId();
  const skillsErrorId = useId();
  const sourcesErrorId = useId();
  const fieldRefs = {
    name: useRef<HTMLInputElement | null>(null),
    soul: useRef<HTMLTextAreaElement | null>(null),
  };
  const teamRef = useRef<HTMLDivElement | null>(null);
  const skillsRef = useRef<HTMLDivElement | null>(null);
  const sourcesRef = useRef<HTMLDivElement | null>(null);
  const toolsRef = useRef<HTMLDivElement | null>(null);
  const toolsErrorId = useId();
  const product = useProductName();

  const [form, setForm] = useState<AgentForm>(EMPTY_FORM);
  const [baseline, setBaseline] = useState<string>(snapshot(EMPTY_FORM));
  const [savedAgent, setSavedAgent] = useState<AiAgent | null>(null);
  const [team, setTeam] = useState<AiTeamGraph | null>(null);
  const [skills, setSkills] = useState<AiSkill[]>([]);
  const [sources, setSources] = useState<AiSource[]>([]);
  const [agents, setAgents] = useState<AiAgent[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [tab, setTab] = useState<'details' | 'evals' | 'simulations'>('details');
  /** Mounted on the first visit, then only hidden: a half-written case survives. */
  const [evalsOpened, setEvalsOpened] = useState(false);
  const [askReload, setAskReload] = useState(false);
  const [gate, setGate] = useState<GateState | null>(null);
  const [gateBusy, setGateBusy] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);
  const [rollbackTo, setRollbackTo] = useState<AiAgentVersion | null>(null);
  const busyRef = useRef(false);
  const gatePollToken = useRef(0);
  /** The token of the wait in progress, if any (`waitForRun`). */
  const waitingRef = useRef(-1);
  /** A request may answer after the page is left: it must not start polling then. */
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);
  const savedRef = useRef<AiAgent | null>(null);
  savedRef.current = savedAgent;
  const formRef = useRef(form);
  formRef.current = form;

  const dirty = !loading && snapshot(form) !== baseline;
  const blocker = useUnsavedChangesGuard(dirty && !saving);

  useEffect(() => {
    if (invalidId) return undefined;
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadFailed(false);
      setNotFound(false);
      setGate(null);
      const api = getAiApi();
      try {
        const [skillList, sourceList, agentList, agent, graph] = await Promise.all([
          api.listSkills(),
          api.listSources(),
          api.listAgents(),
          agentId !== null ? api.getAgent(agentId) : Promise.resolve(null),
          agentId !== null ? api.getAgentTeam(agentId) : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setSkills(skillList.items);
        setSources(sourceList.items);
        setAgents(agentList.items);
        setTeam(graph);
        setSavedAgent(agent);
        savedRef.current = agent;
        const initial = agent ? toForm(agent) : EMPTY_FORM;
        setForm(initial);
        setBaseline(snapshot(initial));
        void watchDraft(agent);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof AiApiError && err.status === 404) setNotFound(true);
        else setLoadFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
      gatePollToken.current += 1;
    };
    // `watchDraft` is remade each render; only another agent or a reload loads again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, invalidId, reloadKey]);

  const agentNames = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents]);

  const skillOptions: PickerOption[] = useMemo(
    () => skills.map((s) => ({ id: s.id, label: s.name })),
    [skills]
  );

  const sourceOptions: PickerOption[] = useMemo(
    () => sources.map((s) => ({ id: s.id, label: s.name })),
    [sources]
  );

  const teamOptions: PickerOption[] = useMemo(() => {
    const children = new Map(agents.map((a) => [a.id, a.sub_agent_ids]));
    return agents
      .filter((a) => a.id !== agentId)
      .map((a) => ({
        id: a.id,
        label: a.name,
        inactive: !a.is_active,
        disabledReason:
          agentId !== null && !form.sub_agent_ids.includes(a.id) && reaches(children, a.id, agentId)
            ? t('agenticAi.agents.form.wouldLoop')
            : undefined,
      }));
  }, [agents, agentId, form.sub_agent_ids, t]);

  function validate(next: AgentForm): FormErrors {
    const found: FormErrors = {};
    if (!next.name.trim()) found.name = t('agenticAi.agents.form.errors.nameRequired');
    else if (next.name.trim().length > LIMITS.name) found.name = t('agenticAi.agents.form.errors.nameTooLong');
    if (!next.soul.trim()) found.soul = t('agenticAi.agents.form.errors.soulRequired');
    else if (next.soul.length > LIMITS.soul) found.soul = t('agenticAi.agents.form.errors.soulTooLong');
    return found;
  }

  function setText(field: TextField, value: string): void {
    const next = { ...form, [field]: value };
    setForm(next);
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: validate(next)[field] }));
  }

  function revalidate(field: TextField): void {
    setErrors((prev) => ({ ...prev, [field]: validate(form)[field] }));
  }

  function setIds(field: 'skill_ids' | 'sub_agent_ids' | 'source_ids', ids: number[]): void {
    setForm((prev) => ({ ...prev, [field]: ids }));
    setErrors((prev) => ({ ...prev, [ID_FIELD_ERRORS[field]]: undefined }));
  }

  function revealSection(ref: RefObject<HTMLDivElement | null>): void {
    ref.current?.scrollIntoView?.({ block: 'center' });
  }

  /** Server refusals (422) go next to the field they are about. */
  function showServerError(err: unknown): void {
    // The message is on the page: a confirm dialog would cover it.
    setGate((prev) => (prev?.retry && prev.decision.reason_code === 'eval_quality_ack_required' ? null : prev));
    if (!(err instanceof AiApiError)) {
      setFormError(t('agenticAi.common.saveFailed'));
      return;
    }
    if (err.status === 422 && err.fieldIssues.length > 0) {
      const next: FormErrors = {};
      for (const issue of err.fieldIssues) {
        const field = TEXT_FIELDS.find((f) => f === issue.field);
        if (field) {
          const key = issueKey(ISSUE_KEYS[field], issue.type);
          next[field] = key ? t(key) : issue.message;
        } else if (issue.field === 'skill_ids') next.skills = issue.message;
        else if (issue.field === 'source_ids') next.sources = issue.message;
        else if (issue.field === 'tools') next.tools = issue.message;
        else if (issue.field === 'sub_agent_ids') next.team = issue.message;
      }
      if (Object.keys(next).length > 0) {
        setErrors(next);
        const firstInvalid = TEXT_FIELDS.find((f) => next[f]);
        if (firstInvalid) fieldRefs[firstInvalid].current?.focus();
        return;
      }
    }
    if (err.status === 422) {
      const detail = err.message;
      const loop = /Sub-agent (\d+) already delegates back/i.exec(detail);
      if (loop) {
        setErrors({
          team: t('agenticAi.agents.form.errors.teamLoop', {
            name: agentNames.get(Number(loop[1])) ?? `#${loop[1]}`,
          }),
        });
        revealSection(teamRef);
        return;
      }
      if (/own sub-agent/i.test(detail)) {
        setErrors({ team: t('agenticAi.agents.form.errors.selfSubAgent') });
        revealSection(teamRef);
        return;
      }
      if (/Unknown agent ids/i.test(detail)) {
        setErrors({ team: t('agenticAi.agents.form.errors.unknownAgents') });
        revealSection(teamRef);
        return;
      }
      if (/Unknown (MCP tool ids|built-in tool|custom tool ids|function id)/i.test(detail)) {
        setErrors({ tools: t('agenticAi.agents.form.errors.unknownTools') });
        revealSection(toolsRef);
        return;
      }
      if (/Unknown source ids/i.test(detail)) {
        setErrors({ sources: t('agenticAi.agents.form.errors.unknownSources') });
        revealSection(sourcesRef);
        return;
      }
      if (/Unknown skill ids/i.test(detail)) {
        setErrors({ skills: t('agenticAi.agents.form.errors.unknownSkills') });
        revealSection(skillsRef);
        return;
      }
    }
    setFormError(err.message || t('agenticAi.common.saveFailed'));
  }

  function buildPayload(): AiAgentInput {
    return {
      ...form,
      name: form.name.trim(),
      description: form.description.trim(),
      tools: form.tools.map((tool) => ({
        kind: tool.kind,
        builtin_key: tool.builtin_key,
        mcp_tool_id: tool.mcp_tool_id,
        ...(tool.kind === 'custom' ? { custom_tool_id: tool.custom_tool_id ?? null } : {}),
        ...(tool.kind === 'function' ? { function_id: tool.function_id ?? null } : {}),
        hitl: tool.hitl,
        terminal: tool.hitl || tool.terminal,
        ...(tool.customer_params ? { customer_params: tool.customer_params } : {}),
      })),
    };
  }

  /**
   * Takes the server's copy. `keep` leaves unsaved typing alone: what was typed since the form
   * that was sent, or (`true`) since the last saved copy.
   */
  function adopt(agent: AiAgent, keep: AgentForm | boolean = false): void {
    const next = toForm(agent);
    // Read from the ref: a retry that waited for a run holds an old render's `form`.
    const saved = savedRef.current && toForm(savedRef.current);
    const base = keep === true ? saved : keep || null;
    savedRef.current = agent;
    setSavedAgent(agent);
    setBaseline(snapshot(next));
    setForm((prev) => (base ? keepTyped(next, prev, base) : next));
    setAgents((prev) => prev.map((a) => (a.id === agent.id ? agent : a)));
  }

  async function refresh(keep: AgentForm | boolean = false): Promise<AiAgent | null> {
    if (agentId === null) return null;
    const fresh = await getAiApi().getAgent(agentId);
    adopt(fresh, keep);
    return fresh;
  }

  /**
   * Takes a re-read copy, unless that would hide someone else's change behind unsaved edits: then
   * the old revision stays and the next save is refused. A published draft reads the same.
   */
  function adoptReread(fresh: AiAgent): void {
    const saved = savedRef.current;
    // A read that started before a save answered is older than what is on screen.
    if ((fresh.revision ?? 0) < (saved?.revision ?? 0)) return;
    const clean = saved && snapshot(formRef.current) === snapshot(toForm(saved));
    if (saved && (clean || snapshot(toForm(fresh)) === snapshot(toForm(saved)))) adopt(fresh, true);
  }

  /**
   * Shows where the stored draft's tests stand and follows a run still going: after a load, a
   * save that asked nothing of the gate, or a run from the Eval sets tab. Never publishes.
   */
  async function watchDraft(agent: AiAgent | null): Promise<void> {
    if (!agent?.draft?.eval?.run_id) return;
    const { id } = agent;
    const draftId = agent.draft.id;
    const token = ++gatePollToken.current;
    const stale = () => gatePollToken.current !== token || !aliveRef.current;
    let current = agent;
    /** Reads left for the server to publish or say why not, after a run watched here. */
    let rereads = 0;
    try {
      for (;;) {
        const { eval: tests, notice } = current.draft!;
        const runId = tests?.run_id;
        if (!runId) return;
        if (isActiveRun(tests.status)) {
          const message = `${t('agenticAi.evals.tab')}: ${t(`agenticAi.evals.statuses.${tests.status}`)}`;
          setGate({ decision: { reason_code: 'eval_running', message, eval_run_id: runId } });
          if (!(await pollEvalRun(id, runId, stale))) return;
          rereads = 3;
        } else if (notice?.eval_run_id === runId) {
          setGate({ decision: notice });
          return;
        } else {
          if (rereads === 0) break;
          rereads -= 1;
          await waitRunPoll();
          if (stale()) return;
        }
        current = await getAiApi().getAgent(id);
        if (stale()) return;
        adoptReread(current);
        if (!current.draft) {
          if (current.published_version?.id === draftId) {
            pushToast({ type: 'success', title: t('agenticAi.versions.published') });
          }
          break;
        }
      }
      setGate(null);
    } catch {
      if (stale()) return;
      const message = t('agenticAi.evals.loadFailed');
      setGate({ decision: { reason_code: 'eval_incomplete', message } });
    }
  }

  /** Back from the Eval sets tab: a run there may have published the draft. */
  async function resync(): Promise<void> {
    // A run this page is still waiting for brings its own answer.
    if (agentId === null || waitingRef.current === gatePollToken.current) return;
    const token = gatePollToken.current;
    try {
      const fresh = await getAiApi().getAgent(agentId);
      if (gatePollToken.current !== token || !aliveRef.current) return;
      if (fresh.revision !== savedRef.current?.revision) setGate(null);
      adoptReread(fresh);
      await watchDraft(fresh);
    } catch {
      // The next save says if the page is behind.
    }
  }

  /** Waits for a queued run; asks again by itself only when every case could run. */
  async function waitForRun(id: number, decision: AiGateDecision, retry: GateAction): Promise<void> {
    const token = ++gatePollToken.current;
    const runId = decision.eval_run_id as number;
    let finished = false;
    try {
      waitingRef.current = token;
      const run = await pollEvalRun(id, runId, () => gatePollToken.current !== token);
      if (!run) return;
      finished =
        run.status === 'completed' &&
        // A quality case that could not run is the server's call (acknowledgement).
        !(run.results ?? []).some(
          (r) => r.severity !== 'quality' && r.checks.some((check) => check.check === 'error' && !check.ok)
        );
    } catch {
      // The button stays: the gate can be asked again.
      const message = t('agenticAi.evals.loadFailed');
      setGate({ decision: { reason_code: 'eval_incomplete', message, eval_run_id: runId }, retry });
      return;
    } finally {
      if (waitingRef.current === token) waitingRef.current = -1;
    }
    if (finished) {
      await retry(false, true);
    } else {
      const text = t('agenticAi.enable.incomplete');
      setGate({ decision: { reason_code: 'eval_incomplete', message: text, eval_run_id: runId }, retry });
    }
  }

  function showDecision(id: number, decision: AiGateDecision, retry: GateAction, afterRun: boolean): void {
    setGate({ decision, retry });
    if (aliveRef.current && !afterRun && decision.eval_run_id && PENDING_RUN.includes(decision.reason_code)) {
      void waitForRun(id, decision, retry);
    }
  }

  /**
   * True when no draft is left to publish; a failed read answers false. `draftId`: also require
   * that this draft is what got published (another admin may have discarded it).
   */
  async function publishedMeanwhile(draftId?: number): Promise<boolean> {
    try {
      const current = await refresh(true);
      if (!current || current.draft) return false;
      if (draftId !== undefined && current.published_version?.id !== draftId) return false;
    } catch {
      return false;
    }
    setGate(null);
    pushToast({ type: 'success', title: t('agenticAi.versions.published') });
    return true;
  }

  async function publishDraft(acknowledge: boolean, afterRun: boolean): Promise<void> {
    if (agentId === null) return;
    const api = getAiApi();
    try {
      // The server publishes a passing draft by itself: then there is nothing left to ask.
      if (afterRun && (await publishedMeanwhile())) return;
      const published = await api.publishAgentDraft(agentId, {
        acknowledge_quality_failures: acknowledge,
        revision: savedRef.current?.revision,
      });
      gatePollToken.current += 1;
      adopt(published, true);
      setGate(null);
      pushToast({ type: 'success', title: t('agenticAi.versions.published') });
    } catch (err) {
      // The server may have published between our look at the draft and this request
      // (a plain 404: no draft).
      if (afterRun && (await publishedMeanwhile())) return;
      const decision = err instanceof AiApiError ? err.decision : null;
      if (!decision) {
        showServerError(err);
        return;
      }
      showDecision(agentId, decision, publishDraft, afterRun);
    }
  }

  /** The switch alone gates the published version, whatever the draft says. */
  function saveBody(payload: AiAgentInput): Partial<AiAgentInput> {
    const switchOnly =
      savedAgent !== null &&
      payload.is_active !== savedAgent.is_active &&
      snapshot({ ...form, is_active: savedAgent.is_active }) === snapshot(toForm(savedAgent));
    return switchOnly ? { is_active: payload.is_active } : payload;
  }

  /** `keepEdits`: a retry. `sent`: the form the first attempt was made from. */
  async function attemptSave(
    body: Partial<AiAgentInput>,
    {
      acknowledge = false,
      afterRun = false,
      keepEdits = false,
      sent,
    }: { acknowledge?: boolean; afterRun?: boolean; keepEdits?: boolean; sent?: AgentForm } = {}
  ): Promise<void> {
    if (agentId === null) return;
    setSaving(true);
    const api = getAiApi();
    const retry: GateAction = (ack, ran) =>
      attemptSave(body, { acknowledge: ack, afterRun: ran, keepEdits: true });
    // A repeat of a save that had a draft: the server publishes a passing draft by itself and
    // raises the revision, and then only the switch is left to send.
    const draftId = keepEdits ? savedRef.current?.draft?.id : undefined;
    // Read before looking: a draft still there is sent against the revision it was edited from,
    // so someone else's change is still a conflict.
    const revision = savedRef.current?.revision;
    const switchOn = () => attemptSave({ is_active: true }, { acknowledge, afterRun, keepEdits });
    try {
      if (draftId !== undefined && (await publishedMeanwhile(draftId))) return await switchOn();
      const updated = await api.updateAgent(agentId, {
        ...body,
        ...(revision === undefined ? {} : { revision }),
        ...(acknowledge ? { acknowledge_quality_failures: true } : {}),
      });
      adopt(updated, sent ?? keepEdits);
      pushToast({ type: 'success', title: t('agenticAi.agents.updated') });
      if (updated.publish) showDecision(agentId, updated.publish, publishDraft, afterRun);
      else {
        setGate(null);
        void watchDraft(updated);
      }
      try {
        setTeam(await api.getAgentTeam(agentId));
      } catch {
        // The saved agent stands; the team view refreshes on the next visit.
      }
    } catch (err) {
      const decision = err instanceof AiApiError ? err.decision : null;
      if (!decision) {
        showServerError(err);
        void watchDraft(savedRef.current); // the save stopped the watching
        return;
      }
      // The server may have published between our look at the draft and this request.
      const conflict = decision.reason_code === 'draft_conflict';
      if (conflict && draftId !== undefined && (await publishedMeanwhile(draftId))) {
        return await switchOn();
      }
      // Refused to turn on: the other changes are kept and the agent stays off.
      if (decision.reason_code !== 'draft_conflict') {
        try {
          await refresh(sent ?? keepEdits);
        } catch {
          setForm((prev) => ({ ...prev, is_active: false }));
        }
      }
      showDecision(agentId, decision, retry, afterRun);
    } finally {
      setSaving(false);
    }
  }

  async function createAgent(payload: AiAgentInput): Promise<void> {
    setSaving(true);
    try {
      const created = await getAiApi().createAgent(payload);
      pushToast({ type: 'success', title: t('agenticAi.agents.created') });
      if (created.activation) {
        const why = gateText(i18n.language, created.activation.messages, created.activation.message);
        pushToast({ type: 'warning', title: why });
      }
      // Not dirty while saving, so the unsaved-changes guard lets this through.
      void navigate(`/agentic-ai/agents/${created.id}`, { replace: true });
    } catch (err) {
      showServerError(err);
    } finally {
      setSaving(false);
    }
  }

  /** One gate or version request at a time. */
  async function exclusive(action: () => Promise<void>): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setGateBusy(true);
    setFormError(null);
    try {
      await action();
    } catch (err) {
      const decision = err instanceof AiApiError ? err.decision : null;
      if (decision) setGate({ decision });
      else showServerError(err);
    } finally {
      busyRef.current = false;
      setGateBusy(false);
    }
  }

  function reload(): void {
    setGate(null);
    setReloadKey((k) => k + 1);
  }

  async function discardDraft(): Promise<void> {
    if (agentId === null) return;
    await getAiApi().discardAgentDraft(agentId, savedRef.current?.revision);
    gatePollToken.current += 1;
    setGate(null);
    await refresh();
  }

  async function rollback(version: AiAgentVersion): Promise<void> {
    if (agentId === null) return;
    const result = await getAiApi().rollbackAgent(agentId, {
      version_id: version.id,
      revision: savedRef.current?.revision,
    });
    // A run still waited for belongs to the configuration just replaced.
    gatePollToken.current += 1;
    setGate(null);
    adopt(result);
    if (result.dropped.length > 0) {
      const items = result.dropped.join(', ');
      pushToast({ type: 'warning', title: t('agenticAi.versions.dropped', { items }) });
    }
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (busyRef.current) return;
    const found = validate(form);
    setErrors(found);
    setFormError(null);
    const firstInvalid = TEXT_FIELDS.find((field) => found[field]);
    if (firstInvalid) {
      fieldRefs[firstInvalid].current?.focus();
      return;
    }
    busyRef.current = true;
    gatePollToken.current += 1;
    setGate(null);
    try {
      const payload = buildPayload();
      await (agentId === null ? createAgent(payload) : attemptSave(saveBody(payload), { sent: form }));
    } finally {
      busyRef.current = false;
    }
  }

  function openTest(): void {
    if (dirty) {
      pushToast({ type: 'warning', title: t('agenticAi.agents.form.saveFirst') });
      return;
    }
    void navigate(`/agentic-ai/agents/${agentId}/test`);
  }

  const breadcrumbs = [
    { label: t('agenticAi.agents.breadcrumbRoot'), to: '/agentic-ai/agents' },
    { label: isNew ? t('agenticAi.agents.form.createTitle') : (savedAgent?.name ?? '…') },
  ];

  if (loading && !invalidId) {
    return (
      <div className="space-y-4">
        <OmniBreadcrumbCard items={breadcrumbs} />
        <p role="status" className="py-12 text-center text-sm text-[var(--omni-text-secondary)]">
          {t('common.loading')}
        </p>
      </div>
    );
  }

  if (invalidId || notFound || loadFailed) {
    const missing = invalidId || notFound;
    return (
      <div className="space-y-4">
        <OmniBreadcrumbCard items={breadcrumbs} />
        <OmniCard data-testid={missing ? 'agent-not-found' : 'agent-load-failed'}>
          <OmniEmptyState
            title={missing ? t('agenticAi.agents.notFound') : t('agenticAi.common.loadFailed')}
            action={
              missing ? (
                <Link to="/agentic-ai/agents" className={LINK_BUTTON_SECONDARY}>
                  {t('agenticAi.agents.backToList')}
                </Link>
              ) : (
                <OmniButton variant="secondary" onClick={() => setReloadKey((k) => k + 1)}>
                  {t('agenticAi.common.retry')}
                </OmniButton>
              )
            }
          />
        </OmniCard>
      </div>
    );
  }

  const describedBy = (...ids: Array<string | false | undefined>): string | undefined =>
    ids.filter(Boolean).join(' ') || undefined;

  return (
    <div data-testid="agent-form-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={breadcrumbs}
        badge={
          <>
            {savedAgent && (
              <OmniBadge tone={savedAgent.is_active ? 'success' : 'neutral'}>
                {savedAgent.is_active ? t('common.active') : t('common.inactive')}
              </OmniBadge>
            )}
            <InfoTip text={t('agenticAi.agents.form.headerInfo')} />
          </>
        }
        actions={
          isNew ? undefined : (
            <OmniButton variant="secondary" data-testid="agent-open-test" onClick={openTest}>
              <MessageSquare className="h-4 w-4" aria-hidden="true" />
              <span>{t('agenticAi.common.test')}</span>
            </OmniButton>
          )
        }
      />

      {agentId !== null && (
        <div role="tablist" aria-label={t('agenticAi.evals.title')} className="flex gap-2">
          <OmniButton
            variant={tab === 'details' ? 'primary' : 'secondary'}
            role="tab"
            aria-selected={tab === 'details'}
            data-testid="agent-tab-details"
            onClick={() => {
              setTab('details');
              if (tab !== 'details') void resync();
            }}
          >
            {t('agenticAi.evals.detailsTab')}
          </OmniButton>
          <OmniButton
            variant={tab === 'evals' ? 'primary' : 'secondary'}
            role="tab"
            aria-selected={tab === 'evals'}
            data-testid="agent-tab-evals"
            onClick={() => {
              setTab('evals');
              setEvalsOpened(true);
            }}
          >
            {t('agenticAi.evals.tab')}
          </OmniButton>
          <OmniButton
            variant={tab === 'simulations' ? 'primary' : 'secondary'}
            role="tab"
            aria-selected={tab === 'simulations'}
            data-testid="agent-tab-simulations"
            onClick={() => setTab('simulations')}
          >
            {t('aiQuality.sim.tab')}
          </OmniButton>
        </div>
      )}

      {evalsOpened && agentId !== null && (
        <div hidden={tab !== 'evals'}>
          <EvalSetsPanel key={agentId} agentId={agentId} active={tab === 'evals'} />
        </div>
      )}

      {tab === 'simulations' && agentId !== null && <SimulationsPanel key={agentId} agentId={agentId} />}

      {(tab === 'details' || agentId === null) && (
      <form noValidate onSubmit={(e) => void submit(e)} className="space-y-4" data-testid="agent-form">
        {formError && (
          <div
            role="alert"
            data-testid="agent-form-error"
            className="flex items-start gap-2 rounded-[8px] border border-red-200 bg-[var(--omni-badge-danger-bg)] px-4 py-3 text-sm text-[var(--omni-danger-dark)]"
          >
            <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>{formError}</span>
          </div>
        )}

        {/* A new agent's page reloads once created: nothing typed meanwhile would survive. */}
        <fieldset disabled={isNew && saving} className="min-w-0 space-y-4">
        {gate && agentId !== null && !(gate.retry && gate.decision.reason_code === 'eval_quality_ack_required') && (
          <GatePanel
            agentId={agentId}
            decision={gate.decision}
            busy={gateBusy || saving}
            onRetry={gate.retry && (() => void exclusive(() => gate.retry!(false, false)))}
            onReload={() => (dirty ? setAskReload(true) : reload())}
          />
        )}

        <OmniCard aria-labelledby={`${nameId}-identity`}>
          <div className="mb-5 flex items-center gap-2">
            <h2 id={`${nameId}-identity`} className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('agenticAi.agents.form.identityTitle')}
            </h2>
            <InfoTip text={t('agenticAi.agents.form.identityInfo')} />
          </div>

          <div className="space-y-5">
            <div>
              <label htmlFor={nameId} className={LABEL_CLASS}>
                {t('agenticAi.agents.form.name')} <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
              </label>
              <input
                ref={fieldRefs.name}
                id={nameId}
                type="text"
                value={form.name}
                required
                aria-required="true"
                aria-invalid={Boolean(errors.name)}
                aria-describedby={describedBy(errors.name && `${nameId}-error`)}
                placeholder={t('agenticAi.agents.form.namePlaceholder')}
                data-testid="agent-name"
                dir="auto"
                onChange={(e) => setText('name', e.target.value)}
                onBlur={() => revalidate('name')}
                className={`${FIELD_CLASS} h-11 ${errors.name ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
              />
              <FieldError id={`${nameId}-error`} message={errors.name} testId="agent-name-error" />
            </div>

            <div>
              <div className="flex items-center gap-1.5 mb-1.5">
                <label htmlFor={soulId} className="text-[13px] font-medium text-[var(--omni-text-primary)]">
                  {t('agenticAi.agents.form.soul')} <span aria-hidden="true" className="text-[var(--omni-danger)]">*</span>
                </label>
                <InfoTip text={t('agenticAi.agents.form.soulInfo')} />
              </div>
              <textarea
                ref={fieldRefs.soul}
                id={soulId}
                rows={14}
                value={form.soul}
                required
                aria-required="true"
                aria-invalid={Boolean(errors.soul)}
                aria-describedby={describedBy(soulCountId, errors.soul && `${soulId}-error`)}
                placeholder={t('agenticAi.agents.form.soulPlaceholder')}
                data-testid="agent-soul"
                dir="auto"
                spellCheck={false}
                onChange={(e) => setText('soul', e.target.value)}
                onBlur={() => revalidate('soul')}
                className={`${FIELD_CLASS} py-3 text-[14px] leading-relaxed ${errors.soul ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
              />
              <div className="flex items-start justify-between gap-3">
                <FieldError id={`${soulId}-error`} message={errors.soul} testId="agent-soul-error" />
                <p id={soulCountId} className="ms-auto mt-1 text-[12px] text-[var(--omni-text-secondary)] tabular-nums">
                  {t('agenticAi.common.charCount', {
                    used: form.soul.length.toLocaleString(),
                    max: LIMITS.soul.toLocaleString(),
                  })}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-x-10">
              <SwitchField
                label={t('agenticAi.agents.form.active')}
                info={t('agenticAi.agents.form.activeInfo')}
                checked={form.is_active}
                testId="agent-active"
                onChange={(next) => setForm((prev) => ({ ...prev, is_active: next }))}
              />
              <SwitchField
                label={t('agenticAi.agents.form.attachments')}
                info={t('agenticAi.agents.form.attachmentsInfo')}
                checked={form.is_attachment_aware}
                testId="agent-attachments"
                onChange={(next) => setForm((prev) => ({ ...prev, is_attachment_aware: next }))}
              />
            </div>
          </div>
        </OmniCard>

        <OmniCard aria-labelledby={`${nameId}-capabilities`}>
          <div className="mb-5 flex items-center gap-2">
            <h2 id={`${nameId}-capabilities`} className="text-base font-semibold text-[var(--omni-text-primary)]">
              {t('agenticAi.agents.form.capabilitiesTitle')}
            </h2>
            <InfoTip text={t('agenticAi.agents.form.capabilitiesInfo')} />
          </div>

          <div ref={sourcesRef}>
            <CapabilitySection
              title={t('agenticAi.agents.form.sources')}
              info={t('agenticAi.agents.form.sourcesInfo')}
              count={form.source_ids.length}
              action={
                <ItemPicker
                  title={t('agenticAi.agents.form.addSources')}
                  searchPlaceholder={t('agenticAi.agents.form.searchSources')}
                  emptyText={t('agenticAi.agents.form.noSourceOptions')}
                  options={sourceOptions}
                  selected={form.source_ids}
                  onChange={(ids) => setIds('source_ids', ids)}
                  testId="agent-sources-add"
                />
              }
              emptyText={t('agenticAi.agents.form.sourcesEmpty')}
              chips={form.source_ids.map((id) => ({
                id,
                label: sources.find((s) => s.id === id)?.name ?? `#${id}`,
              }))}
              onRemove={(id) => setIds('source_ids', form.source_ids.filter((x) => x !== id))}
              errorId={sourcesErrorId}
              error={errors.sources}
              testId="agent-sources"
            />
          </div>

          <div ref={skillsRef}>
            <CapabilitySection
              title={t('agenticAi.agents.form.skills')}
              info={t('agenticAi.agents.form.skillsInfo')}
              action={
                <ItemPicker
                  title={t('agenticAi.agents.form.addSkills')}
                  searchPlaceholder={t('agenticAi.agents.form.searchSkills')}
                  emptyText={t('agenticAi.agents.form.noSkillOptions')}
                  options={skillOptions}
                  selected={form.skill_ids}
                  onChange={(ids) => setIds('skill_ids', ids)}
                  testId="agent-skills-add"
                />
              }
              emptyText={t('agenticAi.agents.form.skillsEmpty')}
              chips={form.skill_ids.map((id) => ({
                id,
                label: skills.find((s) => s.id === id)?.name ?? `#${id}`,
              }))}
              onRemove={(id) => setIds('skill_ids', form.skill_ids.filter((x) => x !== id))}
              errorId={skillsErrorId}
              error={errors.skills}
              testId="agent-skills"
            />
          </div>

          <div ref={toolsRef}>
            <AgentToolsSection
              product={product}
              tools={form.tools}
              onChange={(next) => {
                setForm((prev) => ({ ...prev, tools: next }));
                setErrors((prev) => ({ ...prev, tools: undefined }));
              }}
              error={errors.tools}
              errorId={toolsErrorId}
            />
          </div>

          <div ref={teamRef}>
            <CapabilitySection
              title={t('agenticAi.agents.form.team')}
              info={t('agenticAi.agents.form.teamInfo')}
              action={
                <ItemPicker
                  title={t('agenticAi.agents.form.addSubAgents')}
                  searchPlaceholder={t('agenticAi.agents.form.searchAgents')}
                  emptyText={t('agenticAi.agents.form.noAgentOptions')}
                  options={teamOptions}
                  selected={form.sub_agent_ids}
                  onChange={(ids) => setIds('sub_agent_ids', ids)}
                  testId="agent-team-add"
                />
              }
              emptyText={t('agenticAi.agents.form.teamEmpty')}
              chips={form.sub_agent_ids.map((id) => ({ id, label: agentNames.get(id) ?? `#${id}` }))}
              onRemove={(id) => setIds('sub_agent_ids', form.sub_agent_ids.filter((x) => x !== id))}
              errorId={teamErrorId}
              error={errors.team}
              testId="agent-team"
            >
              <AgentTeamTree graph={team} rootName={form.name} />
            </CapabilitySection>
          </div>
        </OmniCard>

        </fieldset>

        <div className="flex items-center gap-2.5">
          <OmniButton type="submit" disabled={saving} aria-busy={saving || undefined} data-testid="agent-save">
            {saving
              ? t('agenticAi.common.saving')
              : isNew
                ? t('agenticAi.agents.form.create')
                : t('agenticAi.agents.form.update')}
          </OmniButton>
          <OmniButton variant="secondary" onClick={() => void navigate('/agentic-ai/agents')}>
            {t('common.cancel')}
          </OmniButton>
        </div>
      </form>
      )}

      {tab === 'details' && agentId !== null && savedAgent?.published_version && (
        <VersionsCard
          agent={savedAgent}
          // Unsaved edits would be lost, or left out of what is published.
          busy={gateBusy || saving || dirty}
          onPublish={() => void exclusive(() => publishDraft(false, false))}
          onDiscard={() => setAskDiscard(true)}
          onRollback={setRollbackTo}
        />
      )}

      {gate?.retry && agentId !== null && gate.decision.reason_code === 'eval_quality_ack_required' && (
        <QualityDialog
          agentId={agentId}
          decision={gate.decision}
          busy={gateBusy || saving}
          onCancel={() => setGate(null)}
          onConfirm={() => void exclusive(() => gate.retry!(true, false))}
        />
      )}

      {askDiscard && (
        <ConfirmDialog
          title={t('agenticAi.versions.discard')}
          confirmLabel={t('agenticAi.versions.discard')}
          testId="draft-discard-dialog"
          busy={gateBusy}
          onCancel={() => setAskDiscard(false)}
          onConfirm={() => void exclusive(discardDraft).then(() => setAskDiscard(false))}
        >
          <p>{t('agenticAi.versions.discardBody')}</p>
        </ConfirmDialog>
      )}

      {rollbackTo && (
        <ConfirmDialog
          title={t('agenticAi.versions.rollback')}
          confirmLabel={t('agenticAi.versions.rollback')}
          testId="rollback-dialog"
          busy={gateBusy}
          onCancel={() => setRollbackTo(null)}
          onConfirm={() => void exclusive(() => rollback(rollbackTo)).then(() => setRollbackTo(null))}
        >
          <p>{t('agenticAi.versions.rollbackBody', { number: rollbackTo.number })}</p>
        </ConfirmDialog>
      )}

      {(askReload || blocker.state === 'blocked') && (
        <ConfirmDialog
          title={t('agenticAi.common.discardTitle')}
          confirmLabel={t('agenticAi.common.discard')}
          cancelLabel={t('agenticAi.common.keepEditing')}
          testId="agent-discard-dialog"
          onCancel={() => (askReload ? setAskReload(false) : blocker.reset?.())}
          onConfirm={() => {
            if (!askReload) return blocker.proceed?.();
            setAskReload(false);
            reload();
          }}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
