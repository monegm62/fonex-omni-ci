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
import { AgentToolsSection } from './AgentToolsSection';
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
import { issueKey, LIMITS, routeId, type IssueKeys } from './format';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';

type TextField = 'name' | 'description' | 'soul';
type ErrorField = TextField | 'sources' | 'skills' | 'team' | 'tools';

/** The form keeps each tool's name and server for its row; the API takes `AiAgentToolInput`. */
type AgentForm = Omit<AiAgentInput, 'tools'> & { tools: AiAgentTool[] };
type FormErrors = Partial<Record<ErrorField, string>>;

const TEXT_FIELDS: readonly TextField[] = ['name', 'description', 'soul'];

/** The error slot of each id list the form edits. */
const ID_FIELD_ERRORS = { skill_ids: 'skills', sub_agent_ids: 'team', source_ids: 'sources' } as const;

/** The form's own words for a server 422 on a text field (same as its checks before saving). */
const ISSUE_KEYS: Record<TextField, IssueKeys> = {
  name: {
    required: 'agenticAi.agents.form.errors.nameRequired',
    tooLong: 'agenticAi.agents.form.errors.nameTooLong',
  },
  description: { tooLong: 'agenticAi.agents.form.errors.descriptionTooLong' },
  soul: {
    required: 'agenticAi.agents.form.errors.soulRequired',
    tooLong: 'agenticAi.agents.form.errors.soulTooLong',
  },
};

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
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams();
  const isNew = params.id === undefined;
  const agentId = isNew ? null : routeId(params.id);
  /** `/agentic-ai/agents/abc`: nothing to load, the page says "not found". */
  const invalidId = !isNew && agentId === null;
  const pushToast = useUiStore((s) => s.pushToast);

  const nameId = useId();
  const descriptionId = useId();
  const soulId = useId();
  const soulCountId = useId();
  const descriptionCountId = useId();
  const teamErrorId = useId();
  const skillsErrorId = useId();
  const sourcesErrorId = useId();
  const fieldRefs = {
    name: useRef<HTMLInputElement | null>(null),
    description: useRef<HTMLTextAreaElement | null>(null),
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

  const dirty = !loading && snapshot(form) !== baseline;
  const blocker = useUnsavedChangesGuard(dirty && !saving);

  useEffect(() => {
    if (invalidId) return undefined;
    let cancelled = false;
    async function load(): Promise<void> {
      setLoading(true);
      setLoadFailed(false);
      setNotFound(false);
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
        const initial = agent ? toForm(agent) : EMPTY_FORM;
        setForm(initial);
        setBaseline(snapshot(initial));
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
    };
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
    if (next.description.trim().length > LIMITS.description) {
      found.description = t('agenticAi.agents.form.errors.descriptionTooLong');
    }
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
      if (/Unknown (MCP tool ids|built-in tool)/i.test(detail)) {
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

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    const found = validate(form);
    setErrors(found);
    setFormError(null);
    const firstInvalid = TEXT_FIELDS.find((field) => found[field]);
    if (firstInvalid) {
      fieldRefs[firstInvalid].current?.focus();
      return;
    }
    const payload: AiAgentInput = {
      ...form,
      name: form.name.trim(),
      description: form.description.trim(),
      tools: form.tools.map((tool) => ({
        kind: tool.kind,
        builtin_key: tool.builtin_key,
        mcp_tool_id: tool.mcp_tool_id,
        ...(tool.kind === 'custom' ? { custom_tool_id: tool.custom_tool_id ?? null } : {}),
        hitl: tool.hitl,
        terminal: tool.hitl || tool.terminal,
      })),
    };
    setSaving(true);
    const api = getAiApi();
    try {
      if (agentId === null) {
        const created = await api.createAgent(payload);
        pushToast({ type: 'success', title: t('agenticAi.agents.created') });
        // Not dirty while saving, so the unsaved-changes guard lets this through.
        void navigate(`/agentic-ai/agents/${created.id}`, { replace: true });
        return;
      }
      const updated = await api.updateAgent(agentId, payload);
      const saved = toForm(updated);
      setSavedAgent(updated);
      setForm(saved);
      setBaseline(snapshot(saved));
      setAgents((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      pushToast({ type: 'success', title: t('agenticAi.agents.updated') });
      try {
        setTeam(await api.getAgentTeam(agentId));
      } catch {
        // The saved agent stands; the team view refreshes on the next visit.
      }
    } catch (err) {
      showServerError(err);
    } finally {
      setSaving(false);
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
    { label: t('agenticAi.agents.title'), to: '/agentic-ai/agents' },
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
              <label htmlFor={descriptionId} className={LABEL_CLASS}>
                {t('agenticAi.agents.form.description')}
              </label>
              <textarea
                ref={fieldRefs.description}
                id={descriptionId}
                rows={2}
                value={form.description}
                aria-invalid={Boolean(errors.description)}
                aria-describedby={describedBy(descriptionCountId, errors.description && `${descriptionId}-error`)}
                placeholder={t('agenticAi.agents.form.descriptionPlaceholder')}
                data-testid="agent-description"
                dir="auto"
                onChange={(e) => setText('description', e.target.value)}
                onBlur={() => revalidate('description')}
                className={`${FIELD_CLASS} py-2.5 ${errors.description ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
              />
              <div className="flex items-start justify-between gap-3">
                <FieldError id={`${descriptionId}-error`} message={errors.description} />
                <p id={descriptionCountId} className="ms-auto mt-1 text-[12px] text-[var(--omni-text-secondary)] tabular-nums">
                  {t('agenticAi.common.charCount', {
                    used: form.description.trim().length.toLocaleString(),
                    max: LIMITS.description.toLocaleString(),
                  })}
                </p>
              </div>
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
                className={`${FIELD_CLASS} py-3 font-mono text-[13px] leading-relaxed ${errors.soul ? 'border-[var(--omni-danger)]' : 'border-[var(--omni-border-input)]'}`}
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

      {blocker.state === 'blocked' && (
        <ConfirmDialog
          title={t('agenticAi.common.discardTitle')}
          confirmLabel={t('agenticAi.common.discard')}
          cancelLabel={t('agenticAi.common.keepEditing')}
          testId="agent-discard-dialog"
          onCancel={() => blocker.reset()}
          onConfirm={() => blocker.proceed()}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
