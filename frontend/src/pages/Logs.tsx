import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, errorText } from '../api';
import LogList from '../components/LogList';
import { useLive, useUpsList } from '../live';
import type { LogEntry, LogLevel } from '../types';

const LEVELS: LogLevel[] = ['info', 'warn', 'error'];
const PAGE = 300;

export default function Logs() {
  const { logs: liveLogs, connected } = useLive();
  const upsList = useUpsList();
  const names = useMemo(() => new Map(upsList.map((u) => [u.id, u.displayName])), [upsList]);

  const [upsId, setUpsId] = useState<number | ''>('');
  const [levels, setLevels] = useState<LogLevel[]>(LEVELS);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [base, setBase] = useState<LogEntry[]>([]); // oldest first
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState('');
  const [follow, setFollow] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);

  // Debounce the search box
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(t);
  }, [search]);

  const params = (beforeId?: number) => {
    const p = new URLSearchParams({ limit: String(PAGE) });
    if (upsId) p.set('upsId', String(upsId));
    if (levels.length < LEVELS.length) p.set('levels', levels.join(','));
    if (query) p.set('search', query);
    if (beforeId) p.set('beforeId', String(beforeId));
    return p.toString();
  };

  useEffect(() => {
    let alive = true;
    api<LogEntry[]>(`/api/logs?${params()}`)
      .then((rows) => {
        if (!alive) return;
        setBase(rows.reverse());
        setHasMore(rows.length === PAGE);
        setError('');
      })
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [upsId, levels, query]);

  const matches = (l: LogEntry) =>
    (!upsId || l.upsId === upsId) &&
    levels.includes(l.level) &&
    (!query || l.message.toLowerCase().includes(query.toLowerCase()));

  const entries = useMemo(() => {
    const maxId = base.length ? base[base.length - 1].id : 0;
    return [...base, ...liveLogs.filter((l) => l.id > maxId && matches(l))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, liveLogs, upsId, levels, query]);

  // Keep the view pinned to the newest line while following
  useLayoutEffect(() => {
    if (follow && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [entries, follow]);

  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (atBottom !== follow) setFollow(atBottom);
  };

  const loadOlder = async () => {
    if (!base.length) return;
    try {
      const rows = await api<LogEntry[]>(`/api/logs?${params(base[0].id)}`);
      const el = boxRef.current;
      const prevHeight = el?.scrollHeight ?? 0;
      setFollow(false);
      setBase((b) => [...rows.reverse(), ...b]);
      setHasMore(rows.length === PAGE);
      requestAnimationFrame(() => {
        if (el) el.scrollTop += el.scrollHeight - prevHeight;
      });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const toggleLevel = (l: LogLevel) =>
    setLevels((ls) => (ls.includes(l) ? ls.filter((x) => x !== l) : LEVELS.filter((x) => x === l || ls.includes(x))));

  return (
    <div className="page logs-page">
      <header className="page-head">
        <h1>Live log</h1>
        <span className={`conn ${connected ? 'ok' : 'bad'}`}>{connected ? 'Streaming' : 'Reconnecting…'}</span>
      </header>

      <div className="toolbar">
        <select value={upsId} onChange={(e) => setUpsId(e.target.value ? Number(e.target.value) : '')} aria-label="UPS">
          <option value="">All sources</option>
          {upsList.map((u) => (
            <option key={u.id} value={u.id}>
              {u.displayName}
            </option>
          ))}
        </select>
        <div className="seg" aria-label="Levels">
          {LEVELS.map((l) => (
            <button key={l} className={levels.includes(l) ? `active lvl-${l}` : ''} onClick={() => toggleLevel(l)} aria-pressed={levels.includes(l)}>
              {l}
            </button>
          ))}
        </div>
        <input type="search" placeholder="Search messages" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className={`btn small ${follow ? 'primary' : ''}`} onClick={() => setFollow((f) => !f)}>
          {follow ? 'Following' : 'Paused'}
        </button>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="card log-box" ref={boxRef} onScroll={onScroll}>
        {hasMore && (
          <button className="btn ghost small load-older" onClick={loadOlder}>
            Load older entries
          </button>
        )}
        <LogList entries={entries} upsNames={names} empty="No log entries match these filters." />
      </div>
    </div>
  );
}
