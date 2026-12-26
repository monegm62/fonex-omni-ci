import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Flag, Plus, Search, ShieldCheck, X } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiAgentTool } from '@/app/aiApi';
import { OmniBadge } from '@/design-system/OmniBadge';
import { useAuthStore } from '@/stores/auth.store';
import { useDismissable } from '@/modules/reports/components/useDismissable';
import { FIELD_CLASS, FieldError, InfoTip, SwitchField } from './AgenticAiParts';
import { ADD_BUTTON_CLASS } from './AgentCapabilities';
import { toolKey } from './format';
import { needsApproval, schemaParameters, ToolCustomerParams } from './ToolCustomerParams';

interface ToolGroup {
  serverName: string;
  tools: AiAgentTool[];
}

/** The picker's choices: the built-in server first (under the product's name), then each installed one. */
async function loadToolGroups(product: string, customLabel: string, functionsLabel: string, signal: AbortSignal): Promise<ToolGroup[]> {
  const api = getAiApi();
  const [{ items: servers }, custom, functions] = await Promise.all([
    api.listMcps('', signal),
    api.listCustomTools('', signal),
    // Automation Studio's own service: without it the other tools are still offered.
    useAuthStore
      .getState()
      .api.listAutomationFunctions()
      .catch(() => []),
  ]);
  const ordered = [...servers].sort((a, b) => Number(b.built_in) - Number(a.built_in));
  const lists = await Promise.all(ordered.map((s) => api.getMcpTools(s.id, signal)));
  const customGroup: ToolGroup = {
    serverName: customLabel,
    tools: custom.items.map((tool) => ({
      kind: 'custom' as const,
      mcp_tool_id: null,
      builtin_key: null,
      custom_tool_id: tool.id,
      name: tool.name,
      server_id: null,
      server_name: null,
      hitl: true, // may change something: approval starts On
      terminal: false,
      available: true,
    })),
  };
  const serverGroups = ordered.map((server, i) => {
    const serverName = server.built_in ? product : (server.name ?? '');
    return {
      serverName,
      tools: lists[i].items.map((tool) => ({
        kind: server.built_in ? ('builtin' as const) : ('mcp' as const),
        mcp_tool_id: server.built_in ? null : tool.id,
        builtin_key: server.built_in ? (tool.builtin_key ?? tool.name) : null,
        name: tool.name,
        server_id: server.id,
        server_name: server.built_in ? null : server.name,
        hitl: tool.needs_approval ?? true,
        terminal: false,
        available: tool.available,
        parameters: server.built_in ? undefined : schemaParameters(tool.input_schema),
        read_only: server.built_in ? undefined : tool.needs_approval === false,
      })),
    };
  });
  const functionGroup: ToolGroup = {
    serverName: functionsLabel,
    tools: functions.map((fn) => ({
      kind: 'function' as const,
      mcp_tool_id: null,
      builtin_key: null,
      function_id: fn.id,
      name: fn.name,
      server_id: null,
      server_name: null,
      hitl: true,
      terminal: false,
      available: true,
      parameters: schemaParameters(fn.params_schema),
    })),
  };
  // The built-in server first, then the installed ones, then the workspace's custom tools and functions.
  return [...serverGroups, customGroup, functionGroup];
}

interface ToolPickerProps {
  product: string;
  selected: AiAgentTool[];
  onChange: (next: AiAgentTool[]) => void;
  testId: string;
}

/** "+ Add": a popover with the workspace's tools grouped by server, a search box and a checkbox each. */
function ToolPicker({ product, selected, onChange, testId }: ToolPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [groups, setGroups] = useState<ToolGroup[] | null>(null);
  const [failed, setFailed] = useState(false);
  const panelId = useId();
  const searchId = useId();
  const { containerRef, triggerRef } = useDismissable<HTMLDivElement, HTMLButtonElement>(open, () => setOpen(false));
  const chosen = useMemo(() => new Set(selected.map(toolKey)), [selected]);
  /** The choices' reads, aborted when the form goes away. */
  const loads = useRef<AbortController | null>(null);

  useEffect(() => () => loads.current?.abort(), []);

  function openPicker(): void {
    setQuery('');
    setOpen((value) => !value);
    if (groups !== null || loads.current) return;
    setFailed(false);
    const controller = new AbortController();
    loads.current = controller;
    loadToolGroups(product, t('agenticAi.agents.form.customTools'), t('functions.title'), controller.signal).then(
      (found) => {
        if (!controller.signal.aborted) setGroups(found);
      },
      () => {
        if (controller.signal.aborted) return;
        loads.current = null; // the next open tries again
        setFailed(true);
      }
    );
  }

  function toggle(tool: AiAgentTool): void {
    const key = toolKey(tool);
    onChange(chosen.has(key) ? selected.filter((s) => toolKey(s) !== key) : [...selected, tool]);
  }

  const needle = query.trim().toLowerCase();
  const visible = (groups ?? [])
    .map((g) => ({ ...g, tools: needle ? g.tools.filter((tool) => (tool.name ?? '').toLowerCase().includes(needle)) : g.tools }))
    .filter((g) => g.tools.length > 0);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={t('agenticAi.agents.form.addTools')}
        data-testid={testId}
        className={ADD_BUTTON_CLASS}
        onClick={openPicker}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        <span>{t('common.add')}</span>
      </button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={t('agenticAi.agents.form.addTools')}
          data-testid={`${testId}-panel`}
          className="absolute end-0 top-[calc(100%+6px)] z-40 w-80 rounded-[10px] border border-[var(--omni-border)] bg-white p-3 shadow-lg"
        >
          <label htmlFor={searchId} className="sr-only">
            {t('agenticAi.agents.form.searchTools')}
          </label>
          <div className="relative mb-2">
            <Search
              className="h-4 w-4 text-[var(--omni-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
              aria-hidden="true"
            />
            {/* The popover opens on request, so focusing its search box is expected. */}
            <input
              id={searchId}
              type="search"
              autoFocus
              value={query}
              placeholder={t('agenticAi.agents.form.searchTools')}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Inside the agent form: Enter filters, it never saves the form.
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault();
              }}
              className={`${FIELD_CLASS} h-10 ps-9 border-[var(--omni-border-input)]`}
            />
          </div>
          {failed ? (
            <p role="alert" className="px-1 py-3 text-sm text-[var(--omni-danger-dark)]">
              {t('agenticAi.common.loadFailed')}
            </p>
          ) : groups === null ? (
            <p role="status" className="px-1 py-3 text-sm text-[var(--omni-text-secondary)]">
              {t('common.loading')}
            </p>
          ) : visible.length === 0 ? (
            <p className="px-1 py-3 text-sm text-[var(--omni-text-secondary)]">{t('agenticAi.agents.form.noToolOptions')}</p>
          ) : (
            <div className="max-h-72 space-y-3 overflow-y-auto">
              {visible.map((group) => (
                <div key={group.serverName} role="group" aria-label={group.serverName}>
                  <p className="px-2 pb-1 text-[11.5px] font-semibold text-[var(--omni-text-secondary)]" dir="auto">
                    {group.serverName}
                  </p>
                  <ul>
                    {group.tools.map((tool) => {
                      const key = toolKey(tool);
                      const checkboxId = `${panelId}-${key}`;
                      const disabled = !tool.available && !chosen.has(key);
                      return (
                        <li key={key}>
                          <label
                            htmlFor={checkboxId}
                            className={clsx(
                              'flex min-h-11 items-center gap-3 rounded-md px-2 text-sm',
                              disabled
                                ? 'text-[var(--omni-text-secondary)] cursor-not-allowed'
                                : 'text-[var(--omni-text-primary)] hover:bg-[#F9FAFB] cursor-pointer'
                            )}
                          >
                            <input
                              id={checkboxId}
                              type="checkbox"
                              checked={chosen.has(key)}
                              disabled={disabled}
                              onChange={() => toggle(tool)}
                              className="h-4 w-4 accent-[var(--omni-primary)] cursor-pointer disabled:cursor-not-allowed"
                            />
                            <span className="min-w-0 flex-1 truncate font-mono text-[13px]" dir="ltr">
                              {tool.name}
                            </span>
                            {!tool.available && (
                              <span className="shrink-0 text-[11.5px] text-[#B54708]">
                                {t('agenticAi.mcps.unavailable')}
                              </span>
                            )}
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface ToolChipProps {
  tool: AiAgentTool;
  server: string;
  /** The function behind it no longer exists. */
  deleted: boolean;
  onHitl: (on: boolean) => void;
  onTerminal: (on: boolean) => void;
  onCustomerParams: (next: NonNullable<AiAgentTool['customer_params']>) => void;
  onRemove: () => void;
}

/**
 * One tool as the reference's small chip (name, server, ×). The chip opens the tool's own
 * settings panel with the two per-tool flags HITL and Terminal.
 */
function ToolChip({ tool, server, deleted, onHitl, onTerminal, onCustomerParams, onRemove }: ToolChipProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const detailsId = useId();
  const key = toolKey(tool);
  const name = tool.name ?? key;
  const settingsLabel = t('agenticAi.agents.form.toolSettings', { name });
  const { containerRef, triggerRef } = useDismissable<HTMLLIElement, HTMLButtonElement>(open, () => setOpen(false));

  return (
    <li
      ref={containerRef}
      role="group"
      aria-label={name}
      data-testid={`agent-tool-${key}`}
      className="relative flex max-w-full items-center gap-1 rounded-[8px] border border-[var(--omni-border)] bg-white ps-1 pe-1"
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={settingsLabel}
        aria-describedby={detailsId}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
        className="min-w-0 rounded-md px-2 py-1.5 text-start hover:bg-[#F9FAFB] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
      >
        <span id={detailsId} className="block">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-mono text-[12px] text-[var(--omni-text-primary)]" dir="ltr">
            {name}
          </span>
          {tool.hitl && (
            <ShieldCheck
              role="img"
              aria-label={t('agenticAi.agents.form.hitl')}
              className="h-3.5 w-3.5 shrink-0 text-[var(--omni-primary)]"
            />
          )}
          {!tool.hitl && tool.terminal && (
            <Flag
              role="img"
              aria-label={t('agenticAi.agents.form.terminal')}
              className="h-3.5 w-3.5 shrink-0 text-[var(--omni-primary)]"
            />
          )}
        </span>
        <span className="block truncate text-[11.5px] text-[var(--omni-text-secondary)]" dir="auto">
          {server}
        </span>
        {deleted && (
          <span className="mt-0.5 block">
            <OmniBadge tone="danger">{t('agenticAi.agents.form.functionDeleted')}</OmniBadge>
          </span>
        )}
        {!tool.available && (
          <span className="mt-0.5 block">
            <OmniBadge tone="neutral">{t('agenticAi.mcps.unavailable')}</OmniBadge>
          </span>
        )}
        </span>
      </button>
      <button
        type="button"
        aria-label={t('agenticAi.common.removeItem', { name })}
        onClick={onRemove}
        className="h-8 w-8 shrink-0 inline-flex items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-[#F3F4F6] hover:text-[var(--omni-danger-dark)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={settingsLabel}
          // Opening it moves focus to the first switch (a stable ref, so only once).
          ref={focusFirstControl}
          className="absolute start-0 top-[calc(100%+6px)] z-40 w-80 space-y-3 rounded-[10px] border border-[var(--omni-border)] bg-white p-4 shadow-lg"
        >
          <SwitchField
            label={t('agenticAi.agents.form.hitl')}
            info={t('agenticAi.agents.form.hitlInfo')}
            checked={tool.hitl}
            disabled={needsApproval(tool)}
            description={needsApproval(tool) ? t('agenticAi.agents.form.customerParams.emailInfo') : undefined}
            onChange={onHitl}
          />
          <SwitchField
            label={t('agenticAi.agents.form.terminal')}
            info={t('agenticAi.agents.form.terminalInfo')}
            checked={tool.hitl || tool.terminal}
            disabled={tool.hitl}
            description={tool.hitl ? t('agenticAi.agents.form.hitlInfo') : undefined}
            onChange={onTerminal}
          />
          {tool.kind !== 'builtin' && <ToolCustomerParams tool={tool} onChange={onCustomerParams} />}
        </div>
      )}
    </li>
  );
}

function focusFirstControl(panel: HTMLDivElement | null): void {
  panel?.querySelector<HTMLElement>('[role="switch"], input')?.focus();
}

export interface AgentToolsSectionProps {
  /** The product's name: the built-in tools' server. */
  product: string;
  tools: AiAgentTool[];
  onChange: (next: AiAgentTool[]) => void;
  error?: string;
  errorId?: string;
}

/**
 * The agent's Tools: "+ Add" by server, then one wrapping row of chips (name in monospace, server, ×)
 * like the reference. Each chip opens its settings: HITL (pause for a reviewer; Terminal turns
 * on with it) and Terminal.
 */
export function AgentToolsSection({ product, tools, onChange, error, errorId }: AgentToolsSectionProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const fallbackErrorId = useId();
  const errorElementId = errorId ?? fallbackErrorId;
  /** Terminal as it was before HITL turned it on, per tool: HITL off gives it back. */
  const terminalBeforeHitl = useRef(new Map<string, boolean>());

  /** The ids that still exist; null while unknown (or unreadable), so nothing is called deleted. */
  const [functionIds, setFunctionIds] = useState<Set<number> | null>(null);
  const hasFunctions = tools.some((tool) => tool.kind === 'function');

  useEffect(() => {
    if (!hasFunctions) return undefined;
    let cancelled = false;
    useAuthStore
      .getState()
      .api.listAutomationFunctions()
      .then(
        (found) => !cancelled && setFunctionIds(new Set(found.map((fn) => fn.id))),
        () => undefined
      );
    return () => {
      cancelled = true;
    };
  }, [hasFunctions]);

  function update(key: string, patch: Partial<AiAgentTool>): void {
    onChange(tools.map((tool) => (toolKey(tool) === key ? { ...tool, ...patch } : tool)));
  }

  function setCustomerParams(tool: AiAgentTool, next: NonNullable<AiAgentTool['customer_params']>): void {
    const must = needsApproval({ ...tool, customer_params: next });
    update(toolKey(tool), { customer_params: next, ...(must ? { hitl: true, terminal: true } : {}) });
  }

  function setHitl(tool: AiAgentTool, on: boolean): void {
    const key = toolKey(tool);
    if (on) {
      terminalBeforeHitl.current.set(key, tool.terminal);
      update(key, { hitl: true, terminal: true });
      return;
    }
    const before = terminalBeforeHitl.current.get(key) ?? false;
    terminalBeforeHitl.current.delete(key);
    update(key, { hitl: false, terminal: before });
  }

  return (
    <section
      aria-labelledby={headingId}
      aria-describedby={error ? errorElementId : undefined}
      data-testid="agent-tools"
      className="py-5 first:pt-0 last:pb-0 border-b last:border-b-0 border-[var(--omni-border)]"
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <div className="flex items-center gap-2 min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-[var(--omni-text-primary)]">
            {t('agenticAi.agents.form.tools')}
          </h3>
          <OmniBadge tone="neutral">{tools.length}</OmniBadge>
          <InfoTip text={t('agenticAi.agents.form.toolsInfo')} />
        </div>
        <ToolPicker product={product} selected={tools} onChange={onChange} testId="agent-tools-add" />
      </div>
      {tools.length === 0 ? (
        <p className="rounded-[8px] border border-[var(--omni-border)] bg-[#F9FAFB] px-3 py-2.5 text-[13px] text-[var(--omni-text-secondary)]">
          {t('agenticAi.agents.form.toolsEmpty')}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {tools.map((tool) => {
            const key = toolKey(tool);
            const server =
              tool.kind === 'builtin'
                ? product
                : tool.kind === 'custom'
                  ? t('agenticAi.agents.form.customTools')
                  : tool.kind === 'function'
                    ? t('functions.title')
                    : (tool.server_name ?? '');
            return (
              <ToolChip
                key={key}
                tool={tool}
                server={server}
                deleted={tool.kind === 'function' && functionIds !== null && !functionIds.has(tool.function_id ?? 0)}
                onHitl={(next) => setHitl(tool, next)}
                onTerminal={(next) => update(key, { terminal: next })}
                onCustomerParams={(next) => setCustomerParams(tool, next)}
                onRemove={() => onChange(tools.filter((s) => toolKey(s) !== key))}
              />
            );
          })}
        </ul>
      )}
      <FieldError id={errorElementId} message={error} testId="agent-tools-error" />
    </section>
  );
}
