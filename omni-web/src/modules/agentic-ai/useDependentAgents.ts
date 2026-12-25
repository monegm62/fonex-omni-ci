import { useEffect, useState } from 'react';
import { getAiApi } from '@/app/aiApi';

/**
 * Names of the agents that use the item a delete dialog is open for (`field` holds its id),
 * read when the dialog opens. `loading` stays true until the names are known for THIS item:
 * an answer that arrives after the dialog closed or moved to another item is dropped.
 */
export function useDependentAgents(
  targetId: number | null,
  field: 'sub_agent_ids' | 'skill_ids' | 'source_ids'
): { names: string[]; loading: boolean } {
  const [found, setFound] = useState<{ id: number; names: string[] } | null>(null);

  useEffect(() => {
    if (targetId === null) return undefined;
    let cancelled = false;
    getAiApi()
      .listAgents()
      .then(
        (res) => res.items.filter((a) => a[field].includes(targetId)).map((a) => a.name),
        // The dialog still deletes; it just cannot name the agents that lose the item.
        () => []
      )
      .then((names) => {
        if (!cancelled) setFound({ id: targetId, names });
      });
    return () => {
      cancelled = true;
      // Reopening the same item reads its dependents again instead of showing old names.
      setFound(null);
    };
  }, [targetId, field]);

  const loading = targetId !== null && found?.id !== targetId;
  return { names: loading || !found ? [] : found.names, loading };
}
