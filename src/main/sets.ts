import type { Cell, Col, ObjKind, Row, SetInfo, View } from '../shared/types.ts';
import { uid } from '../shared/types.ts';

export type Stored = Omit<Row, 'i'>;
export class Cancelled extends Error { constructor() { super('CANCELLED'); } }

const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
export const byFirst = (a: Stored, b: Stored): number => collate(String(a.cells[0] ?? ''), String(b.cells[0] ?? ''));
/** A list of results that can hold hundreds of thousands of rows without the interface noticing. */
export class ResultSet {
  readonly id = uid(); readonly at = Date.now();
  rows: Stored[] = [];
  running = true; error?: string; note?: string; ms = 0;
  readonly abort = new AbortController();
  private order?: { key: string; list: number[]; n: number };
  private last = 0;
  constructor(public title: string, public cols: Col[], readonly conns: string[], readonly filter: string | undefined, private changed: (i: SetInfo) => void) {}
  info(): SetInfo { return { id: this.id, title: this.title, cols: this.cols, count: this.rows.length, total: this.rows.length, running: this.running, error: this.error, note: this.note, ms: this.running ? Date.now() - this.at : this.ms, conns: this.conns, filter: this.filter, at: this.at }; }
  push(r: Stored): void { this.rows.push(r); }
  /** Puts the rows in their natural order once they have all arrived. */
  arrange(cmp: (a: Stored, b: Stored) => number): void { this.rows.sort(cmp); this.order = undefined; }
  tell(force = false): void { const t = Date.now(); if (!force && t - this.last < 150) return; this.last = t; this.changed(this.info()); }
  check(): void { if (this.abort.signal.aborted) throw new Cancelled(); }
  /** Runs the work that fills the set, in the background. */
  fill(work: () => Promise<void>): this {
    const end = (e?: unknown) => { this.running = false; this.ms = Date.now() - this.at; if (e && !(e instanceof Error && e.message === 'CANCELLED')) this.error = this.error ?? (e instanceof Error ? e.message : String(e)); if (e && !this.error) this.note ??= 'CANCELLED'; this.order = undefined; this.tell(true); this.settle(); };
    this.done = new Promise(ok => { this.settle = ok; });
    work().then(() => end(), end);
    return this;
  }
  done: Promise<void> = Promise.resolve();
  private settle: () => void = () => {};

  /** Positions of the rows after searching, grouping and sorting. */
  view(v: View): number[] {
    const key = JSON.stringify([v.sort, v.desc, v.find ?? '']);
    if (this.order && this.order.key === key && this.order.n === this.rows.length) return this.order.list;
    const words = (v.find ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    let list: number[] = [];
    for (let i = 0; i < this.rows.length; i++) { const r = this.rows[i]!; if (!words.length) { list.push(i); continue; } const t = (r.dn + '\u0001' + r.cells.map(show).join('\u0001')).toLowerCase(); if (words.every(w => t.includes(w))) list.push(i); }
    if (v.sort !== undefined && v.sort >= 0) {
      const s = v.sort, type = this.cols[s]?.type, d = v.desc ? -1 : 1;
      const keys = new Map(list.map(i => { const x = this.rows[i]!.cells[s] ?? null; return [i, type === 'date' || type === 'number' ? x : x === null ? null : show(x)] as const; }));
      const cmp = collate;
      list = list.sort((a, b) => { const x = keys.get(a)!, y = keys.get(b)!; if (x === null || y === null) return x === y ? a - b : x === null ? 1 : -1; return (typeof x === 'number' && typeof y === 'number' ? x - y : cmp(String(x), String(y))) * d || a - b; });
    }
    this.order = { key, list, n: this.rows.length };
    return list;
  }
  page(from: number, n: number, v: View): { rows: Row[]; count: number } {
    // While results are still arriving, the order in which they arrive is kept so the list does not jump.
    const l = this.running && this.rows.length > 20000 ? null : this.view(v);
    const at = l ? l.slice(from, from + n) : Array.from({ length: Math.max(0, Math.min(n, this.rows.length - from)) }, (_x, i) => from + i);
    return { rows: at.map(i => ({ ...this.rows[i]!, cells: this.rows[i]!.cells.map(short), i })), count: l ? l.length : this.rows.length };
  }
  pick(v: View, picked?: number[]): Stored[] { const skip = new Set(v.skip); return (picked ?? this.view(v).filter(i => !skip.has(i))).map(i => this.rows[i]).filter((r): r is Stored => !!r); }
  groups(col: number, v: View): { label: string; n: number }[] {
    const m = new Map<string, number>(), type = this.cols[col]?.type;
    for (const i of this.view({ find: v.find })) { const x = this.rows[i]!.cells[col] ?? null; const l = x === null || x === '' ? '' : type === 'date' && typeof x === 'number' ? new Date(x).toISOString().slice(0, 7) : show(x); m.set(l, (m.get(l) ?? 0) + 1); }
    return [...m].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
  }
}
const short = (c: Cell): Cell => Array.isArray(c) && c.length > 30 ? [...c.slice(0, 30), `… +${c.length - 30}`] : c;
export const show = (c: Cell): string => c === null ? '' : Array.isArray(c) ? c.join('; ') : String(c);

export class Sets {
  private all = new Map<string, ResultSet>();
  constructor(private changed: (i: SetInfo) => void) {}
  make(title: string, cols: Col[], conns: string[], filter?: string): ResultSet {
    const s = new ResultSet(title, cols, conns, filter, this.changed);
    this.all.set(s.id, s);
    // Old results are released so that a long day does not fill the memory.
    const idle = [...this.all.values()].filter(x => !x.running);
    for (const x of idle.slice(0, Math.max(0, idle.length - 24))) this.all.delete(x.id);
    return s;
  }
  get(id: string): ResultSet { const s = this.all.get(id); if (!s) throw new Error('This result is no longer in memory. Run it again.'); return s; }
  peek(id: string): ResultSet | undefined { return this.all.get(id); }
  drop(id: string): void { this.all.get(id)?.abort.abort(); this.all.delete(id); }
  clear(): void { for (const s of this.all.values()) s.abort.abort(); this.all.clear(); }
}
export const kindOff = (kind: ObjKind, off: boolean): boolean => off && (kind === 'user' || kind === 'computer' || kind === 'service');
