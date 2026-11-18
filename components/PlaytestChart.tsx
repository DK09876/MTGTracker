'use client';

/**
 * Playtest's charts, by Health's rules: few series, each with a word in the
 * legend, the value on hover and focus, and a table view for anyone who
 * would rather read numbers. A line per goal ("by when, how often") and a
 * row of columns.
 */

// Fixed colours, never the commander's: a one-colour commander would give two lines the same colour.
export const SERIES_COLORS = ['#8cc0ee', '#e8c558', '#ef8a74', '#c3a6e6', '#7fd1a8', '#f2dfa0'];

import { useEffect, useRef, useState } from 'react';

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** The width the chart really has, so its words stay readable on a phone. */
function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export function LineChart({ series, max = 1, format = pct, label = (i) => `Turn ${i + 1}`, marks = [], height = 190, title, table = true }: {
  series: Array<{ name: string; color: string; values: number[]; dashed?: boolean }>;
  max?: number;
  format?: (v: number) => string;
  label?: (i: number) => string;
  /** A dashed upright line at a turn, in a series' colour: the turn a goal asks for. */
  marks?: Array<{ i: number; color: string }>;
  height?: number;
  title: string;
  /** The "Show as table" fold under it; small charts leave it out. */
  table?: boolean;
}) {
  const [box, W] = useWidth();
  const n = Math.max(0, ...series.map((s) => s.values.length));
  if (!n) return null;
  const narrow = W < 480;
  const H = narrow ? Math.round(height * 0.85) : height, L = 36, R = 10, T = 10, B = 22;
  // On a narrow chart, label every other turn.
  const showX = (i: number) => !narrow || n <= 6 || i % 2 === 0 || i === n - 1;
  const x = (i: number) => L + (n === 1 ? 0 : (i * (W - L - R)) / (n - 1));
  const y = (v: number) => T + (1 - Math.min(1, v / max)) * (H - T - B);
  return (
    <figure ref={box} className="flex flex-col gap-2">
      {series.length > 1 && (
        <figcaption className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
          {series.map((s) => <span key={s.name} className="inline-flex items-center gap-1.5"><i aria-hidden className="inline-block h-[3px] w-3 rounded" style={{ background: s.color }} />{s.name}</span>)}
        </figcaption>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="h-auto w-full" role="img" aria-label={title}>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W - R} y1={y(f * max)} y2={y(f * max)} stroke="var(--border)" />
            <text x={L - 6} y={y(f * max) + 3} textAnchor="end" fontSize="11" fill="var(--muted)">{format(f * max)}</text>
          </g>
        ))}
        {Array.from({ length: n }, (_, i) => (showX(i) ? <text key={i} x={x(i)} y={H - 6} textAnchor="middle" fontSize="11" fill="var(--muted)">{label(i).replace('Turn ', 'T').replace(' lands', '').replace('Round ', 'R')}</text> : null))}
        {marks.map((m, k) => <line key={k} x1={x(m.i)} x2={x(m.i)} y1={T} y2={H - B} stroke={m.color} strokeDasharray="3 4" opacity="0.6" />)}
        {series.map((s) => (
          <g key={s.name}>
            <polyline fill="none" stroke={s.color} strokeWidth="2.2" strokeLinejoin="round" strokeDasharray={s.dashed ? '5 4' : undefined} points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
            {s.values.map((v, i) => (
              <circle key={i} cx={x(i)} cy={y(v)} r="3.2" fill={s.color} tabIndex={0} aria-label={`${s.name}, ${label(i)}: ${format(v)}`}>
                <title>{`${s.name} · ${label(i)}: ${format(v)}`}</title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
      {table && <details className="text-xs">
        <summary className="cursor-pointer text-[var(--muted)] hover:text-[var(--foreground)]">Show as table</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left tabular-nums">
            <thead><tr><th className="py-1 pr-3 font-medium text-[var(--muted)]" />{Array.from({ length: n }, (_, i) => <th key={i} className="px-2 py-1 text-right font-medium text-[var(--muted)]">{label(i).replace('Turn ', 'T')}</th>)}</tr></thead>
            <tbody>{series.map((s) => <tr key={s.name} className="border-t border-[var(--border)]"><td className="py-1 pr-3">{s.name}</td>{s.values.map((v, i) => <td key={i} className="px-2 py-1 text-right">{format(v)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </details>}
    </figure>
  );
}

/** Columns on a shared baseline, the value on each. */
export function Columns({ values, label, format = pct, max, highlight, title }: { values: number[]; label: (i: number) => string; format?: (v: number) => string; max?: number; highlight?: (i: number) => boolean; title: string }) {
  const top = max ?? Math.max(...values, 0.0001);
  return (
    <div className="flex h-32 items-end gap-1.5 border-b border-[var(--border)] pt-4" role="list" aria-label={title}>
      {values.map((v, i) => (
        <div key={i} role="listitem" aria-label={`${label(i)}: ${format(v)}`} title={`${label(i)}: ${format(v)}`} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
          <span className="text-[10px] tabular-nums text-[var(--muted)]">{format(v)}</span>
          <div className="w-full max-w-8" style={{ height: `${(v / top) * 100}%`, minHeight: v > 0 ? 2 : 0, background: highlight?.(i) ? 'var(--c3)' : 'linear-gradient(135deg, var(--c1), var(--c3))', opacity: highlight && !highlight(i) ? 0.55 : 1, borderRadius: '4px 4px 0 0' }} />
          <span className="text-[10px] text-[var(--muted)]">{label(i)}</span>
        </div>
      ))}
    </div>
  );
}

/** A difference with its range, on an axis centred on zero. */
export function RangeBar({ mean, lo, hi, span, good }: { mean: number; lo: number; hi: number; span: number; good: boolean | null }) {
  const pos = (v: number) => 50 + (Math.max(-span, Math.min(span, v)) / span) * 50;
  const color = good === null ? 'var(--muted)' : good ? '#0ca30c' : '#d03b3b';
  return (
    <span className="relative block h-4 w-full min-w-[6rem]" aria-hidden>
      <span className="absolute inset-y-0 left-1/2 w-px bg-[var(--faint)]" />
      <span className="absolute top-[7px] h-0.5 rounded bg-[var(--muted)]" style={{ left: `${pos(lo)}%`, width: `${Math.max(1, pos(hi) - pos(lo))}%` }} />
      <span className="absolute top-1 h-2 w-2 -translate-x-1/2 rounded-full" style={{ left: `${pos(mean)}%`, background: color }} />
    </span>
  );
}
