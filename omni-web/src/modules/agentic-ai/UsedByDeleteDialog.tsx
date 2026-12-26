import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUiStore } from '@/stores/ui.store';
import { ConfirmDialog } from './AgenticAiParts';
import { refusalOf } from './serverMessages';

export interface UsedByDeleteDialogProps {
  title: string;
  /** "Are you sure you want to delete {name}?" */
  body: string;
  testId: string;
  /** The names of the agents that use the item (read when the dialog opens). */
  loadUsedBy: (signal: AbortSignal) => Promise<string[]>;
  remove: () => Promise<void>;
  onCancel: () => void;
  /** A refusal the caller words itself: true when it did (no "could not delete" toast). */
  onRefused?: (err: unknown) => boolean;
  /** After the API deleted it: the caller toasts and moves on. */
  onDeleted: () => void;
}

/** Delete an item agents use (an MCP server, a custom tool): names those agents first. */
export function UsedByDeleteDialog({ title, body, testId, loadUsedBy, remove, onCancel, onDeleted, onRefused }: UsedByDeleteDialogProps) {
  const { t } = useTranslation();
  const pushToast = useUiStore((s) => s.pushToast);
  const [usedBy, setUsedBy] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    loadUsedBy(controller.signal).then(
      (names) => {
        if (!controller.signal.aborted) setUsedBy(names);
      },
      // The dialog still deletes; it just cannot name the agents.
      () => {
        if (!controller.signal.aborted) setUsedBy([]);
      }
    );
    return () => controller.abort();
  }, [loadUsedBy]);

  async function confirm(): Promise<void> {
    setDeleting(true);
    try {
      await remove();
      onDeleted();
    } catch (err) {
      if (onRefused?.(err)) return;
      pushToast({
        type: 'error',
        title: t('agenticAi.common.deleteFailed'),
        message: refusalOf(t, err),
      });
      setDeleting(false);
    }
  }

  return (
    <ConfirmDialog
      title={title}
      confirmLabel={t('common.delete')}
      busy={deleting || usedBy === null}
      cancelDisabled={deleting}
      testId={testId}
      onCancel={onCancel}
      onConfirm={() => void confirm()}
    >
      <p>{body}</p>
      {usedBy && usedBy.length > 0 && (
        <ul
          data-testid={`${testId.replace(/-dialog$/, '')}-dependents`}
          aria-label={t('agenticAi.agents.title')}
          className="list-disc ps-5 text-[var(--omni-text-primary)]"
        >
          {usedBy.map((name, i) => (
            // A read-only list; two agents may share a name.
            <li key={`${i}-${name}`} dir="auto">
              {name}
            </li>
          ))}
        </ul>
      )}
    </ConfirmDialog>
  );
}
