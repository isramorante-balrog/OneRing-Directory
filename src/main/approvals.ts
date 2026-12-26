import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Approval, ApprovalState, Doc, PlanCall, PlanInfo, Step } from '../shared/types.ts';
import { uid } from '../shared/types.ts';

/** How a directory is recognized on another computer, where the connection has another id. */
export interface Place { id: string; name: string; key: string; who: string }
interface Asked { v: 1; id: string; at: number; by: string; title: string; reason: string; ready: number; prod: boolean; danger: boolean; places: Place[]; call: PlanCall; sample: Approval['sample'] }
interface Decided { id: string; at: number; by: string; verdict: 'approved' | 'rejected' | 'withdrawn'; comment?: string }
interface Result { id: string; at: number; done: number; error: number; pending: number }
interface Signed<T> { body: T; pub: string; print: string }
interface Entry { asked?: Signed<Asked>; decided?: Signed<Decided>; result?: Signed<Result>; resultAt?: number; why?: string }
export interface ApprovalDeps { doc(): Doc; commit(): Promise<unknown>; changed(l: Approval[]): void; news(a: Approval): void; userName(): string }

const SAMPLE = 200, KEEP = 300;
export const printOf = (pub: string): string => createHash('sha256').update(Buffer.from(pub, 'base64')).digest('hex').slice(0, 24).toUpperCase().replace(/(.{4})(?=.)/g, '$1-');
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

/** The connection of every object in a request, changed for the one of this computer. */
export function remap(c: PlanCall, to: (id: string) => string): PlanCall {
  switch (c.kind) {
    case 'action': return { ...c, refs: c.refs.map(r => ({ ...r, conn: to(r.conn) })) };
    case 'create': return { ...c, list: c.list.map(n => ({ ...n, conn: to(n.conn) })) };
    case 'edit': return { ...c, ref: { ...c.ref, conn: to(c.ref.conn) } };
    default: return { ...c, conn: to(c.conn) };
  }
}
const SECRET = /^(unicodepwd|userpassword|sambantpassword|sambalmpassword|password|contrasena|contraseña|passwordprofile)$/i;
/** Requests are files that others can read, so nothing with a typed password goes into one. */
export function hasSecret(c: PlanCall): boolean {
  switch (c.kind) {
    case 'action': return c.a.do === 'password' && c.a.mode === 'same' || c.a.do === 'set' && c.a.changes.some(x => SECRET.test(x.attr));
    case 'create': return c.list.some(n => !!n.password || Object.keys(n.attrs).some(k => SECRET.test(k)));
    case 'edit': return c.changes.some(x => SECRET.test(x.attr));
    case 'csv': return (c.rows[0] ?? []).some(h => SECRET.test(h.trim()));
    case 'ldif': return /^\s*(unicodepwd|userpassword|samba(nt|lm)password)\s*:/im.test(c.text);
  }
}

/**
 * Changes that wait for another person. Each request is a folder with signed files in a place both can reach:
 * the request, one single decision and the result. Nobody can alter one without the signature noticing.
 */
export class Approvals {
  private cache = new Map<string, Entry>(); private last: Approval[] = []; private first = true;
  constructor(private d: ApprovalDeps) {}
  get on(): boolean { return !!this.d.doc().settings.approvals; }
  private get root(): string { const f = this.d.doc().settings.approvals; if (!f) throw new Error('Choose the shared folder for approvals in Settings'); return path.join(f, 'onering-approvals'); }
  get name(): string { return this.d.doc().settings.myName || this.d.userName(); }
  async me(): Promise<{ pub: string; key: string; print: string; name: string }> {
    const doc = this.d.doc();
    if (!doc.identity?.key) {
      const k = generateKeyPairSync('ed25519');
      doc.identity = { pub: k.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), key: k.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64') }; await this.d.commit();
    }
    const { pub, key } = doc.identity; return { pub, key: key!, print: printOf(pub), name: this.name };
  }
  private async write(id: string, what: 'request' | 'decision' | 'result', body: object): Promise<void> {
    const me = await this.me(), text = JSON.stringify(body), sig = sign(null, Buffer.from(`${what}\n${text}`), createPrivateKey({ key: Buffer.from(me.key, 'base64'), format: 'der', type: 'pkcs8' })).toString('base64'), out = JSON.stringify({ body: text, key: me.pub, sig }), f = path.join(this.root, id, `${what}.json`);
    // The first one to decide wins: the file is only created if it does not exist.
    if (what === 'decision') { await fs.writeFile(f, out, { flag: 'wx' }).catch(e => { throw (e as NodeJS.ErrnoException).code === 'EEXIST' ? new Error('Someone already decided on this request') : e; }); return; }
    const tmp = `${f}.${uid()}.tmp`; await fs.writeFile(tmp, out); await fs.rename(tmp, f);
  }
  private async read<T extends { id: string }>(id: string, what: 'request' | 'decision' | 'result'): Promise<Signed<T> | undefined> {
    const t = await fs.readFile(path.join(this.root, id, `${what}.json`), 'utf8').catch(e => { if (missing(e)) return null; throw e; }); if (t === null) return undefined;
    let ok = false, body: T | undefined, pub = '';
    try { const j = JSON.parse(t) as { body: string; key: string; sig: string }; pub = j.key; ok = verify(null, Buffer.from(`${what}\n${j.body}`), createPublicKey({ key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki' }), Buffer.from(j.sig, 'base64')); body = JSON.parse(j.body) as T; } catch { ok = false; }
    if (!ok || !body || body.id !== id) throw new Error('BAD_SIGNATURE');
    return { body, pub, print: printOf(pub) };
  }
  private async entry(id: string): Promise<Entry> {
    const e = this.cache.get(id) ?? {}; this.cache.set(id, e); e.why = undefined;
    try {
      e.asked ??= await this.read<Asked>(id, 'request'); e.decided ??= await this.read<Decided>(id, 'decision');
      if (e.decided) { const t = (await fs.stat(path.join(this.root, id, 'result.json')).catch(() => null))?.mtimeMs; if (t && t !== e.resultAt) { e.result = await this.read<Result>(id, 'result'); e.resultAt = t; } }
      // Only who asked can withdraw, only someone else can decide, and only who decided can report the result.
      if (e.asked && e.decided && (e.decided.body.verdict === 'withdrawn') !== (e.decided.pub === e.asked.pub)) throw new Error('BAD_SIGNATURE');
      if (e.decided && e.result && e.result.pub !== e.decided.pub) throw new Error('BAD_SIGNATURE');
    } catch (x) { if (!(x instanceof Error && x.message === 'BAD_SIGNATURE')) throw x; e.why = 'BAD_SIGNATURE'; e.decided = e.result = undefined; e.resultAt = undefined; }
    if (!e.why && !e.decided && this.d.doc().decided[id]) e.why = 'REUSED';
    return e;
  }
  private view(id: string, e: Entry): Approval | null {
    if (!e.asked) return e.why ? { id, at: Number(id.split('-')[0]) || 0, by: '', print: '', mine: false, known: 'new', title: '', reason: '', ready: 0, prod: false, danger: false, where: [], state: 'invalid', why: e.why, sample: [] } : null;
    const doc = this.d.doc(), a = e.asked.body, d = e.decided, r = e.result?.body, mine = e.asked.pub === doc.identity?.pub;
    const state: ApprovalState = e.why ? 'invalid' : !d ? 'pending' : d.body.verdict !== 'approved' ? d.body.verdict : r && !r.pending ? 'done' : 'running';
    return { id, at: a.at, by: a.by, print: e.asked.print, mine, known: mine ? 'yes' : this.known(e.asked.print, a.by), title: a.title, reason: a.reason, ready: a.ready, prod: a.prod, danger: a.danger, where: a.places.map(p => p.name), state, why: e.why, decidedAt: d?.body.at, decidedBy: d?.body.by, decidedByMe: !!d && d.pub === doc.identity?.pub, comment: d?.body.comment, done: r?.done, error: r?.error, pending: r?.pending, sample: a.sample };
  }
  private known(print: string, name: string): Approval['known'] { const p = this.d.doc().people; return p[print] ? 'yes' : Object.values(p).some(x => x.name.toLowerCase() === name.toLowerCase()) ? 'changed' : 'new'; }

  async list(): Promise<Approval[]> {
    if (!this.on) return [];
    // A folder that cannot be reached is an error; one without requests yet is not.
    await fs.access(this.d.doc().settings.approvals);
    const ids = (await fs.readdir(this.root).catch(e => { if (missing(e)) return []; throw e; })).filter(n => /^\d+-[0-9a-f]+$/.test(n)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).slice(0, KEEP), out: Approval[] = [];
    for (let i = 0; i < ids.length; i += 16) for (const v of await Promise.all(ids.slice(i, i + 16).map(async id => this.view(id, await this.entry(id))))) if (v) out.push(v);
    const before = new Map(this.last.map(a => [a.id, a])), changed = JSON.stringify(out) !== JSON.stringify(this.last);
    if (!this.first) for (const a of out) { const b = before.get(a.id); if (!a.mine && a.state === 'pending' && !b || a.mine && b && b.state !== a.state && ['done', 'rejected'].includes(a.state)) this.d.news(a); }
    this.first = false; this.last = out; if (changed) this.d.changed(out);
    return out;
  }
  reset(): void { this.cache.clear(); this.last = []; this.first = true; }

  async ask(p: PlanInfo, steps: Step[], call: PlanCall, places: Place[], reason: string): Promise<string> {
    if (hasSecret(call)) throw new Error('A request cannot carry typed passwords. Use random ones: whoever approves receives them');
    if (!reason.trim()) throw new Error('Write the reason or ticket for this change');
    const id = `${Date.now()}-${uid()}`, body: Asked = { v: 1, id, at: Date.now(), by: this.name, title: p.title, reason: reason.trim(), ready: p.ready, prod: p.prod, danger: p.danger, places, call, sample: steps.filter(s => s.state === 'ready').slice(0, SAMPLE).map(({ name, dn, op, diff }) => ({ name, dn, op, diff })) };
    await fs.access(this.d.doc().settings.approvals); await fs.mkdir(path.join(this.root, id), { recursive: true }); await this.write(id, 'request', body); await this.list(); return id;
  }
  /** The request, if it can still be decided from here. */
  async open(id: string): Promise<{ asked: Asked; view: Approval }> {
    const e = await this.entry(id), v = this.view(id, e); if (!e.asked || !v || v.state === 'invalid') throw new Error('This request was altered or used before, so it cannot be trusted');
    if (v.mine) throw new Error('Another person has to approve your request');
    if (v.state !== 'pending' && !(v.state === 'running' && v.decidedByMe)) throw new Error('Someone already decided on this request');
    return { asked: e.asked.body, view: v };
  }
  private async decide(id: string, verdict: Decided['verdict'], comment?: string): Promise<void> {
    const doc = this.d.doc(), e = await this.entry(id);
    await this.write(id, 'decision', { id, at: Date.now(), by: this.name, verdict, comment: comment?.trim() || undefined } satisfies Decided);
    doc.decided[id] = Date.now(); if (verdict !== 'withdrawn' && e.asked) doc.people[e.asked.print] = { name: e.asked.body.by, addedAt: doc.people[e.asked.print]?.addedAt ?? Date.now() };
    await this.d.commit(); await this.list();
  }
  /** Takes the request for this person just before running it. `who` is the account that will make the changes, by place. */
  async claim(id: string, who: (key: string) => string): Promise<void> {
    const { asked, view } = await this.open(id);
    // Two copies of the app with the same directory account are the same person.
    for (const p of asked.places) if (p.who && who(p.key).toLowerCase() === p.who.toLowerCase()) throw new Error('Another account has to approve this: yours is the one that asked for it');
    if (view.state === 'pending') await this.decide(id, 'approved');
  }
  async finish(id: string, i: PlanInfo): Promise<void> { await this.write(id, 'result', { id, at: Date.now(), done: i.done, error: i.error, pending: i.ready } satisfies Result); await this.list(); }
  async reject(id: string, comment: string): Promise<Approval> { const { view } = await this.open(id); if (view.state !== 'pending') throw new Error('Someone already decided on this request'); if (!comment.trim()) throw new Error('Write why it is rejected'); await this.decide(id, 'rejected', comment); return view; }
  async withdraw(id: string): Promise<Approval> { const e = await this.entry(id), v = this.view(id, e); if (!v?.mine) throw new Error('Only who asked for it can withdraw it'); if (v.state !== 'pending') throw new Error('Someone already decided on this request'); await this.decide(id, 'withdrawn'); return v; }
}
