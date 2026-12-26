import { useEffect, useId, useState } from 'react';
import { Link, useParams } from 'react-router';
import { AlertCircle, Pencil, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AiApiError, getAiApi, type AiMcpServer, type AiMcpTool, type AiTask } from '@/app/aiApi';
import { OmniBreadcrumbCard } from '@/components/shell/OmniBreadcrumbCard';
import { OmniBadge } from '@/design-system/OmniBadge';
import { OmniButton } from '@/design-system/OmniButton';
import { OmniCard } from '@/design-system/OmniCard';
import { useUiStore } from '@/stores/ui.store';
import { LINK_BUTTON_SECONDARY } from './AgenticAiParts';
import { routeId, serverMessage } from './format';
import { SyncAnnouncer, TaskProgressBar } from './KnowledgeBaseParts';
import { McpKindBadge, McpStatusBadge } from './McpParts';
import { PageStateCard } from './PageStateCard';
import { sayServerError } from './sourceForm';
import { useProductName } from './useProductName';
import { isTaskRunning, useTaskProgress } from './useTaskProgress';

/** The API's cool-down when a 429 carries no Retry-After. */
const COOLDOWN_MS = 10 * 60_000;
/** While a sync started elsewhere runs, the server is read again this often. */
const SYNC_REFRESH_MS = 2000;

function remaining(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

/** `/agentic-ai/mcps/:id` (`built-in` for the product's own tools): a new id mounts a fresh page. */
export function McpServerView() {
  const { id } = useParams();
  return <McpServerPage key={id ?? ''} />;
}

/**
 * A server's page, like the reference: breadcrumb "MCPs > name" with its status and kind,
 * then the "Tools" card ([Sync Tools] on external servers) with one card per tool.
 */
function McpServerPage() {
  const { t } = useTranslation();
  const params = useParams();
  const product = useProductName();
  const pushToast = useUiStore((s) => s.pushToast);
  const cooldownId = useId();
  const serverId: number | 'built-in' | null = params.id === 'built-in' ? 'built-in' : routeId(params.id);

  const [server, setServer] = useState<AiMcpServer | null>(null);
  const [tools, setTools] = useState<AiMcpTool[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'notFound' | 'failed'>(
    serverId === null ? 'notFound' : 'loading'
  );
  const [reloadKey, setReloadKey] = useState(0);
  const [starting, setStarting] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [refusedUntil, setRefusedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const { task, follow } = useTaskProgress((settled: AiTask) => {
    const ok = settled.status === 'completed';
    const message = ok ? t('agenticAi.mcps.synced') : t('agenticAi.mcps.syncFailed');
    setAnnouncement(message);
    pushToast({ type: ok ? 'success' : 'error', title: message, message: ok ? undefined : (settled.error ?? undefined) });
    setReloadKey((k) => k + 1);
  });
  const syncRunning = isTaskRunning(task);

  useEffect(() => {
    if (serverId === null) return undefined;
    const controller = new AbortController();
    async function load(id: number | 'built-in'): Promise<void> {
      try {
        const api = getAiApi();
        const [found, list] = await Promise.all([
          api.getMcp(id, controller.signal),
          api.getMcpTools(id, controller.signal),
        ]);
        if (controller.signal.aborted) return;
        setServer(found);
        setTools(list.items);
        setNow(Date.now());
        setLoadState('ready');
        if (found.task && isTaskRunning({ ...found.task, kind: 'mcp_sync', error: null })) {
          follow({ ...found.task, kind: 'mcp_sync', error: null });
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setLoadState(err instanceof AiApiError && err.status === 404 ? 'notFound' : 'failed');
      }
    }
    void load(serverId);
    return () => controller.abort();
  }, [serverId, reloadKey, follow]);

  // A sync started elsewhere without a task we follow: read again until it ends.
  const syncingElsewhere = server?.sync_status === 'syncing' && !syncRunning;
  useEffect(() => {
    if (!syncingElsewhere) return undefined;
    const timer = setTimeout(() => setReloadKey((k) => k + 1), SYNC_REFRESH_MS);
    return () => clearTimeout(timer);
  }, [syncingElsewhere, server]);

  const serverUntil = server?.next_sync_allowed_at ? Date.parse(server.next_sync_allowed_at) : 0;
  const cooldownUntil = Math.max(Number.isNaN(serverUntil) ? 0 : serverUntil, refusedUntil);
  const coolingDown = cooldownUntil > now;

  useEffect(() => {
    if (!coolingDown) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [coolingDown]);

  async function syncTools(): Promise<void> {
    if (typeof serverId !== 'number') return;
    setStarting(true);
    setSyncError(null);
    setAnnouncement('');
    try {
      follow(await getAiApi().syncMcp(serverId));
    } catch (err) {
      if (err instanceof AiApiError && err.status === 429) {
        const at = Date.now();
        setNow(at);
        setRefusedUntil(at + (err.retryAfterSeconds !== null ? err.retryAfterSeconds * 1000 : COOLDOWN_MS));
      } else {
        setSyncError(sayServerError(t, err, 'agenticAi.mcps.syncFailed'));
      }
    } finally {
      setStarting(false);
    }
  }

  const name = server ? (server.built_in ? product : (server.name ?? '')) : '…';
  const breadcrumbs = [{ label: t('agenticAi.mcps.title'), to: '/agentic-ai/mcps' }, { label: name }];

  if (loadState !== 'ready' || !server) {
    return (
      <PageStateCard
        breadcrumbs={breadcrumbs}
        state={loadState === 'ready' ? 'loading' : loadState}
        testIdPrefix="mcp"
        onRetry={() => setReloadKey((k) => k + 1)}
      />
    );
  }

  const external = !server.built_in;
  const notice = server.notice;
  const known = notice ? serverMessage(notice) : null;
  const translatedNotice = known ? t(known.key, known.values) : notice;

  return (
    <div data-testid="mcp-server-view" className="space-y-4">
      <OmniBreadcrumbCard
        items={breadcrumbs}
        badge={
          <span className="inline-flex items-center gap-1.5">
            <McpStatusBadge server={server} />
            <McpKindBadge builtIn={server.built_in} />
          </span>
        }
        actions={
          external ? (
            <Link to={`/agentic-ai/mcps/${server.id}/edit`} className={LINK_BUTTON_SECONDARY}>
              <Pencil className="h-4 w-4" aria-hidden="true" />
              <span>{t('agenticAi.mcps.edit')}</span>
            </Link>
          ) : undefined
        }
      />

      {notice && (
        <div
          role="alert"
          data-testid="mcp-notice"
          className="flex items-start gap-2 rounded-[8px] border border-red-200 bg-[var(--omni-badge-danger-bg)] px-4 py-3 text-sm text-[var(--omni-danger-dark)]"
        >
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            {translatedNotice}
            {server.sync_error && (
              <>
                {' '}
                <span dir="auto">{server.sync_error}</span>
              </>
            )}
          </span>
        </div>
      )}

      <OmniCard data-testid="mcp-tools">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[var(--omni-text-primary)]">{t('agenticAi.mcps.tools')}</h2>
          {external && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {coolingDown && (
                <p
                  id={cooldownId}
                  data-testid="mcp-cooldown"
                  className="max-w-xs text-[12.5px] text-[var(--omni-text-secondary)]"
                >
                  {t('agenticAi.mcps.cooldown')}{' '}
                  <span className="tabular-nums" dir="ltr">
                    ({remaining(cooldownUntil - now)})
                  </span>
                </p>
              )}
              <OmniButton
                variant="secondary"
                disabled={coolingDown || syncRunning || starting || server.sync_status === 'syncing'}
                aria-busy={starting || syncRunning || undefined}
                aria-describedby={coolingDown ? cooldownId : undefined}
                onClick={() => void syncTools()}
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>{t('agenticAi.mcps.syncTools')}</span>
              </OmniButton>
            </div>
          )}
        </div>

        {syncError && (
          <p role="alert" data-testid="mcp-sync-error" className="mb-3 text-sm text-[var(--omni-danger-dark)]">
            {syncError}
          </p>
        )}

        {task && syncRunning && (
          <div className="mb-4">
            <TaskProgressBar task={task} label={name} testId="mcp-task-progress" />
          </div>
        )}

        {tools.length === 0 ? (
          <p className="rounded-[8px] border border-[var(--omni-border)] bg-[#F9FAFB] px-3 py-2.5 text-[13px] text-[var(--omni-text-secondary)]">
            {t('agenticAi.mcps.noTools')}
          </p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {tools.map((item) => (
              <li
                key={item.id ?? item.builtin_key ?? item.name}
                data-testid={`mcp-tool-${item.name}`}
                className="rounded-[10px] border border-[var(--omni-border)] bg-white px-4 py-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[16px] font-semibold text-[var(--omni-text-primary)] break-all" dir="ltr">
                    {item.name}
                  </span>
                  {item.available ? (
                    <OmniBadge tone="success">{t('agenticAi.mcps.available')}</OmniBadge>
                  ) : (
                    <OmniBadge tone="neutral">{t('agenticAi.mcps.unavailable')}</OmniBadge>
                  )}
                </div>
                {item.description && (
                  <p
                    className="mt-1.5 line-clamp-3 text-[15px] leading-5 text-[var(--omni-text-secondary)]"
                    title={item.description}
                    dir="auto"
                  >
                    {item.description}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </OmniCard>

      <SyncAnnouncer message={announcement} testId="mcp-announcer" />
    </div>
  );
}
