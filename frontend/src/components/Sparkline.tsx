import { Area, AreaChart, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useChartColors } from '../chartTheme';

export interface SparkPoint {
  t: number;
  value: number | null;
  onBattery: boolean;
}

interface Props {
  points: SparkPoint[];
  /** Fixed y range, e.g. [0, 100] for percentages, so small wiggles don't look dramatic */
  domain: [number, number];
  format: (v: number) => string;
  label: string;
  height?: number;
}

/** Contiguous on-battery spans, shaded behind the line. */
function spans(points: SparkPoint[]): [number, number][] {
  const out: [number, number][] = [];
  let start: number | null = null;
  for (const p of points) {
    if (p.onBattery && start === null) start = p.t;
    if (!p.onBattery && start !== null) {
      out.push([start, p.t]);
      start = null;
    }
  }
  if (start !== null && points.length) out.push([start, points[points.length - 1].t]);
  return out;
}

/** Compact one-series trend line with on-battery shading and a hover readout. */
export default function Sparkline({ points, domain, format, label, height = 46 }: Props) {
  const c = useChartColors();
  const valid = points.filter((p) => p.value !== null);
  // Under two minutes of data is a hairline at the right edge of a one-hour axis
  if (valid.length < 2 || valid[valid.length - 1].t - valid[0].t < 120_000) {
    return (
      <div className="spark-empty muted small" style={{ height }}>
        Collecting data…
      </div>
    );
  }
  const now = Date.now();
  return (
    <div className="spark" aria-label={`${label}, last hour`}>
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={points} margin={{ top: 3, right: 2, bottom: 0, left: 2 }}>
          <XAxis dataKey="t" type="number" domain={[now - 3_600_000, now]} hide />
          <YAxis domain={domain} hide />
          {spans(points).map(([a, b]) => (
            <ReferenceArea key={a} x1={a} x2={b} fill={c.band} stroke="none" ifOverflow="hidden" />
          ))}
          <Tooltip
            cursor={{ stroke: c.axis, strokeWidth: 1 }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const p = payload?.[0]?.payload as SparkPoint | undefined;
              if (!active || !p || p.value === null) return null;
              return (
                <div className="chart-tip">
                  <div className="muted small">
                    {new Date(p.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    {p.onBattery ? ' · on battery' : ''}
                  </div>
                  <strong>
                    {label} {format(p.value)}
                  </strong>
                </div>
              );
            }}
          />
          <Area
            type="monotone"
            dataKey="value"
            stroke={c.s1}
            strokeWidth={2}
            fill={c.s1}
            fillOpacity={0.12}
            dot={false}
            activeDot={{ r: 3 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
