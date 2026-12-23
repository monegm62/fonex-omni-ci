import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { DialogShell } from '../automationUi';
import type { FlowRef } from './functionModel';

/** A refused delete or rename: the flows that call the function. */
export function InUseDialog({ flows, onClose }: { flows: FlowRef[] | null; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <DialogShell open={flows !== null} title={t('functions.inUse')} onClose={onClose}>
      <ul className="mt-4 space-y-2">
        {flows?.map((flow) => (
          <li key={flow.id}>
            <Link
              to={`/setup/automation/flows/${flow.id}`}
              onClick={onClose}
              dir="auto"
              className="text-sm font-medium text-[var(--omni-primary)] underline underline-offset-2"
            >
              {flow.name}
            </Link>
          </li>
        ))}
      </ul>
    </DialogShell>
  );
}
