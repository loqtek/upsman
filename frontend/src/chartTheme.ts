import { useEffect, useState } from 'react';

/** Reference categorical palette (dataviz skill), light and dark steps. Shared by all charts. */
export const PALETTE = {
  light: { s1: '#257de0', s2: '#f47230', grid: '#e7e7e7', axis: '#c2c2c2', ink2: '#666666', band: 'rgba(242,166,0,0.18)' },
  dark: { s1: '#338ced', s2: '#e76624', grid: '#303030', axis: '#474747', ink2: '#9c9c9c', band: 'rgba(210,142,5,0.30)' },
};

export type ChartColors = (typeof PALETTE)['light'];

/** Follows the OS light/dark setting, like the CSS does. */
export function useScheme(): 'light' | 'dark' {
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

export const useChartColors = (): ChartColors => PALETTE[useScheme()];
