import { useEffect, useMemo, useState } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api, errorText } from '../api';
import { fmtRuntime } from '../format';
import type { History, HistoryPoint } from '../types';

const RANGES = ['1h', '6h', '24h', '7d', '30d'] as const;
type Range = (typeof RANGES)[number];

/** Reference categorical palette (dataviz skill), light and dark steps. */
const PALETTE = {
  light: { s1: '#257de0', s2: '#f47230', grid: '#e7e7e7', axis: '#c2c2c2', ink2: '#666666', band: 'rgba(242,166,0,0.18)' },
  dark: { s1: '#338ced', s2: '#e76624', grid: '#303030', axis: '#474747', ink2: '#9c9c9c', band: 'rgba(210,142,5,0.30)' },
};

function useScheme(): 'light' | 'dark' {
  const q = '(prefers-color-scheme: light)';
  const [scheme, setScheme] = useState<'light' | 'dark'>(() => (window.matchMedia(q).matches ? 'light' : 'dark'));
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setScheme(mq.matches ? 'light' : 'dark');
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return scheme;
}

interface Series {
  key: keyof HistoryPoint;
  label: string;
  color: 's1' | 's2';
}

interface PanelDef {
  title: string;
  unit: string;
  series: Series[];
  domain?: [number, number];
  /** Transform raw value for display (e.g. runtime seconds -> minutes) */
  scale?: (v: number) => number;
  format: (v: number) => string;
  area?: boolean;
}

const PANELS: PanelDef[] = [
  {
    title: 'Battery charge',
    unit: '%',
    series: [{ key: 'charge', label: 'Charge', color: 's1' }],
    domain: [0, 100],
    format: (v) => `${v.toFixed(0)}%`,
    area: true,
  },
  {
    title: 'Estimated runtime',
    unit: 'min',
    series: [{ key: 'runtime', label: 'Runtime', color: 's1' }],
    scale: (v) => v / 60,
    format: (v) => fmtRuntime(v * 60),
  },
  {
    title: 'Load',
    unit: '%',
    series: [{ key: 'load', label: 'Load', color: 's1' }],
    domain: [0, 100],
    format: (v) => `${v.toFixed(0)}%`,
    area: true,
  },
  {
    title: 'Voltage',
    unit: 'V',
    series: [
      { key: 'inputVoltage', label: 'Input', color: 's1' },
      { key: 'outputVoltage', label: 'Output', color: 's2' },
    ],
    format: (v) => `${v.toFixed(1)} V`,
  },
  {
    title: 'Battery voltage',
    unit: 'V',
    series: [{ key: 'batteryVoltage', label: 'Battery', color: 's1' }],
    format: (v) => `${v.toFixed(1)} V`,
  },
  {
    title: 'Output current',
    unit: 'A',
    series: [{ key: 'outputCurrent', label: 'Current', color: 's1' }],
    format: (v) => `${v.toFixed(2)} A`,
  },
];

/** Contiguous [start, end] spans where the UPS was on battery, for shading. */
function batterySpans(points: HistoryPoint[], bucketMs: number): [number, number][] {
  const spans: [number, number][] = [];
  let start: number | null = null;
  for (const p of points) {
    if (p.onBattery && start === null) start = p.t;
    if (!p.onBattery && start !== null) {
      spans.push([start, p.t]);
      start = null;
    }
  }
  if (start !== null && points.length) spans.push([start, points[points.length - 1].t + bucketMs]);
  return spans;
}

/** Break lines where samples are missing (container down, UPS unplugged). */
function withGaps(points: HistoryPoint[], bucketMs: number): HistoryPoint[] {
  const out: HistoryPoint[] = [];
  const gap = bucketMs * 3;
  for (let i = 0; i < points.length; i++) {
    if (i > 0 && points[i].t - points[i - 1].t > gap) {
      out.push({
        t: points[i - 1].t + bucketMs,
        charge: null,
        runtime: null,
        load: null,
        inputVoltage: null,
        outputVoltage: null,
        batteryVoltage: null,
        outputCurrent: null,
        onBattery: 0,
        offline: 1,
      });
    }
    out.push(points[i]);
  }
  return out;
}

export default function HistoryCharts({ upsId }: { upsId: number }) {
  const [range, setRange] = useState<Range>('6h');
  const [hist, setHist] = useState<History | null>(null);
  const [error, setError] = useState('');
  const scheme = useScheme();
  const c = PALETTE[scheme];

  useEffect(() => {
    let alive = true;
    const load = () =>
      api<History>(`/api/ups/${upsId}/history?range=${range}`)
        .then((h) => alive && (setHist(h), setError('')))
        .catch((e) => alive && setError(errorText(e)));
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [upsId, range]);

  const longRange = range === '7d' || range === '30d';
  const points = useMemo(() => (hist ? withGaps(hist.points, hist.bucketMs) : []), [hist]);
  const spans = useMemo(() => (hist ? batterySpans(hist.points, hist.bucketMs) : []), [hist]);
  const now = Date.now();
  const xDomain: [number, number] = hist ? [hist.since, now] : [now - 3_600_000, now];

  const tickFmt = (t: number) => {
    const d = new Date(t);
    return longRange
      ? d.toLocaleDateString([], { month: 'short', day: 'numeric' })
      : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const visiblePanels = PANELS.filter((p) => p.series.some((s) => points.some((pt) => pt[s.key] !== null)));

  return (
    <section className="charts">
      <div className="row between wrap gap">
        <h2>History</h2>
        <div className="seg" role="tablist" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r} role="tab" aria-selected={r === range} className={r === range ? 'active' : ''} onClick={() => setRange(r)}>
              {r}
            </button>
          ))}
        </div>
      </div>
      {spans.length > 0 && (
        <div className="legend muted small">
          <span className="swatch" style={{ background: c.band }} /> Shaded = on battery
        </div>
      )}
      {error && <div className="alert error">{error}</div>}
      {hist && visiblePanels.length === 0 && (
        <div className="muted chart-empty">No history in this range yet. Samples are recorded every few seconds.</div>
      )}
      <div className="chart-grid">
        {visiblePanels.map((p) => {
          type Row = Record<string, number | null>;
          const data: Row[] = p.scale
            ? points.map((pt) => {
                const o: Row = { t: pt.t };
                for (const s of p.series) {
                  const v = pt[s.key] as number | null;
                  o[s.key] = v === null ? null : p.scale!(v);
                }
                return o;
              })
            : (points as unknown as Row[]);
          const latest = [...points].reverse().find((pt) => pt[p.series[0].key] !== null);
          const latestVal = latest ? (latest[p.series[0].key] as number) : null;
          return (
            <div key={p.title} className="card chart-card">
              <div className="row between">
                <h3>{p.title}</h3>
                {p.series.length > 1 ? (
                  <div className="legend small">
                    {p.series.map((s) => (
                      <span key={s.key} className="legend-item">
                        <span className="swatch" style={{ background: c[s.color] }} />
                        {s.label}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="chart-latest">
                    {latestVal !== null ? p.format(p.scale ? p.scale(latestVal) : latestVal) : '—'}
                  </span>
                )}
              </div>
              <div className="chart-box">
                <ResponsiveContainer width="100%" height={180}>
                  <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
                    <CartesianGrid stroke={c.grid} vertical={false} />
                    {spans.map(([a, b]) => (
                      <ReferenceArea key={a} x1={a} x2={b} fill={c.band} stroke="none" ifOverflow="hidden" />
                    ))}
                    <XAxis
                      dataKey="t"
                      type="number"
                      scale="time"
                      domain={xDomain}
                      tickFormatter={tickFmt}
                      stroke={c.axis}
                      tick={{ fill: c.ink2, fontSize: 11 }}
                      minTickGap={40}
                    />
                    <YAxis
                      domain={p.domain ?? ['auto', 'auto']}
                      stroke={c.axis}
                      tick={{ fill: c.ink2, fontSize: 11 }}
                      width={48}
                      allowDecimals={p.unit !== '%'}
                      tickFormatter={(v: number) => `${Number(v.toFixed(1))}`}
                    />
                    <Tooltip
                      content={(props) => (
                        <ChartTooltip
                          active={props.active}
                          payload={props.payload}
                          label={props.label}
                          panel={p}
                          colors={c}
                          withDate={longRange}
                        />
                      )}
                      cursor={{ stroke: c.axis, strokeWidth: 1 }}
                      isAnimationActive={false}
                    />
                    {p.series.map((s) =>
                      p.area ? (
                        <Area
                          key={s.key}
                          type="monotone"
                          dataKey={s.key}
                          stroke={c[s.color]}
                          strokeWidth={2}
                          fill={c[s.color]}
                          fillOpacity={0.12}
                          dot={false}
                          activeDot={{ r: 4 }}
                          connectNulls={false}
                          isAnimationActive={false}
                        />
                      ) : (
                        <Line
                          key={s.key}
                          type="monotone"
                          dataKey={s.key}
                          stroke={c[s.color]}
                          strokeWidth={2}
                          dot={false}
                          activeDot={{ r: 4 }}
                          connectNulls={false}
                          isAnimationActive={false}
                        />
                      ),
                    )}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ChartTooltip({
  active,
  payload,
  label,
  panel,
  colors,
  withDate,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ dataKey?: unknown; value?: unknown }>;
  label?: unknown;
  panel: PanelDef;
  colors: (typeof PALETTE)['light'];
  withDate: boolean;
}) {
  if (!active || !payload?.length) return null;
  const d = new Date(Number(label));
  return (
    <div className="chart-tip">
      <div className="muted small">
        {withDate ? d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : d.toLocaleTimeString()}
      </div>
      {panel.series.map((s) => {
        const item = payload.find((pl) => pl.dataKey === s.key);
        const v = item?.value;
        return (
          <div key={s.key} className="tip-row">
            <span className="swatch" style={{ background: colors[s.color] }} />
            <span>{s.label}</span>
            <strong>{typeof v === 'number' ? panel.format(v) : '—'}</strong>
          </div>
        );
      })}
    </div>
  );
}
