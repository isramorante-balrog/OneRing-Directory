import type { Schedule } from '../shared/types.ts';

/** The last moment, up to now, at which a schedule should have run. */
export function lastTurn(s: Pick<Schedule, 'every' | 'weekday' | 'monthday' | 'time'>, now: number): number {
  const [h, m] = s.time.split(':').map(Number), d = new Date(now);
  d.setHours(h || 0, m || 0, 0, 0);
  if (s.every === 'month') {
    // The 31st becomes the last day in shorter months.
    const on = (y: number, mo: number) => new Date(y, mo, Math.min(s.monthday, new Date(y, mo + 1, 0).getDate()), h || 0, m || 0).getTime();
    const t = on(d.getFullYear(), d.getMonth()); return t <= now ? t : on(d.getFullYear(), d.getMonth() - 1);
  }
  if (s.every === 'week') d.setDate(d.getDate() - (d.getDay() - s.weekday + 7) % 7);
  if (d.getTime() > now) d.setDate(d.getDate() - (s.every === 'week' ? 7 : 1));
  return d.getTime();
}
/** A turn missed while the computer was off runs as soon as the app opens again, once. */
export const due = (s: Schedule, now: number): boolean => lastTurn(s, now) > Math.max(s.lastRun ?? 0, s.updatedAt);
