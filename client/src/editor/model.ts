import { ancestorsOf, casesOf, defaultConfig, nodeType, outputsOf, type Definition, type NodeType, type WorkflowNode } from '@awt/shared';

/** Changes of a definition as plain functions: each gives a new definition and leaves the old one as it was, which makes undo simple. */

export const COLUMN = 260;
export const ROW = 130;

const edge = (source: string, output: string, target: string) => ({ id: `${source}:${output}-${target}`, source, output, target });

export function freeId(d: Definition, type: string): string {
  const base = type.split('.').at(-1)!.replace(/[^A-Za-z0-9]/g, '').slice(0, 30) || 'step';
  const taken = new Set(d.nodes.map((n) => n.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
}

/** The nearest free place at or below a position. */
function freePlace(d: Definition, at: { x: number; y: number }): { x: number; y: number } {
  const p = { ...at };
  while (d.nodes.some((n) => Math.abs(n.position.x - p.x) < 210 && Math.abs(n.position.y - p.y) < 90)) p.y += ROW;
  return p;
}

export const mayConnect = (d: Definition, source: string, target: string): boolean =>
  source !== target && d.nodes.find((n) => n.id === target)?.type !== 'start' && !ancestorsOf(d).get(source)?.has(target);

export function connect(d: Definition, source: string, output: string, target: string): Definition {
  const e = edge(source, output, target);
  if (!mayConnect(d, source, target) || d.edges.some((x) => x.source === source && x.output === output && x.target === target)) return d;
  return { ...d, edges: [...d.edges, e] };
}

export const removeParts = (d: Definition, nodes: string[], edges: string[]): Definition => {
  const gone = new Set(nodes.filter((id) => d.nodes.find((n) => n.id === id)?.type !== 'start'));
  return { ...d, nodes: d.nodes.filter((n) => !gone.has(n.id)), edges: d.edges.filter((e) => !edges.includes(e.id) && !gone.has(e.source) && !gone.has(e.target)) };
};

/**
 * Adds a step. After a chosen step it is connected to the first free way out. When every way out is in use and there is
 * only one, the new step goes in between.
 */
export function addNode(d: Definition, type: NodeType, name: string, where: { at?: { x: number; y: number }; after?: string }): { definition: Definition; id: string } {
  const id = freeId(d, type.type);
  const after = where.after ? d.nodes.find((n) => n.id === where.after) : undefined;
  const start = after?.position ?? { x: Math.max(...d.nodes.map((n) => n.position.x), 0), y: 120 };
  const node: WorkflowNode = { id, type: type.type, name, position: where.at ?? freePlace(d, { x: start.x + COLUMN, y: start.y }), config: defaultConfig(type.type), ...(type.settings ? { settings: { ...type.settings } } : {}) };
  let next: Definition = { ...d, nodes: [...d.nodes, node] };
  if (!after) return { definition: next, id };
  const outputs = outputsOf(after);
  const free = outputs.find((o) => !d.edges.some((e) => e.source === after.id && e.output === o.id));
  if (free) return { definition: connect(next, after.id, free.id, id), id };
  const following = d.edges.filter((e) => e.source === after.id);
  const out = outputsOf(node)[0];
  if (outputs.length === 1 && following.length === 1 && out) {
    const target = following[0]!.target;
    // What follows moves one column to the right to make room.
    const moved = new Set([target, ...d.nodes.filter((n) => ancestorsOf(d).get(n.id)?.has(target)).map((n) => n.id)]);
    next = {
      ...next,
      nodes: next.nodes.map((n) => (moved.has(n.id) ? { ...n, position: { ...n.position, x: n.position.x + COLUMN } } : n.id === id ? { ...n, position: { x: start.x + COLUMN, y: start.y } } : n)),
      edges: next.edges.filter((e) => e !== following[0]),
    };
    return { definition: connect(connect(next, after.id, outputs[0]!.id, id), id, out.id, target), id };
  }
  return { definition: outputs[0] ? connect(next, after.id, outputs[0].id, id) : next, id };
}

export function duplicateNode(d: Definition, id: string): { definition: Definition; id: string } | null {
  const n = d.nodes.find((x) => x.id === id);
  if (!n || n.type === 'start') return null;
  const copy = { ...structuredClone(n), id: freeId(d, n.type), position: freePlace(d, { x: n.position.x, y: n.position.y + ROW }) };
  return { definition: { ...d, nodes: [...d.nodes, copy] }, id: copy.id };
}

export function changeNode(d: Definition, id: string, change: Partial<WorkflowNode>): Definition {
  const nodes = d.nodes.map((n) => {
    if (n.id !== id) return n;
    const next = { ...n, ...change };
    if ('settings' in change && change.settings === undefined) delete next.settings;
    return next;
  });
  // A branch that no longer exists takes its connections with it.
  const outputs = new Set(outputsOf(nodes.find((n) => n.id === id)!).map((o) => o.id));
  return { ...d, nodes, edges: d.edges.filter((e) => e.source !== id || outputs.has(e.output)) };
}

const inExpression = (s: string, from: string, to: string) => s.replace(new RegExp(`\\bsteps\\.${from}\\b`, 'g'), `steps.${to}`);
const inTemplate = (v: unknown, from: string, to: string): unknown => {
  if (typeof v === 'string') return v.replace(/\{\{[\s\S]*?\}\}/g, (m) => inExpression(m, from, to));
  if (Array.isArray(v)) return v.map((x) => inTemplate(x, from, to));
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inTemplate(x, from, to)])) : v;
};

/** Changes the id of a step, and every expression that refers to it. */
export function renameId(d: Definition, from: string, to: string): Definition {
  if (from === to || !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(to) || d.nodes.some((n) => n.id === to)) return d;
  const nodes = d.nodes.map((n) => {
    const config = Object.fromEntries(
      Object.entries(n.config).map(([k, v]) => {
        const kind = nodeType(n.type)?.fields.find((f) => f.key === k)?.kind;
        if (kind === 'expression' && typeof v === 'string') return [k, inExpression(v, from, to)];
        if (kind === 'cases') return [k, casesOf(v).map((c) => ({ ...c, condition: inExpression(c.condition ?? '', from, to) }))];
        return [k, kind === 'template' || kind === 'longtemplate' || kind === 'values' ? inTemplate(v, from, to) : v];
      }),
    );
    const settings = n.settings?.forEach ? { ...n.settings, forEach: inExpression(n.settings.forEach, from, to) } : n.settings;
    return { ...n, id: n.id === from ? to : n.id, config, ...(settings ? { settings } : {}) };
  });
  const edges = d.edges.map((e) => (e.source === from || e.target === from ? edge(e.source === from ? to : e.source, e.output, e.target === from ? to : e.target) : e));
  return { ...d, nodes, edges };
}

/** Puts the steps in columns by their distance from the start, in the order of the branches that lead to them. */
export function tidy(d: Definition): Definition {
  const depth = new Map<string, number>();
  const ancestors = ancestorsOf(d);
  const visit = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    depth.set(id, 0);
    const before = d.edges.filter((e) => e.target === id && !ancestors.get(e.source)?.has(id)).map((e) => visit(e.source) + 1);
    depth.set(id, Math.max(0, ...before));
    return depth.get(id)!;
  };
  d.nodes.forEach((n) => visit(n.id));
  const row = new Map<string, number>();
  const columns = Math.max(0, ...depth.values());
  for (let c = 0; c <= columns; c++) {
    const wish = (n: WorkflowNode) => {
      const from = d.edges.filter((e) => e.target === n.id && row.has(e.source));
      if (from.length === 0) return 0;
      const places = from.map((e) => {
        const outputs = outputsOf(d.nodes.find((x) => x.id === e.source)!);
        const siblings = d.edges.filter((x) => x.source === e.source).sort((a, b) => outputs.findIndex((o) => o.id === a.output) - outputs.findIndex((o) => o.id === b.output));
        return row.get(e.source)! + siblings.indexOf(e) - (siblings.length - 1) / 2;
      });
      return places.reduce((a, b) => a + b, 0) / places.length;
    };
    let last = -Infinity;
    for (const { n, w } of d.nodes.filter((x) => depth.get(x.id) === c).map((x) => ({ n: x, w: wish(x) })).sort((a, b) => a.w - b.w)) {
      last = Math.max(w, last + 1);
      row.set(n.id, last);
    }
  }
  return { ...d, nodes: d.nodes.map((n) => ({ ...n, position: { x: depth.get(n.id)! * COLUMN, y: 120 + Math.round(row.get(n.id)! * ROW) } })) };
}

// Undo and redo

export interface History {
  past: Definition[];
  present: Definition;
  future: Definition[];
  /** Quick changes of the same thing, such as typing in one field, are one step of undo. */
  last: { key: string; at: number } | null;
}
export type HistoryAction = { type: 'set'; definition: Definition; key?: string; at: number } | { type: 'undo' } | { type: 'redo' } | { type: 'reset'; definition: Definition };

export const newHistory = (definition: Definition): History => ({ past: [], present: definition, future: [], last: null });

export function historyReducer(h: History, a: HistoryAction): History {
  switch (a.type) {
    case 'reset':
      return newHistory(a.definition);
    case 'set': {
      if (a.definition === h.present) return h;
      const same = !!a.key && h.last?.key === a.key && a.at - h.last.at < 1500;
      return { past: same ? h.past : [...h.past.slice(-99), h.present], present: a.definition, future: [], last: a.key ? { key: a.key, at: a.at } : null };
    }
    case 'undo':
      return h.past.length === 0 ? h : { past: h.past.slice(0, -1), present: h.past.at(-1)!, future: [h.present, ...h.future], last: null };
    case 'redo':
      return h.future.length === 0 ? h : { past: [...h.past, h.present], present: h.future[0]!, future: h.future.slice(1), last: null };
  }
}
