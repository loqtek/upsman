import { fmtTime } from '../format';
import type { LogEntry } from '../types';

interface Props {
  entries: LogEntry[];
  upsNames: Map<number, string>;
  empty?: string;
  showDate?: boolean;
}

export default function LogList({ entries, upsNames, empty = 'Nothing logged.', showDate = true }: Props) {
  if (entries.length === 0) return <div className="muted log-empty">{empty}</div>;
  return (
    <div className="log-list">
      {entries.map((e) => (
        <div key={e.id} className={`log-line lvl-${e.level}`}>
          <span className="log-ts">{fmtTime(e.ts, showDate)}</span>
          <span className={`log-lvl lvl-${e.level}`}>{e.level}</span>
          <span className="log-src">{e.upsId ? (upsNames.get(e.upsId) ?? `UPS ${e.upsId}`) : e.source}</span>
          <span className="log-msg">{e.message}</span>
        </div>
      ))}
    </div>
  );
}
