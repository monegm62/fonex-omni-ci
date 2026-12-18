import { useMemo } from 'react';
import { Bot } from 'lucide-react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { AiTeamGraph, AiTeamNode } from '@/app/aiApi';
import { OmniBadge } from '@/design-system/OmniBadge';

interface TreeNodeProps {
  node: AiTeamNode;
  edgesFrom: Map<number, number[]>;
  byId: Map<number, AiTeamNode>;
  path: ReadonlySet<number>;
}

function TreeNode({ node, edgesFrom, byId, path }: TreeNodeProps) {
  const { t } = useTranslation();
  const kids = (edgesFrom.get(node.id) ?? [])
    .filter((id) => !path.has(id))
    .map((id) => byId.get(id))
    .filter((child): child is AiTeamNode => Boolean(child));
  const nextPath = new Set(path).add(node.id);

  return (
    <li>
      <div
        data-testid={`agent-team-node-${node.id}`}
        className={clsx(
          'inline-flex min-h-11 max-w-[260px] items-center gap-2.5 rounded-[8px] px-3.5 py-2 text-start shadow-xs',
          node.root
            ? 'bg-[var(--omni-primary)] text-white'
            : 'bg-white border border-[var(--omni-border-input)] text-[var(--omni-text-primary)]'
        )}
      >
        <Bot className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-semibold">{node.name}</span>
          {node.root && (
            <span className="block text-[11.5px] text-white/85">{t('agenticAi.agents.team.thisAgent')}</span>
          )}
        </span>
        {!node.is_active && <OmniBadge tone="neutral">{t('common.inactive')}</OmniBadge>}
      </div>
      {kids.length > 0 && (
        <ul className="mt-3 ms-5 space-y-3 border-s-2 border-[#CBD5E1] ps-5">
          {kids.map((kid) => (
            <TreeNode key={kid.id} node={kid} edgesFrom={edgesFrom} byId={byId} path={nextPath} />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Read-only view of an agent's team (from `GET /agents/{id}/team`): the agent at the top and
 * the sub-agents it can hand work to, nested. A nested list, so keyboard and screen-reader
 * users get the same structure as the picture.
 */
export function AgentTeamTree({ graph, rootName }: { graph: AiTeamGraph | null; rootName: string }) {
  const { t } = useTranslation();
  const { root, children, byId } = useMemo(() => {
    const nodes = graph?.nodes ?? [];
    const map = new Map<number, AiTeamNode>(nodes.map((n) => [n.id, n]));
    const edges = new Map<number, number[]>();
    for (const edge of graph?.edges ?? []) {
      edges.set(edge.from, [...(edges.get(edge.from) ?? []), edge.to]);
    }
    const rootNode = nodes.find((n) => n.root) ?? {
      id: 0,
      name: rootName,
      is_active: true,
      root: true,
    };
    return { root: rootNode, children: edges, byId: map };
  }, [graph, rootName]);

  const displayRoot = rootName.trim() ? { ...root, name: rootName.trim() } : root;

  return (
    <div
      role="group"
      aria-label={t('agenticAi.agents.team.graphLabel')}
      data-testid="agent-team-tree"
      className="mt-4 overflow-x-auto rounded-[10px] border border-[var(--omni-border)] bg-[#F9FAFB] p-5"
    >
      <ul>
        <TreeNode node={displayRoot} edgesFrom={children} byId={byId} path={new Set<number>()} />
      </ul>
    </div>
  );
}
