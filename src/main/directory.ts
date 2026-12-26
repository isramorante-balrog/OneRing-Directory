import dns from 'node:dns/promises';
import tls from 'node:tls';
import type { AceView, Conn, ConnInfo, Ref2, TreeNode } from '../shared/types.ts';
import { portOf } from '../shared/types.ts';
import { escapeBytes, escapeFilter } from './ldap/filter.ts';
import { canonical, isUnder, nameOf, rdnOf, sameDn } from './ldap/dn.ts';
import { LdapClient, LdapError, OID, type Control, type Entry, type Mod, type SearchOpts } from './ldap/client.ts';
import { Writer } from './ldap/ber.ts';
import { WinHost } from './win/index.ts';
import { isRisky, parseSd, rightsOf, WELL_KNOWN } from './ad/sd.ts';
import { Obj, sidBytes, guidText, sidText } from './ad/values.ts';

export interface Host {
  trusted(host: string): string | undefined;
  askTrust(conn: Conn | null, host: string, cert: tls.PeerCertificate, why: string, previous?: string): Promise<boolean>;
  /** What only Windows can do. */
  win: WinHost;
  askPassword(conn: Conn): Promise<{ username: string; password: string } | null>;
  changed(i: ConnInfo): void;
}
export interface SchemaAttr { name: string; desc: string; syntax: string; om: number; single: boolean; system: boolean; guid: string; link: number }
interface SchemaClass { name: string; must: string[]; may: string[]; sup: string; aux: string[] }

/** Adds the certificates of the operating system, where companies install their own authority. */
export function useSystemCertificates(): void {
  const t = tls as unknown as { getCACertificates?: (k: string) => string[]; setDefaultCACertificates?: (l: string[]) => void };
  try { if (t.getCACertificates && t.setDefaultCACertificates) t.setDefaultCACertificates([...new Set([...t.getCACertificates('default'), ...t.getCACertificates('system')])]); } catch { /* the bundled list stays */ }
}
/** Domain controllers announced in DNS. */
export async function discover(domain: string): Promise<string[]> {
  const d = domain.trim().replace(/\.$/, '');
  for (const n of [`_ldap._tcp.dc._msdcs.${d}`, `_ldap._tcp.${d}`]) {
    const r = await dns.resolveSrv(n).catch(() => []);
    if (r.length) return r.sort((a, b) => a.priority - b.priority || b.weight - a.weight).map(x => x.name);
  }
  return [];
}
export const sdControl = (flags = 7): Control => ({ oid: OID.sdFlags, critical: true, value: new Writer().seq(w => w.int(flags)).done() });
export const deletedControl: Control = { oid: OID.showDeleted, critical: true };

/** Everything the app does against one directory goes through here. */
export class Directory {
  info: ConnInfo;
  private client?: LdapClient;
  private opening?: Promise<LdapClient>;
  /** OpenLDAP keeps the pages of one search per connection, so searches that overlap get another connection. */
  private spares: LdapClient[] = []; private paging = new Set<LdapClient>();
  /** Certificates accepted for this session only. */
  private accepted = new Map<string, string>();
  private secret?: { username: string; password: string };
  root!: Obj;
  private sids = new Map<string, Promise<string>>();
  private attrsCache?: Promise<Map<string, SchemaAttr>>; private classCache?: Promise<Map<string, SchemaClass>>;
  constructor(public conn: Conn, private host: Host) { this.info = { id: conn.id, state: 'off' }; }
  get isAd(): boolean { return this.info.kind === 'ad'; }
  get base(): string { return this.info.base ?? this.conn.baseDn; }
  get who(): string { return this.info.whoami || this.secret?.username || this.conn.username; }
  credentials(): { username: string; password: string } | undefined { return this.secret; }
  private state(p: Partial<ConnInfo>): void { this.info = { ...this.info, ...p }; this.host.changed(this.info); }

  async hosts(): Promise<string[]> {
    if (this.conn.hosts.length) return this.conn.hosts;
    if (!this.conn.domain) throw new Error('This connection has no server');
    const f = await discover(this.conn.domain);
    return f.length ? f.slice(0, 8) : [this.conn.domain];
  }
  async open(): Promise<LdapClient> {
    if (this.client && !this.client.closed) return this.client;
    this.opening ??= this.start().finally(() => { this.opening = undefined; });
    return this.opening;
  }
  private async start(): Promise<LdapClient> {
    this.state({ state: 'connecting', error: undefined });
    try {
      let last: unknown;
      for (const h of await this.hosts()) {
        try { const c = await this.dial(h); await this.identify(c, h); this.client = c; c.onClose = () => { if (this.client === c) this.state({ state: 'off' }); }; if (c.closed) throw new Error('The server closed the connection'); this.state({ state: 'on', host: h, error: undefined }); return c; }
        catch (e) { last = e; if ((e instanceof LdapError && e.code === 49) || (e instanceof Error && ['CANCELLED', 'CERT_REJECTED'].includes(e.message))) break; }
      }
      throw last;
    } catch (e) { this.state({ state: 'error', error: e instanceof Error ? e.message : String(e) }); throw e; }
  }
  /** A new signed-in session with one server of this directory. */
  async dial(host: string, timeout = 12000): Promise<LdapClient> {
    const c = await LdapClient.connect({ host, port: portOf(this.conn), security: this.conn.security, timeout, trust: async (cert, why) => {
      const known = this.host.trusted(host);
      if ((known ?? this.accepted.get(host)) === cert.fingerprint256) return true;
      const yes = await this.host.askTrust(this.conn, host, cert, why, known); if (yes) this.accepted.set(host, cert.fingerprint256); return yes;
    } });
    try {
      if (this.conn.auth === 'session') { await c.bindSession((spn, seal, binding) => this.host.win.session(spn, undefined, seal, binding)); return c; }
      if (!this.secret && this.conn.username) {
        if (this.conn.password) this.secret = { username: this.conn.username, password: this.conn.password };
        else { const r = await this.host.askPassword(this.conn); if (!r) throw new Error('CANCELLED'); this.secret = r; }
      }
      const s = this.secret;
      try { await c.bind(s?.username ?? '', s?.password ?? ''); } catch (e) { this.secret = undefined; throw e; }
      return c;
    } catch (e) { c.destroy(); throw e; }
  }
  private async identify(c: LdapClient, host: string): Promise<void> {
    const e = await c.read('', ['*', '+', 'defaultNamingContext', 'configurationNamingContext', 'schemaNamingContext', 'rootDomainNamingContext', 'namingContexts', 'domainFunctionality', 'forestFunctionality', 'supportedCapabilities', 'dnsHostName', 'vendorName', 'vendorVersion', 'subschemaSubentry', 'supportedControl', 'supportedExtension', 'serverName']);
    if (!e) throw new Error('The server did not describe itself');
    const r = this.root = new Obj(e), ad = r.list('supportedCapabilities').includes('1.2.840.113556.1.4.800');
    const bases = r.list('namingContexts').filter(Boolean);
    const base = this.conn.baseDn || r.str('defaultNamingContext') || bases.find(b => !/^cn=/i.test(b)) || bases[0] || '';
    const info: Partial<ConnInfo> = { kind: ad ? 'ad' : 'ldap', base, bases, config: r.str('configurationNamingContext') || undefined, schema: r.str('schemaNamingContext') || undefined, domainLevel: ad ? r.num('domainFunctionality') : undefined, forestLevel: ad ? r.num('forestFunctionality') : undefined, dns: ad ? canonical(r.str('defaultNamingContext')).replace(/\/$/, '') : undefined, vendor: r.str('vendorName') || (ad ? 'Active Directory' : 'LDAP') };
    if (ad) {
      const root = r.str('defaultNamingContext'), cfg = info.config!;
      const d = await c.read(root, ['objectSid']); if (d) info.sid = new Obj(d).sid();
      const x = await c.all({ base: `CN=Partitions,${cfg}`, filter: `(&(objectClass=crossRef)(nCName=${escapeFilter(root)}))`, attrs: ['nETBIOSName'] }).catch(() => []);
      info.netbios = x[0] ? new Obj(x[0]).str('nETBIOSName') : undefined;
      const f = await c.read(`CN=Partitions,${cfg}`, ['msDS-EnabledFeature']).catch(() => null);
      info.recycleBin = !!f && new Obj(f).list('msDS-EnabledFeature').some(v => /^CN=Recycle Bin Feature,/i.test(v));
    }
    const me = await c.extended(OID.whoami).catch(() => undefined);
    info.whoami = me?.toString('utf8').replace(/^u:|^dn:/, '') || this.secret?.username || 'anonymous';
    info.host = host;
    this.info = { ...this.info, ...info };
  }
  private async lane(o: SearchOpts): Promise<LdapClient> {
    const main = await this.open(); if (this.isAd || o.scope === 'base') return main;
    this.spares = this.spares.filter(c => !c.closed);
    let c = [main, ...this.spares].find(x => !this.paging.has(x));
    if (!c) { c = await this.dial(this.info.host!); if (this.client !== main) { c.destroy(); throw new Error('CANCELLED'); } this.spares.push(c); }
    this.paging.add(c); return c;
  }
  private leave(c: LdapClient): void {
    if (!this.paging.delete(c) || c === this.client || this.spares.filter(x => !this.paging.has(x)).length <= 3) return;
    this.spares = this.spares.filter(x => x !== c); void c.unbind();
  }
  async close(forget = true): Promise<void> { const c = this.client; this.client = undefined; if (forget) { this.secret = undefined; this.accepted.clear(); } for (const s of this.spares.splice(0)) void s.unbind(); await c?.unbind(); this.state({ state: 'off' }); }

  /** Reads start again once if the server had dropped an idle connection. */
  async *search(o: SearchOpts): AsyncGenerator<Obj[], void, void> {
    for (let again = 0; ; again++) {
      let any = false, c: LdapClient | undefined;
      try { c = await this.lane(o); for await (const p of c.search({ pageSize: this.conn.pageSize || 1000, ...o })) { any = true; yield p.map(e => new Obj(e)); } return; }
      catch (e) { if (any || again || e instanceof LdapError || !/closed the connection|ECONNRESET|EPIPE/.test(String(e))) throw e; }
      finally { if (c) this.leave(c); }
    }
  }
  async all(o: SearchOpts): Promise<Obj[]> { const out: Obj[] = []; for await (const p of this.search(o)) for (const e of p) out.push(e); return out; }
  async read(dn: string, attrs?: string[], controls?: Control[]): Promise<Obj | null> {
    try { return (await this.all({ base: dn, scope: 'base', attrs, controls }))[0] ?? null; } catch (e) { if (e instanceof LdapError && (e.code === 32 || e.code === 34)) return null; throw e; }
  }
  /** Reads many objects by DN, a hundred per request. Missing ones are left out. */
  async readMany(dns: string[], attrs: string[], signal?: AbortSignal, controls?: Control[]): Promise<Map<string, Obj>> {
    const out = new Map<string, Obj>();
    const jobs: string[][] = [];
    if (this.isAd && !controls?.some(c => c.oid === OID.showDeleted)) { for (let i = 0; i < dns.length; i += 100) jobs.push(dns.slice(i, i + 100)); } else for (const d of dns) jobs.push([d]);
    const work = async () => {
      for (let j = jobs.shift(); j; j = jobs.shift()) {
        if (signal?.aborted) throw new Error('CANCELLED');
        if (j.length === 1) { const o = await this.read(j[0]!, attrs, controls); if (o) out.set(j[0]!.toLowerCase(), o); continue; }
        // One request for objects of the domain; anything outside of it is read on its own.
        const inside = j.filter(d => isUnder(d, this.info.base!)), found = new Set<string>();
        if (inside.length) for (const o of await this.all({ base: this.info.base!, filter: `(|${inside.map(d => `(distinguishedName=${escapeFilter(d)})`).join('')})`, attrs, signal, controls })) { out.set(o.dn.toLowerCase(), o); found.add(o.dn.toLowerCase()); }
        for (const d of j) if (!found.has(d.toLowerCase())) { const o = await this.read(d, attrs, controls); if (o) out.set(d.toLowerCase(), o); }
      }
    };
    await Promise.all(Array.from({ length: jobs[0]?.length === 1 ? 24 : 6 }, work));
    return out;
  }

  /** The only door for changes: a read-only connection never gets past this line. */
  async writer(): Promise<LdapClient> { if (this.conn.readOnly) throw new Error('This connection is read-only'); return this.open(); }
  async modify(dn: string, mods: Mod[], controls?: Control[]): Promise<void> { await (await this.writer()).modify(dn, mods, controls); }

  /* ---------- names ---------- */
  sidName(sid: string, es: boolean): Promise<string> {
    const w = WELL_KNOWN[sid]; if (w) return Promise.resolve(w[es ? 0 : 1]);
    let p = this.sids.get(sid);
    if (!p) { p = this.all({ base: this.base, filter: `(objectSid=${escapeBytes(sidBytes(sid))})`, attrs: ['sAMAccountName', 'name'], limit: 1 }).then(l => l[0] ? `${this.info.netbios ? this.info.netbios + '\\' : ''}${l[0].str('sAMAccountName') || l[0].str('name')}` : sid, () => sid); this.sids.set(sid, p); }
    return p;
  }
  schema(): Promise<Map<string, SchemaAttr>> {
    this.attrsCache ??= (async () => {
      const m = new Map<string, SchemaAttr>();
      if (this.info.schema) for (const o of await this.all({ base: this.info.schema, scope: 'one', filter: '(objectClass=attributeSchema)', attrs: ['lDAPDisplayName', 'adminDescription', 'attributeSyntax', 'oMSyntax', 'isSingleValued', 'systemOnly', 'schemaIDGUID', 'linkID', 'systemFlags'] })) m.set(o.str('lDAPDisplayName').toLowerCase(), { name: o.str('lDAPDisplayName'), desc: o.str('adminDescription'), syntax: o.str('attributeSyntax'), om: o.num('oMSyntax'), single: /true/i.test(o.str('isSingleValued')), system: /true/i.test(o.str('systemOnly')) || (o.num('systemFlags') & 4) !== 0, guid: '', link: o.num('linkID') });
      else { const s = await this.subschema(); for (const t of s.list('attributeTypes')) for (const n of names(t)) m.set(n.toLowerCase(), { name: n, desc: /DESC '((?:[^'\\]|\\.)*)'/.exec(t)?.[1] ?? '', syntax: /SYNTAX ([\d.]+)/.exec(t)?.[1] ?? '', om: 0, single: /SINGLE-VALUE/.test(t), system: /NO-USER-MODIFICATION/.test(t), guid: '', link: 0 }); }
      return m;
    })();
    this.attrsCache.catch(() => { this.attrsCache = undefined; });
    return this.attrsCache;
  }
  private async subschema(): Promise<Obj> { const s = await this.read(this.root.str('subschemaSubentry') || 'cn=Subschema', ['attributeTypes', 'objectClasses']); if (!s) throw new Error('The schema could not be read'); return s; }
  private classes(): Promise<Map<string, SchemaClass>> {
    this.classCache ??= (async () => {
      const m = new Map<string, SchemaClass>();
      if (this.info.schema) for (const o of await this.all({ base: this.info.schema, scope: 'one', filter: '(objectClass=classSchema)', attrs: ['lDAPDisplayName', 'mustContain', 'systemMustContain', 'mayContain', 'systemMayContain', 'subClassOf', 'auxiliaryClass', 'systemAuxiliaryClass'] })) m.set(o.str('lDAPDisplayName').toLowerCase(), { name: o.str('lDAPDisplayName'), must: [...o.list('mustContain'), ...o.list('systemMustContain')], may: [...o.list('mayContain'), ...o.list('systemMayContain')], sup: o.str('subClassOf'), aux: [...o.list('auxiliaryClass'), ...o.list('systemAuxiliaryClass')] });
      else { const s = await this.subschema(), l = (t: string, k: string) => { const r = new RegExp(`\\b${k} (?:\\(([^)]*)\\)|([\\w.-]+))`).exec(t); return (r?.[1] ?? r?.[2] ?? '').split('$').map(x => x.trim()).filter(Boolean); }; for (const t of s.list('objectClasses')) for (const n of names(t)) m.set(n.toLowerCase(), { name: n, must: l(t, 'MUST'), may: l(t, 'MAY'), sup: l(t, 'SUP')[0] ?? '', aux: [] }); }
      return m;
    })();
    this.classCache.catch(() => { this.classCache = undefined; });
    return this.classCache;
  }
  /** Attributes an object of these classes must and may have. */
  async allowed(classes: string[]): Promise<{ must: string[]; may: string[] }> {
    const m = await this.classes(), must = new Set<string>(), may = new Set<string>(), seen = new Set<string>();
    const walk = (n: string) => { const c = m.get(n.toLowerCase()); if (!c || seen.has(c.name)) return; seen.add(c.name); c.must.forEach(a => must.add(a)); c.may.forEach(a => may.add(a)); c.aux.forEach(walk); if (c.sup && c.sup !== n) walk(c.sup); };
    classes.forEach(walk);
    for (const a of must) may.delete(a);
    return { must: [...must].sort(), may: [...may].sort((a, b) => a.localeCompare(b)) };
  }

  /* ---------- browsing ---------- */
  async children(dn: string | null): Promise<TreeNode[]> {
    await this.open();
    const node = (d: string, o?: Obj): TreeNode => ({ conn: this.conn.id, dn: d, name: o ? nameOf(d) : d, kind: o?.kind ?? (/^dc=/i.test(d) ? 'domain' : 'container'), leaf: false });
    if (!dn) { const l = [this.base, ...(this.info.bases ?? []).filter(b => !sameDn(b, this.base) && !isUnder(b, this.base))]; return l.map(d => ({ ...node(d), name: /^dc=/i.test(d) ? canonical(d).replace(/\/$/, '') : d })); }
    // Only things that hold other things. Users and groups appear in the list on the right.
    const f = this.isAd ? '(|(objectClass=organizationalUnit)(objectClass=container)(objectClass=builtinDomain)(objectClass=domainDNS)(objectClass=lostAndFound)(objectClass=configuration)(objectClass=sitesContainer)(objectClass=site)(objectClass=serversContainer)(objectClass=server)(objectClass=subnetContainer)(objectClass=interSiteTransportContainer)(objectClass=crossRefContainer)(objectClass=dMD)(objectClass=msDS-PasswordSettingsContainer)(objectClass=msDS-QuotaContainer))'
      : '(|(objectClass=organizationalUnit)(objectClass=organization)(objectClass=dcObject)(objectClass=locality)(objectClass=container)(objectClass=country)(hasSubordinates=TRUE))';
    return (await this.all({ base: dn, scope: 'one', filter: f, attrs: ['objectClass'] })).map(o => node(o.dn, o)).sort((a, b) => (a.kind === 'ou' ? 0 : 1) - (b.kind === 'ou' ? 0 : 1) || a.name.localeCompare(b.name));
  }
  async acl(dn: string, es: boolean): Promise<{ owner: string; protected: boolean; aces: AceView[] }> {
    if (!this.isAd) throw new Error('Only Active Directory shows permissions here');
    const o = await this.read(dn, ['nTSecurityDescriptor'], [sdControl()]), b = o?.raw('nTSecurityDescriptor');
    if (!b) throw new Error('You do not have permission to read the permissions of this object');
    const sd = parseSd(b), names = await (this.guids ??= this.guidNames());
    const aces = await Promise.all((sd.dacl ?? []).map(async a => ({ who: await this.sidName(a.sid, es), sid: a.sid, allow: a.allow, rights: rightsOf(a, es, names), on: a.inheritedType ? rightsOf({ mask: 0x100, object: a.inheritedType }, es, names)[0]! : '', inherited: a.inherited, risky: isRisky(a) })));
    return { owner: await this.sidName(sd.owner, es), protected: sd.protected, aces };
  }
  private guids?: Promise<Map<string, string>>;
  /** Names of the attributes, classes and special rights that permissions mention by number. */
  private async guidNames(): Promise<Map<string, string>> {
    const m = new Map<string, string>();
    try { for (const o of await this.all({ base: `CN=Extended-Rights,${this.info.config}`, scope: 'one', filter: '(objectClass=controlAccessRight)', attrs: ['rightsGuid', 'displayName', 'cn'] })) m.set(o.str('rightsGuid').toLowerCase(), o.str('displayName') || o.str('cn')); } catch { /* they stay as numbers */ }
    try { for (const o of await this.all({ base: this.info.schema!, scope: 'one', filter: '(schemaIDGUID=*)', attrs: ['schemaIDGUID', 'lDAPDisplayName'] })) { const g = o.raw('schemaIDGUID'); if (g?.length === 16) m.set(guidText(g), o.str('lDAPDisplayName')); } } catch { /* they stay as numbers */ }
    return m;
  }
  /** Numbers that permissions use for some attributes. The ones the schema does not have are left out. */
  async attrGuids(names: string[]): Promise<Map<string, string>> {
    const l = await this.all({ base: this.info.schema!, scope: 'one', filter: `(|${names.map(n => `(lDAPDisplayName=${escapeFilter(n)})`).join('')})`, attrs: ['lDAPDisplayName', 'schemaIDGUID'] });
    return new Map(l.map(o => [o.str('lDAPDisplayName').toLowerCase(), guidText(o.raw('schemaIDGUID')!)]));
  }
  /** When each attribute changed for the last time, and on which domain controller. */
  async meta(dn: string): Promise<{ attr: string; at: number; version: number; where: string }[]> {
    const o = await this.read(dn, ['msDS-ReplAttributeMetaData']);
    return replMeta(o?.list('msDS-ReplAttributeMetaData') ?? [], 'DS_REPL_ATTR_META_DATA').map(x => ({ attr: x['pszAttributeName'] ?? '', at: Date.parse(x['ftimeLastOriginatingChange'] ?? '') || 0, version: Number(x['dwVersion']), where: nameOf((x['pszLastOriginatingDsaDN'] ?? '').replace(/^CN=NTDS Settings,/i, '')) })).filter(x => x.attr).sort((a, b) => b.at - a.at);
  }
  /** Every group an object belongs to, directly or through other groups. */
  async groupsOf(o: Obj, nested: boolean): Promise<Ref2[]> {
    const direct = o.list('memberOf'), out: Ref2[] = direct.map(d => ({ dn: d, name: nameOf(d), kind: 'group' }));
    const pg = o.num('primaryGroupID');
    if (this.isAd && pg && this.info.sid) { const g = (await this.all({ base: this.info.base!, filter: `(objectSid=${escapeBytes(sidBytes(`${this.info.sid}-${pg}`))})`, attrs: ['objectClass'], limit: 1 }))[0]; if (g) out.unshift({ dn: g.dn, name: nameOf(g.dn), kind: 'group', primary: true }); }
    if (!this.isAd && !direct.length) for (const g of await this.all({ base: this.base, filter: `(|(member=${escapeFilter(o.dn)})(uniqueMember=${escapeFilter(o.dn)})${o.str('uid') ? `(memberUid=${escapeFilter(o.str('uid'))})` : ''})`, attrs: ['objectClass'] }).catch(() => [])) out.push({ dn: g.dn, name: nameOf(g.dn), kind: 'group' });
    if (nested && this.isAd) { const have = new Set(out.map(x => x.dn.toLowerCase())); for (const g of await this.all({ base: this.info.base!, filter: `(member:1.2.840.113556.1.4.1941:=${escapeFilter(o.dn)})`, attrs: ['objectClass'] })) if (!have.has(g.dn.toLowerCase())) out.push({ dn: g.dn, name: nameOf(g.dn), kind: 'group', nested: true }); }
    return out;
  }
  /** The security log of one controller, with the same account as the connection. True when there were more than `max`. */
  events(server: string, query: string, max: number, row: (xml: string) => void, signal?: AbortSignal, old = false): Promise<boolean> { return this.host.win.events(server, query, max, this.secret, row, signal, old); }
  decrypt(blob: Buffer): Promise<Buffer> { return this.host.win.unprotect(blob, this.secret); }
  async domainControllers(): Promise<{ host: string; dn: string }[]> { return (await this.all({ base: this.info.base!, filter: '(&(objectCategory=computer)(|(primaryGroupID=516)(primaryGroupID=521)))', attrs: ['dNSHostName'] })).map(o => ({ dn: o.dn, host: o.str('dNSHostName') })); }
}
const names = (t: string): string[] => { const m = /NAME (?:'([^']+)'|\(([^)]*)\))/.exec(t); return m?.[1] ? [m[1]] : (m?.[2] ?? '').match(/[^\s']+/g) ?? []; };
/** The replication attributes answer with small XML documents. */
export function replMeta(l: string[], tag: string): Record<string, string>[] {
  return l.filter(x => x.includes(tag)).map(x => Object.fromEntries([...x.matchAll(/<(\w+)>([^<]*)<\/\1>/g)].map(m => [m[1]!, m[2]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')])));
}
export { rdnOf, sidText };
export type { Entry };
