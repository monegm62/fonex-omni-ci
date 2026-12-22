/* eslint-disable react-refresh/only-export-components -- the node-type table and the canvas context live with the nodes */
/** The cards on the canvas: Start, a step and its ports, and the Note. Memoised: 300 of them must stay smooth. */
import { createContext, memo, useContext, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Handle, NodeResizer, Position, useUpdateNodeInternals, type Node, type NodeProps, type NodeTypes } from '@xyflow/react';
import { AlertCircle, Copy, Info, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { Tooltip } from '@/components/shared/Tooltip';
import type { EditorStore } from './editorStore';
import { NOTE_SIZE, hasInput, limitFor, outputPorts, type Port, type Step } from './graph';
import { nodeIcon } from './nodeMeta';

export interface CanvasContextValue {
  store: EditorStore;
  readOnly: boolean;
  /** Keyboard connection: Enter on an output, then Enter on an input. */
  startConnection: (source: string, port: string) => void;
  endConnection: (target: string) => void;
  /** Asks first when the step's panel holds typed changes. */
  removeStep: (id: string) => void;
}

export const CanvasContext = createContext<CanvasContextValue | null>(null);
const useCanvas = () => useContext(CanvasContext)!;

export type StepNodeType = Node<{ step: Step }>;

const onKey = (action: () => void) => (e: KeyboardEvent) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  e.stopPropagation();
  action();
};

const toolButton =
  'inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md text-[#475569] hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]';

/** Duplicate · delete · info, above the card while it is hovered, focused or selected. */
function Toolbar({ step, selected }: { step: Step; selected: boolean }) {
  const { t } = useTranslation();
  const { store, readOnly, removeStep } = useCanvas();
  return (
    <div
      className={`nodrag nopan absolute bottom-full left-1/2 -translate-x-1/2 items-center pb-1 group-focus-within:flex group-hover:flex ${selected ? 'flex' : 'hidden'}`}
    >
      {!readOnly && step.type !== 'grouped' && (
        <button type="button" className={toolButton} aria-label={`${t('flowEditor.duplicate')} ${step.name}`} onClick={(e) => { e.stopPropagation(); store.getState().duplicate(step.id); }}>
          <Copy size={15} aria-hidden="true" />
        </button>
      )}
      {!readOnly && (
        <button type="button" className={toolButton} aria-label={`${t('flowEditor.delete')} ${step.name}`} onClick={(e) => { e.stopPropagation(); removeStep(step.id); }}>
          <Trash2 size={15} aria-hidden="true" />
        </button>
      )}
      <Tooltip content={t(`flowEditor.nodeDesc.${step.type}`, { defaultValue: step.type })}>
        <button type="button" className={toolButton} aria-label={`${t('flowEditor.info')} ${step.name}`} onClick={(e) => e.stopPropagation()}>
          <Info size={15} aria-hidden="true" />
        </button>
      </Tooltip>
    </div>
  );
}

function Input({ step }: { step: Step }) {
  const { t } = useTranslation();
  const { endConnection, readOnly } = useCanvas();
  return (
    <Handle
      type="target"
      id="in"
      position={Position.Left}
      className="flow-handle"
      style={{ top: 24 }}
      role="button"
      tabIndex={readOnly ? -1 : 0}
      aria-label={t('flowEditor.connectTo', { name: step.name })}
      onKeyDown={onKey(() => endConnection(step.id))}
    />
  );
}

function Output({ step, port, label, top }: { step: Step; port: Port; label: string; top?: number }) {
  const { t } = useTranslation();
  const { startConnection, readOnly } = useCanvas();
  return (
    <Handle
      type="source"
      id={port.id}
      position={Position.Right}
      className="flow-handle"
      style={top === undefined ? undefined : { top }}
      role="button"
      tabIndex={readOnly ? -1 : 0}
      aria-label={t('flowEditor.connectFrom', { name: label ? `${step.name}: ${label}` : step.name })}
      onKeyDown={onKey(() => startConnection(step.id, port.id))}
    />
  );
}

const useBad = (stepId: string) => useStore(useCanvas().store, (s) => s.problems.some((p) => p.step_id === stepId));
const badRing = 'ring-2 ring-[var(--omni-danger)] ring-offset-2';

/** Colour alone must not say it (WCAG 1.4.1). */
function BadMark({ className }: { className: string }) {
  const { t } = useTranslation();
  return <AlertCircle size={16} className={`shrink-0 text-[var(--omni-danger)] ${className}`} role="img" aria-label={t('flowEditor.errors')} />;
}

const StartNode = memo(function StartNode({ data: { step } }: NodeProps<StepNodeType>) {
  const { t } = useTranslation();
  const bad = useBad(step.id);
  return (
    <div
      className={`flex h-16 w-16 items-center justify-center rounded-full bg-[var(--omni-primary)] font-medium text-white shadow-md ${bad ? badRing : ''}`}
      data-problem={bad || undefined}
    >
      {t('flowEditor.start')}
      {bad && <BadMark className="absolute -top-1 right-0 rounded-full bg-white" />}
      <Output step={step} port={{ id: 'out', kind: 'out' }} label="" />
    </div>
  );
});

const StepNode = memo(function StepNode({ data: { step }, selected }: NodeProps<StepNodeType>) {
  const { t } = useTranslation();
  const bad = useBad(step.id);
  const ports = outputPorts(step);
  const main = ports.find((p) => p.id === 'out');
  const rows = ports.filter((p) => p !== main);
  const update = useUpdateNodeInternals();
  const signature = ports.map((p) => p.id).join(' ');
  // Only when the ports change: asking xyflow to measure on every mount is quadratic with many nodes.
  const measured = useRef(signature);
  useEffect(() => {
    if (measured.current === signature) return;
    measured.current = signature;
    update(step.id);
  }, [signature, step.id, update]);
  const [Icon, color] = nodeIcon(step.type);
  const label = (port: Port, index: number) => {
    if (port.kind === 'true') return t('automation.true');
    if (port.kind === 'false') return t('automation.false');
    if (port.kind === 'failure') return t('flowEditor.actionOfFailure');
    return port.title || `${t('flowEditor.button')} ${index + 1}`;
  };
  return (
    <div
      className={`group w-[210px] border bg-white shadow-sm ${rows.length ? 'rounded-xl' : 'rounded-full'} ${
        bad ? 'border-[var(--omni-danger)] ring-2 ring-[var(--omni-danger)]/40' : selected ? 'border-[var(--omni-primary)] ring-2 ring-[var(--omni-primary)]/30' : 'border-[#CBD5E1]'
      }`}
      data-problem={bad || undefined}
    >
      <Toolbar step={step} selected={Boolean(selected)} />
      {hasInput(step.type) && <Input step={step} />}
      <button type="button" className="flex h-12 w-full cursor-pointer items-center gap-2 px-4 text-start focus-visible:outline-2 focus-visible:outline-[var(--omni-primary)]">
        <Icon size={18} aria-hidden="true" color={color} className="shrink-0" />
        <span dir="auto" className="min-w-0 flex-1 truncate font-medium text-[var(--omni-text-primary)]">
          {step.name}
        </span>
        {bad && <BadMark className="" />}
      </button>
      {main && <Output step={step} port={main} label="" top={24} />}
      {rows.length > 0 && (
        <ul className="space-y-1.5 border-t border-[#E2E8F0] p-2">
          {rows.map((port, index) => (
            <li key={port.id} className="relative rounded-md border border-[var(--omni-primary)]/50 px-2 py-1 text-center text-xs text-[var(--omni-primary)]">
              <span dir="auto" className="block truncate">
                {label(port, index)}
              </span>
              <Output step={step} port={port} label={label(port, index)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});

const noteField = 'nodrag nopan w-full min-w-0 resize-none bg-transparent focus-visible:outline-2 focus-visible:outline-[#D97706]';

const NoteNode = memo(function NoteNode({ data: { step }, selected }: NodeProps<StepNodeType>) {
  const { t } = useTranslation();
  const { store, readOnly, removeStep } = useCanvas();
  const bad = useBad(step.id);
  const read = () => ({ title: String(step.settings.title ?? ''), comment: String(step.settings.comment ?? '') });
  const [{ from, typed }, setState] = useState(() => ({ from: step.settings, typed: read() }));
  // Undo, redo and restore replace the settings: drop what was typed, during render rather than in an effect.
  if (from !== step.settings) setState({ from: step.settings, typed: read() });
  const setTyped = (next: typeof typed) => setState({ from: step.settings, typed: next });
  // Typed text counts as unsaved at once, before the field is left.
  const differs = typed.title !== read().title || typed.comment !== read().comment;
  useEffect(() => {
    if (!differs) return undefined;
    store.getState().setTyping(step.id, true);
    return () => store.getState().setTyping(step.id, false);
  }, [differs, step.id, store]);
  // One history entry per edit: the note is recorded when the field is left.
  const commit = () => store.getState().update(step.id, { settings: { ...step.settings, ...typed } });
  return (
    <div className={`flex h-full w-full flex-col rounded-lg border border-[#FDE68A] bg-[#FEF9E7] p-2 shadow-md ${bad ? badRing : ''}`} data-problem={bad || undefined}>
      {!readOnly && (
        <NodeResizer
          isVisible={selected}
          minWidth={NOTE_SIZE.width}
          minHeight={NOTE_SIZE.height}
          onResizeEnd={(_, size) =>
            store.getState().update(step.id, { width: Math.round(size.width), height: Math.round(size.height), position: { x: size.x, y: size.y } })
          }
        />
      )}
      <div className="flex items-center gap-1 border-b border-[#FDE68A] pb-1">
        {bad && <BadMark className="" />}
        <input dir="auto" readOnly={readOnly} aria-label={t('flowEditor.title')} placeholder={t('flowEditor.title')} maxLength={limitFor('note', 'title', '')} value={typed.title} onChange={(e) => setTyped({ ...typed, title: e.target.value })} onBlur={commit} className={`${noteField} font-semibold`} />
        {!readOnly && (
          <button type="button" className={`nodrag ${toolButton}`} aria-label={`${t('flowEditor.delete')} ${step.name}`} onClick={() => removeStep(step.id)}>
            <Trash2 size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      <textarea dir="auto" readOnly={readOnly} aria-label={t('flowEditor.noteComment')} placeholder={t('flowEditor.noteComment')} maxLength={limitFor('note', 'comment', '')} value={typed.comment} onChange={(e) => setTyped({ ...typed, comment: e.target.value })} onBlur={commit} className={`nowheel ${noteField} mt-1 flex-1 text-sm`} />
    </div>
  );
});

export const nodeTypes: NodeTypes = { start: StartNode, step: StepNode, note: NoteNode };
