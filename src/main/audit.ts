import { createHash } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { AuditRow } from '../shared/types.ts';

const ZERO = '0'.repeat(64);
const digest = (r: Omit<AuditRow, 'hash'>): string => createHash('sha256').update(JSON.stringify([r.n, r.at, r.who, r.conn, r.host, r.op, r.dn, r.diff, r.ok, r.error ?? null, r.reason ?? null, r.plan ?? null, r.prev])).digest('hex');

/**
 * Every change made with the app, one line each. Each line carries the fingerprint of the
 * one before it, so editing or deleting an old line is noticed when the log is verified.
 */
export class Audit {
  private last?: { n: number; hash: string };
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}
  private async *lines(): AsyncGenerator<AuditRow> {
    if (!await fs.stat(this.file).catch(() => null)) return;
    for await (const l of readline.createInterface({ input: createReadStream(this.file, 'utf8'), crlfDelay: Infinity })) if (l.trim()) { let r: AuditRow; try { r = JSON.parse(l) as AuditRow; } catch { r = { n: -1, at: 0, who: '', conn: '', host: '', op: 'broken', dn: '', diff: [], ok: false, prev: '', hash: '' }; } yield r; }
  }
  private async tail(): Promise<{ n: number; hash: string }> {
    if (this.last) return this.last;
    let last = { n: 0, hash: ZERO };
    for await (const r of this.lines()) if (r.hash) last = { n: r.n, hash: r.hash };
    return this.last = last;
  }
  add(rows: Omit<AuditRow, 'n' | 'prev' | 'hash'>[]): Promise<void> {
    const run = async () => {
      let t = await this.tail(), out = '';
      for (const r of rows) { const x = { ...r, n: t.n + 1, prev: t.hash }, hash = digest(x); out += JSON.stringify({ ...x, hash }) + '\n'; t = { n: x.n, hash }; }
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      await fs.appendFile(this.file, out, { mode: 0o600 });
      this.last = t;
    };
    const p = this.queue.then(run, run); this.queue = p.catch(() => {}); return p;
  }
  /** Newest first. */
  async list(from: number, n: number, find: string): Promise<{ rows: AuditRow[]; count: number }> {
    const words = find.toLowerCase().split(/\s+/).filter(Boolean), keep: AuditRow[] = []; let count = 0;
    for await (const r of this.lines()) { if (words.length) { const t = JSON.stringify(r).toLowerCase(); if (!words.every(w => t.includes(w))) continue; } count++; keep.push(r); if (keep.length > from + n + 5000) keep.splice(0, 5000); }
    return { rows: keep.reverse().slice(from, from + n), count };
  }
  async verify(): Promise<{ ok: boolean; checked: number; brokenAt?: number }> {
    let prev = ZERO, n = 0;
    for await (const { hash, ...r } of this.lines()) { if (r.n !== n + 1 || r.prev !== prev || digest(r) !== hash) return { ok: false, checked: n, brokenAt: n + 1 }; prev = hash; n = r.n; }
    const t = await this.tail();
    return t.n === n ? { ok: true, checked: n } : { ok: false, checked: n, brokenAt: n + 1 };
  }
  async everything(): Promise<AuditRow[]> { const out: AuditRow[] = []; for await (const r of this.lines()) out.push(r); return out; }
}
