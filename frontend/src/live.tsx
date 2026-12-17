import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { UNAUTHORIZED_EVENT } from './api';
import type { LogEntry, PlanStatus, Run, Settings, UpsLive } from './types';

interface LiveState {
  connected: boolean;
  ups: Map<number, UpsLive>;
  plans: Map<number, PlanStatus>;
  /** Script runs seen since the page loaded, newest last (output omitted). */
  runs: Map<number, Run>;
  settings: Settings | null;
  /** Most recent log entries, oldest first (capped). */
  logs: LogEntry[];
}

const MAX_LOGS = 1000;
/** Must match WS_SESSION_ENDED in backend/src/hub.ts */
const WS_SESSION_ENDED = 4001;
const EMPTY: LiveState = {
  connected: false,
  ups: new Map(),
  plans: new Map(),
  runs: new Map(),
  settings: null,
  logs: [],
};
const LiveContext = createContext<LiveState>(EMPTY);

type Msg =
  | { type: 'snapshot'; ups: UpsLive[]; plans: PlanStatus[]; settings: Settings; logs: LogEntry[] }
  | { type: 'ups'; ups: UpsLive }
  | { type: 'ups_removed'; id: number }
  | { type: 'plan'; status: PlanStatus }
  | { type: 'run'; run: Run }
  | { type: 'settings'; settings: Settings }
  | { type: 'log'; entry: LogEntry };

function reduce(s: LiveState, msg: Msg): LiveState {
  switch (msg.type) {
    case 'snapshot':
      return {
        connected: true,
        ups: new Map(msg.ups.map((u) => [u.id, u])),
        plans: new Map(msg.plans.map((p) => [p.upsId, p])),
        runs: s.runs,
        settings: msg.settings,
        logs: msg.logs,
      };
    case 'ups': {
      const ups = new Map(s.ups);
      ups.set(msg.ups.id, msg.ups);
      return { ...s, ups };
    }
    case 'ups_removed': {
      const ups = new Map(s.ups);
      ups.delete(msg.id);
      return { ...s, ups };
    }
    case 'plan': {
      const plans = new Map(s.plans);
      plans.set(msg.status.upsId, msg.status);
      return { ...s, plans };
    }
    case 'run': {
      const runs = new Map(s.runs);
      runs.set(msg.run.id, msg.run);
      return { ...s, runs };
    }
    case 'settings':
      return { ...s, settings: msg.settings };
    case 'log': {
      const logs = s.logs.length >= MAX_LOGS ? s.logs.slice(-MAX_LOGS + 1) : s.logs.slice();
      logs.push(msg.entry);
      return { ...s, logs };
    }
    default:
      return s;
  }
}

/** Keeps one WebSocket to the backend and exposes live UPS state, plans, runs and the log stream. */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LiveState>(EMPTY);
  const retry = useRef(0);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let closed = false;

    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => {
        retry.current = 0;
        setState((s) => ({ ...s, connected: true }));
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data as string) as Msg;
        setState((s) => reduce(s, msg));
      };
      ws.onclose = (ev) => {
        setState((s) => ({ ...s, connected: false }));
        if (closed) return;
        if (ev.code === WS_SESSION_ENDED) {
          // Signed out elsewhere, session expired, or password changed on another device
          window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
          return;
        }
        const delay = Math.min(15_000, 1000 * 2 ** retry.current++);
        timer = window.setTimeout(connect, delay);
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      ws?.close();
    };
  }, []);

  return <LiveContext.Provider value={state}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);

export function useUpsList(): UpsLive[] {
  const { ups } = useLive();
  return [...ups.values()].sort((a, b) => a.id - b.id);
}
