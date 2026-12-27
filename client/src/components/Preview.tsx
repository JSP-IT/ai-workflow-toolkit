import { nodeType, type Definition } from '@awt/shared';

const [W, H] = [190, 46];

/** A plain picture of a workflow, without the canvas. */
export function Preview({ definition }: { definition: Definition }) {
  const xs = definition.nodes.map((n) => n.position.x);
  const ys = definition.nodes.map((n) => n.position.y);
  const [left, top] = [Math.min(...xs) - 20, Math.min(...ys) - 20];
  const [width, height] = [Math.max(...xs) + W + 20 - left, Math.max(...ys) + H + 20 - top];
  const at = new Map(definition.nodes.map((n) => [n.id, n.position]));
  return (
    <div className="preview" tabIndex={0} role="group">
      <svg viewBox={`${left} ${top} ${width} ${height}`} width={width * 0.72} height={height * 0.72} role="img" aria-label={definition.nodes.map((n) => n.name).join(', ')}>
        {definition.edges.map((e) => {
          const [a, b] = [at.get(e.source), at.get(e.target)];
          if (!a || !b) return null;
          const [x1, y1, x2, y2] = [a.x + W, a.y + H / 2, b.x, b.y + H / 2];
          const bend = Math.max(30, (x2 - x1) / 2);
          return <path key={e.id} className="preview__edge" d={`M${x1},${y1}C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`} />;
        })}
        {definition.nodes.map((n) => (
          <g key={n.id} transform={`translate(${n.position.x} ${n.position.y})`}>
            <rect className="preview__node" width={W} height={H} rx={8} />
            <rect className={`preview__bar group-${nodeType(n.type)?.group ?? 'flow'}`} width={5} height={H - 12} x={6} y={6} rx={2.5} />
            <text className="preview__text" x={20} y={H / 2 + 4}>{n.name.length > 25 ? `${n.name.slice(0, 24)}…` : n.name}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}
