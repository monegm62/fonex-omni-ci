/** The settings panel of one step: Block Name, the type's fields, Discard and Save. */
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { OmniButton } from '@/design-system/OmniButton';
import { ConfirmDialog } from '@/modules/agentic-ai/AgenticAiParts';
import { BODIES } from './drawers';
import type { Problem } from './editorStore';
import { DrawerContext, TextField } from './fields';
import { checkSettings, type ProblemCode, type Step } from './graph';

export interface DrawerHandle {
  /** Saves what is typed into the step; false when a field has to be fixed first. */
  apply: () => boolean;
}

export interface NodeDrawerProps {
  step: Step;
  channel: string;
  flowId: number;
  readOnly: boolean;
  problems: Problem[];
  onSave: (patch: Pick<Step, 'name' | 'settings'>) => void;
  onClose: () => void;
  /** Grouped: open the step's own canvas. */
  onStartCanvas: () => void;
  /** False at the deepest level a canvas may be nested. */
  canNest?: boolean;
  onDirty?: (dirty: boolean) => void;
  handle?: Ref<DrawerHandle>;
}

export function NodeDrawer({ step, channel, flowId, readOnly, problems, onSave, onClose, onStartCanvas, canNest = true, onDirty, handle }: NodeDrawerProps) {
  const { t } = useTranslation();
  const [base, setBase] = useState({ name: step.name, settings: step.settings });
  const [draft, setDraft] = useState(base);
  const [asking, setAsking] = useState(false);
  // Undo, redo and restore change the step under the open panel.
  if (step.settings !== base.settings || step.name !== base.name) {
    const next = { name: step.name, settings: step.settings };
    setBase(next);
    setDraft(next);
  }
  const dirty = draft !== base && JSON.stringify(draft) !== JSON.stringify(base);
  useEffect(() => {
    onDirty?.(dirty);
    return () => onDirty?.(false);
  }, [dirty, onDirty]);

  const issues = checkSettings({ ...step, ...draft }, channel);
  const errorFor = (path: string) =>
    issues.find((i) => i.path === path)?.code ?? (problems.find((p) => p.field === path)?.code as ProblemCode | undefined);

  const apply = () => {
    if (readOnly || !dirty) return true;
    if (issues.some((i) => i.blocking)) {
      panel.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return false;
    }
    onSave(draft);
    return true;
  };
  useImperativeHandle(handle, () => ({ apply }));

  // Focus follows the panel: into it when it opens, back to where it was when it closes.
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const node = panel.current;
    node?.focus();
    return () => {
      if (opener?.isConnected && (document.activeElement === document.body || node?.contains(document.activeElement))) {
        // After React has removed the panel.
        queueMicrotask(() => opener.focus());
      }
    };
  }, []);

  const set = (patch: Record<string, unknown>) => setDraft((d) => ({ ...d, settings: { ...d.settings, ...patch } }));
  const Body = BODIES[step.type];
  const typeName = t(`flowEditor.node.${step.type}`, { defaultValue: step.type });
  const canvas = step.type === 'grouped' && draft.settings.mode !== 'flow' && (canNest || Boolean(step.steps));

  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={typeName}
      className="absolute bottom-3 start-3 top-3 z-20 flex w-[340px] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-xl border border-[var(--omni-border)] bg-white shadow-xl"
    >
      <header className="flex items-center justify-between bg-[#CDEBEF] px-4 py-2">
        <h2 className="font-semibold text-[var(--omni-primary)]">{typeName}</h2>
        <button
          type="button"
          aria-label={t('common.close')}
          onClick={() => (dirty ? setAsking(true) : onClose())}
          className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-md text-[var(--omni-primary)] hover:bg-white/60"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <DrawerContext.Provider value={{ type: step.type, channel, errorFor }}>
        <div className="flex-1 overflow-y-auto p-4">
          <fieldset disabled={readOnly} className="space-y-3">
            <TextField label={t('flowEditor.blockName')} path="name" value={draft.name} onChange={(name) => setDraft((d) => ({ ...d, name }))} />
            {Body && <Body s={draft.settings} set={set} flowId={flowId} />}
          </fieldset>
          {canvas && (!readOnly || step.steps) && (
            <OmniButton
              variant="secondary"
              className="mt-3 w-full"
              onClick={() => {
                if (apply()) onStartCanvas();
              }}
            >
              {(step.steps?.length ?? 0) > 1 ? (
                t('flowEditor.goToCanvas')
              ) : (
                <>
                  <span aria-hidden="true">+</span>
                  {t('flowEditor.startNewCanvas')}
                </>
              )}
            </OmniButton>
          )}
        </div>
      </DrawerContext.Provider>
      {!readOnly && (
        <footer className="flex justify-end gap-2 border-t border-[var(--omni-border)] p-3">
          <OmniButton variant="secondary" onClick={onClose}>
            {t('flowEditor.discard')}
          </OmniButton>
          <OmniButton
            onClick={() => {
              if (apply()) onClose();
            }}
          >
            {t('flowEditor.save')}
          </OmniButton>
        </footer>
      )}
      {asking && (
        <ConfirmDialog
          title={t('agenticAi.common.discardTitle')}
          confirmLabel={t('agenticAi.common.discard')}
          cancelLabel={t('agenticAi.common.keepEditing')}
          onCancel={() => setAsking(false)}
          onConfirm={onClose}
        >
          <p>{t('agenticAi.common.discardBody')}</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
