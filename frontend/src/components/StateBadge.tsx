import { STATE_LABEL } from '../format';
import type { UpsState } from '../types';

export function StateBadge({ state }: { state: UpsState }) {
  return <span className={`badge state-${state}`}>{STATE_LABEL[state]}</span>;
}

export function StateDot({ state }: { state: UpsState }) {
  return <span className={`dot state-${state}`} title={STATE_LABEL[state]} />;
}
