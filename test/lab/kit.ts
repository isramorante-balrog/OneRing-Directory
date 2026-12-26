import { WinHost } from '../../src/main/win/index.ts';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Audit } from '../../src/main/audit.ts';
import { Directory, type Host } from '../../src/main/directory.ts';
import { Plans } from '../../src/main/plans.ts';
import { Sets } from '../../src/main/sets.ts';
import { DEFAULT_SETTINGS, newConn, type Conn, type RunOpts } from '../../src/shared/types.ts';

export const PW = 'Anillo-Unico-1', R = 'DC=rivendell,DC=test', GO = 'DC=gondor,DC=test', S = 'dc=shire,dc=test';
/** The first domain is Samba, or a real Windows Server when LAB_AD has its address. */
export const AD = process.env.LAB_AD ?? '10.77.0.2';
export const conns = {
  riv: newConn({ id: 'riv', name: 'Rivendell', hosts: [AD], security: 'ldaps', username: 'administrator@rivendell.test', password: PW, env: 'test' }),
  gon: newConn({ id: 'gon', name: 'Gondor', hosts: ['10.77.0.3'], security: 'sealed', username: 'GONDOR\\administrator', password: PW, env: 'test' }),
  shire: newConn({ id: 'shire', name: 'Shire', hosts: ['127.0.0.1'], port: 3890, security: 'plain', username: 'cn=admin,dc=shire,dc=test', password: PW, env: 'dev' }),
} satisfies Record<string, Conn>;
export const host: Host = { trusted: () => undefined, askTrust: async () => true, askPassword: async () => null, changed: () => {}, win: new WinHost() };
export const dirs = Object.fromEntries(Object.values(conns).map(c => [c.id, new Directory(c, host)])) as Record<string, Directory>;
export const tmp = mkdtempSync(path.join(os.tmpdir(), 'onering-lab-'));
export const audit = new Audit(path.join(tmp, 'audit.jsonl'));
export const settings = { ...DEFAULT_SETTINGS };
export const sets = new Sets(() => {});
export const plans = new Plans({ dir: id => { const d = dirs[id]; if (!d) throw new Error('no dir'); return d; }, cloud: () => null, canAsk: () => false, claim: async () => {}, finish: async () => {}, audit, folder: path.join(tmp, 'manifests'), changed: () => {}, settings: () => settings, es: () => true });
export const OPTS: RunOpts = { batch: 1000, delay: 0, parallel: 8, stopAfter: 0, reason: 'CHG-1' };

let failed = 0;
export const eq = (a: unknown, b: unknown, what = '') => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${what} expected ${y}, got ${x?.slice(0, 400)}`); };
export const ok = (v: unknown, what: string) => { if (!v) throw new Error(what); };
export const step = async (name: string, f: () => Promise<unknown>) => { const t = Date.now(); try { const r = await f(); console.log(`ok   ${name} (${Date.now() - t} ms)${typeof r === 'string' ? ` ${r}` : ''}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e instanceof Error ? e.stack?.split('\n').slice(0, 5).join('\n     ') : String(e)}`); } };
export const throws = async (f: () => Promise<unknown>, re: RegExp) => { try { await f(); } catch (e) { if (re.test(String(e))) return; throw new Error(`wrong error: ${String(e)}`); } throw new Error(`expected an error like ${re}`); };
export const finish = async () => { for (const d of Object.values(dirs)) await d.close(); console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0); };
