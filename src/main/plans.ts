import { createHash, randomInt } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Action, Diff, NewKind, NewObject, ObjKind, PlanCall, PlanInfo, Ref, RunOpts, Settings, Step, StepState } from '../shared/types.ts';
import { uid } from '../shared/types.ts';
import { delegationNames } from '../shared/catalog.ts';
import { hasSecret } from './approvals.ts';
import type { Cloud } from './cloud/graph.ts';
import { buildCloud, createCloud, graphName, runCloudStep, type CloudWork, type Out } from './cloud/plans.ts';
import type { Audit } from './audit.ts';
import { deletedControl, sdControl, type Directory } from './directory.ts';
import { OID, LdapError, type Control, type LdapClient, type Mod } from './ldap/client.ts';
import { escapeFilter } from './ldap/filter.ts';
import { escapeRdn, nameOf, normDn, parentDn, rdnOf, sameDn, splitDn } from './ldap/dn.ts';
import { parseLdif, writeLdif, type LdifOp } from './ldif.ts';
import { binaryAttr, encodePassword, fileTime, fillPattern, makePassword, NEVER, Obj, plainName, pretty, toFileTime, UAC } from './ad/values.ts';
import { aceParts, changeAces, delegationAces, denyChildren, GRANTS, hasAce, isProtected, parseSd, setProtection } from './ad/sd.ts';

type V = string | Buffer;
/** What will really be sent for each step. The shared Step is only what people see. */
interface Work { ops: LdifOp[]; password?: string; mustChange?: boolean; tree?: boolean; sd?: Buffer; /** Entries added to or removed from the permission list as it is at that moment. */ aces?: { list: Buffer[]; add: boolean }; undoAces?: { list: Buffer[]; add: boolean }; undo?: LdifOp[]; undoSd?: Buffer; restore?: { to: string }; /** Folder that also needs its half of the deletion protection. */ parent?: string; controls?: Control[]; after?: LdifOp[]; cloud?: CloudWork }
interface Plan { info: PlanInfo; steps: Step[]; work: Work[]; stop?: boolean; pause?: boolean; wake?: () => void; opts?: RunOpts; /** Each step may depend on the one before. */ ordered: boolean; /** What was asked, to send it to someone else. */ call?: PlanCall; /** Undoing what was done here never waits for approval. */ free?: boolean; starting?: boolean }
/** Where the changes go: a directory or an organization of Microsoft 365. */
export interface Place { name: string; env: string; readOnly: boolean; approve: boolean; who: string; host?: string; base?: string }
export interface PlanDeps { dir(id: string): Directory; cloud(id: string): Cloud | null; canAsk(): boolean; claim(id: string, i: PlanInfo): Promise<void>; finish(id: string, i: PlanInfo): Promise<void>; audit: Audit; folder: string; changed(i: PlanInfo): void; settings(): Settings; es(): boolean }

const NO_GUID = '00000000-0000-0000-0000-000000000000';
const HIDDEN = /^(unicodepwd|userpassword|sambantpassword|sambalmpassword)$/i;
const lower = (s: string) => s.toLowerCase();
const same = (a: Buffer[], b: Buffer[]) => a.length === b.length && a.every(x => b.some(y => y.equals(x)));
const buf = (v: V) => typeof v === 'string' ? Buffer.from(v) : v;
const stampName = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
export const RAW = ['objectClass', 'userAccountControl', 'name', 'displayName', 'sAMAccountName'];

interface Taken { sam: Set<string>; upn: Set<string>; dn: Set<string> }
/** Active Directory treats "María" and "maria" as the same name. */
const fold = (v: string): string => lower(v).normalize('NFD').replace(/[\u0300-\u036f]/g, ''), foldDn = (dn: string): string => fold(normDn(dn));
const objName = (n: NewObject): string => { const g = (k: string) => String([n.attrs[k] ?? ''].flat()[0] ?? '').trim(); return g('cn') || g('name') || g('ou') || g('displayName') || [g('givenName'), g('sn')].filter(Boolean).join(' ') || g('sAMAccountName') || g('uid'); };

/** Every change goes through a plan: first it is worked out and shown, and only then it runs. */
export class Plans {
  private all = new Map<string, Plan>();
  constructor(private d: PlanDeps) {}
  private T(a: string, b: string): string { return this.d.es() ? a : b; }
  place(id: string): Place {
    const c = this.d.cloud(id); if (c) return { name: c.t.name, env: c.t.env, readOnly: c.t.readOnly, approve: !!c.t.approve, who: c.who, host: c.info.host, base: c.info.base };
    const d = this.d.dir(id); return { name: d.conn.name, env: d.conn.env, readOnly: d.conn.readOnly, approve: !!d.conn.approve, who: d.who, host: d.info.host, base: d.info.base };
  }
  private writable(id: string): void { if (this.place(id).readOnly) throw new Error('This connection is read-only'); }
  private outOf(p: Plan): Out { p.info.cloud = true; return { put: (s, cloud) => this.put(p, s, { ops: [], cloud }), T: (a, b) => this.T(a, b), passwords: () => { p.info.hasPasswords = true; }, length: this.d.settings().passwordLength }; }
  /** Works out again what someone else asked for, with the values of this moment. */
  async again(c: PlanCall): Promise<PlanInfo> { return c.kind === 'action' ? this.action(c.a, c.refs) : c.kind === 'create' ? this.create(c.list, c.title) : c.kind === 'edit' ? this.edit(c.ref, c.changes) : c.kind === 'csv' ? this.csv(c.conn, c.ou, c.of, c.rows, c.o) : this.ldif(c.conn, c.text); }
  approve(id: string, a: NonNullable<PlanInfo['approval']>): PlanInfo { const p = this.get(id); p.info.approval = a; p.info.reason = a.reason; return this.ready(p); }
  asked(id: string): { info: PlanInfo; steps: Step[]; call: PlanCall } { const p = this.get(id); if (p.info.startedAt || p.info.approval || !p.call) throw new Error('This operation cannot be sent for approval'); return { info: p.info, steps: p.steps, call: p.call }; }
  get(id: string): Plan { const p = this.all.get(id); if (!p) throw new Error('This operation is no longer in memory. Its manifest is still on disk.'); return p; }
  list(): PlanInfo[] { return [...this.all.values()].map(p => p.info).sort((a, b) => b.createdAt - a.createdAt); }
  info(id: string): PlanInfo | null { return this.all.get(id)?.info ?? null; }
  drop(id: string): void { const p = this.all.get(id); if (p && ['running', 'paused'].includes(p.info.state)) throw new Error('The operation is still running'); this.all.delete(id); }
  private jobs = new Set<Promise<void>>();
  /** Stops everything and waits for the change log and the manifests to be written. */
  async clear(): Promise<void> { for (const p of this.all.values()) { p.stop = true; p.wake?.(); } await Promise.race([Promise.allSettled(this.jobs), new Promise(ok => setTimeout(ok, 15000).unref())]); this.all.clear(); }
  busy(): boolean { return [...this.all.values()].some(p => ['running', 'paused'].includes(p.info.state)); }
  private make(title: string, action: string, danger: boolean): Plan {
    const p: Plan = { info: { id: uid(), title, action, state: 'building', createdAt: Date.now(), total: 0, ready: 0, skip: 0, done: 0, error: 0, undone: 0, danger, prod: false, hasPasswords: false, canUndo: false, conns: [] }, steps: [], work: [], ordered: ['ldif', 'offboard', 'restore'].includes(action) };
    const old = [...this.all.values()].filter(x => !['running', 'paused'].includes(x.info.state)); for (const x of old.slice(0, Math.max(0, old.length - 30))) this.all.delete(x.info.id);
    this.all.set(p.info.id, p); return p;
  }
  private count(p: Plan): PlanInfo {
    const n = { ready: 0, skip: 0, done: 0, error: 0, undone: 0 }; for (const s of p.steps) n[s.state]++;
    const conns = [...new Set(p.steps.map(s => s.conn))];
    Object.assign(p.info, n, { total: p.steps.length, conns, prod: conns.some(c => this.place(c).env === 'prod'), locked: !p.free && !p.info.approval && conns.some(c => this.place(c).approve), canAsk: !!p.call && !p.info.startedAt && !p.info.approval && this.d.canAsk() && !hasSecret(p.call), canUndo: p.steps.some(s => s.state === 'done' && s.canUndo) });
    return p.info;
  }
  private put(p: Plan, s: Omit<Step, 'i' | 'state' | 'canUndo'> & { state?: StepState }, w: Work): void { p.steps.push({ canUndo: false, state: 'ready', ...s, i: p.steps.length }); p.work.push(w); }
  private ready(p: Plan): PlanInfo { p.info.state = 'ready'; const i = this.count(p); this.d.changed(i); return i; }

  /* ---------- building ---------- */
  private mod(o: Obj, attr: string, next: V[], ad: boolean): { mods: Mod[]; undo: Mod[]; diff: Diff } | null {
    const was = o.raws(attr), now = next.map(buf);
    if (same(was, now)) return null;
    const hide = HIDDEN.test(attr), show = (l: Buffer[]) => hide ? l.map(() => '••••') : l.map(b => pretty(attr, b));
    // For single values the old one is named too: if somebody changed it meanwhile, the server refuses instead of overwriting.
    const guard = ad && was.length === 1 && now.length === 1 && was[0]!.length > 0 && was[0]!.length < 1024 && !/^(pwdlastset|lockouttime|unicodepwd|userpassword|useraccountcontrol|accountexpires|objectclass)$/i.test(attr);
    const swap = (a: Buffer[], b: Buffer[]): Mod[] => guard ? [{ op: 'delete', attr, values: a }, { op: 'add', attr, values: b }] : [{ op: 'replace', attr, values: b }];
    return { mods: swap(was, now), undo: swap(now, was), diff: { attr, before: show(was), after: show(now) } };
  }
  private step(p: Plan, dir: Directory, o: Obj, changes: [string, V[]][], extra: Partial<Work> & { note?: string } = {}): void {
    const c = changes.map(([a, v]) => this.mod(o, a, v, dir.isAd)).filter(x => x !== null), base = { conn: dir.conn.id, dn: o.dn, name: label(o), kind: o.kind };
    if (!c.length && !extra.after?.length && !extra.password) { this.put(p, { ...base, op: 'modify', diff: [], state: 'skip', note: this.T('Ya estaba así', 'Already like that') }, { ops: [] }); return; }
    const { note, ...w } = extra;
    this.put(p, { ...base, op: extra.password ? 'password' : 'modify', diff: c.map(x => x.diff), note }, { ...w, ops: c.length ? [{ op: 'modify', dn: o.dn, mods: c.flatMap(x => x.mods) }] : [], undo: c.length ? [{ op: 'modify', dn: o.dn, mods: c.flatMap(x => x.undo) }] : undefined });
  }

  async action(a: Action, refs: Ref[]): Promise<PlanInfo> {
    const T = this.T.bind(this), titles: Record<Action['do'], string> = { enable: T('Habilitar', 'Enable'), disable: T('Deshabilitar', 'Disable'), unlock: T('Desbloquear', 'Unlock'), delete: T('Borrar', 'Delete'), restore: T('Restaurar', 'Restore'), move: T('Mover', 'Move'), rename: T('Renombrar', 'Rename'), password: T('Restablecer contraseña', 'Reset password'), mustChange: T('Pedir cambio de contraseña', 'Require password change'), neverExpires: T('Vencimiento de contraseña', 'Password expiry'), expire: T('Vencimiento de cuenta', 'Account expiry'), join: T('Agregar a grupos', 'Add to groups'), leave: T('Quitar de grupos', 'Remove from groups'), leaveAll: T('Quitar de todos los grupos', 'Remove from every group'), protect: T('Protección contra borrado', 'Deletion protection'), set: T('Cambiar atributos', 'Change attributes'), offboard: T('Dar de baja', 'Offboard'), revoke: T('Cerrar sesiones', 'Sign out everywhere'), license: T('Cambiar licencias', 'Change licenses'), delegate: a.do === 'delegate' && !a.on ? T('Quitar delegación', 'Remove delegation') : T('Delegar control', 'Delegate control') };
    const p = this.make(titles[a.do], a.do, ['delete', 'offboard', 'leaveAll'].includes(a.do) || refs.length >= 100);
    try {
      const by = new Map<string, string[]>(), seen = new Set<string>();
      for (const r of refs) { const k = `${r.conn}|${lower(r.dn)}`; if (seen.has(k)) continue; seen.add(k); const l = by.get(r.conn); if (l) l.push(r.dn); else by.set(r.conn, [r.dn]); }
      p.call = { kind: 'action', a, refs };
      for (const [c, dns] of by) { const cl = this.d.cloud(c); if (cl) { this.writable(c); await buildCloud(a, cl, dns, this.outOf(p)); } else await this.build(p, a, this.d.dir(c), dns); }
      return this.ready(p);
    } catch (e) { this.all.delete(p.info.id); throw e; }
  }
  private async build(p: Plan, a: Action, dir: Directory, dns: string[]): Promise<void> {
    if (dir.conn.readOnly) throw new Error('This connection is read-only');
    await dir.open();
    const T = this.T.bind(this), ad = dir.isAd, conn = dir.conn.id;
    if (a.do === 'revoke' || a.do === 'license') throw new Error('This action only exists in Microsoft 365');
    if (a.do === 'delegate') { await this.delegation(p, dir, dns, a); return; }
    if (a.do === 'join' || a.do === 'leave') { await this.membership(p, dir, dns, a.groups, a.do === 'join'); return; }
    const attrs = new Set(RAW);
    const want: Partial<Record<Action['do'], string[]>> = { unlock: ['lockoutTime', 'pwdAccountLockedTime'], password: ['pwdLastSet', 'lockoutTime'], mustChange: ['pwdLastSet'], expire: ['accountExpires'], leaveAll: ['memberOf'], offboard: ['memberOf', 'description', 'manager'], restore: ['lastKnownParent', 'msDS-LastKnownRDN', 'isRecycled', 'cn', 'ou'], delete: ['isCriticalSystemObject', 'nTSecurityDescriptor'], protect: ['nTSecurityDescriptor'], move: ['isCriticalSystemObject'], disable: ['nsAccountLock'], enable: ['nsAccountLock'] };
    for (const x of want[a.do] ?? []) attrs.add(x);
    if (a.do === 'set') for (const c of a.changes) { attrs.add(c.attr); for (const v of c.values) for (const m of v.matchAll(/%([a-z][a-z0-9-]*)(?::\d+)?%/gi)) attrs.add(m[1]!); }
    const sd = ad && (a.do === 'delete' || a.do === 'protect'), ctl = a.do === 'restore' ? [deletedControl] : sd ? [sdControl(4)] : undefined;
    const got = await dir.readMany(dns, [...attrs], undefined, ctl && dns.length ? ctl : undefined);
    if ((a.do === 'move' || (a.do === 'offboard' && a.to)) && !await dir.read((a as { to: string }).to, ['objectClass'])) throw new Error('The destination does not exist');
    const now = new Date(), day = now.toISOString().slice(0, 10);
    for (const dn of dns) {
      const o = got.get(lower(dn));
      if (!o) { this.put(p, { conn, dn, name: nameOf(dn), kind: 'other', op: 'modify', diff: [], state: 'skip', note: T('Ya no existe', 'No longer exists') }, { ops: [] }); continue; }
      const base = { conn, dn: o.dn, name: label(o), kind: o.kind }, uac = o.num('userAccountControl');
      const skip = (note: string) => this.put(p, { ...base, op: 'modify', diff: [], state: 'skip', note }, { ops: [] });
      const account = !['user', 'computer', 'service'].includes(o.kind);
      switch (a.do) {
        case 'enable': case 'disable':
          if (account) { skip(T('No es una cuenta', 'Not an account')); break; }
          if (ad) this.step(p, dir, o, [['userAccountControl', [String(a.do === 'enable' ? uac & ~UAC.disabled : uac | UAC.disabled)]]]);
          else this.step(p, dir, o, [['nsAccountLock', a.do === 'enable' ? [] : ['true']]]);
          break;
        case 'unlock': if (ad) { if (!o.num('lockoutTime')) skip(T('No está bloqueada', 'Not locked')); else this.step(p, dir, o, [['lockoutTime', ['0']]]); } else this.step(p, dir, o, [['pwdAccountLockedTime', []]]); break;
        case 'mustChange': if (account) skip(T('No es una cuenta', 'Not an account')); else if (ad && a.on && uac & UAC.neverExpires) skip(T('Su contraseña nunca vence, así que no se puede pedir el cambio', 'Its password never expires, so a change cannot be required')); else this.step(p, dir, o, ad ? [['pwdLastSet', [a.on ? '0' : '-1']]] : [['pwdReset', [a.on ? 'TRUE' : 'FALSE']]]); break;
        case 'neverExpires': if (account || !ad) skip(T('No se aplica', 'Does not apply')); else this.step(p, dir, o, [['userAccountControl', [String(a.on ? uac | UAC.neverExpires : uac & ~UAC.neverExpires)]]]); break;
        case 'expire': if (account || !ad) { skip(T('No se aplica', 'Does not apply')); break; } if (a.at === null && fileTime(o.str('accountExpires')) === null) { skip(T('Ya estaba así', 'Already like that')); break; } this.step(p, dir, o, [['accountExpires', [a.at === null ? NEVER.toString() : toFileTime(a.at)]]]); break;
        case 'set': {
          const ch: [string, V[]][] = [];
          for (const c of a.changes) { const v = c.values.map(x => fillPattern(x, k => o.str(k))).filter(Boolean), was = o.raws(c.attr); if (HIDDEN.test(c.attr)) throw new Error('Use the reset password action to change passwords'); ch.push([c.attr, c.mode === 'clear' ? [] : c.mode === 'replace' ? v : c.mode === 'add' ? [...was, ...v.filter(x => !was.some(w => w.equals(Buffer.from(x))))] : was.filter(w => !v.some(x => lower(x) === lower(w.toString())))]); }
          this.step(p, dir, o, ch); break;
        }
        case 'rename': { const r = rdnOf(o.dn), k = r.slice(0, r.indexOf('=')), next = `${k}=${escapeRdn(a.name.trim())}`; if (!a.name.trim()) throw new Error('The name is empty'); if (next === r) { skip(T('Ya estaba así', 'Already like that')); break; } this.put(p, { ...base, op: 'move', diff: [{ attr: k, before: [nameOf(o.dn)], after: [a.name.trim()] }] }, { ops: [{ op: 'rename', dn: o.dn, rdn: next }], undo: [{ op: 'rename', dn: `${next},${parentDn(o.dn)}`, rdn: r }] }); break; }
        case 'move': this.moveStep(p, dir, o, a.to); break;
        case 'delete': {
          if (/^true$/i.test(o.str('isCriticalSystemObject'))) { skip(T('Es un objeto crítico del sistema', 'It is a critical system object')); break; }
          const b = o.raw('nTSecurityDescriptor'); if (b && isProtected(parseSd(b))) { skip(T('Está protegido contra borrado', 'It is protected against deletion')); break; }
          this.put(p, { ...base, op: 'delete', diff: [], note: dir.info.recycleBin ? T('Se podrá restaurar desde la papelera', 'It can be restored from the recycle bin') : T('No se podrá recuperar', 'It cannot be recovered') }, { ops: [{ op: 'delete', dn: o.dn }], tree: a.tree }); break;
        }
        case 'protect': { const b = o.raw('nTSecurityDescriptor'); if (!b) { skip(T('No se pudieron leer sus permisos', 'Its permissions could not be read')); break; } const was = isProtected(parseSd(b)); if (was === a.on) { skip(T('Ya estaba así', 'Already like that')); break; } const y = T('Protegido', 'Protected'), n = T('Sin protección', 'Not protected'); this.put(p, { ...base, op: 'modify', diff: [{ attr: 'nTSecurityDescriptor', before: [was ? y : n], after: [a.on ? y : n] }] }, { ops: [], sd: setProtection(b, a.on), undoSd: setProtection(b, was), parent: a.on ? parentDn(o.dn) : undefined }); break; }
        case 'password': {
          if (account || o.kind === 'service') { skip(T('No es una cuenta con contraseña', 'Not an account with a password')); break; }
          if (o.kind === 'computer') { skip(T('La contraseña de un equipo la cambia el propio equipo', 'A computer changes its own password')); break; }
          const pw = a.mode === 'random' ? makePassword(this.d.settings().passwordLength, randomInt) : a.password ?? ''; if (!pw) throw new Error('The password is empty');
          const must = a.mustChange && !(uac & UAC.neverExpires);
          this.put(p, { ...base, op: 'password', diff: [{ attr: T('Contraseña', 'Password'), before: [], after: ['••••'] }, ...(must ? [{ attr: 'pwdLastSet', before: [], after: [T('Cambiar al entrar', 'Change at next logon')] }] : []), ...(a.unlock && o.num('lockoutTime') ? [{ attr: 'lockoutTime', before: [pretty('lockoutTime', o.raw('lockoutTime')!)], after: ['0'] }] : [])], note: a.mustChange && !must ? T('Su contraseña nunca vence, así que no se pedirá el cambio', 'Its password never expires, so no change will be required') : undefined }, { ops: [], password: pw, mustChange: must, after: a.unlock && ad && o.num('lockoutTime') ? [{ op: 'modify', dn: o.dn, mods: [{ op: 'replace', attr: 'lockoutTime', values: ['0'] }] }] : [] });
          p.info.hasPasswords ||= a.mode === 'random'; break;
        }
        case 'leaveAll': for (const g of o.list('memberOf')) this.memberStep(p, dir, o, g, false); if (!o.list('memberOf').length) skip(T('No está en ningún grupo', 'In no groups')); break;
        case 'offboard': {
          if (o.kind !== 'user') { skip(T('No es un usuario', 'Not a user')); break; }
          const note = [`${T('Baja', 'Offboarded')} ${day}`, a.note, o.str('description')].filter(Boolean).join(' | ').slice(0, 1000);
          this.step(p, dir, o, [...(ad ? [['userAccountControl', [String(uac | UAC.disabled)]] as [string, V[]]] : []), ['description', [note]]]);
          for (const g of o.list('memberOf')) this.memberStep(p, dir, o, g, false);
          if (a.to) this.moveStep(p, dir, o, a.to); break;
        }
        case 'restore': {
          if (dir.info.recycleBin && /true/i.test(o.str('isRecycled'))) { skip(T('Ya no se puede restaurar', 'It can no longer be restored')); break; }
          const parent = a.to || o.str('lastKnownParent'), raw = o.str('msDS-LastKnownRDN') || nameOf(o.dn).replace(/\nDEL:.*$/s, ''), k = o.kind === 'ou' ? 'OU' : 'CN';
          if (!parent || /\\0ADEL:/i.test(parent)) { skip(T('La carpeta donde estaba también se borró. Restáurala primero o elige otro destino', 'The folder it was in is also deleted. Restore it first or choose another destination')); break; }
          const to = `${k}=${escapeRdn(raw)},${parent}`; this.put(p, { ...base, name: raw, op: 'restore', diff: [{ attr: 'DN', before: [], after: [to] }] }, { ops: [], restore: { to } }); break;
        }
      }
    }
    // The deepest objects go first, so that a folder is empty by the time its turn comes.
    if (a.do === 'delete') { const order = p.steps.map((_s, i) => i).sort((x, y) => splitDn(p.steps[y]!.dn).length - splitDn(p.steps[x]!.dn).length || x - y); p.work = order.map(i => p.work[i]!); p.steps = order.map((i, n) => ({ ...p.steps[i]!, i: n })); }
  }
  private async delegation(p: Plan, dir: Directory, dns: string[], a: Extract<Action, { do: 'delegate' }>): Promise<void> {
    const T = this.T.bind(this); if (!dir.isAd) throw new Error('Only Active Directory can delegate control');
    if (!a.what.length) throw new Error('Choose at least one permission');
    const to = await dir.read(a.to, ['objectSid', ...RAW]), sid = to?.sid(); if (!to || !sid) throw new Error('Choose the group or person who receives the permission');
    const names = [...new Set(a.what.flatMap(w => GRANTS[w].flatMap(g => g.attr ?? [])))], ids = names.length ? await dir.attrGuids(names) : new Map<string, string>(), list = delegationAces(sid, a.what, n => ids.get(lower(n)));
    const got = await dir.readMany(dns, [...RAW, 'nTSecurityDescriptor'], undefined, [sdControl(4)]), titles = delegationNames(this.d.es());
    for (const dn of dns) {
      const o = got.get(lower(dn)), b = o?.raw('nTSecurityDescriptor'), base = { conn: dir.conn.id, dn: o?.dn ?? dn, name: o ? label(o) : nameOf(dn), kind: o?.kind ?? 'other' as ObjKind, op: 'modify' as const };
      const skip = (note: string) => this.put(p, { ...base, diff: [], state: 'skip', note }, { ops: [] });
      if (!o) { skip(T('Ya no existe', 'No longer exists')); continue; } if (!['ou', 'container', 'domain'].includes(o.kind)) { skip(T('Solo se delega sobre carpetas', 'Only folders can be delegated')); continue; } if (!b) { skip(T('No se pudieron leer sus permisos', 'Its permissions could not be read')); continue; }
      const todo = list.filter(x => hasAce(b, x) !== a.on); if (!todo.length) { skip(a.on ? T('Ya tiene esos permisos', 'Already has those permissions') : T('No tiene esos permisos', 'Does not have those permissions')); continue; }
      const what = a.what.map(w => `${label(to)}: ${titles[w]}`);
      this.put(p, { ...base, diff: [{ attr: T('Delegación', 'Delegation'), before: a.on ? [] : what, after: a.on ? what : [] }] }, { ops: [], aces: { list: todo, add: a.on }, undoAces: { list: todo, add: !a.on } });
    }
  }
  private moveStep(p: Plan, dir: Directory, o: Obj, to: string): void {
    const from = parentDn(o.dn), r = rdnOf(o.dn), base = { conn: dir.conn.id, dn: o.dn, name: label(o), kind: o.kind };
    if (sameDn(from, to)) { this.put(p, { ...base, op: 'move', diff: [], state: 'skip', note: this.T('Ya está ahí', 'Already there') }, { ops: [] }); return; }
    this.put(p, { ...base, op: 'move', diff: [{ attr: this.T('Ubicación', 'Location'), before: [from], after: [to] }] }, { ops: [{ op: 'rename', dn: o.dn, rdn: r, parent: to }], undo: [{ op: 'rename', dn: `${r},${to}`, rdn: r, parent: from }] });
  }
  private memberStep(p: Plan, dir: Directory, o: { dn: string; name?: string; kind: ObjKind; memberAttr?: string; value?: string } | Obj, group: string, add: boolean): void {
    const v = 'value' in o && o.value ? o.value : o.dn, attr = 'memberAttr' in o && o.memberAttr ? o.memberAttr : 'member', m = (x: boolean): LdifOp => ({ op: 'modify', dn: group, mods: [{ op: x ? 'add' : 'delete', attr, values: [v] }] });
    const n = nameOf(group);
    this.put(p, { conn: dir.conn.id, dn: o.dn, name: o instanceof Obj ? label(o) : o.name ?? nameOf(o.dn), kind: o.kind, op: 'modify', diff: [{ attr: this.T('Grupo', 'Group'), before: add ? [] : [n], after: add ? [n] : [] }] }, { ops: [m(add)], undo: [m(!add)] });
  }
  private async membership(p: Plan, dir: Directory, dns: string[], groups: string[], add: boolean): Promise<void> {
    if (!groups.length) throw new Error('Choose at least one group');
    const objs = await dir.readMany(dns, [...RAW, 'uid']);
    for (const g of groups) {
      const go = await dir.read(g, ['objectClass', 'member', 'uniqueMember', 'memberUid']); if (!go) throw new Error(`The group does not exist: ${g}`);
      const cls = go.list('objectClass').map(lower), attr = cls.includes('groupofuniquenames') ? 'uniqueMember' : cls.includes('posixgroup') && !cls.includes('groupofnames') ? 'memberUid' : 'member', have = new Set(go.list(attr).map(lower));
      for (const dn of dns) {
        const o = objs.get(lower(dn)); if (!o) { this.put(p, { conn: dir.conn.id, dn, name: nameOf(dn), kind: 'other', op: 'modify', diff: [], state: 'skip', note: this.T('Ya no existe', 'No longer exists') }, { ops: [] }); continue; }
        const v = attr === 'memberUid' ? o.str('uid') : o.dn;
        if (have.has(lower(v)) === add) { this.put(p, { conn: dir.conn.id, dn: o.dn, name: label(o), kind: o.kind, op: 'modify', diff: [], state: 'skip', note: add ? this.T(`Ya está en ${nameOf(g)}`, `Already in ${nameOf(g)}`) : this.T(`No está en ${nameOf(g)}`, `Not in ${nameOf(g)}`) }, { ops: [] }); continue; }
        this.memberStep(p, dir, { dn: o.dn, name: label(o), kind: o.kind, memberAttr: attr, value: v }, go.dn, add);
      }
    }
  }

  async edit(ref: Ref, changes: { attr: string; values: string[]; binary?: boolean }[]): Promise<PlanInfo> {
    if (this.d.cloud(ref.conn)) return this.action({ do: 'set', changes: changes.map(c => ({ attr: c.attr, mode: c.values.length ? 'replace' : 'clear', values: c.values })) }, [ref]);
    const dir = this.d.dir(ref.conn); if (dir.conn.readOnly) throw new Error('This connection is read-only');
    const o = await dir.read(ref.dn, [...new Set([...RAW, ...changes.map(c => c.attr)])]); if (!o) throw new Error('This object no longer exists');
    const p = this.make(`${this.T('Editar', 'Edit')} ${label(o)}`, 'edit', false); p.call = { kind: 'edit', ref, changes };
    this.step(p, dir, o, changes.map(c => [c.attr, c.values.map(v => c.binary ? Buffer.from(v, 'base64') : v).filter(v => v.length)] as [string, V[]]));
    return this.ready(p);
  }

  /* ---------- creating ---------- */
  async create(list: NewObject[], title?: string): Promise<PlanInfo> {
    const T = this.T.bind(this), p = this.make(title ?? (list.length === 1 ? T('Crear objeto', 'Create object') : T(`Crear ${list.length} objetos`, `Create ${list.length} objects`)), 'create', false);
    p.call = { kind: 'create', list, title };
    try {
      const ouOk = new Map<string, boolean>();
      for (const c of new Set(list.map(n => n.conn))) {
        this.writable(c); const cl = this.d.cloud(c); if (cl) { await createCloud(list.filter(n => n.conn === c), cl, this.outOf(p)); continue; }
        const dir = this.d.dir(c); await dir.open();
        const mine = list.filter(n => n.conn === c).map(n => ({ ...n, attrs: { ...n.attrs } }));
        for (const ou of new Set(mine.map(n => n.ou))) ouOk.set(`${c}\n${ou}`, !!await dir.read(ou, ['objectClass']));
        const taken = await this.settleNames(dir, mine, ou => !!ouOk.get(`${c}\n${ou}`));
        for (const n of mine) this.createStep(p, dir, n, taken, !!ouOk.get(`${c}\n${n.ou}`));
      }
      return this.ready(p);
    } catch (e) { this.all.delete(p.info.id); throw e; }
  }
  /** Finds the names that are already in use, before creating anything, and moves the made-up ones to a free number. */
  private async settleNames(dir: Directory, list: (NewObject & { note?: string[] })[], exists: (ou: string) => boolean): Promise<Taken> {
    const ad = dir.isAd, used: Taken = { sam: new Set(), upn: new Set(), dn: new Set() }, str = (n: NewObject, k: string) => String([n.attrs[k] ?? ''].flat()[0] ?? '').trim();
    const ask = async (base: string, scope: 'sub' | 'one', attr: string, vals: string[], prefix: boolean, add: (o: Obj) => void) => { const l = [...new Set(vals.filter(Boolean))]; for (let i = 0; i < l.length; i += 200) for (const o of await dir.all({ base, scope, filter: `(|${l.slice(i, i + 200).map(v => `(${attr}=${escapeFilter(v)}${prefix ? '*' : ''})`).join('')})`, attrs: [attr] })) add(o); };
    const settle = async (key: (n: NewObject) => string, into: Set<string>, val: (n: NewObject) => string, seen: (n: NewObject, v: string) => string, look: (l: NewObject[], prefix: boolean) => Promise<void>, set: (n: NewObject, v: string) => void, numbered: (v: string, i: number) => string, also: (n: NewObject, v: string) => boolean = () => false) => {
      const has = list.filter(val); if (!has.length) return; await look(has, false);
      const auto = has.filter(n => n.auto?.includes(key(n))), fixed = new Set(has.filter(n => !n.auto?.includes(key(n))).map(n => seen(n, val(n)))), mine = new Set<string>(), free = (n: NewObject, v: string) => { const k = seen(n, v); return !into.has(k) && !fixed.has(k) && !mine.has(k) && !also(n, v); };
      const clash: NewObject[] = []; for (const n of auto) { if (free(n, val(n))) mine.add(seen(n, val(n))); else clash.push(n); }
      if (!clash.length) return; await look(clash, true); const next = new Map<string, number>();
      for (const n of clash as (NewObject & { note?: string[] })[]) { const v = val(n), k = seen(n, v); let i = next.get(k) ?? 2; while (!free(n, numbered(v, i))) i++; next.set(k, i + 1); const w = numbered(v, i); mine.add(seen(n, w)); set(n, w); (n.note ??= []).push(this.T(`"${v}" ya está en uso, se usará "${w}"`, `"${v}" is already in use, "${w}" will be used`)); }
    };
    if (ad) for (const n of list) if (['user', 'group', 'computer'].includes(n.kind)) {
      if (!str(n, 'sAMAccountName')) { n.attrs['sAMAccountName'] = plainName(objName(n)).slice(0, n.kind === 'user' ? 20 : 256); n.auto = [...n.auto ?? [], 'sAMAccountName']; }
      if (n.kind === 'computer' && !str(n, 'sAMAccountName').endsWith('$')) { n.attrs['sAMAccountName'] = str(n, 'sAMAccountName') + '$'; n.auto = n.auto?.filter(x => x !== 'sAMAccountName'); }
    }
    const rdn = (n: NewObject) => n.kind === 'ou' ? 'ou' : !ad && n.kind === 'user' && str(n, 'uid') ? 'uid' : 'cn', dn = (n: NewObject, v: string) => foldDn(`${rdn(n)}=${escapeRdn(v)},${n.ou}`);
    if (ad) {
      // Active Directory reserves name@domain for the account with that logon name, even if it uses another UPN.
      const at = `@${lower(dir.info.dns ?? '')}`, owner = new Map<string, NewObject>();
      await settle(() => 'sAMAccountName', used.sam, n => str(n, 'sAMAccountName'), (_n, v) => fold(v), (l, x) => ask(dir.info.base!, 'sub', 'sAMAccountName', l.map(n => str(n, 'sAMAccountName').slice(0, x ? 17 : undefined)), x, o => used.sam.add(fold(o.str('sAMAccountName')))).then(() => ask(dir.info.base!, 'sub', 'userPrincipalName', l.map(n => str(n, 'sAMAccountName').slice(0, x ? 17 : undefined) + (x ? '' : at)), x, o => { const u = fold(o.str('userPrincipalName')); if (u.endsWith(at)) used.sam.add(u.slice(0, -at.length)); })), (n, v) => { n.attrs['sAMAccountName'] = v; }, (v, i) => v.slice(0, 20 - String(i).length) + i);
      for (const n of list) if (str(n, 'sAMAccountName')) owner.set(fold(str(n, 'sAMAccountName')) + at, n);
      await settle(() => 'userPrincipalName', used.upn, n => str(n, 'userPrincipalName'), (_n, v) => fold(v), (l, x) => ask(dir.info.base!, 'sub', 'userPrincipalName', l.map(n => { const v = str(n, 'userPrincipalName'); return x ? v.split('@')[0]! : v; }), x, o => used.upn.add(fold(o.str('userPrincipalName')))).then(() => ask(dir.info.base!, 'sub', 'sAMAccountName', l.map(n => str(n, 'userPrincipalName').split('@')[0]!), x, o => used.upn.add(fold(o.str('sAMAccountName')) + at))), (n, v) => { n.attrs['userPrincipalName'] = v; }, (v, i) => v.replace(/@|$/, m => i + m), (n, v) => { const o = owner.get(fold(v)); return !!o && o !== n; });
    }
    await settle(rdn, used.dn, n => rdn(n) === 'uid' ? str(n, 'uid') : objName(n), dn, async (l, x) => { for (const ou of new Set(l.map(n => n.ou))) if (exists(ou)) for (const k of new Set(l.map(rdn))) await ask(ou, 'one', k, l.filter(n => n.ou === ou && rdn(n) === k).map(n => k === 'uid' ? str(n, 'uid') : objName(n)), x, o => used.dn.add(foldDn(o.dn))); }, (n, v) => { if (rdn(n) === 'uid') { n.attrs['uid'] = v; return; } n.attrs['displayName'] ??= objName(n); n.attrs['cn'] = v; }, (v, i) => `${v} ${i}`);
    return used;
  }
  private createStep(p: Plan, dir: Directory, n: NewObject & { note?: string[] }, taken: Taken, ouOk: boolean): void {
    const T = this.T.bind(this), ad = dir.isAd, attrs: Record<string, V[]> = {};
    for (const [k, v] of Object.entries(n.attrs)) { const l = (Array.isArray(v) ? v : [v]).map(x => x.trim()).filter(Boolean); if (l.length) attrs[k] = l; }
    const one = (k: string) => String(attrs[k]?.[0] ?? ''), name = objName(n);
    const key = n.kind === 'ou' ? 'OU' : !ad && n.kind === 'user' && one('uid') ? 'uid' : 'CN', rdn = key === 'uid' ? one('uid') : name, dn = `${key}=${escapeRdn(rdn)},${n.ou}`;
    const base = { conn: dir.conn.id, dn, name: name || '?', kind: n.kind as ObjKind, op: 'add' as const }, bad = (why: string) => this.put(p, { ...base, diff: [], state: 'error', error: why }, { ops: [] });
    delete attrs['name']; delete attrs['cn']; delete attrs['ou']; if (key === 'uid') attrs['cn'] = [name];
    if (!name) { bad(T('Falta el nombre', 'The name is missing')); return; }
    if (!ouOk) { bad(T(`No existe la ubicación ${n.ou}`, `The location ${n.ou} does not exist`)); return; }
    if (taken.dn.has(foldDn(dn))) { bad(T(`Ya hay un objeto llamado "${name}" en esa ubicación`, `There is already an object called "${name}" in that location`)); return; }
    const w: Work = { ops: [] }, note: string[] = [...n.note ?? []];
    if (n.kind === 'ou') attrs['objectClass'] = ad ? ['organizationalUnit'] : ['top', 'organizationalUnit'];
    else if (n.kind === 'contact') { attrs['objectClass'] = ad ? ['contact'] : ['inetOrgPerson']; attrs['displayName'] ??= [name]; if (!ad) attrs['sn'] ??= [name]; }
    else if (!ad) {
      if (n.kind === 'group') { attrs['objectClass'] = ['groupOfNames']; if (!attrs['member']) attrs['member'] = [dir.info.whoami?.includes('=') ? dir.info.whoami : n.ou]; note.push(T('groupOfNames exige al menos un miembro', 'groupOfNames needs at least one member')); }
      else { attrs['objectClass'] = n.kind === 'computer' ? ['device'] : ['inetOrgPerson', ...(attrs['uidNumber'] ? ['posixAccount'] : [])]; if (n.kind === 'user') { attrs['sn'] ??= [name.split(' ').at(-1)!]; if (n.password) w.password = n.password; } }
    } else {
      const sam = one('sAMAccountName'), upn = one('userPrincipalName'), max = n.kind === 'group' ? 256 : n.kind === 'computer' ? 16 : 20;
      if (sam.length > max) { bad(T(`El nombre de inicio "${sam}" pasa de ${max} caracteres`, `The logon name "${sam}" is longer than ${max} characters`)); return; }
      if (/["/\\[\]:;|=,+*?<>@]/.test(sam)) { bad(T(`El nombre de inicio "${sam}" tiene caracteres no permitidos`, `The logon name "${sam}" has characters that are not allowed`)); return; }
      if (taken.sam.has(fold(sam))) { bad(T(`El nombre de inicio "${sam}" ya está en uso`, `The logon name "${sam}" is already in use`)); return; }
      if (upn && taken.upn.has(fold(upn))) { bad(T(`El UPN "${upn}" ya está en uso`, `The UPN "${upn}" is already in use`)); return; }
      taken.sam.add(fold(sam)); if (upn) taken.upn.add(fold(upn)); attrs['sAMAccountName'] = [sam];
      if (n.kind === 'group') { attrs['objectClass'] = ['group']; attrs['groupType'] = [String(n.groupType ?? -2147483646)]; }
      if (n.kind === 'computer') { attrs['objectClass'] = ['computer']; attrs['userAccountControl'] = [String(UAC.workstation | UAC.noPassword)]; }
      if (n.kind === 'user') {
        attrs['objectClass'] = ['user']; attrs['displayName'] ??= [name];
        // The account is born disabled and is enabled only after its password was accepted.
        attrs['userAccountControl'] = [String(UAC.normal | UAC.disabled)];
        const on = n.enabled !== false; if (n.password || on) { w.password = n.password || makePassword(this.d.settings().passwordLength, randomInt); if (!n.password) p.info.hasPasswords = true; }
        w.mustChange = n.mustChange !== false && !!w.password;
        if (on) w.after = [{ op: 'modify', dn, mods: [{ op: 'replace', attr: 'userAccountControl', values: [String(UAC.normal)] }] }];
      }
    }
    taken.dn.add(foldDn(dn));
    for (const g of n.groups ?? []) (w.after ??= []).push({ op: 'modify', dn: g, mods: [{ op: 'add', attr: 'member', values: [dn] }] });
    w.ops = [{ op: 'add', dn, attrs }]; w.undo = [{ op: 'delete', dn }];
    const diff: Diff[] = Object.entries(attrs).filter(([k]) => k !== 'objectClass').map(([k, v]) => ({ attr: k, before: [], after: v.map(x => HIDDEN.test(k) ? '••••' : pretty(k, buf(x))) }));
    if (w.password) diff.push({ attr: T('Contraseña', 'Password'), before: [], after: [n.password ? '••••' : T('Generada al azar', 'Randomly generated')] });
    if (n.kind === 'user' && ad) diff.push({ attr: T('Estado', 'Status'), before: [], after: [n.enabled !== false ? T('Habilitada', 'Enabled') : T('Deshabilitada', 'Disabled')] });
    if (n.groups?.length) diff.push({ attr: T('Grupos', 'Groups'), before: [], after: n.groups.map(nameOf) });
    this.put(p, { ...base, diff, note: note.join('. ') || undefined }, w);
  }

  /** Rows of a CSV file: new objects, or changes to objects found by their logon name, email, employee number or DN. */
  async csv(conn: string, ou: string, kind: NewKind | 'update', rows: string[][], o: { mustChange: boolean; enabled: boolean; groups: string[] }): Promise<PlanInfo> {
    const T = this.T.bind(this), head = (rows[0] ?? []).map(h => ALIAS[lower(h.trim()).normalize('NFD').replace(/[\u0300-\u036f]/g, '')] ?? h.trim()), body = rows.slice(1);
    if (!head.length || !body.length) throw new Error('The CSV file needs a header row and at least one more row');
    const dup = head.find((h, i) => h && head.findIndex(x => lower(x) === lower(h)) !== i); if (dup) throw new Error(`The CSV file repeats the column "${dup}"`);
    if (this.d.cloud(conn)) return this.cloudCsv(conn, kind, head, body, o);
    const s = this.d.settings(), dir = this.d.dir(conn); await dir.open();
    if (kind !== 'update') {
      const list = body.map((r): NewObject => {
        const a: Record<string, string | string[]> = {}; let password: string | undefined, at = ou, groups = o.groups;
        head.forEach((h, i) => { const v = (r[i] ?? '').trim(); if (!v || !h) return; const k = lower(h); if (k === 'password') password = r[i]!; else if (k === 'ou') { if (kind === 'ou') a['ou'] = v; else at = v; } else if (k === 'groups') groups = [...groups, ...v.split(/[;|]/).map(x => x.trim()).filter(Boolean)]; else a[h] = MULTI.has(k) ? v.split(/;\s*/).filter(Boolean) : v; });
        const get = (k: string) => String(a[k] ?? ''), auto: string[] = [], make = (k: string, v: string) => { if (v) { a[k] = v; auto.push(k); } };
        if (kind === 'user' && dir.isAd) { if (!a['cn'] && !a['displayName']) make('cn', fillPattern(s.namePattern, get).trim()); if (!a['sAMAccountName']) make('sAMAccountName', plainName(fillPattern(s.samPattern, get)).slice(0, 20)); if (!a['userPrincipalName'] && dir.info.dns) make('userPrincipalName', `${plainName(fillPattern(s.upnPattern, get)) || get('sAMAccountName')}@${dir.info.dns}`); }
        return { kind, conn, ou: at, attrs: a, password, mustChange: o.mustChange, enabled: o.enabled, groups, auto };
      });
      // Groups can be written by name instead of by their full DN.
      const names = [...new Set(list.flatMap(n => n.groups ?? []).filter(g => !/^[a-z]+=.*,/i.test(g)))], map = new Map<string, string>();
      for (const n of names) { const g = await dir.all({ base: dir.base, filter: dir.isAd ? `(&(objectCategory=group)(|(sAMAccountName=${escapeFilter(n)})(cn=${escapeFilter(n)})))` : `(cn=${escapeFilter(n)})`, attrs: ['cn'], limit: 2 }); if (g.length !== 1) throw new Error(`The group "${n}" ${g.length ? 'matches more than one group' : 'does not exist'}`); map.set(n, g[0]!.dn); }
      for (const n of list) n.groups = [...new Set((n.groups ?? []).map(g => map.get(g) ?? g))];
      return this.create(list, T(`Crear desde CSV (${body.length})`, `Create from CSV (${body.length})`));
    }
    const keyAt = head.findIndex(h => ['distinguishedname', 'dn', 'samaccountname', 'userprincipalname', 'employeeid', 'mail', 'uid'].includes(lower(h))); if (keyAt < 0) throw new Error('The CSV file needs a column that identifies each object: sAMAccountName, userPrincipalName, mail, employeeID or distinguishedName');
    const key = head[keyAt]!, isDn = ['dn', 'distinguishedname'].includes(lower(key)), cols = head.map((h, i) => [h, i] as const).filter(([h, i]) => h && i !== keyAt && !HIDDEN.test(h) && lower(h) !== 'password'), p = this.make(T(`Actualizar desde CSV (${body.length})`, `Update from CSV (${body.length})`), 'csv', body.length >= 100); p.call = { kind: 'csv', conn, ou, of: kind, rows, o };
    try {
      if (dir.conn.readOnly) throw new Error('This connection is read-only');
      const found = new Map<string, Obj[]>(), need = [...new Set([...RAW, key, ...cols.map(c => c[0])])].filter(a => !['dn', 'distinguishedname'].includes(lower(a)));
      const vals = body.map(r => (r[keyAt] ?? '').trim()).filter(Boolean);
      if (isDn) for (const [k, v] of await dir.readMany(vals, need)) found.set(k, [v]);
      else for (let i = 0; i < vals.length; i += 200) for (const x of await dir.all({ base: dir.base, filter: `(|${vals.slice(i, i + 200).map(v => `(${key}=${escapeFilter(v)})`).join('')})`, attrs: need })) { const k = lower(x.str(key)); found.set(k, [...found.get(k) ?? [], x]); }
      const seen = new Set<string>();
      body.forEach((r, i) => {
        const v = (r[keyAt] ?? '').trim(), f = found.get(lower(v)) ?? [], fail = (error: string) => this.put(p, { conn, dn: v || `#${i + 2}`, name: v || `#${i + 2}`, kind: 'other', op: 'modify', diff: [], state: 'error', error }, { ops: [] });
        if (f.length !== 1) { fail(f.length ? T(`Fila ${i + 2}: coincide con ${f.length} objetos`, `Row ${i + 2}: matches ${f.length} objects`) : T(`Fila ${i + 2}: no se encontró`, `Row ${i + 2}: not found`)); return; }
        if (seen.has(lower(v))) { fail(T(`Fila ${i + 2}: está repetida`, `Row ${i + 2}: is repeated`)); return; } seen.add(lower(v));
        // An empty cell leaves the attribute alone. Writing <clear> empties it.
        this.step(p, dir, f[0]!, cols.filter(([, c]) => (r[c] ?? '').trim()).map(([h, c]) => { const t = r[c]!.trim(); return [h, /^<(clear|vaciar)>$/i.test(t) ? [] : MULTI.has(lower(h)) ? t.split(/;\s*/).filter(Boolean) : [t]]; }));
      });
      return this.ready(p);
    } catch (e) { this.all.delete(p.info.id); throw e; }
  }

  private async cloudCsv(conn: string, kind: NewKind | 'update', head: string[], body: string[][], o: { mustChange: boolean; enabled: boolean; groups: string[] }): Promise<PlanInfo> {
    const T = this.T.bind(this), cl = this.d.cloud(conn)!; this.writable(conn); await cl.open(); const cell = (r: string[], i: number) => (r[i] ?? '').trim();
    if (kind !== 'update') return this.create(body.map((r): NewObject => {
      const a: Record<string, string> = {}; let password: string | undefined; head.forEach((h, i) => { if (!h || !cell(r, i)) return; if (lower(h) === 'password') password = r[i]!; else a[h] = cell(r, i); });
      return { kind, conn, ou: '', attrs: a, password, mustChange: o.mustChange, enabled: o.enabled, groups: o.groups };
    }), T(`Crear desde CSV (${body.length})`, `Create from CSV (${body.length})`));
    const at = head.findIndex(h => ['id', 'userprincipalname', 'mail'].includes(lower(h))); if (at < 0) throw new Error('The CSV file needs a column that identifies each person: userPrincipalName or id');
    // People are looked up first; those not found stay in the plan as errors.
    const found = await cl.batch(body.map(r => `/users/${encodeURIComponent(cell(r, at) || '-')}?$select=id`)), p = this.make(T(`Actualizar desde CSV (${body.length})`, `Update from CSV (${body.length})`), 'csv', body.length >= 100); p.call = { kind: 'csv', conn, ou: '', of: kind, rows: [head, ...body], o };
    try {
      const out = this.outOf(p), groups = new Map<string, { changes: { attr: string; mode: 'replace' | 'clear'; values: string[] }[]; dns: string[] }>(), seen = new Set<string>();
      body.forEach((r, i) => {
        const v = cell(r, at), id = found[i]?.['id'] as string | undefined, bad = (error: string) => out.put({ conn, dn: v || `#${i + 2}`, name: v || `#${i + 2}`, kind: 'user', op: 'modify', diff: [], state: 'error', error }, { run: [] });
        if (!id) { bad(T(`Fila ${i + 2}: no se encontró`, `Row ${i + 2}: not found`)); return; } if (seen.has(id)) { bad(T(`Fila ${i + 2}: está repetida`, `Row ${i + 2}: is repeated`)); return; } seen.add(id);
        const changes = head.map((h, k) => [graphName(h), cell(r, k), k] as const).filter(([h, x, k]) => h && x && k !== at).map(([attr, x]) => /^<(clear|vaciar)>$/i.test(x) ? { attr, mode: 'clear' as const, values: [] } : { attr, mode: 'replace' as const, values: [x] });
        const key = JSON.stringify(changes), g = groups.get(key); if (g) g.dns.push(`users/${id}`); else groups.set(key, { changes, dns: [`users/${id}`] });
      });
      // One read for all of them, and each row with its own changes.
      const each = [...groups.values()]; for (let i = 0; i < each.length; i += 8) await Promise.all(each.slice(i, i + 8).map(g => buildCloud({ do: 'set', changes: g.changes }, cl, g.dns, out)));
      return this.ready(p);
    } catch (e) { this.all.delete(p.info.id); throw e; }
  }

  async ldif(conn: string, text: string): Promise<PlanInfo> {
    if (this.d.cloud(conn)) throw new Error('Microsoft 365 does not use LDIF');
    const ops = parseLdif(text), dir = this.d.dir(conn); if (!ops.length) throw new Error('The LDIF text has no changes'); if (dir.conn.readOnly) throw new Error('This connection is read-only'); await dir.open();
    const p = this.make(this.T(`Aplicar LDIF (${ops.length})`, `Apply LDIF (${ops.length})`), 'ldif', ops.length >= 100 || ops.some(o => o.op === 'delete')); p.call = { kind: 'ldif', conn, text };
    const show = (a: string, v: V[]) => v.map(x => HIDDEN.test(a) ? '••••' : pretty(a, buf(x)));
    for (const o of ops) {
      const base = { conn, dn: o.dn, name: nameOf(o.dn), kind: 'other' as ObjKind };
      if (o.op === 'add') this.put(p, { ...base, op: 'add', diff: Object.entries(o.attrs).map(([a, v]) => ({ attr: a, before: [], after: show(a, v) })) }, { ops: [o], undo: [{ op: 'delete', dn: o.dn }] });
      else if (o.op === 'delete') this.put(p, { ...base, op: 'delete', diff: [] }, { ops: [o] });
      else if (o.op === 'rename') { const r = rdnOf(o.dn), from = parentDn(o.dn), next = `${o.rdn},${o.parent ?? from}`; this.put(p, { ...base, op: 'move', diff: [{ attr: 'DN', before: [o.dn], after: [next] }] }, { ops: [o], undo: [{ op: 'rename', dn: next, rdn: r, parent: o.parent === undefined ? undefined : from }] }); }
      else {
        const cur = await dir.read(o.dn, [...new Set([...RAW, ...o.mods.map(m => m.attr)])]);
        const attrs = [...new Map(o.mods.map(m => [lower(m.attr), m.attr])).values()], secret = attrs.some(a => HIDDEN.test(a));
        this.put(p, { ...base, kind: cur?.kind ?? 'other', op: 'modify', diff: o.mods.map(m => ({ attr: m.attr, before: m.op === 'add' ? [] : m.op === 'delete' && m.values.length ? show(m.attr, m.values) : show(m.attr, cur?.raws(m.attr) ?? []), after: m.op === 'delete' ? [] : show(m.attr, m.values) })), note: cur ? undefined : this.T('Ahora mismo no existe; puede crearlo un paso anterior', 'It does not exist right now; an earlier step may create it') }, { ops: [o], undo: cur && !secret ? [{ op: 'modify', dn: o.dn, mods: attrs.map(a => ({ op: 'replace', attr: a, values: cur.raws(a) })) }] : undefined });
      }
    }
    return this.ready(p);
  }

  /** The opposite of what was done, as a new plan that can also be reviewed first. */
  async undo(id: string): Promise<PlanInfo> {
    const src = this.get(id), p = this.make(`${this.T('Deshacer', 'Undo')}: ${src.info.title}`, 'undo', true); p.ordered = src.ordered || ['create', 'delete', 'undo'].includes(src.info.action); p.free = true; p.info.cloud = src.info.cloud;
    for (let i = src.steps.length - 1; i >= 0; i--) {
      const s = src.steps[i]!, w = src.work[i]!; if (s.state !== 'done' || !s.canUndo) continue;
      if (w.cloud) { const back = w.cloud.undo ?? [], del = back[0]?.method === 'DELETE' && /^\/(users|groups)\/[^/]+$/.test(back[0].path); this.put(p, { conn: s.conn, dn: s.dn, name: s.name, kind: s.kind, op: del ? 'delete' : 'modify', diff: s.diff.map(d => ({ attr: d.attr, before: d.after, after: d.before })) }, { ops: [], cloud: { run: back, undo: w.cloud.creates ? [{ method: 'POST', path: `/directory/deletedItems/${s.dn.split('/')[1]}/restore`, body: {} }] : w.cloud.run } }); this.links.set(p.steps.at(-1)!, { plan: src, i }); continue; }
      const u = w.undo ?? [], last = u.at(-1), dn = last ? last.dn : s.dn;
      this.put(p, { conn: s.conn, dn: w.undoSd || w.undoAces ? s.dn : dn, name: s.name, kind: s.kind, op: last?.op === 'delete' ? 'delete' : last?.op === 'rename' ? 'move' : 'modify', diff: s.diff.map(d => ({ attr: d.attr, before: d.after, after: d.before })) }, { ops: u, sd: w.undoSd, aces: w.undoAces, undoAces: w.aces, after: undefined });
      this.links.set(p.steps.at(-1)!, { plan: src, i });
    }
    if (!p.steps.length) { this.all.delete(p.info.id); throw new Error('There is nothing that can be undone in this operation'); }
    p.info.danger = p.steps.some(x => x.op === 'delete'); return this.ready(p);
  }
  private links = new WeakMap<Step, { plan: Plan; i: number }>();

  retry(id: string): PlanInfo { const p = this.get(id); if (['running', 'paused'].includes(p.info.state)) throw new Error('The operation is still running'); p.steps.forEach((s, i) => { const w = p.work[i]!; if (s.state === 'error' && (w.ops.length || w.password || w.sd || w.aces || w.restore || w.cloud?.run.length)) { s.state = 'ready'; s.error = undefined; } }); return this.ready(p); }
  steps(id: string, from: number, n: number, only?: StepState): { steps: Step[]; count: number } { const l = this.get(id).steps, f = only ? l.filter(s => s.state === only) : l; return { steps: f.slice(from, from + n), count: f.length }; }
  pause(id: string, on: boolean): void { const p = this.get(id); if (!['running', 'paused'].includes(p.info.state)) return; p.pause = on; p.info.state = on ? 'paused' : 'running'; if (!on) p.wake?.(); this.d.changed(p.info); }
  cancel(id: string): void { const p = this.get(id); p.stop = true; p.wake?.(); }

  /* ---------- running ---------- */
  run(id: string, o: RunOpts): Promise<void> { const j = this.go(id, o).finally(() => { this.jobs.delete(j); }); this.jobs.add(j); return j; }
  private async go(id: string, o: RunOpts): Promise<void> {
    const p = this.get(id); if (p.info.state !== 'ready' && p.info.state !== 'cancelled') throw new Error('The operation is not ready to run');
    if (this.d.settings().requireReason && !o.reason.trim()) throw new Error('Write the reason or ticket for this change');
    if (this.count(p).locked) throw new Error('This directory only accepts changes approved by another person');
    if (p.info.approval) { if (p.starting) throw new Error('The operation is still running'); p.starting = true; try { await this.d.claim(p.info.approval.id, p.info); } finally { p.starting = false; } }
    const batch = clamp(o.batch, 1, 10000), par = clamp(o.parallel, 1, 32), delay = clamp(o.delay, 0, 3600);
    p.stop = false; p.pause = false; p.info.state = 'running'; p.info.startedAt = Date.now(); p.info.endedAt = undefined; p.info.reason = [p.info.approval ? this.T(`Pedido por ${p.info.approval.by}: ${p.info.approval.reason}`, `Requested by ${p.info.approval.by}: ${p.info.approval.reason}`) : '', o.reason.trim() === p.info.approval?.reason ? '' : o.reason.trim()].filter(Boolean).join(' | ') || undefined; p.info.note = undefined; p.info.manifest = undefined; p.opts = o; this.d.changed(p.info);
    let fails = 0, told = 0;
    const tell = () => { if (Date.now() - told > 200) { told = Date.now(); this.d.changed(this.count(p)); } };
    const todo = p.steps.filter(s => s.state === 'ready').map(s => s.i), slices: number[][] = [];
    // When deleting, a level of folders has to be finished before the one above it starts.
    const level = (i: number) => p.info.action === 'delete' ? splitDn(p.steps[i]!.dn).length : 0;
    for (const i of todo) { const l = slices.at(-1); if (l && l.length < batch && level(l[0]!) === level(i)) l.push(i); else slices.push([i]); }
    try {
      for (const [at, slice] of slices.entries()) {
        if (p.stop) break;
        if (at && delay) await this.sleep(p, delay * 1000);
        const rows: Parameters<Audit['add']>[0] = []; let k = 0;
        const worker = async () => {
          while (k < slice.length && !p.stop) {
            while (p.pause && !p.stop) await new Promise<void>(ok => { p.wake = ok; });
            if (p.stop) return;
            const s = p.steps[slice[k++]!]!, w = p.work[s.i]!, pl = this.place(s.conn), t = Date.now();
            try { if (w.cloud) { const id = await runCloudStep(this.d.cloud(s.conn)!, w.cloud); if (id) s.dn = `${w.cloud.creates}/${id}`; } else await this.exec(this.d.dir(s.conn), s, w); s.state = 'done'; s.error = undefined; s.canUndo = !!w.undo?.length || !!w.undoSd || !!w.undoAces || !!w.cloud?.undo?.length; fails = 0; const l = this.links.get(s); if (l) { const f = l.plan.steps[l.i]!; f.state = 'undone'; f.canUndo = false; this.d.changed(this.count(l.plan)); } }
            catch (e) { s.state = 'error'; s.error = e instanceof Error ? e.message : String(e); if (o.stopAfter && ++fails >= o.stopAfter) { p.stop = true; p.info.note = this.T(`Se detuvo tras ${fails} errores seguidos`, `Stopped after ${fails} errors in a row`); } }
            s.ms = Date.now() - t;
            rows.push({ at: Date.now(), who: pl.who, conn: pl.name, host: pl.host ?? '', op: s.op, dn: w.cloud ? `${s.name} (${s.dn})` : s.dn, diff: s.diff, ok: s.state === 'done', error: s.error, reason: p.info.reason, plan: p.info.id });
            tell();
          }
        };
        try { await Promise.all(Array.from({ length: p.ordered ? 1 : par }, worker)); } finally { if (rows.length) await this.d.audit.add(rows); }
      }
    } finally {
      p.info.endedAt = Date.now(); this.count(p);
      p.info.state = p.info.ready ? 'cancelled' : 'done';
      p.info.manifest = await this.manifest(p).catch(e => { p.info.note = `${p.info.note ? p.info.note + '. ' : ''}${this.T('No se pudo guardar el manifiesto', 'The manifest could not be saved')}: ${String(e)}`; return undefined; });
      if (p.info.approval) await this.d.finish(p.info.approval.id, p.info).catch(e => { p.info.note = `${p.info.note ? p.info.note + '. ' : ''}${this.T('No se pudo avisar el resultado a quien lo pidió', 'The result could not be sent to who asked for it')}: ${String(e)}`; });
      this.d.changed(p.info);
    }
  }
  private async sleep(p: Plan, ms: number): Promise<void> { const until = Date.now() + ms; while (!p.stop && Date.now() < until) await new Promise(ok => setTimeout(ok, Math.min(200, until - Date.now()))); }
  private async exec(dir: Directory, s: Step, w: Work): Promise<void> {
    const c = await dir.writer();
    let created: string | undefined;
    try {
      for (const op of w.ops) { await apply(c, op, w.tree); if (op.op === 'add') created = op.dn; }
      if (w.parent) {
        // Someone who may delete the contents of the folder could delete the object anyway, so the folder gets its rule too.
        const f = await c.read(w.parent, ['nTSecurityDescriptor'], [sdControl(4)]), b = f && new Obj(f).raw('nTSecurityDescriptor');
        const next = b && denyChildren(b); if (next) await c.modify(w.parent, [{ op: 'replace', attr: 'nTSecurityDescriptor', values: [next] }], [sdControl(4)]);
      }
      if (w.sd) await c.modify(s.dn, [{ op: 'replace', attr: 'nTSecurityDescriptor', values: [w.sd] }], [sdControl(4)]);
      if (w.aces) {
        const b = new Obj((await c.read(s.dn, ['nTSecurityDescriptor'], [sdControl(4)])) ?? { dn: s.dn, attrs: {} }).raw('nTSecurityDescriptor'); if (!b) throw new Error('You do not have permission to read the permissions of this object');
        await c.modify(s.dn, [{ op: 'replace', attr: 'nTSecurityDescriptor', values: [changeAces(b, w.aces.list, w.aces.add)] }], [sdControl(4)]);
      }
      if (w.restore) await c.modify(s.dn, [{ op: 'delete', attr: 'isDeleted', values: [] }, { op: 'replace', attr: 'distinguishedName', values: [w.restore.to] }], [deletedControl]);
      if (w.password) { if (dir.isAd) await c.modify(s.dn, [{ op: 'replace', attr: 'unicodePwd', values: [encodePassword(w.password)] }, ...(w.mustChange ? [{ op: 'replace' as const, attr: 'pwdLastSet', values: ['0'] }] : [])]); else await c.setPassword(s.dn, w.password); }
      for (const op of w.after ?? []) await apply(c, op);
    } catch (e) {
      // A half-made account is worse than none: if a later part fails, the new object is removed.
      if (created && !(e instanceof Error && /closed the connection/.test(e.message))) { const gone = await c.delete(created).then(() => true, () => false); if (!gone && e instanceof Error) e.message += this.T(' (el objeto quedó creado a medias)', ' (the object was left half created)'); }
      throw e;
    }
  }

  private async manifest(p: Plan): Promise<string> {
    const body = this.manifestText(p), f = path.join(this.d.folder, `onering_manifest_${p.info.action}_${stampName()}_${p.info.id.slice(0, 4)}.json`);
    await fs.mkdir(this.d.folder, { recursive: true }); await fs.writeFile(f, body, { mode: 0o600 }); return f;
  }
  manifestText(p: Plan): string {
    const i = p.info, dirs = i.conns.map(c => this.place(c));
    const m = { tool: 'OneRing Directory', stage: i.action, title: i.title, id: i.id, dryRun: !i.startedAt, state: i.state, reason: i.reason ?? null, directories: dirs.map(d => ({ name: d.name, server: d.host ?? null, base: d.base ?? null, account: d.who })), approval: i.approval ? { request: i.approval.id, requestedBy: i.approval.by, key: i.approval.print } : null, createdAt: new Date(i.createdAt).toISOString(), startedAt: i.startedAt ? new Date(i.startedAt).toISOString() : null, endedAt: i.endedAt ? new Date(i.endedAt).toISOString() : null, options: p.opts ? { batchSize: p.opts.batch, delaySeconds: p.opts.delay, parallel: p.opts.parallel, stopAfterErrors: p.opts.stopAfter } : null, totals: { total: i.total, done: i.done, error: i.error, skipped: i.skip, pending: i.ready, undone: i.undone }, steps: p.steps.map(s => ({ n: s.i + 1, op: s.op, dn: s.dn, state: s.state, ms: s.ms, note: s.note, error: s.error, changes: s.diff })) };
    const text = JSON.stringify(m, null, 1);
    return JSON.stringify({ sha256: createHash('sha256').update(text).digest('hex'), manifest: m }, null, 1);
  }
  passwords(id: string): string[][] { const p = this.get(id); return p.steps.flatMap((s, i) => { const w = p.work[i]!; if (w.cloud) return w.cloud.password && s.state === 'done' ? [[s.name, '', w.cloud.login ?? '', w.cloud.password, s.dn]] : []; const a = w.ops[0]?.op === 'add' ? w.ops[0].attrs : null; return w.password && s.state === 'done' ? [[s.name, String(a?.['sAMAccountName']?.[0] ?? ''), String(a?.['userPrincipalName']?.[0] ?? ''), w.password, s.dn]] : []; }); }
  asLdif(id: string): string { const p = this.get(id), clean = (o: LdifOp): LdifOp[] => o.op === 'modify' ? [{ ...o, mods: o.mods.filter(m => !HIDDEN.test(m.attr)) }] : [o]; return writeLdif(p.work.flatMap((w, i) => p.steps[i]!.state === 'skip' ? [] : [...w.ops, ...w.after ?? []].flatMap(clean))); }
  /** The same requests with the Microsoft Graph module. Passwords are never written. */
  private asGraph(p: Plan): string {
    const q = (v: string) => `'${v.replace(/['\u2018\u2019]/g, m => m + m)}'`, out = ['#Requires -Modules Microsoft.Graph.Authentication', `# ${p.info.title.replace(/[\r\n]/g, ' ')}`, '# Without -Execute it only shows what would be sent. Sign in first with Connect-MgGraph.', 'param([switch]$Execute)', "function Send($Method, $Path, $Body) { if ($Execute) { $a = @{ Method = $Method; Uri = \"https://graph.microsoft.com/v1.0$Path\" }; if ($Body) { $a.Body = $Body; $a.ContentType = 'application/json' }; Invoke-MgGraphRequest @a } else { \"$Method $Path $Body\" } }", ''];
    p.steps.forEach((s, i) => { if (s.state === 'skip') return; for (const r of p.work[i]!.cloud?.run ?? []) out.push(r.secret ? `# ${s.name.replace(/[\r\n]/g, ' ')}: ${r.method} ${r.path} (password)` : `Send ${r.method} ${q(r.path)}${r.body ? ` ${q(JSON.stringify(r.body))}` : ''}`); });
    return out.join('\r\n') + '\r\n';
  }
  /** The same changes as PowerShell with the ActiveDirectory module, to review or to run elsewhere. */
  asPwsh(id: string): string {
    if (this.get(id).info.cloud) return this.asGraph(this.get(id));
    const p = this.get(id), q = (v: string) => `'${v.replace(/['\u2018\u2019]/g, m => m + m)}'`, val = (a: string, v: V) => typeof v === 'string' ? q(v) : binaryAttr(a, [v]) ? `([Convert]::FromBase64String('${v.toString('base64')}'))` : q(v.toString('utf8')), out = ['#Requires -Modules ActiveDirectory', `# ${p.info.title}`, '# -WhatIf only shows what would happen. Remove it to apply the changes.', "$WhatIfPreference = $true", ''];
    const list = (a: string, v: V[]) => v.map(x => val(a, x)).join(',');
    p.work.forEach((w, i) => {
      const s = p.steps[i]!; if (s.state === 'skip') return;
      for (const o of w.ops.concat(w.after ?? [])) {
        if (o.op === 'delete') out.push(`Remove-ADObject -Identity ${q(o.dn)}${w.tree ? ' -Recursive' : ''} -Confirm:$false`);
        else if (o.op === 'rename') { if (o.parent !== undefined) out.push(`Move-ADObject -Identity ${q(o.dn)} -TargetPath ${q(o.parent)}`); else out.push(`Rename-ADObject -Identity ${q(o.dn)} -NewName ${q(nameOf(o.rdn))}`); }
        else if (o.op === 'add') { const a = Object.entries(o.attrs).filter(([k]) => k !== 'objectClass' && !HIDDEN.test(k)).map(([k, v]) => `${q(k)}=${v.length > 1 ? `@(${list(k, v)})` : val(k, v[0]!)}`); out.push(`New-ADObject -Type ${q(String(o.attrs['objectClass']?.at(-1) ?? 'user'))} -Name ${q(nameOf(o.dn))} -Path ${q(parentDn(o.dn))} -OtherAttributes @{${a.join('; ')}}`); }
        else { const by = new Map<string, Mod[]>(); for (const m of o.mods) by.set(m.attr, [...by.get(m.attr) ?? [], m]); for (const [a, l] of by) { if (HIDDEN.test(a)) continue; const last = l.at(-1)!; if (l.length === 2 || last.op === 'replace') out.push(last.values.length ? `Set-ADObject -Identity ${q(o.dn)} -Replace @{${q(a)}=${list(a, last.values)}}` : `Set-ADObject -Identity ${q(o.dn)} -Clear ${q(a)}`); else out.push(`Set-ADObject -Identity ${q(o.dn)} -${last.op === 'add' ? 'Add' : 'Remove'} @{${q(a)}=${list(a, last.values)}}`); } }
      }
      if (w.password) out.push(`Set-ADAccountPassword -Identity ${q(s.dn)} -Reset -NewPassword (Read-Host -AsSecureString ${q(s.name)})`);
      if (w.restore) out.push(`Restore-ADObject -Identity ${q(s.dn)} -TargetPath ${q(parentDn(w.restore.to))}`);
      if (w.aces) {
        out.push(`$Acl = Get-Acl -Path ${q(`AD:\\${s.dn}`)}`);
        for (const x of w.aces.list.map(aceParts)) out.push(`$Acl.${w.aces.add ? 'AddAccessRule' : 'RemoveAccessRuleSpecific'}([DirectoryServices.ActiveDirectoryAccessRule]::new([Security.Principal.SecurityIdentifier]${q(x.sid)}, [DirectoryServices.ActiveDirectoryRights]${x.mask}, 'Allow', [guid]${q(x.object || NO_GUID)}, '${x.below ? 'Descendents' : 'All'}', [guid]${q(x.on || NO_GUID)}))`);
        out.push(`Set-Acl -Path ${q(`AD:\\${s.dn}`)} -AclObject $Acl`);
      }
      if (w.sd) out.push(`Set-ADObject -Identity ${q(s.dn)} -ProtectedFromAccidentalDeletion $${s.diff[0]!.after[0] === this.T('Protegido', 'Protected') ? 'true' : 'false'}`);
    });
    return out.join('\r\n') + '\r\n';
  }
}
async function apply(c: LdapClient, o: LdifOp, tree = false): Promise<void> {
  if (o.op === 'add') await c.add(o.dn, o.attrs);
  else if (o.op === 'delete') { try { await c.delete(o.dn, tree); } catch (e) { if (!(e instanceof LdapError && e.code === 32 && tree)) throw e; } }
  else if (o.op === 'rename') await c.rename(o.dn, o.rdn, o.parent);
  else if (o.mods.length) await c.modify(o.dn, o.mods);
}
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, Math.floor(Number.isFinite(n) ? n : a)));
const label = (o: Obj): string => o.str('displayName') || o.str('name') || nameOf(o.dn);
const MULTI = new Set(['proxyaddresses', 'othertelephone', 'othermobile', 'serviceprincipalname', 'memberuid', 'url', 'mailalternateaddress']);
const ALIAS: Record<string, string> = { nombre: 'givenName', 'nombre de pila': 'givenName', firstname: 'givenName', 'first name': 'givenName', apellido: 'sn', apellidos: 'sn', lastname: 'sn', 'last name': 'sn', surname: 'sn', usuario: 'sAMAccountName', username: 'sAMAccountName', 'logon name': 'sAMAccountName', login: 'sAMAccountName', correo: 'mail', email: 'mail', 'e-mail': 'mail', puesto: 'title', 'job title': 'title', cargo: 'title', departamento: 'department', empresa: 'company', compania: 'company', telefono: 'telephoneNumber', phone: 'telephoneNumber', celular: 'mobile', oficina: 'physicalDeliveryOfficeName', office: 'physicalDeliveryOfficeName', jefe: 'manager', descripcion: 'description', contrasena: 'password', ubicacion: 'ou', path: 'ou', grupos: 'groups', group: 'groups', ciudad: 'l', city: 'l', estado: 'st', state: 'st', pais: 'co', country: 'co', 'numero de empleado': 'employeeID', 'employee id': 'employeeID', upn: 'userPrincipalName', 'nombre completo': 'cn', 'full name': 'cn', 'display name': 'displayName', name: 'cn' };
export { OID };
