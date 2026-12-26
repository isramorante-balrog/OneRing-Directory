// How long a big change takes against the in-memory directory: npx tsx test/lab/speed.ts 20000
import { WinHost } from '../../src/main/win/index.ts';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Audit } from '../../src/main/audit.ts';
import { Directory } from '../../src/main/directory.ts';
import { Plans } from '../../src/main/plans.ts';
import { DEFAULT_SETTINGS, newConn } from '../../src/shared/types.ts';
import { fake } from '../fake.ts';

const N = Number(process.argv[2] ?? 20000), f = await fake(N), tmp = mkdtempSync(path.join(os.tmpdir(), 'onering-speed-')), audit = new Audit(path.join(tmp, 'audit.jsonl'));
const d = new Directory(newConn({ id: 'd', hosts: ['127.0.0.1'], port: f.port, security: 'plain', username: 'cn=admin', password: 'secreta' }), { trusted: () => undefined, askTrust: async () => true, askPassword: async () => null, changed: () => {}, win: new WinHost() });
const plans = new Plans({ dir: () => d, cloud: () => null, canAsk: () => false, claim: async () => {}, finish: async () => {}, audit, folder: tmp, changed: () => {}, settings: () => DEFAULT_SETTINGS, es: () => false }), T = async <X>(n: string, g: () => Promise<X>): Promise<X> => { const t = Date.now(), r = await g(); console.log(n, Date.now() - t, 'ms'); return r; };
const p = await T('plan', () => plans.action({ do: 'set', changes: [{ attr: 'title', mode: 'replace', values: ['Analyst'] }] }, Array.from({ length: N }, (_x, i) => ({ conn: 'd', dn: `uid=p${i + 1},ou=people,dc=demo,dc=test` }))));
await T('run', () => plans.run(p.id, { batch: 5000, delay: 0, parallel: 16, stopAfter: 0, reason: 'speed' }));
console.log(plans.info(p.id)!.done, await T('verify', () => audit.verify())); process.exit();
