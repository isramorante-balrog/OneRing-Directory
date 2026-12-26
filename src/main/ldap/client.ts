import { createHash } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { Reader, sizeOf, Writer } from './ber.ts';
import { parseFilter, writeFilter, type Filter } from './filter.ts';
import { authenticate, negotiate, type Sealer } from './ntlm.ts';

type Reply = (b: Buffer | null, e?: Error) => void;
/** A sign-in made by Windows with the account that opened its session. */
export interface SignIn { step(token: Buffer): Promise<{ done: boolean; token: Buffer }>; wrap(b: Buffer, f: Reply): void; unwrap(b: Buffer, f: Reply): void; free(): void }
export type SignInWith = (spn: string, seal: boolean, binding: Buffer) => Promise<SignIn>;

export type Scope = 'base' | 'one' | 'sub';
export interface Control { oid: string; critical?: boolean; value?: Buffer }
export interface Entry { dn: string; attrs: Record<string, Buffer[]> }
export interface Mod { op: 'add' | 'delete' | 'replace'; attr: string; values: (string | Buffer)[] }
export interface SearchOpts { base: string; scope?: Scope; filter?: string | Filter; attrs?: string[]; pageSize?: number; limit?: number; timeLimit?: number; controls?: Control[]; signal?: AbortSignal; typesOnly?: boolean }
export type Security = 'ldaps' | 'starttls' | 'sealed' | 'plain';
export interface ConnectOpts { host: string; port: number; security: Security; timeout?: number; servername?: string; /** Decides on a certificate the system does not trust. */ trust?: (cert: tls.PeerCertificate, why: string) => Promise<boolean> }

export const OID = { paged: '1.2.840.113556.1.4.319', sdFlags: '1.2.840.113556.1.4.801', showDeleted: '1.2.840.113556.1.4.417', showRecycled: '1.2.840.113556.1.4.2064', treeDelete: '1.2.840.113556.1.4.805', manageDsaIt: '2.16.840.1.113730.3.4.2', passwd: '1.3.6.1.4.1.4203.1.11.1', whoami: '1.3.6.1.4.1.4203.1.11.3', startTls: '1.3.6.1.4.1.1466.20037' };

const NAMES: Record<number, string> = { 1: 'operationsError', 2: 'protocolError', 3: 'timeLimitExceeded', 4: 'sizeLimitExceeded', 7: 'authMethodNotSupported', 8: 'strongerAuthRequired', 10: 'referral', 11: 'adminLimitExceeded', 12: 'unavailableCriticalExtension', 13: 'confidentialityRequired', 16: 'noSuchAttribute', 17: 'undefinedAttributeType', 18: 'inappropriateMatching', 19: 'constraintViolation', 20: 'attributeOrValueExists', 21: 'invalidAttributeSyntax', 32: 'noSuchObject', 34: 'invalidDNSyntax', 48: 'inappropriateAuthentication', 49: 'invalidCredentials', 50: 'insufficientAccessRights', 51: 'busy', 52: 'unavailable', 53: 'unwillingToPerform', 64: 'namingViolation', 65: 'objectClassViolation', 66: 'notAllowedOnNonLeaf', 67: 'notAllowedOnRDN', 68: 'entryAlreadyExists', 71: 'affectsMultipleDSAs', 80: 'other' };
export class LdapError extends Error {
  override readonly name = 'LdapError';
  /** Windows error inside the message, such as 52e for a wrong password. */
  readonly win: string;
  constructor(readonly code: number, readonly detail = '') {
    super(`LDAP ${code} ${NAMES[code] ?? 'error'}${detail ? `: ${detail.replace(/\0/g, '').trim()}` : ''}`);
    this.win = /\bdata ([0-9a-f]+)/i.exec(detail)?.[1]?.toLowerCase() ?? /^([0-9a-f]{8}):/i.exec(detail)?.[1]?.toLowerCase() ?? '';
  }
}
interface Result { code: number; detail: string; controls: Control[]; creds?: Buffer; value?: Buffer }
interface Waiting { entry?: (e: Entry) => void; done: (r: Result) => void; fail: (e: Error) => void }

function readControls(r: Reader): Control[] {
  const out: Control[] = [];
  while (r.more) {
    const e = r.next();
    if (e.tag !== 0xa0) continue;
    const l = new Reader(e.body);
    while (l.more) { const c = l.seq(); const x: Control = { oid: c.str() }; while (c.more) { const y = c.next(); if (y.tag === 1) x.critical = !!y.body[0]; else if (y.tag === 4) x.value = y.body; } out.push(x); }
  }
  return out;
}

/** One authenticated connection. Many operations can be in flight at the same time. */
export class LdapClient {
  private sock!: net.Socket;
  /** Pieces of the message that is arriving, and how long it will be. */
  private buf: Buffer[] = []; private held = 0; private need = 0;
  /** The same for the encrypted frames that carry those messages. */
  private frames: Buffer[] = []; private framed = 0; private frame = 0;
  private waiting = new Map<number, Waiting>();
  private id = 0;
  private sealer?: Pick<SignIn, 'wrap' | 'unwrap'>; private session?: SignIn;
  closed = false;
  onClose?: () => void;
  private constructor(readonly opts: ConnectOpts) {}

  static async connect(o: ConnectOpts): Promise<LdapClient> {
    const c = new LdapClient(o), timeout = o.timeout ?? 15000;
    c.sock = await tcp(o.host, o.port, timeout);
    if (o.security === 'ldaps') await c.secure(timeout);
    c.listen();
    if (o.security === 'starttls') {
      c.held = 0;
      const r = await c.call(w => w.seq(x => x.str(OID.startTls, 0x80), 0x77), [], timeout);
      if (r.code) { c.destroy(); throw new LdapError(r.code, r.detail); }
      c.sock.removeAllListeners('data'); c.sock.removeAllListeners('close'); c.sock.removeAllListeners('error');
      await c.secure(timeout);
      c.listen();
    }
    return c;
  }
  private async secure(timeout: number): Promise<void> {
    const raw = this.sock, name = this.opts.servername ?? this.opts.host;
    const s = tls.connect({ socket: raw, servername: net.isIP(name) ? undefined : name, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
    await new Promise<void>((ok, no) => {
      const t = setTimeout(() => { s.destroy(); no(new Error(`Timed out connecting to ${this.opts.host}`)); }, timeout);
      s.once('secureConnect', () => { clearTimeout(t); ok(); });
      s.once('error', e => { clearTimeout(t); no(e); });
      s.once('close', () => { clearTimeout(t); no(new Error('The server closed the connection while starting TLS')); });
    });
    s.removeAllListeners('error'); s.removeAllListeners('close');
    const cert = s.getPeerCertificate();
    // The name is checked by hand because an IP address has no server name to send.
    const why = s.authorized ? tls.checkServerIdentity(name, cert)?.message ?? '' : String(s.authorizationError ?? 'not trusted');
    if (why) {
      s.on('error', () => {});
      if (!await this.opts.trust?.(cert, why)) { s.destroy(); throw new Error('CERT_REJECTED'); }
      if (s.destroyed) throw new Error('The server closed the connection while the certificate was being reviewed. Try again.');
      s.removeAllListeners('error');
    }
    this.sock = s;
  }
  private listen(): void {
    this.sock.setNoDelay(true); this.sock.setKeepAlive(true, 60000);
    this.sock.on('data', (d: Buffer) => { try { this.feed(d); } catch (e) { this.end(e as Error); } });
    this.sock.on('error', e => this.end(/ECONNRESET|EPIPE/.test(String(e)) ? new Error('The server closed the connection') : e));
    this.sock.on('close', () => this.end(new Error('The server closed the connection')));
  }
  private end(e: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.sock.destroy(); this.session?.free();
    for (const w of this.waiting.values()) w.fail(e);
    this.waiting.clear();
    this.onClose?.();
  }
  destroy(): void { this.end(new Error('CANCELLED')); }
  async unbind(): Promise<void> { if (this.closed) return; try { this.write(new Writer().seq(w => { w.int(++this.id); w.tlv(0x42, Buffer.alloc(0)); }).done()); } catch { /* already closed */ } this.destroy(); }

  private write(b: Buffer): void {
    if (this.closed) throw new Error('The server closed the connection');
    if (!this.sealer) { this.sock.write(b); return; }
    for (let i = 0; i < b.length; i += 65000) { this.sealer.wrap(b.subarray(i, i + 65000), (x, e) => { if (this.closed) return; if (!x) { this.end(e!); return; } const h = Buffer.alloc(4); h.writeUInt32BE(x.length); this.sock.write(Buffer.concat([h, x])); }); }
  }
  private feed(d: Buffer): void {
    if (!this.sealer) { this.take(d); return; }
    this.frames.push(d); this.framed += d.length;
    if (this.framed < this.frame || this.framed < 4) return;
    let b = this.frames.length > 1 ? Buffer.concat(this.frames) : this.frames[0]!; this.frame = 0;
    while (b.length >= 4) {
      const n = b.readUInt32BE(0); if (n > 64 << 20) throw new Error('Broken encrypted message');
      if (b.length < 4 + n) { this.frame = 4 + n; break; }
      this.sealer.unwrap(b.subarray(4, 4 + n), (x, e) => { if (this.closed) return; try { if (!x) throw e!; this.take(x); } catch (err) { this.end(err as Error); } }); b = b.subarray(4 + n);
    }
    this.frames = b.length ? [b] : []; this.framed = b.length;
  }
  /** Large answers arrive in many pieces: they are joined only once the whole message is here. */
  private take(d: Buffer): void {
    this.buf.push(d); this.held += d.length;
    if (this.held < this.need) return;
    const b = this.buf.length > 1 ? Buffer.concat(this.buf) : this.buf[0]!; this.buf = []; this.held = 0; this.need = 0;
    let at = 0;
    for (let n = sizeOf(b, at); n; n = sizeOf(b, at)) { this.message(b.subarray(at, at + n)); at += n; }
    const rest = b.subarray(at);
    if (rest.length) { this.buf = [rest]; this.held = rest.length; this.need = expected(rest); }
  }
  private message(b: Buffer): void {
    const m = new Reader(b).seq(), id = m.int(), op = m.next();
    const w = this.waiting.get(id);
    if (id === 0) { const r = new Reader(op.body), code = r.int(0x0a); r.str(); throw new LdapError(code, r.str()); }
    if (!w) return;
    if (op.tag === 0x64) {
      const r = new Reader(op.body), e: Entry = { dn: r.str(), attrs: {} }, l = r.seq();
      while (l.more) { const a = l.seq(), name = a.str(), set = a.seq(0x31), v: Buffer[] = []; while (set.more) v.push(set.expect(4)); e.attrs[name] = v; }
      w.entry?.(e); return;
    }
    if (op.tag === 0x73 || op.tag === 0x79) return; // a referral to another server, or progress news
    this.waiting.delete(id);
    const r = new Reader(op.body), res: Result = { code: r.int(0x0a), detail: '', controls: [] };
    r.str(); res.detail = r.str();
    while (r.more) { const x = r.next(); if (x.tag === 0x87) res.creds = x.body; else if (x.tag === 0x8b) res.value = x.body; }
    res.controls = readControls(m);
    w.done(res);
  }
  private call(op: (w: Writer) => void, controls: Control[] = [], timeout = 0, entry?: (e: Entry) => void, signal?: AbortSignal): Promise<Result> {
    const id = this.id = this.id >= 0x7ffffff0 ? 1 : this.id + 1;
    return new Promise((ok, no) => {
      let t: NodeJS.Timeout | undefined;
      const stop = () => { clearTimeout(t); signal?.removeEventListener('abort', cancel); };
      const drop = (e: Error) => { if (!this.waiting.delete(id)) return; stop(); try { this.write(new Writer().seq(w => { w.int(++this.id); w.int(id, 0x50); }).done()); } catch { /* closed */ } no(e); };
      const cancel = () => drop(new Error('CANCELLED'));
      if (signal?.aborted) { no(new Error('CANCELLED')); return; }
      signal?.addEventListener('abort', cancel);
      if (timeout) t = setTimeout(() => drop(new Error(`${this.opts.host} did not answer in time`)), timeout);
      this.waiting.set(id, { entry, done: r => { stop(); ok(r); }, fail: e => { stop(); no(e); } });
      try { this.write(new Writer().seq(w => { w.int(id); op(w); if (controls.length) w.seq(x => controls.forEach(c => x.seq(y => { y.str(c.oid); if (c.critical) y.bool(true); if (c.value) y.str(c.value); })), 0xa0); }).done()); }
      catch (e) { this.waiting.delete(id); stop(); no(e as Error); }
    });
  }
  private async must(op: (w: Writer) => void, controls?: Control[]): Promise<Result> { const r = await this.call(op, controls, 120000); if (r.code) throw new LdapError(r.code, r.detail); return r; }

  async bind(user: string, password: string): Promise<void> {
    if (this.opts.security === 'sealed') return this.bindSealed(user, password);
    // An empty password would be accepted by many servers as an anonymous session.
    if (user && !password) throw new LdapError(49, 'the password is empty');
    await this.must(w => w.seq(x => { x.int(3); x.str(user); x.str(password, 0x80); }, 0x60));
  }
  private async bindSealed(account: string, password: string): Promise<void> {
    let user = account, domain = '';
    if (account.includes('\\')) [domain, user] = account.split('\\', 2) as [string, string];
    const step = (token: Buffer) => this.call(w => w.seq(x => { x.int(3); x.str(''); x.seq(y => { y.str('GSS-SPNEGO'); y.str(token); }, 0xa3); }, 0x60), [], 30000);
    const t1 = negotiate(), a = await step(t1);
    if (a.code !== 14 || !a.creds) throw new LdapError(a.code || 7, a.detail || 'NTLM is not available');
    const { token, sealer } = authenticate(t1, a.creds, user, domain, password, this.opts.host);
    const b = await step(token);
    if (b.code) throw new LdapError(b.code, b.detail);
    this.seal(direct(sealer));
  }
  private seal(s: Pick<SignIn, 'wrap' | 'unwrap'>): void { this.sealer = s; this.buf = []; this.held = 0; this.need = 0; }
  /** Enters with the session of Windows. Inside TLS the sign-in is tied to its certificate; outside, everything after it travels encrypted. */
  async bindSession(start: SignInWith): Promise<void> {
    const cert = this.sock instanceof tls.TLSSocket ? this.sock.getPeerCertificate().raw : undefined;
    const s = this.session = await start(`ldap/${this.opts.servername ?? this.opts.host}`, !cert, cert ? endPoint(cert) : Buffer.alloc(0));
    for (let i = 0, token: Buffer = Buffer.alloc(0), over = false; i < 10; i++) {
      const mine = await s.step(token);
      if (over) { if (!mine.done) break; if (!cert) this.seal(s); return; }
      const r = await this.call(w => w.seq(x => { x.int(3); x.str(''); x.seq(y => { y.str('GSS-SPNEGO'); y.str(mine.token); }, 0xa3); }, 0x60), [], 30000);
      if (r.code && r.code !== 14) throw new LdapError(r.code, r.detail);
      over = !r.code; token = r.creds ?? Buffer.alloc(0);
      if (over && !token.length) { if (!mine.done) break; if (!cert) this.seal(s); return; }
      // The server repeats an empty answer when it already has all it needs.
      if (over && mine.done) { if (!cert) this.seal(s); return; }
    }
    throw new Error('The server did not finish the sign-in with Windows');
  }

  /** Streams every match, page by page, so size limits of the server never cut a result short. */
  async *search(o: SearchOpts): AsyncGenerator<Entry[], void, void> {
    const filter = typeof o.filter === 'object' ? o.filter : parseFilter(o.filter ?? '(objectClass=*)');
    const page = o.scope === 'base' ? 0 : o.pageSize ?? 1000;
    let cookie: Buffer = Buffer.alloc(0), n = 0;
    do {
      const got: Entry[] = [];
      const ctl = [...o.controls ?? []];
      if (page) ctl.push({ oid: OID.paged, critical: false, value: new Writer().seq(w => { w.int(o.limit ? Math.min(page, o.limit - n) : page); w.str(cookie); }).done() });
      const r = await this.call(w => w.seq(x => {
        x.str(o.base); x.int({ base: 0, one: 1, sub: 2 }[o.scope ?? 'sub'], 0x0a); x.int(0, 0x0a); x.int(0); x.int(o.timeLimit ?? 0); x.bool(!!o.typesOnly);
        writeFilter(x, filter); x.seq(y => (o.attrs ?? []).forEach(a => y.str(a)));
      }, 0x63), ctl, 300000, e => got.push(e), o.signal);
      // Range retrieval: a group with thousands of members is sent in slices.
      for (const e of got) await this.fillRanges(e, o);
      n += got.length;
      if (o.limit && n >= o.limit) { yield got.slice(0, got.length - (n - o.limit)); return; }
      if (got.length) yield got;
      if (r.code) throw new LdapError(r.code, r.detail);
      const c = r.controls.find(x => x.oid === OID.paged)?.value;
      if (c) { const s = new Reader(c).seq(); s.int(); cookie = Buffer.from(s.expect(4)); } else cookie = Buffer.alloc(0);
    } while (cookie.length);
  }
  private async fillRanges(e: Entry, o: SearchOpts): Promise<void> {
    for (const k of Object.keys(e.attrs)) {
      const m = /^(.*);range=(\d+)-(\d+|\*)$/i.exec(k);
      if (!m) continue;
      const name = m[1]!, all = [...e.attrs[k]!];
      delete e.attrs[k];
      for (let to = m[3]!; to !== '*';) {
        const from = Number(to) + 1; let next: Entry | undefined;
        const r = await this.call(w => w.seq(x => { x.str(e.dn); x.int(0, 0x0a); x.int(0, 0x0a); x.int(0); x.int(0); x.bool(false); x.str('objectClass', 0x87); x.seq(y => y.str(`${name};range=${from}-*`)); }, 0x63), o.controls, 120000, y => { next = y; }, o.signal);
        if (r.code) throw new LdapError(r.code, r.detail);
        const key = next && Object.keys(next.attrs).find(x => /;range=/i.test(x));
        if (!key) break;
        const more = next!.attrs[key]!; for (const v of more) all.push(v); to = /-(\d+|\*)$/.exec(key)![1]!;
        if (!more.length) break;
      }
      e.attrs[name] = all;
    }
  }
  async all(o: SearchOpts): Promise<Entry[]> { const out: Entry[] = []; for await (const p of this.search(o)) for (const e of p) out.push(e); return out; }
  async read(dn: string, attrs?: string[], controls?: Control[]): Promise<Entry | null> {
    try { return (await this.all({ base: dn, scope: 'base', attrs, controls }))[0] ?? null; } catch (e) { if (e instanceof LdapError && e.code === 32) return null; throw e; }
  }
  async add(dn: string, attrs: Record<string, (string | Buffer)[]>, controls?: Control[]): Promise<void> {
    await this.must(w => w.seq(x => { x.str(dn); x.seq(y => { for (const [k, v] of Object.entries(attrs)) if (v.length) y.seq(z => { z.str(k); z.seq(s => v.forEach(i => s.str(i)), 0x31); }); }); }, 0x68), controls);
  }
  async modify(dn: string, mods: Mod[], controls?: Control[]): Promise<void> {
    await this.must(w => w.seq(x => { x.str(dn); x.seq(y => mods.forEach(m => y.seq(z => { z.int({ add: 0, delete: 1, replace: 2 }[m.op], 0x0a); z.seq(a => { a.str(m.attr); a.seq(s => m.values.forEach(v => s.str(v)), 0x31); }); }))); }, 0x66), controls);
  }
  async delete(dn: string, tree = false): Promise<void> { await this.must(w => w.str(dn, 0x4a), tree ? [{ oid: OID.treeDelete, critical: true }] : undefined); }
  async rename(dn: string, rdn: string, parent?: string): Promise<void> { await this.must(w => w.seq(x => { x.str(dn); x.str(rdn); x.bool(true); if (parent !== undefined) x.str(parent, 0x80); }, 0x6c)); }
  async extended(oid: string, value?: Buffer): Promise<Buffer | undefined> { return (await this.must(w => w.seq(x => { x.str(oid, 0x80); if (value) x.str(value, 0x81); }, 0x77))).value; }
  /** Password change for servers other than Active Directory (RFC 3062). */
  async setPassword(dn: string, password: string): Promise<void> { await this.extended(OID.passwd, new Writer().seq(w => { w.str(dn, 0x80); w.str(password, 0x82); }).done()); }
}
const direct = (s: Sealer): Pick<SignIn, 'wrap' | 'unwrap'> => ({ wrap: (b, f) => f(s.wrap(b)), unwrap: (b, f) => f(s.unwrap(b)) });
/** What identifies the server certificate inside a sign-in (RFC 5929): its hash with the algorithm it was signed with, SHA-256 at least. */
export function endPoint(cert: Buffer): Buffer {
  const r = new Reader(cert).seq(); r.next();
  const alg = r.next().body.toString('hex');
  const hash = /2a864886f70d01010c|2a8648ce3d040303|608648016503040202/.test(alg) ? 'sha384' : /2a864886f70d01010d|2a8648ce3d040304|608648016503040203/.test(alg) ? 'sha512' : 'sha256';
  return Buffer.concat([Buffer.from('tls-server-end-point:'), createHash(hash).update(cert).digest()]);
}
function expected(b: Buffer): number {
  if (b.length < 6) return 0;
  const l = b[1]!; if (l < 128) return 2 + l;
  const n = l & 127; return b.length < 2 + n ? 0 : 2 + n + b.readUIntBE(2, n);
}
function tcp(host: string, port: number, timeout: number): Promise<net.Socket> {
  return new Promise((ok, no) => {
    const s = net.connect({ host, port });
    const t = setTimeout(() => { s.destroy(); no(new Error(`Timed out connecting to ${host}`)); }, timeout);
    s.once('connect', () => { clearTimeout(t); s.removeAllListeners('error'); ok(s); });
    s.once('error', e => { clearTimeout(t); no(e); });
  });
}
