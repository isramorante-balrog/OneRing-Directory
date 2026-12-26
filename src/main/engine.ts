import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Cell, Col, Conn, ConnInfo, Doc, Events, Format, Health, ObjKind, ObjView, Overview, PromptReq, PromptRes, Ref, Row, Rpc, Schedule, Settings, View } from '../shared/types.ts';
import { Audit } from './audit.ts';
import { column, COLS, needs } from './columns.ts';
import { deletedControl, Directory, type Host, type SchemaAttr } from './directory.ts';
import { EXT, fileName, stamp, toCsv, toHtml, toJson, toXlsx, zip, type Sheet } from './export.ts';
import { checkup, overview } from './health.ts';
import { canonical, isUnder, nameOf, parentDn, sameDn } from './ldap/dn.ts';
import { escapeFilter, parseFilter } from './ldap/filter.ts';
import { binaryAttr, pretty, type Obj } from './ad/values.ts';
import { isProtected, parseSd } from './ad/sd.ts';
import { sdControl } from './directory.ts';
import { Plans } from './plans.ts';
import { PowerShell } from './pwsh.ts';
import { envOf, reportList, runReport } from './reports/engine.ts';
import { due } from './schedule.ts';
import { Sets, type ResultSet, type Stored, byFirst } from './sets.ts';
import { parseSql } from './sql.ts';

export interface EngineDeps {
  doc(): Doc;
  /** Asks whoever started the current work. Null when nobody is there, as in a scheduled report. */
  ask(req: PromptReq): Promise<PromptRes>;
  trust(host: string, fingerprint: string): Promise<void>;
  tell<K extends keyof Events>(ch: K, ...a: Events[K]): void;
  pdf(html: Buffer): Promise<Buffer>;
  /** Folder for the manifests of operations and for the change log. */
  manifests: string; data: string; version: string;
}
/** PDF is for reading and signing. Past this many rows a spreadsheet is the right file. */
const PDF_ROWS = 5000;
const plainCols = (keys: string[]): Col[] => keys.map(k => { const { key, es, en, type } = column(k); return { key, es, en, type }; });
const LIST = ['name', 'kind', 'sam', 'title', 'enabled', 'desc', 'changed'];

const rank = (k: ObjKind) => ({ domain: 0, ou: 0, container: 1 } as Partial<Record<ObjKind, number>>)[k] ?? 2;
/** Everything the interface can ask for that does not need a window. */
export class Engine {
  /** Who started the work that is running now. */
  readonly caller = new AsyncLocalStorage<unknown>();
  private dirs = new Map<string, Directory>();
  /** Passwords typed for connections that chose not to save them. They last until the app is locked. */
  private typed = new Map<string, string>();
  private healths = new Map<string, Health>(); private overviews = new Map<string, Overview>();
  readonly sets = new Sets(i => this.d.tell('set', i));
  readonly audit: Audit; readonly plans: Plans;
  readonly ps = new PowerShell(o => this.d.tell('ps', o));
  private running = new Set<string>();
  constructor(private d: EngineDeps) {
    this.audit = new Audit(path.join(d.data, 'audit.jsonl'));
    this.plans = new Plans({ dir: id => this.dir(id), audit: this.audit, folder: d.manifests, changed: i => d.tell('plan', i), settings: () => this.settings, es: () => this.es });
  }
  private get settings(): Settings { return this.d.doc().settings; }
  private get es(): boolean { return this.settings.lang === 'es'; }
  private T(a: string, b: string): string { return this.es ? a : b; }

  /* ---------- connections ---------- */
  private host: Host = {
    trusted: h => this.d.doc().trusted[h]?.fingerprint,
    askTrust: async (_c, host, cert, why, previous) => {
      const name = (o: unknown) => { const x = o as Record<string, string | string[] | undefined> | undefined; return [x?.['CN'] ?? x?.['O'] ?? ''].flat().join(', '); };
      const r = await this.d.ask({ type: 'trust', host, fingerprint: cert.fingerprint256, previous, subject: name(cert.subject), issuer: name(cert.issuer), until: cert.valid_to, why });
      if (!r || !('trust' in r)) return false;
      if (r.trust === 'always') await this.d.trust(host, cert.fingerprint256);
      return true;
    },
    askPassword: async c => {
      const t = this.typed.get(c.id); if (t !== undefined) return { username: c.username, password: t };
      const r = await this.d.ask({ type: 'credentials', name: c.name, host: c.hosts[0] ?? c.domain, username: c.username });
      if (!r || !('password' in r)) return null;
      this.typed.set(c.id, r.password); return r;
    },
    changed: i => { if (i.state === 'error' && /invalidCredentials|49/.test(i.error ?? '')) this.typed.delete(i.id); this.d.tell('conn', i); },
  };
  dir(id: string): Directory {
    const c = this.d.doc().conns.find(x => x.id === id); if (!c) throw new Error('This connection no longer exists');
    let d = this.dirs.get(id);
    if (!d) { d = new Directory(c, this.host); this.dirs.set(id, d); }
    return d;
  }
  private many(ids: string[]): Directory[] { const l = [...new Set(ids)].map(i => this.dir(i)); if (!l.length) throw new Error('Choose at least one domain'); return l; }
  /** Keeps what was typed for a connection that does not save its password. */
  remember(id: string, password: string): void { this.typed.set(id, password); }
  /** A saved or deleted connection starts again from zero. */
  async changedConn(id: string): Promise<void> { const d = this.dirs.get(id); this.dirs.delete(id); await d?.close(); }
  async test(c: Conn): Promise<ConnInfo> {
    const d = new Directory(c, { ...this.host, changed: () => {}, askPassword: async x => { const r = await this.d.ask({ type: 'credentials', name: x.name, host: x.hosts[0] ?? x.domain, username: x.username }); return r && 'password' in r ? r : null; } });
    try { await d.open(); return { ...d.info }; } finally { await d.close(); }
  }
  states(): ConnInfo[] { return this.d.doc().conns.map(c => this.dirs.get(c.id)?.info ?? { id: c.id, state: 'off' }); }
  async lock(): Promise<void> {
    this.sets.clear(); await this.plans.clear(); this.ps.closeAll(); this.typed.clear(); this.healths.clear(); this.overviews.clear();
    const l = [...this.dirs.values()]; this.dirs.clear();
    await Promise.all(l.map(d => d.close().catch(() => {})));
  }

  /* ---------- explorer ---------- */
  list(conn: string, dn: string, deep: boolean): string {
    const dir = this.dir(conn), cols = LIST.map(column), set = this.sets.make(nameOf(dn), plainCols(LIST), [conn]);
    set.fill(async () => {
      const env = await envOf(dir);
      for await (const p of dir.search({ base: dn, scope: deep ? 'sub' : 'one', filter: '(objectClass=*)', attrs: needs(cols), signal: set.abort.signal })) { for (const o of p) if (!sameDn(o.dn, dn)) this.push(set, dir, o, cols.map(c => c.get(o, env))); set.tell(); }
      set.arrange((a, b) => rank(a.kind) - rank(b.kind) || byFirst(a, b));
    });
    return set.id;
  }
  private push(set: ResultSet, dir: Directory, o: Obj, cells: Cell[]): void { set.push({ conn: dir.conn.id, dn: o.dn, kind: o.kind, off: o.disabled, cells }); }

  async find(text: string, conns: string[], kinds?: ObjKind[], limit = 12): Promise<Row[]> {
    const t = text.trim(); if (!t) return [];
    const out: Row[] = [];
    await Promise.all(this.many(conns).map(async dir => {
      const row = (o: Obj) => out.push({ i: out.length, conn: dir.conn.id, dn: o.dn, kind: o.kind, off: o.disabled, cells: [o.str('displayName') || nameOf(o.dn), o.str('sAMAccountName') || o.str('uid'), o.str('mail') || o.str('description'), canonical(parentDn(o.dn))] });
      const attrs = ['objectClass', 'userAccountControl', 'displayName', 'sAMAccountName', 'uid', 'mail', 'description'];
      try {
        await dir.open();
        if (/^[a-z]+=.+,.+/i.test(t)) { const o = await dir.read(t, attrs); if (o) row(o); return; }
        const e = escapeFilter(t), like = t.includes('*') ? e.replace(/\\2a/g, '*') : `*${e}*`, of: Partial<Record<ObjKind, string>> = { user: '(&(objectCategory=person)(objectClass=user))', group: '(objectCategory=group)', computer: '(objectCategory=computer)', ou: '(objectClass=organizationalUnit)' };
        const k = kinds?.length ? dir.isAd ? `(|${kinds.map(x => of[x] ?? '').join('')})` : kinds.includes('group') ? '(|(objectClass=groupOfNames)(objectClass=groupOfUniqueNames)(objectClass=posixGroup))' : kinds.includes('ou') ? '(objectClass=organizationalUnit)' : '(objectClass=person)' : '';
        // ANR is the indexed search of Active Directory for names, so it stays fast in huge domains.
        const f = dir.isAd ? t.includes('*') ? `(|(cn=${like})(sAMAccountName=${like})(displayName=${like}))` : `(|(anr=${e})(ou=${e}*)(mail=${e}*)(employeeID=${e}))` : `(|(cn=${like})(uid=${like})(mail=${like})(ou=${like}))`;
        for (const o of await dir.all({ base: dir.base, filter: `(&${k}${f})`, attrs, limit })) row(o);
      } catch (e) { if (conns.length === 1) throw e; }
    }));
    const q = t.toLowerCase(), rank = (r: Row) => (r.cells.slice(0, 2).some(c => String(c).toLowerCase() === q) ? 0 : r.cells.slice(0, 2).some(c => String(c).toLowerCase().startsWith(q)) ? 1 : 2) + (r.off ? 3 : 0);
    return out.sort((a, b) => rank(a) - rank(b)).slice(0, limit * 2).map((r, i) => ({ ...r, i }));
  }

  async object(ref: Ref): Promise<ObjView> {
    const dir = this.dir(ref.conn), ad = (await dir.open(), dir.isAd), MAX = 300;
    const o = await dir.read(ref.dn, ad ? ['*', 'canonicalName', 'msDS-User-Account-Control-Computed', 'msDS-UserPasswordExpiryTimeComputed', 'msDS-ResultantPSO', 'createTimeStamp'] : ['*', '+'], /\\0ADEL:/i.test(ref.dn) ? [deletedControl] : undefined);
    if (!o) throw new Error('This object no longer exists');
    const [schema, env, own] = await Promise.all([dir.schema().catch(() => new Map<string, SchemaAttr>()), envOf(dir), dir.allowed(o.list('objectClass')).catch(() => ({ must: [], may: [] }))]);
    let guarded = false;
    if (ad) { const b = (await dir.read(ref.dn, ['nTSecurityDescriptor'], [sdControl(4)]).catch(() => null))?.raw('nTSecurityDescriptor'); if (b) guarded = isProtected(parseSd(b)); }
    const names = Object.keys(o.e.attrs).sort((a, b) => a.localeCompare(b));
    const attrs = names.map(name => {
      const all = o.raws(name), v = all.slice(0, MAX), s = schema.get(name.toLowerCase().replace(/;.*$/, '')), binary = binaryAttr(name, v);
      return { name, values: v.map(b => pretty(name, b)), raw: v.map(b => binary ? b.toString('base64') : b.toString('utf8')), binary, type: typeName(s, binary), single: s?.single ?? false, readOnly: !!s?.system || dir.conn.readOnly || all.length > MAX || RDN.test(name), desc: s?.desc || undefined, more: all.length > MAX ? all.length - MAX : undefined };
    });
    const memberAttr = ['member', 'uniqueMember', 'memberUid'].find(a => o.has(a)), members = memberAttr ? o.list(memberAttr) : [];
    const first = members.slice(0, 200), known = memberAttr === 'memberUid' ? new Map<string, Obj>() : await dir.readMany(first, ['objectClass', 'userAccountControl', 'displayName']).catch(() => new Map<string, Obj>());
    const facts: ObjView['facts'] = {}; for (const [k, c] of Object.entries(COLS)) if (!['memberOf', 'dn', 'proxies', 'sidHistory'].includes(k)) { const v = c.get(o, env); if (v !== null && v !== '' && !(Array.isArray(v) && !v.length)) facts[k] = v; }
    const computed = o.num('msDS-User-Account-Control-Computed');
    return {
      ref: { conn: ref.conn, dn: o.dn }, kind: o.kind, name: o.str('displayName') || nameOf(o.dn).replace(/\nDEL:.*$/s, ''), path: canonical(parentDn(o.dn)), off: o.disabled, locked: (computed & 0x10) !== 0 || (!ad && o.has('pwdAccountLockedTime')), protected: guarded, deleted: /^true$/i.test(o.str('isDeleted')),
      attrs, facts, memberOf: await dir.groupsOf(o, false), members: first.map(m => { const x = known.get(m.toLowerCase()); return { dn: m, name: x?.str('displayName') || (memberAttr === 'memberUid' ? m : nameOf(m)), kind: x?.kind ?? 'other', off: x?.disabled }; }).sort((a, b) => a.name.localeCompare(b.name)), membersTotal: members.length,
      mandatory: own.must, optional: own.may.filter(a => !schema.get(a.toLowerCase())?.system),
    };
  }
  nested(ref: Ref, up: boolean): string {
    const dir = this.dir(ref.conn), keys = up ? ['name', 'groupType', 'desc'] : ['name', 'kind', 'sam', 'enabled', 'mail'];
    const direct: Col = { key: 'direct', es: 'Directo', en: 'Direct', type: 'bool' }, defs = keys.map(column), cols = plainCols(keys); cols.splice(1, 0, direct);
    const set = this.sets.make(`${nameOf(ref.dn)}: ${up ? this.T('todos sus grupos', 'all its groups') : this.T('todos sus miembros', 'all its members')}`, cols, [ref.conn]);
    set.fill(async () => {
      await dir.open(); const env = await envOf(dir), base = dir.base, sid = up || !dir.isAd ? '' : (await dir.read(ref.dn, ['objectSid', 'objectClass']))?.sid() ?? '';
      const add = (o: Obj, d: boolean) => { const c: Cell[] = defs.map(x => x.get(o, env)); c.splice(1, 0, d); this.push(set, dir, o, c); };
      if (!dir.isAd) {
        const o = await dir.read(ref.dn, ['*', 'memberOf']); if (!o) throw new Error('This object no longer exists');
        const dns = up ? (await dir.groupsOf(o, false)).map(g => g.dn) : ['member', 'uniqueMember'].flatMap(a => o.list(a));
        for (const x of (await dir.readMany(dns, needs(defs), set.abort.signal)).values()) add(x, true);
        if (!up) for (const u of o.list('memberUid')) for (const x of await dir.all({ base, filter: `(uid=${escapeFilter(u)})`, attrs: needs(defs), limit: 1 })) add(x, true);
        return;
      }
      const seen = new Set<string>(), e = escapeFilter(ref.dn), rid = sid.split('-').at(-1), a = up ? 'member' : 'memberOf';
      const go = async (filter: string, d: boolean) => { for await (const p of dir.search({ base, filter, attrs: needs(defs), signal: set.abort.signal })) { for (const o of p) { const k = o.dn.toLowerCase(); if (!seen.has(k)) { seen.add(k); add(o, d); } } set.tell(); } };
      await go(up ? `(${a}=${e})` : `(|(${a}=${e})(primaryGroupID=${rid}))`, true);
      if (up) { const o = await dir.read(ref.dn, ['memberOf', 'primaryGroupID', 'objectClass']); for (const g of o ? await dir.groupsOf(o, false) : []) if (g.primary && !seen.has(g.dn.toLowerCase())) { const x = await dir.read(g.dn, needs(defs)); if (x) { seen.add(g.dn.toLowerCase()); add(x, true); } } }
      await go(`(${a}:1.2.840.113556.1.4.1941:=${e})`, false);
    });
    return set.id;
  }
  /** Shows a stored secret, and leaves a trace in the change log of who looked at it. */
  async secret(ref: Ref, what: 'laps' | 'bitlocker'): Promise<{ label: string; value: string }[]> {
    const dir = this.dir(ref.conn), out: { label: string; value: string }[] = [];
    if (what === 'laps') {
      const o = await dir.read(ref.dn, ['ms-Mcs-AdmPwd', 'msLAPS-Password', 'msLAPS-EncryptedPassword', 'objectClass']);
      const legacy = o?.str('ms-Mcs-AdmPwd'), now = o?.str('msLAPS-Password');
      if (legacy) out.push({ label: 'LAPS', value: legacy });
      if (now) try { const j = JSON.parse(now) as { n?: string; p?: string }; if (j.p) out.push({ label: j.n ?? 'LAPS', value: j.p }); } catch { /* not in the documented format */ }
      if (!out.length && o?.has('msLAPS-EncryptedPassword')) throw new Error('This LAPS password is encrypted. Read it with Get-LapsADPassword on Windows');
    } else for (const o of await dir.all({ base: ref.dn, filter: '(objectClass=msFVE-RecoveryInformation)', attrs: ['msFVE-RecoveryPassword', 'whenCreated'] })) if (o.str('msFVE-RecoveryPassword')) out.push({ label: stamp(o.time('whenCreated') ?? 0), value: o.str('msFVE-RecoveryPassword') });
    if (!out.length) throw new Error('There is nothing stored here, or you do not have permission to read it');
    await this.audit.add([{ at: Date.now(), who: dir.who, conn: dir.conn.name, host: dir.info.host ?? '', op: `read-${what}`, dn: ref.dn, diff: [], ok: true }]);
    return out;
  }

  /* ---------- queries ---------- */
  query(conns: string[], q: { base: string; scope: 'base' | 'one' | 'sub'; filter: string; attrs: string[]; limit: number; deleted: boolean; order?: { attr: string; desc: boolean }; count?: boolean; title?: string }): string {
    const all = this.many(conns), text = q.filter.trim() || '(objectClass=*)'; parseFilter(text);
    const star = q.attrs.includes('*'), keys = q.count ? [] : star ? [] : q.attrs.length ? [...q.attrs] : ['name', 'kind', 'sam', 'mail', 'desc'];
    if (q.order && !star && !keys.some(k => k.toLowerCase() === q.order!.attr.toLowerCase())) keys.push(q.order.attr);
    const cols: Col[] = q.count ? [{ key: 'count', es: 'Objetos', en: 'Objects', type: 'number' }] : plainCols(keys), limit = q.limit || this.settings.rowLimit;
    const set = this.sets.make(q.title ?? this.T('Consulta LDAP', 'LDAP query'), cols, conns, text);
    set.fill(async () => {
      const errors: string[] = []; let ran = 0;
      await Promise.all(all.map(async dir => {
        try {
          await dir.open();
          // A base belongs to one directory. The others are skipped instead of failing.
          if (q.base && all.length > 1 && !(dir.info.bases ?? [dir.base]).some(b => isUnder(q.base, b))) return;
          ran++;
          const env = await envOf(dir); let n = 0;
          for await (const page of dir.search({ base: q.base || dir.base, scope: q.scope, filter: text, attrs: q.count ? ['1.1'] : star ? ['*'] : needs(keys.map(column)), limit: q.order || !limit ? 0 : limit, signal: set.abort.signal, controls: q.deleted ? [deletedControl] : undefined })) {
            if (q.count) { n += page.length; continue; }
            for (const o of page) {
              // With SELECT * the columns are whatever the objects bring, up to a readable number.
              if (star) for (const a of Object.keys(o.e.attrs)) if (keys.length < 60 && !keys.includes(a)) { keys.push(a); set.cols.push(...plainCols([a])); }
              if (!q.order && limit && set.rows.length >= limit) { set.note = 'LIMIT'; break; }
              this.push(set, dir, o, keys.map(k => column(k).get(o, env)));
            }
            set.tell();
          }
          if (q.count) set.push({ conn: dir.conn.id, dn: '', kind: 'domain', off: false, cells: [n] });
        } catch (e) { set.check(); errors.push(all.length > 1 ? `${dir.conn.name}: ${msg(e)}` : msg(e)); }
      }));
      if (errors.length && errors.length === ran) throw new Error(errors.join('\n'));
      if (!ran && !errors.length) throw new Error('None of the chosen domains contains that base');
      if (q.order) {
        const v = set.view({ sort: set.cols.findIndex(c => c.key.toLowerCase() === q.order!.attr.toLowerCase()), desc: q.order.desc }), rows = v.map(i => set.rows[i]!);
        set.rows = limit ? rows.slice(0, limit) : rows; if (limit && rows.length > limit) set.note = 'LIMIT';
      } else if (!q.count) set.arrange(byFirst);
      if (errors.length) set.note = [set.note, ...errors].filter(Boolean).join('\n');
    });
    return set.id;
  }
  ldap(conns: string[], q: Parameters<Rpc['query:ldap']>[1]): string { return this.query(conns, { ...q, attrs: q.attrs.split(/[\s,;]+/).filter(Boolean) }); }
  sql(conns: string[], text: string): string { const s = parseSql(text); return this.query(conns, { base: s.base ?? '', scope: s.scope, filter: s.filter, attrs: s.count ? [] : s.attrs.length ? s.attrs : ['*'], limit: s.limit, deleted: false, order: s.order, count: s.count, title: 'SQL' }); }
  check(mode: 'ldap' | 'sql', text: string): ReturnType<Rpc['query:check']> {
    try { if (mode === 'sql') return { ok: true, filter: parseSql(text).filter }; if (text.trim()) parseFilter(text.trim()); return { ok: true }; }
    catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e), at: (e as { at?: number }).at }; }
  }

  /* ---------- reports ---------- */
  report(id: string, conns: string[], params: Record<string, number>): string { return this.start(id, conns, params).id; }
  private start(id: string, conns: string[], params: Record<string, number>): ResultSet { return runReport(this.sets, id, this.many(conns), params, this.es, this.d.doc().reports, this.settings.rowLimit); }
  sheet(set: ResultSet, rows: Stored[], extra: [string, string][] = []): Sheet {
    const T = this.T.bind(this), names = new Map(this.d.doc().conns.map(c => [c.id, c.name]));
    const note = [set.error, set.note === 'LIMIT' ? T('Resultado incompleto: se alcanzó el límite de filas.', 'Incomplete result: the row limit was reached.') : set.note === 'CANCELLED' ? T('Resultado incompleto: se detuvo antes de terminar.', 'Incomplete result: it was stopped before finishing.') : set.note].filter(Boolean).join('\n');
    return { title: set.title, cols: set.cols, rows, connName: i => names.get(i) ?? i, lang: this.settings.lang, note: note || undefined, meta: [
      [T('Dominios', 'Domains'), set.conns.map(c => `${names.get(c) ?? c}${this.dirs.get(c)?.info.host ? ` (${this.dirs.get(c)!.info.host})` : ''}`).join(', ')], [T('Fecha', 'Date'), stamp(set.at)], [T('Filas', 'Rows'), String(rows.length)],
      ...(set.filter ? [[T('Filtro', 'Filter'), set.filter] as [string, string]] : []), [T('Generado por', 'Generated by'), `${[...new Set(set.conns.map(c => this.dirs.get(c)?.who).filter(Boolean))].join(', ')} · OneRing Directory ${this.d.version}`], ...extra] };
  }
  async render(s: Sheet, f: Format): Promise<Buffer> { return f === 'csv' ? toCsv(s) : f === 'json' ? toJson(s) : f === 'xlsx' ? toXlsx([s]) : f === 'html' ? toHtml(s) : this.d.pdf(toHtml(s, PDF_ROWS)); }
  async export(id: string, f: Format, v: View, picked?: number[]): Promise<{ name: string; data: Buffer }> { const set = this.sets.get(id); return { name: `${fileName(set.title)}_${day()}.${EXT[f]}`, data: await this.render(this.sheet(set, set.pick(v, picked)), f) }; }

  /** Runs several reports and returns their files, with a manifest that lets anyone check they were not altered. */
  async pack(ids: string[], conns: string[], formats: Format[], params: Record<string, number>, title: string): Promise<{ files: [string, Buffer][]; errors: string[] }> {
    if (!ids.length || !formats.length) throw new Error('Choose at least one report and one format');
    const files: [string, Buffer][] = [], sheets: Sheet[] = [], errors: string[] = [], index: unknown[] = [], todo = ids.map((id, i) => ({ id, i })), done: { sheet: Sheet; id: string }[] = [];
    await Promise.all(Array.from({ length: 3 }, async () => { for (let t = todo.shift(); t; t = todo.shift()) {
      const set = this.start(t.id, conns, params); await set.done; if (set.error) errors.push(`${set.title}: ${set.error}`);
      done[t.i] = { id: t.id, sheet: this.sheet(set, set.pick({})) }; this.sets.drop(set.id);
    } }));
    for (const [i, { sheet, id }] of done.entries()) {
      sheets.push(sheet); index.push({ id, title: sheet.title, rows: sheet.rows.length, note: sheet.note ?? null });
      for (const f of formats) if (f !== 'xlsx') files.push([`${String(i + 1).padStart(2, '0')}_${fileName(sheet.title)}.${EXT[f]}`, await this.render(sheet, f)]);
    }
    if (formats.includes('xlsx')) files.push([`${fileName(title)}.xlsx`, toXlsx(sheets)]);
    const manifest = { tool: 'OneRing Directory', version: this.d.version, title, generatedAt: new Date().toISOString(), directories: this.many(conns).map(d => ({ name: d.conn.name, server: d.info.host ?? null, base: d.base, account: d.who })), reports: index, errors, files: files.map(([name, b]) => ({ name, bytes: b.length, sha256: createHash('sha256').update(b).digest('hex') })) };
    files.push(['manifest.json', Buffer.from(JSON.stringify(manifest, null, 1))]);
    return { files, errors };
  }
  zip(files: [string, Buffer][]): Buffer { return zip(files); }

  /* ---------- scheduled reports ---------- */
  async runSchedule(s: Schedule): Promise<string> {
    if (this.running.has(s.id)) throw new Error('This scheduled report is already running');
    this.running.add(s.id);
    try {
      const { files, errors } = await this.pack(s.reports, s.conns, s.formats, s.params, s.name);
      const dir = path.join(s.folder, `${fileName(s.name)}_${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`);
      await fs.mkdir(dir, { recursive: true });
      for (const [n, b] of files) await fs.writeFile(path.join(dir, n), b, { mode: 0o600 });
      if (errors.length) throw new Error(errors.join('\n'));
      return dir;
    } finally { this.running.delete(s.id); }
  }
  /** The ones whose moment came since the last time they ran. */
  dueNow(now = Date.now()): Schedule[] { return this.d.doc().schedules.filter(s => s.on && !this.running.has(s.id) && due(s, now)); }

  /* ---------- home and security ---------- */
  async health(conn: string): Promise<Health> { const h = await checkup(this.dir(conn), this.es); this.healths.set(conn, h); this.d.tell('health', h); return h; }
  lastHealth(): Health[] { return [...this.healths.values()]; }
  async home(conn: string): Promise<Overview> { const o = await overview(this.dir(conn)); this.overviews.set(conn, o); return o; }
  lastHome(): Overview[] { return [...this.overviews.values()]; }
  reports(): ReturnType<Rpc['report:list']> { return reportList(this.d.doc().reports); }

  /* ---------- operations ---------- */
  refs(t: { refs: Ref[] } | { set: string; view: View; picked?: number[] }): Ref[] { return 'refs' in t ? t.refs : this.sets.get(t.set).pick(t.view, t.picked).filter(r => r.dn).map(({ conn, dn }) => ({ conn, dn })); }
}
const day = (): string => stamp(Date.now()).slice(0, 10);
const msg = (e: unknown): string => e instanceof Error ? e.message : String(e);
/** Attributes that only change by renaming the object. */
const RDN = /^(cn|ou|name|dc|distinguishedName|objectClass|entryDN)$/i;
function typeName(s: SchemaAttr | undefined, binary: boolean): string {
  if (binary) return 'binary'; if (!s) return 'text';
  if (['2.5.5.1', '1.3.6.1.4.1.1466.115.121.1.12'].includes(s.syntax)) return 'dn';
  if (['2.5.5.8', '1.3.6.1.4.1.1466.115.121.1.7'].includes(s.syntax)) return 'bool';
  if (['2.5.5.9', '2.5.5.16', '1.3.6.1.4.1.1466.115.121.1.27'].includes(s.syntax)) return 'number';
  if (['2.5.5.11', '1.3.6.1.4.1.1466.115.121.1.24'].includes(s.syntax)) return 'date';
  return 'text';
}
