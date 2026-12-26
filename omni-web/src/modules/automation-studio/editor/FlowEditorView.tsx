/**
 * The visual flow editor (docs/phase-8-s3-contract.md): the current draft for an admin, read-only
 * for a supervisor, and read-only for any published version (`?version=N`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { ReactFlowProvider, useReactFlow, type Viewport } from '@xyflow/react';
import {
  ArrowLeft, Bug, Home, Maximize, Minus, Pencil, Play, Plus, Redo2, Save, Undo2, Wand2, Zap, type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { ApiError, type AutomationFlow } from '@/app/api';
import { hasRole } from '@/app/navigation';
import { OmniButton } from '@/design-system/OmniButton';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { PageStateCard } from '@/modules/agentic-ai/PageStateCard';
import { useAuthStore } from '@/stores/auth.store';
import { useUiStore } from '@/stores/ui.store';
import { ActivationSwitch, LeaveGuard } from '../automationUi';
import { createEditorStore, currentCanvas, isDirty, pathTo, type Problem } from './editorStore';
import { FlowCanvas } from './FlowCanvas';
import { MAX_GROUP_DEPTH, emptyDraft, outputPorts, type Draft, type Position, type Step } from './graph';
import { NodeDrawer, type DrawerHandle } from './NodeDrawer';
import { Palette } from './Palette';
import { channelLabelKey } from '../automationFormat';
import { SessionPanel } from '../observe/SessionPanel';

interface Loaded {
  flow: AutomationFlow;
  draft: Partial<Draft> | undefined;
  /** The version shown, when this is not the draft. */
  version: string | null;
}

/** Field names of the publish problems, by the last part of their path. */
const FIELD_LABELS: Record<string, string> = {
  name: 'blockName', question: 'questionMessage', parameter: 'parameter', regex: 'validationRegex', error_message: 'errorMessage',
  responses: 'botResponse', variations: 'variations', text: 'message', rows: 'condition', property: 'property', operator: 'operator',
  value: 'value', code: 'action', url: 'url', method: 'apiMethod', response_parameter: 'responseParameter', trigger_key: 'trigger',
  trigger_value: 'value', variable: 'variableName', identifier: 'identifier', conversation_id: 'conversationId',
  customer_id: 'customerId', channel_id: 'channelId', channel_type: 'channelType', flow_id: 'selectFlow', agent_id: 'agent',
  message: 'message', structured_schema: 'structuredSchema', cards: 'carouselCards', buttons: 'buttons', title: 'title',
  subtitle: 'subtitle', media_url: 'mediaUrl', path: 'path', header: 'header', body: 'body', footer: 'footer',
  action_title: 'actionTitle', header_link: 'headerLink', id: 'buttonId', start: 'start', hours: 'hours', minutes: 'minutes',
  seconds: 'seconds', max_lock_seconds: 'maxLockTime', retry_count: 'retryCounter', delay: 'delay', intents: 'intentList',
  failure_messages: 'failureMessages', button: 'button', item_keys: 'itemKeys', query: 'queryParams', headers: 'headers',
  key: 'key', comment: 'noteComment',
};

/** Where a panel calls the field something else than the other step types do. */
const TYPE_LABELS: Record<string, Record<string, string>> = {
  condition: { code: 'condition' },
  interactive_list: { rows: 'buttons' },
  quick_replies: { message: 'botResponse' },
  dynamic_interactive_list: { action_title: 'actionTitleSpaced' },
};

export function FlowEditorView() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const [reload, setReload] = useState(0);
  const version = params.get('version');
  // A new store for every flow, version and reload.
  return <Loader key={`${id}:${version}:${reload}`} flowId={Number(id)} version={version} onReload={() => setReload((n) => n + 1)} />;
}

function Loader({ flowId, version, onReload }: { flowId: number; version: string | null; onReload: () => void }) {
  const { t } = useTranslation();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [state, setState] = useState<'loading' | 'failed' | 'notFound'>('loading');

  const load = useCallback(async () => {
    setState('loading');
    const api = useAuthStore.getState().api;
    try {
      const flow = await api.getAutomationFlow(flowId);
      let draft = flow.draft as Partial<Draft> | undefined;
      let label: string | null = null;
      if (version !== null) {
        const detail = await api.getFlowVersion(flowId, Number(version));
        draft = detail.graph as Partial<Draft> | undefined;
        label = detail.version_label;
      }
      setLoaded({ flow, draft, version: label });
    } catch (err) {
      setState(err instanceof ApiError && err.status === 404 ? 'notFound' : 'failed');
    }
  }, [flowId, version]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!loaded) {
    return (
      <div className="p-6">
        <PageStateCard
          breadcrumbs={[{ label: t('automation.dashboard'), to: '/setup/automation' }, { label: t('automation.flowDetails') }]}
          state={state}
          testIdPrefix="flow-editor"
          onRetry={() => void load()}
        />
      </div>
    );
  }
  return (
    <ReactFlowProvider>
      <Editor {...loaded} onReload={onReload} />
    </ReactFlowProvider>
  );
}

const boxButton =
  'inline-flex h-10 w-10 cursor-pointer items-center justify-center text-[#475569] hover:bg-gray-50 disabled:cursor-default disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]';

function Control({ icon: Icon, label, onClick, disabled }: { icon: LucideIcon; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className={boxButton} aria-label={label} title={label} onClick={onClick} disabled={disabled}>
      <Icon size={17} aria-hidden="true" />
    </button>
  );
}

const NODE_WIDTH = 210;
/** Stable, so it runs once when the list appears and not on every render. */
const focusOnMount = (node: HTMLElement | null) => node?.focus();

function Editor({ flow, draft, version, onReload }: Loaded & { onReload: () => void }) {
  const { t, i18n } = useTranslation();
  const rtl = i18n.dir() === 'rtl';
  const navigate = useNavigate();
  const isAdmin = hasRole(useAuthStore((s) => s.role), 'admin');
  const readOnly = !isAdmin || version !== null;
  const [session, setSession] = useState<'debug' | 'test' | null>(null);
  const [store] = useState(() => createEditorStore(draft, (type) => t(`flowEditor.node.${type}`, { defaultValue: type })));
  const revision = useRef(flow.draft_revision);
  const viewport = useRef<Viewport>(emptyDraft(draft).viewport);
  const area = useRef<HTMLDivElement>(null);
  const drawer = useRef<DrawerHandle>(null);
  const flowApi = useReactFlow();

  const path = useStore(store, (s) => s.path);
  const dirty = useStore(store, isDirty);
  const canUndo = useStore(store, (s) => s.past.length > 0);
  const canRedo = useStore(store, (s) => s.future.length > 0);
  const found = useStore(store, (s) => s.problems);
  const root = useStore(store, (s) => s.root);
  // A problem of a step that has been removed since is gone with it.
  const problems = useMemo(() => found.filter((p) => !p.step_id || pathTo(root, p.step_id)), [found, root]);

  const [name, setName] = useState(flow.name);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [active, setActive] = useState(flow.active);
  const [toggling, setToggling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [drawerDirty, setDrawerDirty] = useState(false);
  /** What waits for the answer to "discard what is typed in the panel?". */
  const [held, setHeld] = useState<(() => void) | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [allowed, setAllowed] = useState<string[] | null>([]);
  const [pending, setPending] = useState<{ source: string; port: string } | null>(null);

  // The open step, read from the current canvas so that undo and redo reach the panel.
  const open = useStore(store, (s) => currentCanvas(s).steps.find((step) => step.id === openId));

  const loadTypes = useCallback(async () => {
    setAllowed([]);
    try {
      setAllowed(await useAuthStore.getState().api.listFlowStepTypes(flow.type));
    } catch {
      setAllowed(null);
    }
  }, [flow.type]);
  useEffect(() => {
    if (!readOnly) void loadTypes();
  }, [readOnly, loadTypes]);

  const toast = (type: 'success' | 'error' | 'warning', title: string) => useUiStore.getState().pushToast({ type, title });

  /** Runs what would close the panel, asking first while it holds typed changes. */
  const guard = (action: () => void) => {
    if (drawerDirty) setHeld(() => action);
    else action();
  };
  const openStep = (id: string | null) => {
    if (id !== openId) guard(() => setOpenId(id));
  };
  /** Undo, redo and delete can take the panel's step away: typed text is asked about first. */
  const discarding = (action: () => void) => guard(() => (drawerDirty && setOpenId(null), action()));
  const undo = () => discarding(() => store.getState().undo());
  const redo = () => discarding(() => store.getState().redo());
  const remove = (stepIds: string[], edgeIds?: string[]) => {
    const run = () => store.getState().remove(stepIds, edgeIds);
    if (openId && stepIds.includes(openId)) discarding(run);
    else run();
  };

  useEffect(() => {
    if (readOnly) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], .nokey')) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) undo();
      else if (key === 'y' || (key === 'z' && event.shiftKey)) redo();
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const stepName = (type: string) => t(`flowEditor.node.${type}`);

  /** A free spot at or below `from`. */
  function freeSpot(from: Position): Position {
    const steps = currentCanvas(store.getState()).steps;
    const spot = { ...from };
    while (steps.some((s) => Math.abs(s.position.x - spot.x) < NODE_WIDTH && Math.abs(s.position.y - spot.y) < 70)) spot.y += 90;
    return spot;
  }

  /** Click or Enter on a palette card: next to the selected step, joined to its first free port. */
  function addFromPalette(type: string) {
    const canvas = currentCanvas(store.getState());
    const selectedId = flowApi.getNodes().find((n) => n.selected)?.id;
    const anchor = canvas.steps.find((s) => s.id === (pending?.source ?? selectedId));
    const port =
      pending?.port ??
      (anchor && outputPorts(anchor).find((p) => !canvas.edges.some((e) => e.source === anchor.id && e.source_port === p.id))?.id);
    let position: Position;
    if (anchor) {
      position = { x: anchor.position.x + (anchor.type === 'start' ? 180 : 280), y: anchor.position.y };
    } else {
      const box = area.current!.getBoundingClientRect();
      position = flowApi.screenToFlowPosition({ x: box.x + box.width / 2 - NODE_WIDTH / 2, y: box.y + box.height / 3 });
    }
    store.getState().add(type, stepName(type), freeSpot(position), anchor && port && type !== 'note' ? { source: anchor.id, port } : undefined);
    setPending(null);
  }

  async function save(): Promise<boolean> {
    if (drawer.current && !drawer.current.apply()) return false;
    const snapshot = store.getState().root;
    try {
      const res = await useAuthStore.getState().api.saveAutomationFlowDraft(flow.id, revision.current, {
        draft: { steps: snapshot.steps, edges: snapshot.edges, viewport: viewport.current },
      });
      revision.current = res.draft_revision;
      store.getState().markSaved(snapshot);
      return true;
    } catch (err) {
      fail(err);
      return false;
    }
  }

  /** Keeps the revision and the screen as they are: only Reload may replace the user's work. */
  function fail(err: unknown) {
    if (err instanceof ApiError && err.status === 409) {
      setConflict(true);
      return;
    }
    const found = err instanceof ApiError ? (err.body as { problems?: Problem[] } | undefined)?.problems : undefined;
    if (found?.length) {
      store.getState().setProblems(found);
      setShowProblems(true);
      return;
    }
    toast('error', t('flowEditor.saveFailed'));
  }

  async function run(publish: boolean) {
    setBusy(true);
    try {
      if (!(await save())) return;
      if (publish) {
        try {
          const { warnings } = await useAuthStore.getState().api.publishAutomationFlow(flow.id, revision.current, true);
          if (warnings?.includes('no_way_to_person')) toast('warning', t('metaSafety.flowNoPerson'));
        } catch (err) {
          fail(err);
          return;
        }
        setActive(true);
        store.getState().setProblems([]);
        setShowProblems(false);
      }
      toast('success', t('flowEditor.savedOk'));
    } finally {
      setBusy(false);
    }
  }

  /** Debug and Test run the saved draft. */
  async function saveForRun(): Promise<boolean> {
    if (busy) return false;
    if (!drawer.current && !isDirty(store.getState())) return true;
    setBusy(true);
    try {
      return await save();
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive() {
    setToggling(true);
    try {
      await useAuthStore.getState().api.setAutomationFlowActivation(flow.id, !active);
      setActive(!active);
    } catch (err) {
      toast('error', t(err instanceof ApiError && err.status === 409 ? 'automation.noPublishedVersion' : 'automation.updateFlowError'));
    } finally {
      setToggling(false);
    }
  }

  async function rename() {
    const next = renaming?.trim();
    setRenaming(null);
    if (!next || next === name) return;
    try {
      await useAuthStore.getState().api.renameAutomationFlow(flow.id, next);
      setName(next);
    } catch (err) {
      toast('error', t(err instanceof ApiError && err.status === 409 ? 'automation.nameTaken' : 'automation.updateFlowError'));
    }
  }

  function show(stepId: string) {
    const groups = pathTo(store.getState().root, stepId);
    if (!groups) return;
    store.setState({ path: groups });
    store.getState().setFocus(stepId);
    setOpenId(stepId);
    const step = currentCanvas(store.getState()).steps.find((s) => s.id === stepId)!;
    // After the canvas of that group is on screen.
    requestAnimationFrame(() => void flowApi.setCenter(step.position.x + 100, step.position.y + 30, { zoom: 1 }));
  }

  const findStep = (id: string | null | undefined, steps: Step[] = store.getState().root.steps): Step | undefined => {
    for (const step of steps) {
      if (step.id === id) return step;
      const inner = step.steps && findStep(id, step.steps);
      if (inner) return inner;
    }
    return undefined;
  };

  const problemText = (problem: Problem) => {
    const field = problem.field?.split('.').filter((part) => !/^\d+$/.test(part)).pop();
    const step = findStep(problem.step_id);
    const label = field && (TYPE_LABELS[step?.type ?? '']?.[field] ?? FIELD_LABELS[field]);
    return [
      step?.name,
      label ? t(`flowEditor.${label}`) : undefined,
      t(`flowEditor.problem.${problem.code}`, { defaultValue: t('flowEditor.problem.invalid') }),
    ]
      .filter(Boolean)
      .join(' · ');
  };

  const groupNames = path.map((id) => findStep(id)?.name ?? '');

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="flow-editor">
      <div className="flex min-h-14 flex-wrap items-center gap-3 border-b border-[var(--omni-border)] bg-[#E9EBEF] px-4 py-2">
        <button
          type="button"
          aria-label={t('flowEditor.goBack')}
          title={t('flowEditor.goBack')}
          className={`${boxButton} rounded-md`}
          onClick={() => {
            // Leaving the page is the leave guard's question; leaving a group is the panel's.
            if (!path.length) void navigate(`/setup/automation/flows/${flow.id}`);
            else guard(() => (setOpenId(null), store.getState().back(path.length - 1)));
          }}
        >
          <ArrowLeft size={18} aria-hidden="true" className="rtl:rotate-180" />
        </button>
        {renaming === null ? (
          <>
            {!readOnly && (
              <button type="button" aria-label={t('flowEditor.rename')} title={t('flowEditor.rename')} className={`${boxButton} rounded-md !text-[var(--omni-primary)]`} onClick={() => setRenaming(name)}>
                <Pencil size={17} aria-hidden="true" />
              </button>
            )}
            <h1 dir="auto" className="min-w-0 truncate font-semibold text-[var(--omni-text-primary)]">
              {name}
            </h1>
          </>
        ) : (
          <input
            autoFocus
            dir="auto"
            aria-label={t('flowEditor.flowName')}
            maxLength={120}
            value={renaming}
            onChange={(e) => setRenaming(e.target.value)}
            onBlur={() => void rename()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void rename();
              if (e.key === 'Escape') setRenaming(null);
            }}
            className="h-9 rounded-md border border-[#D1D5DB] px-2 text-sm"
          />
        )}
        {groupNames.map((group, index) => (
          <span key={path[index]} className="text-sm text-[var(--omni-text-secondary)]">
            / <bdi>{group}</bdi>
          </span>
        ))}
        {version !== null && (
          <span className="rounded-full bg-white px-3 py-1 text-xs font-semibold">
            {t('flowEditor.version')} <bdi>{version}</bdi>
          </span>
        )}
        <div className="ms-auto flex flex-wrap items-center gap-3">
          {problems.length > 0 && (
            <OmniButton variant="secondary" className="!text-[var(--omni-danger-dark)]" aria-expanded={showProblems} onClick={() => setShowProblems((v) => !v)}>
              {t('flowEditor.errors')} ({problems.length})
            </OmniButton>
          )}
          {!readOnly && (
            <>
              <span className="flex items-center gap-2 text-sm font-medium">
                <ActivationSwitch checked={active} disabled={toggling} label={t('automation.activation')} onToggle={() => void toggleActive()} />
                {t('automation.activation')}
              </span>
              <OmniButton variant="secondary" aria-pressed={session === 'debug'} onClick={() => setSession('debug')}>
                <Bug size={16} aria-hidden="true" />
                {t('observe.debug')}
              </OmniButton>
              <OmniButton variant="secondary" aria-pressed={session === 'test'} onClick={() => setSession('test')}>
                <Play size={16} aria-hidden="true" />
                {t('observe.testOn', { channel: t(channelLabelKey(flow.type === 'general' ? 'web_chat' : flow.type)) })}
              </OmniButton>
              <OmniButton disabled={busy} onClick={() => void run(false)}>
                <Save size={16} aria-hidden="true" />
                {t('flowEditor.save')}
              </OmniButton>
              <OmniButton variant="secondary" disabled={busy} onClick={() => void run(true)}>
                {t('flowEditor.saveAndActivate')}
              </OmniButton>
            </>
          )}
        </div>
      </div>

      {conflict && (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-3 bg-[#FEF3C7] px-4 py-2 text-sm font-medium text-[#92400E]">
          {t('automation.reloadConflict')}
          <OmniButton variant="secondary" onClick={() => setConfirmReload(true)}>
            {t('automation.reload')}
          </OmniButton>
        </div>
      )}

      <div ref={area} className={`relative min-h-0 flex-1 bg-[#F8FAFC] ${!readOnly && session ? 'me-[400px]' : ''}`}>
        <FlowCanvas
          key={path.join('/')}
          store={store}
          readOnly={readOnly}
          viewport={path.length ? { x: 0, y: 0, zoom: 1 } : viewport.current}
          onViewport={(next) => {
            if (!store.getState().path.length) viewport.current = next;
          }}
          onOpen={openStep}
          onDropNode={(type, position) => store.getState().add(type, stepName(type), position)}
          onRemove={remove}
          pending={pending}
          setPending={setPending}
        />

        {!readOnly && session && (
          <SessionPanel key={session} mode={session} flowId={flow.id} channel={flow.type} beforeStart={saveForRun} saving={busy} onRefused={(err) => (err as ApiError).status === 422 && fail(err)} onClose={() => setSession(null)} />
        )}

        {!readOnly && (
          <>
            <div className="absolute right-3 top-3 rounded-xl border border-[var(--omni-border)] bg-white p-1 shadow-md">
              <button
                type="button"
                aria-expanded={paletteOpen}
                aria-controls={paletteOpen ? 'flow-palette' : undefined}
                onClick={() => setPaletteOpen((v) => !v)}
                className={`flex w-20 cursor-pointer flex-col items-center gap-1 rounded-lg py-2 text-xs font-medium hover:bg-gray-50 ${paletteOpen ? 'bg-gray-100' : ''}`}
              >
                <Zap size={17} aria-hidden="true" className="text-[var(--omni-primary)]" />
                {t('flowEditor.actions')}
              </button>
            </div>
            {paletteOpen && (
              <div
                id="flow-palette"
                className="absolute bottom-16 right-[7.5rem] top-3 z-10 flex items-start"
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setPaletteOpen(false);
                }}
              >
                <Palette allowed={allowed && path.length >= MAX_GROUP_DEPTH ? allowed.filter((type) => type !== 'grouped') : allowed} onAdd={addFromPalette} onRetry={() => void loadTypes()} />
              </div>
            )}
          </>
        )}

        {/* The end corner, away from the panel; zoom and history read left to right like the canvas. */}
        <div dir="ltr" className={`absolute bottom-3 flex gap-3 ${rtl ? 'left-3' : 'right-3'}`}>
          <div className="flex overflow-hidden rounded-lg border border-[var(--omni-border)] bg-white shadow-sm">
            <Control icon={Plus} label={t('flowEditor.zoomIn')} onClick={() => void flowApi.zoomIn()} />
            <Control icon={Minus} label={t('flowEditor.zoomOut')} onClick={() => void flowApi.zoomOut()} />
            <Control icon={Maximize} label={t('flowEditor.fit')} onClick={() => void flowApi.fitView()} />
            <Control
              icon={Home}
              label={t('flowEditor.home')}
              onClick={() => {
                const start = currentCanvas(store.getState()).steps.find((s) => s.type === 'start')!;
                void flowApi.setCenter(start.position.x + 32, start.position.y + 32, { zoom: 1 });
              }}
            />
          </div>
          {!readOnly && (
            <>
              <div className="overflow-hidden rounded-lg border border-[var(--omni-border)] bg-white shadow-sm">
                <Control icon={Wand2} label={t('flowEditor.arrange')} onClick={() => store.getState().autoArrange()} />
              </div>
              <div className="flex overflow-hidden rounded-lg border border-[var(--omni-border)] bg-white shadow-sm">
                <Control icon={Undo2} label={t('flowEditor.undo')} disabled={!canUndo} onClick={undo} />
                <Control icon={Redo2} label={t('flowEditor.redo')} disabled={!canRedo} onClick={redo} />
              </div>
            </>
          )}
        </div>

        {showProblems && problems.length > 0 && (
          <div
            role="region"
            aria-label={t('flowEditor.errors')}
            tabIndex={-1}
            ref={focusOnMount}
            className="nokey absolute right-[7.5rem] top-3 z-20 max-h-[60%] w-72 overflow-y-auto rounded-xl border border-[var(--omni-danger)]/40 bg-white p-2 shadow-xl">
            <ul>
              {problems.map((problem, index) => (
                // The server's list has no ids; it is replaced as a whole.
                <li key={`${index}:${problem.step_id}:${problem.field}`}>
                  {problem.step_id ? (
                    <button
                      type="button"
                      className="w-full cursor-pointer rounded-md px-2 py-2 text-start text-sm hover:bg-gray-50"
                      onClick={() => {
                        const id = problem.step_id!;
                        if (id === openId) show(id);
                        else guard(() => show(id));
                      }}
                    >
                      {problemText(problem)}
                    </button>
                  ) : (
                    // About the flow as a whole: nothing to go to.
                    <p className="px-2 py-2 text-sm">{problemText(problem)}</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {open && open.type !== 'start' && open.type !== 'note' && (
          <div className="nokey">
            <NodeDrawer
              key={open.id}
              handle={drawer}
              step={open}
              channel={flow.type}
              flowId={flow.id}
              readOnly={readOnly}
              problems={problems.filter((p) => p.step_id === open.id)}
              canNest={path.length < MAX_GROUP_DEPTH}
              onDirty={setDrawerDirty}
              onSave={(patch) => store.getState().update(open.id, patch)}
              onClose={() => setOpenId(null)}
              onStartCanvas={() => {
                setOpenId(null);
                store.getState().enter(open.id);
              }}
            />
          </div>
        )}
      </div>

      {held && (
        <ConfirmDialog
          title={t('agenticAi.common.discardTitle')}
          confirmLabel={t('agenticAi.common.discard')}
          cancelLabel={t('agenticAi.common.keepEditing')}
          onCancel={() => setHeld(null)}
          onConfirm={() => {
            held();
            setHeld(null);
          }}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
      {confirmReload && (
        <ConfirmDialog title={t('agenticAi.common.discardTitle')} confirmLabel={t('automation.reload')} onCancel={() => setConfirmReload(false)} onConfirm={onReload}>
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
      <LeaveGuard dirty={!readOnly && (dirty || drawerDirty)} />
    </div>
  );
}
