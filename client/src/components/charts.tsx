import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/index.tsx';

/** Small charts of our own: one axis, thin marks, a tooltip for the mouse and the keyboard, and the same numbers as a table. */

export interface Series {
  key: string;
  label: string;
  /** The class that gives the colour. */
  tone: 'series-1' | 'series-2' | 'series-3' | 'good' | 'bad' | 'quiet';
}
export interface Row {
  label: string;
  values: Record<string, number | null>;
}

const H = 210;
const BOTTOM = 22;
const TOP = 8;

const TIMES = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400, 172_800, 604_800, 2_592_000];

/** Round numbers for the axis, from zero. Seconds go in steps of whole seconds, minutes, hours and days. */
export function ticks(max: number, unit: 'number' | 'seconds' = 'number', count = 4): number[] {
  if (max <= 0) return [0, 1];
  if (unit === 'seconds') {
    const step = TIMES.find((s) => s * count >= max) ?? Math.ceil(max / count / 2_592_000) * 2_592_000;
    return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
  }
  const raw = max / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw && (max > count || s >= 1 || max < 1)) ?? power * 10;
  const out = [0];
  while (out.at(-1)! < max - 1e-9) out.push(Math.round((out.at(-1)! + step) * 1e6) / 1e6);
  return out;
}

/** A rectangle whose end away from the baseline is rounded. */
const bar = (x: number, y: number, w: number, h: number, r: number) => {
  const c = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + c}Q${x},${y} ${x + c},${y}H${x + w - c}Q${x + w},${y} ${x + w},${y + c}V${y + h}Z`;
};

function Frame({ title, series, rows, format, dayLabel, children, max, unit }: {
  title: string; series: Series[]; rows: Row[]; format: (n: number) => string; dayLabel: string; max: number; unit?: 'number' | 'seconds';
  children: (scale: { x: (i: number) => number; y: (v: number) => number; band: number; active: number | null }) => ReactNode;
}) {
  const { t } = useI18n();
  const [active, setActive] = useState<number | null>(null);
  const id = useId();
  // Drawn at the real width, so that the texts keep their size in a wide and in a narrow place.
  const plot = useRef<HTMLDivElement>(null);
  const [W, setWidth] = useState(640);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.round(e!.contentRect.width))));
    observer.observe(plot.current!);
    return () => observer.disconnect();
  }, []);
  const marks = ticks(max, unit);
  const top = marks.at(-1)!;
  const LEFT = 14 + 6.6 * Math.max(...marks.map((m) => format(m).length));
  const band = (W - LEFT) / Math.max(rows.length, 1);
  const x = (i: number) => LEFT + band * (i + 0.5);
  const y = (v: number) => H - BOTTOM - (v / top) * (H - BOTTOM - TOP);
  const every = Math.ceil(rows.length / Math.max(2, Math.floor((W - LEFT) / 64)));
  const row = active === null ? null : rows[active];
  return (
    <figure className="chart">
      <figcaption id={id}>
        <h2>{title}</h2>
        {series.length > 1 && (
          <ul className="legend">
            {series.map((s) => (
              <li key={s.key}>
                <span className={`swatch ${s.tone}`} aria-hidden="true" />
                {s.label}
              </li>
            ))}
          </ul>
        )}
      </figcaption>
      <div className="chart__plot" ref={plot} onPointerLeave={() => setActive(null)}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-labelledby={id}
          tabIndex={0}
          onBlur={() => setActive(null)}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            setActive((a) => Math.min(rows.length - 1, Math.max(0, a === null ? (step > 0 ? 0 : rows.length - 1) : a + step)));
          }}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.floor((((e.clientX - r.left) / r.width) * W - LEFT) / band);
            setActive(i >= 0 && i < rows.length ? i : null);
          }}
        >
          {marks.map((m) => (
            <g key={m}>
              <line className="grid" x1={LEFT} x2={W} y1={y(m)} y2={y(m)} />
              <text className="axis" x={LEFT - 8} y={y(m) + 4} textAnchor="end">{format(m)}</text>
            </g>
          ))}
          {active !== null && <rect className="hover-band" x={LEFT + band * active} y={TOP} width={band} height={H - BOTTOM - TOP} />}
          {children({ x, y, band, active })}
          {rows.map((r, i) => (i % every === 0 ? <text key={i} className="axis" x={x(i)} y={H - 6} textAnchor="middle">{r.label}</text> : null))}
        </svg>
        {row && (
          <div className={active! > rows.length / 2 ? 'tooltip tooltip--left' : 'tooltip'} role="status" style={{ left: `${(x(active!) / W) * 100}%` }}>
            <strong>{row.label}</strong>
            {series.map((s) => (
              <span key={s.key}>
                <span className={`swatch ${s.tone}`} aria-hidden="true" />
                {s.label}: {row.values[s.key] === null ? '–' : format(row.values[s.key] ?? 0)}
              </span>
            ))}
          </div>
        )}
      </div>
      <details>
        <summary>{t('common.showTable')}</summary>
        <div className="table-wrap" tabIndex={0} role="group" aria-label={title}>
          <table className="table table--small">
            <thead>
              <tr>
                <th scope="col">{dayLabel}</th>
                {series.map((s) => <th key={s.key} scope="col">{s.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <th scope="row">{r.label}</th>
                  {series.map((s) => <td key={s.key}>{r.values[s.key] === null ? '–' : format(r.values[s.key] ?? 0)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

interface ChartProps {
  title: string;
  series: Series[];
  rows: Row[];
  format: (n: number) => string;
  dayLabel: string;
  unit?: 'number' | 'seconds';
}

export function StackedBars(props: ChartProps) {
  const { rows, series } = props;
  const max = Math.max(0, ...rows.map((r) => series.reduce((s, x) => s + (r.values[x.key] ?? 0), 0)));
  return (
    <Frame {...props} max={max}>
      {({ x, y, band }) => {
        const w = Math.min(24, Math.max(2, band * 0.62));
        return rows.map((r, i) => {
          let sum = 0;
          const parts = series.filter((s) => (r.values[s.key] ?? 0) > 0);
          return parts.map((s, k) => {
            const from = y(sum);
            sum += r.values[s.key]!;
            const last = k === parts.length - 1;
            // Two pixels of the surface between the parts.
            const h = Math.max(1, from - y(sum) - (last ? 0 : 2));
            const at = from - h;
            return <path key={`${i}${s.key}`} className={`mark ${s.tone}`} d={last ? bar(x(i) - w / 2, at, w, h, 4) : `M${x(i) - w / 2},${at}h${w}v${h}h${-w}Z`} />;
          });
        });
      }}
    </Frame>
  );
}

/** One line. A day without a value is a gap, not a zero. */
export function Line(props: ChartProps) {
  const { rows, series } = props;
  const s = series[0]!;
  const max = Math.max(0, ...rows.map((r) => r.values[s.key] ?? 0));
  return (
    <Frame {...props} max={max}>
      {({ x, y, active }) => {
        const points = rows.map((r, i) => (r.values[s.key] === null ? null : { x: x(i), y: y(r.values[s.key] ?? 0) }));
        const d = points.reduce((out, p, i) => (p ? `${out}${points[i - 1] ? 'L' : 'M'}${p.x},${p.y}` : out), '');
        return (
          <>
            <path className={`line ${s.tone}`} d={d} />
            {points.map((p, i) => (p && (i === active || (!points[i - 1] && !points[i + 1])) ? <circle key={i} className={`mark ring ${s.tone}`} cx={p.x} cy={p.y} r={4.5} /> : null))}
          </>
        );
      }}
    </Frame>
  );
}
