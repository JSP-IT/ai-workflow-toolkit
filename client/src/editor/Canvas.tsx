import { nodeType, outputsOf, type Definition, type WorkflowNode } from '@awt/shared';
import {
  Background, Controls, Handle, MiniMap, NodeChangeset, Position, ReactFlow, useReactFlow, type Connection, type Edge, type Node, type NodeProps,
} from '@xyflow/react';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { NodeIcon } from '../components/NodeIcon.tsx';
import { Status } from '../components/status.tsx';
import { useI18n } from '../i18n/index.tsx';
import { mayConnect } from './model.ts';

export interface StepData extends Record<string, unknown> {
  node: WorkflowNode;
  status?: string | undefined;
  problem?: 'error' | 'warning' | undefined;
}
type StepNode = Node<StepData, 'step'>;

const Step = memo(function Step({ data, selected, isConnectable }: NodeProps<StepNode>) {
  const { text, t } = useI18n();
  const { node, status, problem } = data;
  const type = nodeType(node.type);
  const outputs = outputsOf(node);
  const plain = outputs.length === 1;
  return (
    <div className={`step ${selected ? 'step--selected' : ''} ${status ? `step--${status}` : ''} ${problem ? `step--has-${problem}` : ''}`}>
      {node.type !== 'start' && <Handle type="target" position={Position.Left} isConnectable={isConnectable} />}
      <div className="step__main">
        <NodeIcon type={node.type} size={18} />
        <div className="step__text">
          <span className="step__name">{node.name}</span>
          <span className="step__type">{type ? text(type.label) : node.type}</span>
        </div>
        {problem === 'error' && <AlertCircle className="step__problem step__problem--error" size={16} aria-label={t('editor.problems')} />}
        {problem === 'warning' && <AlertTriangle className="step__problem step__problem--warning" size={16} aria-label={t('editor.problems')} />}
        {plain && <Handle type="source" id={outputs[0]!.id} position={Position.Right} isConnectable={isConnectable} />}
      </div>
      {!plain && outputs.map((o) => (
        <div key={o.id} className="step__output">
          {text(o.label)}
          <Handle type="source" id={o.id} position={Position.Right} isConnectable={isConnectable} />
        </div>
      ))}
      {status && <div className="step__status"><Status status={status} small /></div>}
    </div>
  );
});
const NODE_TYPES = { step: Step };

export const DRAG_TYPE = 'application/x-awt-step';

interface Props {
  definition: Definition;
  selected: string | null;
  onSelect: (id: string | null) => void;
  statuses?: Record<string, string>;
  problems?: Record<string, 'error' | 'warning'>;
  readOnly?: boolean;
  /** The step that is shown first when the whole workflow would be too small to read. */
  focus?: string | undefined;
  onMove?: (positions: Record<string, { x: number; y: number }>) => void;
  onConnect?: (source: string, output: string, target: string) => void;
  onDelete?: (nodes: string[], edges: string[]) => void;
  onDropType?: (type: string, at: { x: number; y: number }) => void;
}

/** The drawing of a workflow. The definition is the truth: the canvas only shows it and tells what the person did. */
export function Canvas({ definition, selected, onSelect, statuses, problems, readOnly, focus, onMove, onConnect, onDelete, onDropType }: Props) {
  const { t, text } = useI18n();
  const flow = useReactFlow<StepNode>();
  const [nodes, setNodes] = useState<StepNode[]>([]);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);

  useEffect(() => {
    setNodes((before) => {
      const known = new Map(before.map((n) => [n.id, n]));
      return definition.nodes.map((n) => {
        const old = known.get(n.id);
        const label = `${n.name}, ${nodeType(n.type) ? text(nodeType(n.type)!.label) : n.type}${statuses?.[n.id] ? `, ${t(`status.${statuses[n.id]}` as 'status.running')}` : ''}`;
        return {
          ...(old ?? {}), id: n.id, type: 'step' as const, position: old?.dragging ? old.position : n.position, selected: n.id === selected, deletable: n.type !== 'start', ariaLabel: label,
          data: { node: n, status: statuses?.[n.id], problem: problems?.[n.id] },
        };
      });
    });
  }, [definition, selected, statuses, problems, t, text]);

  const edges = useMemo<Edge[]>(
    () =>
      definition.edges.map((e) => {
        const [from, to] = [definition.nodes.find((n) => n.id === e.source), definition.nodes.find((n) => n.id === e.target)];
        const output = from && outputsOf(from).find((o) => o.id === e.output);
        const [a, b] = [statuses?.[e.source], statuses?.[e.target]];
        const state = !statuses ? '' : a === 'succeeded' && b && b !== 'skipped' && b !== 'pending' ? 'edge--taken' : 'edge--idle';
        return {
          id: e.id, source: e.source, sourceHandle: e.output, target: e.target, selected: e.id === selectedEdge, className: `${state} ${e.output === 'error' ? 'edge--error' : ''}`,
          ariaLabel: `${from?.name ?? e.source}${output && from && outputsOf(from).length > 1 ? ` (${text(output.label)})` : ''} → ${to?.name ?? e.target}`,
        };
      }),
    [definition, selectedEdge, statuses, text],
  );

  const change = useCallback(
    (changes: NodeChangeset<StepNode>) => {
      // Removing goes through onDelete, so that nodes and their connections are one step of undo.
      const shown = new NodeChangeset<StepNode>(changes.toArray().filter((c) => c.type !== 'remove' && c.type !== 'select'));
      setNodes((n) => shown.applyTo(n));
      const moved: Record<string, { x: number; y: number }> = {};
      for (const c of changes) {
        if (c.type === 'position' && c.position && !c.dragging) moved[c.id] = { x: Math.round(c.position.x), y: Math.round(c.position.y) };
        if (c.type === 'select' && c.selected) {
          onSelect(c.id);
          setSelectedEdge(null);
        }
      }
      if (onMove && Object.keys(moved).length > 0) onMove(moved);
    },
    [onMove, onSelect],
  );

  /** Everything, when it can still be read. Otherwise the beginning, or the step that matters, in a readable size. */
  const box = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const [width, height] = [box.current?.clientWidth ?? 0, box.current?.clientHeight ?? 0];
    if (width === 0 || definition.nodes.length === 0) return;
    const [xs, ys] = [definition.nodes.map((n) => n.position.x), definition.nodes.map((n) => n.position.y)];
    const [left, top, right, bottom] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) + 200, Math.max(...ys) + 110];
    const fit = Math.min((width - 48) / (right - left), (height - 48) / (bottom - top), 1);
    const zoom = Math.max(fit, 0.68);
    const target = definition.nodes.find((n) => n.id === focus)?.position;
    const x = fit === zoom ? (width - (right - left) * zoom) / 2 - left * zoom : target ? Math.min(24 - left * zoom, Math.max(width - 24 - right * zoom, width / 2 - (target.x + 100) * zoom)) : 24 - left * zoom;
    void flow.setViewport({ x, y: (height - (bottom - top) * zoom) / 2 - top * zoom, zoom });
  }, [definition, focus, flow]);

  const labels = useMemo(
    () => ({
      'node.a11yDescription.default': readOnly ? '' : t('canvas.nodeHelp'),
      'node.a11yDescription.keyboardDisabled': '',
      'node.a11yDescription.ariaLiveMessage': () => t('canvas.moved'),
      'edge.a11yDescription.default': readOnly ? '' : t('canvas.edgeHelp'),
      'controls.ariaLabel': t('canvas.controls'),
      'controls.zoomIn.ariaLabel': t('canvas.zoomIn'),
      'controls.zoomOut.ariaLabel': t('canvas.zoomOut'),
      'controls.fitView.ariaLabel': t('canvas.fit'),
      'controls.interactive.ariaLabel': '',
      'minimap.ariaLabel': t('canvas.map'),
      'handle.ariaLabel': t('canvas.handle'),
    }),
    [t, readOnly],
  );

  return (
    <div
      ref={box}
      className="canvas"
      role="region"
      aria-label={t('editor.canvas')}
      onDragOver={(e: DragEvent) => {
        if (!onDropType || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(e: DragEvent) => {
        const type = e.dataTransfer.getData(DRAG_TYPE);
        if (!type || !onDropType) return;
        e.preventDefault();
        const p = flow.screenToFlowPosition({ x: e.clientX - 100, y: e.clientY - 28 });
        onDropType(type, { x: Math.round(p.x), y: Math.round(p.y) });
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={change}
        onEdgesChange={(changes) => {
          for (const c of changes) if (c.type === 'select') setSelectedEdge((now) => (c.selected ? c.id : now === c.id ? null : now));
        }}
        onDelete={({ nodes: n, edges: e }) => onDelete?.(n.map((x) => x.id), e.map((x) => x.id))}
        onConnect={(c: Connection) => onConnect?.(c.source, c.sourceHandle ?? 'out', c.target)}
        isValidConnection={(c) => mayConnect(definition, c.source, c.target)}
        onPaneClick={() => onSelect(null)}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
        multiSelectionKeyCode={null}
        selectionKeyCode={null}
        ariaLabelConfig={labels}
        onInit={place}
        fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
        minZoom={0.15}
        maxZoom={1.75}
        proOptions={{ hideAttribution: false }}
      >
        <Background gap={20} size={1.2} />
        <Controls showInteractive={false} />
        {!readOnly && <MiniMap pannable zoomable className="hide-small" />}
      </ReactFlow>
    </div>
  );
}
