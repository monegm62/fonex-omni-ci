import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { getAiApi, type AiAgentTool } from '@/app/aiApi';
import { OmniBadge } from '@/design-system/OmniBadge';
import { useDismissable } from '@/modules/reports/components/useDismissable';
import { FIELD_CLASS, FieldError, InfoTip, SwitchField } from './AgenticAiParts';
import { ADD_BUTTON_CLASS } from './AgentCapabilities';
import { toolKey } from './format';

interface ToolGroup {
  serverName: string;
  tools: AiAgentTool[];
}

/** The picker's choices: the built-in server first (under the product's name), then each installed one. */
async function loadToolGroups(product: string, customLabel: string, signal: AbortSignal): Promise<ToolGroup[]> {
  const api = getAiApi();
  const [{ items: servers }, custom] = await Promise.all([api.listMcps('', signal), api.listCustomTools('', signal)]);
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
      hitl: false,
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
        hitl: false,
        terminal: false,
        available: tool.available,
      })),
    };
  });
  // The built-in server first, then the installed ones, then the workspace's custom tools.
  return [...serverGroups, customGroup];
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
    loadToolGroups(product, t('agenticAi.agents.form.customTools'), controller.signal).then(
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

export interface AgentToolsSectionProps {
  /** The product's name: the built-in tools' server. */
  product: string;
  tools: AiAgentTool[];
  onChange: (next: AiAgentTool[]) => void;
  error?: string;
  errorId?: string;
}

/**
 * The agent's Tools: "+ Add" by server, one row per tool with its name (monospace), its server,
 * and the two switches HITL (pause for a reviewer; Terminal turns on with it) and Terminal.
 */
export function AgentToolsSection({ product, tools, onChange, error, errorId }: AgentToolsSectionProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const fallbackErrorId = useId();
  const errorElementId = errorId ?? fallbackErrorId;
  /** Terminal as it was before HITL turned it on, per tool: HITL off gives it back. */
  const terminalBeforeHitl = useRef(new Map<string, boolean>());

  function update(key: string, patch: Partial<AiAgentTool>): void {
    onChange(tools.map((tool) => (toolKey(tool) === key ? { ...tool, ...patch } : tool)));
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
        <ul className="space-y-2">
          {tools.map((tool) => {
            const key = toolKey(tool);
            const server =
              tool.kind === 'builtin'
                ? product
                : tool.kind === 'custom'
                  ? t('agenticAi.agents.form.customTools')
                  : (tool.server_name ?? '');
            const name = tool.name ?? key;
            return (
              <li
                key={key}
                role="group"
                aria-label={name}
                data-testid={`agent-tool-${key}`}
                className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-[8px] border border-[var(--omni-border-input)] bg-white ps-3 pe-1 py-1"
              >
                <div className="min-w-[180px] flex-1">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[13px] text-[var(--omni-text-primary)] break-all" dir="ltr">
                      {name}
                    </span>
                    {!tool.available && <OmniBadge tone="neutral">{t('agenticAi.mcps.unavailable')}</OmniBadge>}
                  </p>
                  <p className="text-[12px] text-[var(--omni-text-secondary)]" dir="auto">
                    {server}
                  </p>
                </div>
                <SwitchField
                  label={t('agenticAi.agents.form.hitl')}
                  info={t('agenticAi.agents.form.hitlInfo')}
                  checked={tool.hitl}
                  onChange={(next) => setHitl(tool, next)}
                />
                <SwitchField
                  label={t('agenticAi.agents.form.terminal')}
                  info={t('agenticAi.agents.form.terminalInfo')}
                  checked={tool.hitl || tool.terminal}
                  disabled={tool.hitl}
                  description={tool.hitl ? t('agenticAi.agents.form.hitlInfo') : undefined}
                  onChange={(next) => update(key, { terminal: next })}
                />
                <button
                  type="button"
                  aria-label={t('agenticAi.common.removeItem', { name })}
                  onClick={() => onChange(tools.filter((s) => toolKey(s) !== key))}
                  className="h-9 w-9 inline-flex items-center justify-center rounded-md text-[var(--omni-text-secondary)] hover:bg-[#F3F4F6] hover:text-[var(--omni-danger-dark)] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <FieldError id={errorElementId} message={error} testId="agent-tools-error" />
    </section>
  );
}
