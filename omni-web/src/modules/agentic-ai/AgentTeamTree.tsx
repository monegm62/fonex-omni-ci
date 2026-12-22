import { useMemo } from 'react';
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
    <li
      className={clsx(
        'flex flex-col items-center',
        // Child of another node: a line up to the row line, and the row line itself
        // (half-length on the first and last child, none for an only child).
        path.size > 0 &&
          "relative px-3 pt-5 before:absolute before:top-0 before:start-1/2 before:h-5 before:border-s-2 before:border-[#CBD5E1] before:content-[''] after:absolute after:top-0 after:start-0 after:end-0 after:border-t-2 after:border-[#CBD5E1] after:content-[''] first:after:start-1/2 last:after:end-1/2 only:after:hidden"
      )}
    >
      <div
        data-testid={`agent-team-node-${node.id}`}
        className={clsx(
          'inline-flex min-h-11 w-[156px] flex-col items-center justify-center rounded-[8px] px-3 py-2 text-center shadow-xs',
          node.root
            ? 'bg-[var(--omni-primary)] text-white'
            : 'bg-white border border-[var(--omni-border-input)] text-[var(--omni-text-primary)]'
        )}
      >
        <span className="block max-w-full truncate text-[12px] font-semibold" title={node.name}>
          {node.name}
        </span>
        {node.root && <span className="block text-[10.5px] text-white/85">{t('agenticAi.agents.team.thisAgent')}</span>}
        {!node.is_active && <OmniBadge tone="neutral">{t('common.inactive')}</OmniBadge>}
      </div>
      {kids.length > 0 && (
        <>
          <span aria-hidden="true" className="h-5 border-s-2 border-[#CBD5E1]" />
          <ul className="flex justify-center">
            {kids.map((kid) => (
              <TreeNode key={kid.id} node={kid} edgesFrom={edgesFrom} byId={byId} path={nextPath} />
            ))}
          </ul>
        </>
      )}
    </li>
  );
}

/**
 * Read-only view of an agent's team (from `GET /agents/{id}/team`) as the reference's centred
 * org chart: the agent at the top centre and the sub-agents it can hand work to in a row below,
 * joined by lines. A nested list, so keyboard and screen-reader users get the same structure.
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
      className="mt-4 flex min-h-[168px] items-center overflow-x-auto rounded-[10px] border border-[var(--omni-border)] bg-[#F9FAFB] p-5"
    >
      {/* Auto margins centre a small team and keep a wide one scrollable from its start. */}
      <ul className="mx-auto flex w-max">
        <TreeNode node={displayRoot} edgesFrom={children} byId={byId} path={new Set<number>()} />
      </ul>
    </div>
  );
}
