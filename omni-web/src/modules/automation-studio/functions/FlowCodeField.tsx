import { useContext, useId, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CodeField } from '@/components/shared/CodeField';
import { Modal } from '@/components/shared/Modal';
import { OmniButton } from '@/design-system/OmniButton';
import { DrawerContext, problemKey, TextField } from '../editor/fields';

interface FlowCodeFieldProps {
  label: string;
  path: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}

/** A step's code: the small area of the panel, and the editor in a dialog over it. */
export function FlowCodeField(props: FlowCodeFieldProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const problem = useContext(DrawerContext).errorFor(props.path);
  return (
    <div className="space-y-2">
      <TextField {...props} code />
      <OmniButton variant="secondary" type="button" onClick={() => setOpen(true)}>
        <Maximize2 className="h-4 w-4" aria-hidden="true" />
        {t('functions.openInEditor')}
      </OmniButton>
      {open && (
        <Modal
          open
          closeOnEscape={false}
          onClose={() => setOpen(false)}
          ariaLabelledBy={titleId}
          // `nokey`: the flow behind must not delete or undo on keys pressed here.
          panelClassName="nokey w-full max-w-3xl"
          // Escape closes the dialog unless the editor used it (its completion list, a selection).
          onPanelKeyDown={(e) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            e.stopPropagation();
            setOpen(false);
          }}
        >
          <div className="max-h-[90vh] space-y-3 overflow-y-auto rounded-xl bg-white p-6 shadow-xl">
            <h2 id={titleId} className="text-lg font-semibold text-[var(--omni-text-primary)]">
              {props.label}
            </h2>
            <CodeField label={props.label} value={props.value} onChange={props.onChange} />
            {problem && (
              <p role="alert" className="text-sm text-[var(--omni-danger-dark)]">
                {t(problemKey(problem))}
              </p>
            )}
            {/* After the editor: the dialog's focus trap cycles between buttons and fields. */}
            <div className="flex justify-end">
              <OmniButton type="button" onClick={() => setOpen(false)}>
                {t('common.close')}
              </OmniButton>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
