import { spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SignIn } from '../ldap/client.ts';

/** The account to use. Without one, whoever signed in to this Windows. */
export interface Who { username: string; password: string }
interface Wait { rows?: (b: Buffer) => void; ok: (b: Buffer) => void; no: (e: Error) => void }
type Reply = (b: Buffer | null, e?: Error) => void;
const OP = { hello: 0, signIn: 1, wrap: 2, unwrap: 3, free: 4, open: 5, events: 6, protect: 7, end: 8, stop: 8, error: 9 } as const;

const field = (x: string | Buffer): Buffer => { const b = Buffer.from(x as string), h = Buffer.alloc(4); h.writeUInt32LE(b.length); return Buffer.concat([h, b]); };
const fields = (b: Buffer): Buffer[] => { const out: Buffer[] = []; for (let i = 0; i + 4 <= b.length;) { const n = b.readUInt32LE(i); out.push(b.subarray(i + 4, i + 4 + n)); i += 4 + n; } return out; };
/** DOMAIN\user apart; a name with an at sign goes whole. */
const account = (w?: Who): [string, string, string] => { if (!w) return ['', '', '']; const i = w.username.indexOf('\\'); return i < 0 ? [w.username, '', w.password] : [w.username.slice(i + 1), w.username.slice(0, i), w.password]; };

/** The part of the app that only exists on Windows. It starts the first time something needs it. */
export class WinHost {
  private child?: ChildProcess; private starting?: Promise<ChildProcess>; private rest: Buffer = Buffer.alloc(0); private last = 0;
  private waiting = new Map<number, Wait>(); private lanes = new Map<number, Reply[]>();
  /** DOMAIN\user of the session of Windows. */
  user = '';
  static get available(): boolean { return process.platform === 'win32'; }

  private start(): Promise<ChildProcess> {
    if (this.child) return Promise.resolve(this.child);
    this.starting ??= this.launch().finally(() => { this.starting = undefined; });
    return this.starting;
  }
  private async launch(): Promise<ChildProcess> {
    if (!WinHost.available) throw new Error('This only works on Windows');
    // Loaded only here, so that nothing of this is read on other systems.
    const { default: source } = await import('./host.cs');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onering-win-')), file = path.join(dir, 'host.ps1');
    await fs.writeFile(file, `\uFEFF$ErrorActionPreference = 'Stop'\r\nAdd-Type -ReferencedAssemblies System.Core -TypeDefinition @'\r\n${source.replace(/\r?\n/g, '\r\n')}\r\n'@\r\n[OneRing.Host]::Run()\r\n`, { mode: 0o600 });
    const shell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const c = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, stdio: 'pipe' });
    let err = ''; c.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-2000); }); c.stdin.on('error', () => {});
    return new Promise((ok, no) => {
      const late = setTimeout(() => c.kill(), 60000), gone = (e: Error) => { clearTimeout(late); void fs.rm(dir, { recursive: true, force: true }).catch(() => {}); no(e); if (this.child === c || !this.child) this.fall(e); };
      this.rest = Buffer.alloc(0);
      c.once('error', gone);
      c.once('close', () => gone(/language mode|lenguaje/i.test(err) ? readable('ConstrainedLanguage') : new Error(`The Windows helper stopped${err.trim() ? `: ${err.trim().split(/\r?\n/)[0]}` : ''}`)));
      c.stdout.on('data', (d: Buffer) => this.feed(d, name => { clearTimeout(late); this.child = c; this.user = name; void fs.rm(dir, { recursive: true, force: true }).catch(() => {}); ok(c); }));
    });
  }
  private fall(e: Error): void {
    this.child = undefined; this.rest = Buffer.alloc(0);
    const w = [...this.waiting.values()], l = [...this.lanes.values()].flat(); this.waiting.clear(); this.lanes.clear();
    for (const x of w) x.no(e); for (const x of l) x(null, e);
  }
  close(): void { this.child?.stdin?.end(); }

  private feed(d: Buffer, hello: (user: string) => void): void {
    let b = this.rest.length ? Buffer.concat([this.rest, d]) : d;
    while (b.length >= 4) {
      const n = b.readUInt32LE(0); if (b.length < 4 + n) break;
      const op = b[4]!, id = b.readInt32LE(5), body = Buffer.from(b.subarray(9, 4 + n)); b = b.subarray(4 + n);
      if (op === OP.hello) { hello(body.toString()); continue; }
      const w = this.waiting.get(id), lane = this.lanes.get(id);
      if (op === OP.wrap || op === OP.unwrap) lane?.shift()?.(body);
      else if (op === OP.events) w?.rows?.(body);
      else if (op === OP.error && !w) lane?.shift()?.(null, readable(body.toString()));
      else if (w) { this.waiting.delete(id); if (op === OP.error) w.no(readable(body.toString())); else w.ok(body); }
    }
    this.rest = Buffer.from(b);
  }
  private post(c: ChildProcess, op: number, id: number, body: Buffer): void { const h = Buffer.alloc(9); h.writeUInt32LE(body.length + 5); h[4] = op; h.writeInt32LE(id, 5); c.stdin!.write(Buffer.concat([h, body])); }
  private async ask(op: number, body: Buffer, o: { id?: number; rows?: Wait['rows']; signal?: AbortSignal } = {}): Promise<Buffer> {
    const c = await this.start(), id = o.id ?? ++this.last;
    return new Promise((ok, no) => {
      const stop = () => { if (this.waiting.delete(id)) { this.post(c, OP.stop, id, Buffer.alloc(0)); no(new Error('CANCELLED')); } };
      if (o.signal?.aborted) { no(new Error('CANCELLED')); return; }
      const end = () => o.signal?.removeEventListener('abort', stop); o.signal?.addEventListener('abort', stop, { once: true });
      this.waiting.set(id, { rows: o.rows, ok: b => { end(); ok(b); }, no: e => { end(); no(e); } }); this.post(c, op, id, body);
    });
  }

  /** Starts a sign-in to one server. `binding` is what ties it to the certificate of the connection. */
  async session(spn: string, who: Who | undefined, seal: boolean, binding: Buffer = Buffer.alloc(0)): Promise<WinSession> {
    await this.start(); const id = ++this.last, c = this.child!;
    let pkg = '';
    return {
      get pkg() { return pkg; },
      step: async token => { const [done, out, name] = fields(await this.ask(OP.signIn, Buffer.concat([spn, ...account(who), binding, seal ? '1' : '0', token].map(field)), { id })); pkg = name!.toString(); return { done: done![0] === 1, token: out! }; },
      wrap: (b, f) => { this.lane(id).push(f); this.post(c, OP.wrap, id, b); },
      unwrap: (b, f) => { this.lane(id).push(f); this.post(c, OP.unwrap, id, b); },
      free: () => { this.lanes.delete(id); if (this.child === c) this.post(c, OP.free, id, Buffer.alloc(0)); },
    };
  }
  private lane(id: number): Reply[] { let l = this.lanes.get(id); if (!l) { l = []; this.lanes.set(id, l); } return l; }

  /** Opens something the domain encrypted for certain people. */
  unprotect(blob: Buffer, who?: Who): Promise<Buffer> { return this.ask(OP.open, Buffer.concat([blob, ...account(who)].map(field))); }
  protect(rule: string, data: Buffer): Promise<Buffer> { return this.ask(OP.protect, Buffer.concat([rule, data].map(field))); }
  /** Reads the security log of one server, newest first unless `old`. Returns true when there were more than `max`. */
  async events(server: string, query: string, max: number, who: Who | undefined, row: (xml: string) => void, signal?: AbortSignal, old = false): Promise<boolean> {
    return (await this.ask(OP.events, Buffer.concat([server, ...account(who), query, String(max), old ? '1' : ''].map(field)), { rows: b => row(b.toString()), signal })).toString() === 'LIMIT';
  }
}
/** `pkg` says what Windows chose: Kerberos or NTLM. */
export interface WinSession extends SignIn { readonly pkg: string }

/** The numbers of Windows, in words that say what to do. */
const CODES: Record<string, string> = {
  '8009030c': 'Windows did not accept the sign-in: check the account', '8009030e': 'There is no Windows session that this domain accepts. Sign in to Windows with an account of the domain, or use a user name and password', '80090303': 'Windows does not know this server name in the domain. Use the full name of the controller, not its address', '80090311': 'Windows could not reach a domain controller to sign in', '80090322': 'The server is registered under another name. Use its full name', '80090346': 'The certificate of the connection does not match the sign-in',
  '80090034': 'Your account is not one of those allowed to decrypt this password', '80070005': 'Your account is not one of those allowed to decrypt this password', '8009002c': 'Your account is not one of those allowed to decrypt this password',
};
function readable(t: string): Error {
  const m = /^(SSPI|NCRYPT|LOGON) 0x([0-9a-f]{8})$/.exec(t); if (m) return new Error(CODES[m[2]!] ? `${CODES[m[2]!]} (${m[2]})` : (m[1] === 'NCRYPT' ? `This password could not be decrypted (${m[2]})` : `Windows answered ${m[2]}`));
  if (/ConstrainedLanguage|language mode|modo de lenguaje/i.test(t)) return new Error('This computer does not let this app use its own functions of Windows');
  if (/UnauthorizedAccess/.test(t)) return new Error('Your account cannot read the security log of the controller. Add it to the group Event Log Readers');
  if (/EventLogException|RPC/.test(t)) return new Error(`The security log could not be read: ${t.replace(/^\w+: /, '')}`);
  return new Error(t.replace(/^\w*Exception: /, ''));
}
