/** The xyflow surface over the store's current canvas. It stays left to right in every language. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  Background,
  BackgroundVariant,
  MarkerType,
  ReactFlow,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './editor.css';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { currentCanvas, type EditorStore } from './editorStore';
import { hasInput, type Position, type Step } from './graph';
import { CanvasContext, nodeTypes, type StepNodeType } from './nodes';

export const DRAG_TYPE = 'application/x-fonex-node';

const kind = (step: Step) => (step.type === 'start' ? 'start' : step.type === 'note' ? 'note' : 'step');

function toNode(step: Step, old?: StepNodeType): StepNodeType {
  return {
    ...old,
    id: step.id,
    type: kind(step),
    position: step.position,
    data: { step },
    deletable: step.type !== 'start',
    ...(step.type === 'note' ? { width: step.width, height: step.height } : {}),
  };
}

interface FlowCanvasProps {
  store: EditorStore;
  readOnly: boolean;
  viewport: Viewport;
  onViewport: (viewport: Viewport) => void;
  onOpen: (stepId: string | null) => void;
  onDropNode: (type: string, position: Position) => void;
  onRemove: (stepIds: string[], edgeIds?: string[]) => void;
  /** The port a keyboard connection started from. */
  pending: { source: string; port: string } | null;
  setPending: (pending: { source: string; port: string } | null) => void;
}

export function FlowCanvas({ store, readOnly, viewport, onViewport, onOpen, onDropNode, onRemove, pending, setPending }: FlowCanvasProps) {
  const { t, i18n } = useTranslation();
  const canvas = useStore(store, currentCanvas);
  const focus = useStore(store, (s) => s.focus);
  const { screenToFlowPosition } = useReactFlow();
  const [nodes, setNodes] = useState<StepNodeType[]>(() => canvas.steps.map((s) => toNode(s)));
  const [edges, setEdges] = useState<Edge[]>([]);

  // Unchanged steps keep their node object, so xyflow re-renders only what moved or changed.
  useLayoutEffect(() => {
    setNodes((previous) => {
      const known = new Map(previous.map((n) => [n.id, n]));
      return canvas.steps.map((step) => {
        const old = known.get(step.id);
        return old && old.data.step === step ? old : toNode(step, old);
      });
    });
  }, [canvas.steps]);

  useLayoutEffect(() => {
    const names = new Map(canvas.steps.map((s) => [s.id, s.type === 'start' ? t('flowEditor.start') : s.name]));
    setEdges((previous) => {
      const selected = new Set(previous.filter((e) => e.selected).map((e) => e.id));
      return canvas.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.source_port,
        targetHandle: 'in',
        ariaLabel: t('flowEditor.edgeLabel', { source: names.get(edge.source), target: names.get(edge.target) }),
        selected: selected.has(edge.id),
        markerEnd: { type: MarkerType.ArrowClosed },
      }));
    });
  }, [canvas.edges, canvas.steps, t]);

  useLayoutEffect(() => {
    if (!focus) return;
    setNodes((previous) =>
      previous.map((n) => (Boolean(n.selected) === (n.id === focus.id) ? n : { ...n, selected: n.id === focus.id })),
    );
  }, [focus]);

  const onNodesChange = useCallback(
    (changes: NodeChange<StepNodeType>[]) => {
      // Removal goes through the store (`onDelete`), which then drives the nodes.
      setNodes((previous) => applyNodeChanges(changes.filter((c) => c.type !== 'remove'), previous));
      const moved: Record<string, Position> = {};
      for (const change of changes) {
        if (change.type === 'position' && !change.dragging && change.position) moved[change.id] = change.position;
      }
      if (!readOnly && Object.keys(moved).length) store.getState().move(moved);
    },
    [readOnly, store],
  );
  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    setEdges((previous) => applyEdgeChanges(changes.filter((c) => c.type !== 'remove'), previous));
  }, []);
  const onConnect = useCallback(
    (c: Connection) => store.getState().connect(c.source, c.sourceHandle ?? 'out', c.target),
    [store],
  );
  const isValidConnection = useCallback(
    (c: Connection | Edge) => {
      const target = currentCanvas(store.getState()).steps.find((s) => s.id === c.target);
      return c.source !== c.target && target !== undefined && hasInput(target.type);
    },
    [store],
  );

  // Refs, so that the context every node reads does not change on each render.
  const pendingRef = useRef(pending);
  const removeRef = useRef(onRemove);
  useEffect(() => {
    pendingRef.current = pending;
    removeRef.current = onRemove;
  }, [pending, onRemove]);
  const from = pending && canvas.steps.find((s) => s.id === pending.source);

  const context = useMemo(
    () => ({
      store,
      readOnly,
      removeStep: (id: string) => removeRef.current([id]),
      startConnection: (source: string, port: string) => {
        if (!readOnly) setPending({ source, port });
      },
      endConnection: (target: string) => {
        const from = pendingRef.current;
        if (from) store.getState().connect(from.source, from.port, target);
        setPending(null);
      },
    }),
    [store, readOnly, setPending],
  );

  const ariaLabelConfig = useMemo(
    () => ({
      'node.a11yDescription.default': t('flowEditor.nodeA11y'),
      'node.a11yDescription.keyboardDisabled': t('flowEditor.nodeA11y'),
      'node.a11yDescription.ariaLiveMessage': ({ x, y }: { x: number; y: number }) => `${Math.round(x)}, ${Math.round(y)}`,
      'edge.a11yDescription.default': t('flowEditor.edgeA11y'),
      'handle.ariaLabel': t('flowEditor.canvas'),
    }),
    [t],
  );

  return (
    <CanvasContext.Provider value={context}>
      <div
        dir="ltr"
        className="h-full w-full"
        onDragOver={(e: DragEvent) => {
          if (!readOnly && e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault();
        }}
        onDrop={(e: DragEvent) => {
          const type = e.dataTransfer.getData(DRAG_TYPE);
          if (readOnly || !type) return;
          e.preventDefault();
          onDropNode(type, screenToFlowPosition({ x: e.clientX, y: e.clientY }));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setPending(null);
        }}
      >
        <p role="status" className="sr-only">
          {from ? t('flowEditor.connecting', { name: from.type === 'start' ? t('flowEditor.start') : from.name }) : ''}
        </p>
        <ReactFlow
          aria-label={t('flowEditor.canvas')}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          isValidConnection={isValidConnection}
          onDelete={({ nodes: gone, edges: cut }) => onRemove(gone.map((n) => n.id), cut.map((e) => e.id))}
          onNodeClick={(_, node) => {
            if (node.type === 'step') onOpen(node.id);
          }}
          onPaneClick={() => setPending(null)}
          onMoveEnd={(_, next) => onViewport(next)}
          defaultViewport={viewport}
          deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          edgesFocusable={!readOnly}
          ariaLabelConfig={ariaLabelConfig}
          attributionPosition={i18n.dir() === 'rtl' ? 'bottom-right' : 'bottom-left'}
          minZoom={0.1}
          maxZoom={2}
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={2} color="#CBD5E1" />
        </ReactFlow>
      </div>
    </CanvasContext.Provider>
  );
}
