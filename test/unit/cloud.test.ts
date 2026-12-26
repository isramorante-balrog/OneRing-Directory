import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { hasSecret } from '../../src/main/approvals.ts';
import { CLOUD } from '../../src/main/cloud/reports.ts';
import { Engine } from '../../src/main/engine.ts';
import { emptyDoc } from '../../src/main/vault.ts';
import { newConn, newTenant, type Doc, type PlanInfo, type RunOpts, type Tenant } from '../../src/shared/types.ts';
import { fake, type Fake } from '../fake.ts';
import { fakeGraph, SKU, type FakeGraph } from '../graph.ts';

const OPTS: RunOpts = { batch: 100, delay: 0, parallel: 4, stopAfter: 0, reason: 'CHG-1' }, tmp = mkdtempSync(path.join(os.tmpdir(), 'onering-cloud-')), made: Engine[] = []; let g: FakeGraph, l: Fake;
function engine(name: string, fill: (d: Doc) => void): { e: Engine; doc: Doc } {
  const doc = emptyDoc(); doc.settings.myName = name; doc.settings.requireReason = false; fill(doc); const dir = mkdtempSync(path.join(tmp, 'e-'));
  const e = new Engine({ doc: () => doc, ask: async () => null, trust: async () => {}, tell: () => {}, pdf: async b => b, manifests: dir, data: dir, version: '0', fetch: (u, i) => fetch(u, i), commit: async () => {}, news: () => {}, userName: () => name, browse: async u => { await fetch(u); } }); made.push(e); return { e, doc };
}
const tenant = (p: Partial<Tenant> = {}) => newTenant({ id: 'ten', name: 'Demo', tenant: 'demo.test', clientId: 'c', mode: 'app', secret: 'secreto', readOnly: false, ...p });
const run = async (e: Engine, p: PlanInfo): Promise<PlanInfo> => { await e.plans.run(p.id, OPTS); return e.plans.info(p.id)!; };
const id = (n: string) => { const o = [...g.users.values(), ...g.groups.values()].find(x => x['displayName'] === n); if (!o) throw new Error(n); return `${g.users.has(o['id'] as string) ? 'users' : 'groups'}/${String(o['id'])}`; }, of = (dn: string) => g.users.get(dn.split('/')[1]!)!, ref = (n: string) => ({ conn: 'ten', dn: id(n) });
beforeAll(async () => { g = await fakeGraph(); l = await fake(20); process.env.ORD_GRAPH_URL = process.env.ORD_LOGIN_URL = g.url; });
afterAll(async () => { for (const e of made) await e.lock(); g.close(); l.close(); rmSync(tmp, { recursive: true, force: true }); });

test('every cloud report runs, and what Microsoft cannot answer is told', async () => {
  const { e } = engine('A', d => { d.tenants.push(tenant()); }), n: Record<string, number> = {};
  for (const r of CLOUD) { const s = e.sets.get(e.report(r.id, [], {})); await s.done; expect(s.error, r.id).toBeUndefined(); expect(s.note, r.id).toBeUndefined(); n[r.id] = s.rows.length; for (const x of s.rows) expect(x.cells.length, r.id).toBe(s.cols.length); }
  expect(n).toMatchObject({ 'cl-users': 30, 'cl-guests': 1, 'cl-guests-pending': 1, 'cl-inactive': 1, 'cl-never': 0, 'cl-disabled-licensed': 1, 'cl-mfa-admins': 1, 'cl-globals': 2, 'cl-roles-guests': 1, 'cl-groups-empty': 2, 'cl-groups-public': 1, 'cl-devices-stale': 1, 'cl-app-secrets': 1, 'cl-skus': 1, 'cl-use-mail': 1, 'cl-audits': 1 });
  expect(g.leaked).toBe(false); expect(new Set(CLOUD.map(r => r.id)).size).toBe(CLOUD.length);
  const bad = engine('B', d => { d.tenants.push(tenant({ secret: 'otro' })); }).e, s = bad.sets.get(bad.report('cl-users', [], {})); await s.done; expect(s.error).toMatch(/Invalid client secret/); expect(s.error).not.toMatch(/Trace/);
  const pack = await e.pack(['cl-users', 'cl-skus'], [], ['csv'], {}, 'x'); expect(pack.files.map(f => f[0])).toHaveLength(3); expect(JSON.parse(pack.files.at(-1)![1].toString())).toMatchObject({ directories: [{ name: 'Demo' }] });
});
test('a person signs in with their browser and the session is renewed', async () => {
  const { e, doc } = engine('A', d => { d.tenants.push(tenant({ mode: 'user', secret: undefined })); });
  await expect(e.openAny('ten')).rejects.toThrow('SIGN_IN'); expect(await e.signIn('ten')).toMatchObject({ state: 'on', dns: 'demo.test', whoami: 'admin@demo.test' });
  const first = doc.tenants[0]!.refresh; expect(first).toMatch(/^r-/); await e.changedConn('ten'); await e.openAny('ten'); expect(doc.tenants[0]!.refresh).not.toBe(first);
});
test('cloud changes are previewed, applied and undone', async () => {
  const { e } = engine('A', d => { d.tenants.push(tenant()); }), ana = id('Ana Ruiz');
  let p = await e.plans.action({ do: 'disable' }, [ref('Ana Ruiz'), ref('Luis Local'), ref('Dora Baja')]); expect(p).toMatchObject({ ready: 1, skip: 2, prod: true, cloud: true }); expect(of(ana)['accountEnabled']).toBe(true);
  g.busy = 2; p = await run(e, p); expect(p).toMatchObject({ done: 1, error: 0, canUndo: true }); expect(of(ana)['accountEnabled']).toBe(false); await run(e, await e.plans.undo(p.id)); expect(of(ana)['accountEnabled']).toBe(true);
  p = await run(e, await e.plans.action({ do: 'password', mode: 'random', mustChange: true, unlock: false }, [ref('Ana Ruiz')])); const pw = e.plans.passwords(p.id)[0]!; expect(of(ana)['_password']).toBe(pw[3]); expect(pw[2]).toBe('ana@demo.test'); expect(readFileSync(p.manifest!, 'utf8')).not.toContain(pw[3]); expect(e.plans.asPwsh(p.id)).not.toContain(pw[3]);
  p = await run(e, await e.plans.edit(ref('Ana Ruiz'), [{ attr: 'title', values: ['Gerente'] }, { attr: 'telephoneNumber', values: ['555'] }])); expect(of(ana)).toMatchObject({ jobTitle: 'Gerente', businessPhones: ['555'] }); await run(e, await e.plans.undo(p.id)); expect(of(ana)).toMatchObject({ jobTitle: 'Analista', businessPhones: [] });
  await expect(e.plans.edit(ref('Ana Ruiz'), [{ attr: 'proxyAddresses', values: ['x'] }])).rejects.toThrow(/does not let you change/);
  const vac = id('Vacío').split('/')[1]!, set = e.sets.get(e.report('cl-users', [], {})); await set.done; p = await e.plans.action({ do: 'join', groups: [id('Vacío')] }, e.refs({ set: set.id, view: {} })); expect(p.ready).toBe(30); p = await run(e, p); expect(p.done).toBe(30); expect(g.members.get(vac)!.size).toBe(30); await run(e, await e.plans.undo(p.id)); expect(g.members.get(vac)!.size).toBe(0);
  await expect(e.plans.action({ do: 'join', groups: [id('Todos MX')] }, [ref('Ana Ruiz')])).rejects.toThrow(/dynamic/);
  p = await e.plans.action({ do: 'license', add: [SKU], remove: [] }, [ref('Ana Ruiz'), ref('Vera Externa'), ref('Persona 6'), ref('Persona 7'), ref('Persona 8')]); expect(p).toMatchObject({ ready: 2, skip: 2, error: 1 }); p = await run(e, p); expect(p.done).toBe(2); await run(e, await e.plans.undo(p.id)); expect(of(id('Persona 6'))['assignedLicenses']).toEqual([]);
  const before = structuredClone(of(ana)); p = await run(e, await e.plans.action({ do: 'offboard', note: '', licenses: true }, [ref('Ana Ruiz')])); expect(p).toMatchObject({ error: 0, done: 5, skip: 1 }); expect(of(ana)).toMatchObject({ accountEnabled: false, assignedLicenses: [] }); await run(e, await e.plans.undo(p.id)); expect(of(ana)).toMatchObject({ accountEnabled: true, assignedLicenses: before['assignedLicenses'] }); expect(g.members.get(id('Finanzas').split('/')[1]!)!.size).toBe(1);
  p = await run(e, await e.plans.action({ do: 'delete' }, [ref('Persona 9')])); expect(g.deleted.size).toBe(1); await run(e, await e.plans.undo(p.id)); expect(id('Persona 9')).toBeTruthy();
  const o = await e.object(ref('Ana Ruiz')); expect(o).toMatchObject({ kind: 'user', cloud: { synced: false, licenses: [{ name: 'Microsoft 365 E3', byGroup: false }] } }); expect(o.memberOf).toHaveLength(3); expect((await e.find('ana', ['ten']))[0]!.dn).toBe(ana);
  const log = await e.audit.list(0, 500, ''); expect(log.count).toBeGreaterThan(60); expect(await e.audit.verify()).toMatchObject({ ok: true });
});
test('people and groups are created, one by one or from a CSV file', async () => {
  const { e } = engine('A', d => { d.tenants.push(tenant()); }); g.lag = 1;
  let p = await e.plans.csv('ten', '', 'user', [['nombre', 'apellido', 'puesto', 'c'], ['Eva', 'Ñúñez', 'QA', 'MX'], ['Ana', '', '', '']], { mustChange: true, enabled: true, groups: [id('Finanzas')] }); expect(p).toMatchObject({ ready: 1, error: 1, hasPasswords: true });
  p = await run(e, p); expect(p.done).toBe(1); const eva = id('Eva Ñúñez'); expect(of(eva)).toMatchObject({ userPrincipalName: 'eva.nunez@demo.test', jobTitle: 'QA', usageLocation: 'MX' }); expect(g.members.get(id('Finanzas').split('/')[1]!)!.has(eva.split('/')[1]!)).toBe(true); expect(e.plans.passwords(p.id)[0]![3]).toHaveLength(16);
  await run(e, await e.plans.undo(p.id)); expect(() => id('Eva Ñúñez')).toThrow(); g.lag = 0;
  p = await run(e, await e.plans.create([{ kind: 'group', conn: 'ten', ou: '', attrs: { displayName: 'Equipo Sur' }, groupType: 365 }])); expect(p.done).toBe(1); expect([...g.groups.values()].find(x => x['displayName'] === 'Equipo Sur')).toMatchObject({ groupTypes: ['Unified'], mailNickname: 'equipo-sur', visibility: 'Private' });
  p = await run(e, await e.plans.csv('ten', '', 'update', [['userPrincipalName', 'department'], ['ana@demo.test', 'Legal'], ['nadie@demo.test', 'X'], ['ivan@demo.test', '<vaciar>']], { mustChange: false, enabled: true, groups: [] })); expect(p).toMatchObject({ done: 1, skip: 1, error: 1 }); expect(of(id('Ana Ruiz'))['department']).toBe('Legal');
  const ro = engine('A', d => { d.tenants.push(tenant({ readOnly: true })); }).e; await expect(ro.plans.action({ do: 'disable' }, [ref('Ana Ruiz')])).rejects.toThrow(/read-only/);
});
test('another person approves, with their own account, and nobody can cheat', async () => {
  const shared = mkdtempSync(path.join(tmp, 's-')), conn = (id: string, username: string, approve = false) => newConn({ id, name: id, hosts: ['127.0.0.1'], port: l.port, security: 'plain', username, password: 'secreta', approve }), base = 'dc=demo,dc=test', P = (n: number) => `uid=p${n},ou=people,${base}`;
  const a = engine('Ana', d => { d.settings.approvals = shared; d.conns.push(conn('mine', 'cn=ana', true)); }), b = engine('Beto', d => { d.settings.approvals = shared; d.conns.push(conn('theirs', 'cn=beto')); }), twin = engine('Ana 2', d => { d.settings.approvals = shared; d.conns.push(conn('twin', 'cn=ana')); });
  const ask = async (title = 'Jefa') => { const p = await a.e.plans.action({ do: 'set', changes: [{ attr: 'title', mode: 'replace', values: [title] }] }, [{ conn: 'mine', dn: P(1) }, { conn: 'mine', dn: P(2) }]); expect(p).toMatchObject({ locked: true, canAsk: true }); await expect(a.e.plans.run(p.id, OPTS)).rejects.toThrow(/approved by another/); await a.e.askApproval(p.id, 'CHG-9'); return (await a.e.approvals.list())[0]!; };
  const r = await ask(); expect(r).toMatchObject({ mine: true, state: 'pending', ready: 2, reason: 'CHG-9' }); expect((await b.e.approvals.list())[0]).toMatchObject({ mine: false, known: 'new', by: 'Ana' });
  await expect(a.e.review(r.id)).rejects.toThrow(/Another person/); const same = await twin.e.review(r.id); await expect(twin.e.plans.run(same.id, OPTS)).rejects.toThrow(/Another account/);
  const p = await b.e.review(r.id); expect(p).toMatchObject({ ready: 2, conns: ['theirs'], approval: { by: 'Ana', known: 'new' } }); await b.e.plans.run(p.id, OPTS); expect([...l.entries.values()].filter(x => x.a['title']?.[0] === 'Jefa')).toHaveLength(2);
  expect((await a.e.approvals.list())[0]).toMatchObject({ state: 'done', done: 2, error: 0, decidedBy: 'Beto' }); expect((await b.e.audit.list(0, 9, 'Ana')).rows.some(x => x.reason?.includes('Pedido por Ana: CHG-9'))).toBe(true); await expect(twin.e.review(r.id)).rejects.toThrow(/already decided/);
  // The same request cannot be used again by deleting its decision.
  for (const f of ['decision.json', 'result.json']) rmSync(path.join(shared, 'onering-approvals', r.id, f)); b.e.approvals.reset(); expect((await b.e.approvals.list())[0]).toMatchObject({ state: 'invalid', why: 'REUSED' });
  const no = await ask('Otra'); await expect(b.e.reject(no.id, ' ')).rejects.toThrow(/why/); await b.e.reject(no.id, 'Falta el ticket'); expect((await a.e.approvals.list())[0]).toMatchObject({ state: 'rejected', comment: 'Falta el ticket' });
  const gone = await ask('Nadie'); await a.e.withdraw(gone.id); await expect(b.e.review(gone.id)).rejects.toThrow(/already decided/);
  const bad = await ask('Mala'), f = path.join(shared, 'onering-approvals', bad.id, 'request.json'); writeFileSync(f, readFileSync(f, 'utf8').replace('Mala', 'Peor')); b.e.approvals.reset(); expect((await b.e.approvals.list())[0]).toMatchObject({ state: 'invalid' }); await expect(b.e.review(bad.id)).rejects.toThrow(/altered/);
  expect(hasSecret({ kind: 'action', a: { do: 'password', mode: 'same', password: 'x', mustChange: false, unlock: false }, refs: [] })).toBe(true); expect(hasSecret({ kind: 'ldif', conn: '', text: 'dn: x\nuserPassword:: eA==' })).toBe(true); expect(readdirSync(path.join(shared, 'onering-approvals'))).toHaveLength(4);
});
