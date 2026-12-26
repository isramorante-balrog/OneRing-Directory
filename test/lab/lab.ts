// The engine against real directory servers. Start them first: sudo test/lab/lab.sh up
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import type { Action, NewObject, PlanInfo } from '../../src/shared/types.ts';
import { deletedControl, Directory } from '../../src/main/directory.ts';
import { checkup, overview } from '../../src/main/health.ts';
import { DEFS as ALL } from '../../src/main/reports/catalog.ts';
import { reportList, runReport } from '../../src/main/reports/engine.ts';
import { toFileTime } from '../../src/main/ad/values.ts';
import { AD, audit, dirs, eq, finish, GO, host, ok, OPTS, plans, R, S, sets, settings, step, throws, tmp } from './kit.ts';

const riv = dirs['riv']!, gon = dirs['gon']!, shire = dirs['shire']!, N = Number(process.env.LAB_USERS ?? 1500), run = Date.now().toString(36).slice(-5);
const T = `OU=T${run},${R}`, P = `OU=People,${T}`, GR = `OU=Groups,${T}`;
const go = async (p: PlanInfo, o = OPTS) => { await plans.run(p.id, o); const i = plans.info(p.id)!; if (i.error) throw new Error(plans.steps(p.id, 0, 3, 'error').steps.map(s => `${s.dn}: ${s.error}`).join('\n')); return i; };
const act = async (a: Action, dns: string[], conn = 'riv') => go(await plans.action(a, dns.map(dn => ({ conn, dn }))));
const report = async (id: string, conn = 'riv', p = {}) => { const s = runReport(sets, id, [dirs[conn]!], p, true, []); await s.done; if (s.error) throw new Error(`${id}: ${s.error}`); if (s.note && !/Este servidor no publica|Este controlador no tiene socios/.test(s.note)) throw new Error(`${id}: ${s.note}`); return s; };
const has = async (id: string, dn: string, yes = true) => { const s = await report(id); eq(s.rows.some(r => r.dn.toLowerCase() === dn.toLowerCase()), yes, `${id} has ${dn}`); return s; };
const user = (sam: string, x: Partial<NewObject> & { a?: Record<string, string> } = {}): NewObject => ({ kind: 'user', conn: 'riv', ou: P, attrs: { givenName: 'Test', sn: sam, cn: sam, sAMAccountName: sam, ...x.a }, enabled: true, mustChange: false, password: 'Hobbiton-2026x', ...x });
const u = (n: string) => `CN=${n}${run},${P}`, g = (n: string) => `CN=${n}${run},${GR}`;

// What only Windows can answer is tested inside Windows, in test/windows/inside.ts.
const DEFS = ALL.filter(d => !d.win);
await step('sign in: LDAPS, sealed NTLM and OpenLDAP', async () => {
  await Promise.all([riv.open(), gon.open(), shire.open()]);
  eq([riv.info.kind, riv.info.netbios, riv.info.dns, gon.info.kind, gon.info.base, shire.info.kind], ['ad', 'RIVENDELL', 'rivendell.test', 'ad', GO, 'ldap']);
});
await step('the first domain also answers sealed on 389 and with StartTLS', async () => {
  for (const [security, username] of [['sealed', 'RIVENDELL\\administrator'], ['starttls', 'administrator@rivendell.test']] as const) { const d = new Directory({ ...riv.conn, id: security, security, username, port: 0 }, host); await d.open(); eq(d.info.netbios, 'RIVENDELL'); ok((await d.all({ base: R, filter: '(objectClass=*)', attrs: ['cn'] })).length > 100, security); await d.close(); }
  return String(riv.root.str('dnsHostName'));
});
await step('OUs, groups and people are created', async () => {
  const ou = (name: string, at: string): NewObject => ({ kind: 'ou', conn: 'riv', ou: at, attrs: { ou: name } });
  await go(await plans.create([ou(`T${run}`, R)])); await go(await plans.create([ou('People', T), ou('Groups', T), ou('Old', T), ou('Empty', T)]));
  await go(await plans.create(['a', 'b', 'c', 'big', 'pagos', 'aprobadores'].map(n => ({ kind: 'group', conn: 'riv', ou: GR, attrs: { cn: n + run } }))));
  const p = await go(await plans.create([user(`ana${run}`, { a: { department: 'IT', mail: `ana${run}@rivendell.test`, employeeID: `E${run}` }, groups: [g('a')] }), user(`beto${run}`, { a: { employeeID: `E${run}`, description: 'pass: Secreta1' } }), user(`caro${run}`, { password: undefined }), user(`dani, "x" ${run}`, { a: { sAMAccountName: `dani${run}` } }), user(`eva${run}`, { enabled: false })]));
  eq(p.done, 5); eq(p.hasPasswords, true); eq(plans.passwords(p.id).length, 5);
  const o = (await riv.read(u('ana'), ['userAccountControl', 'memberOf', 'displayName']))!; eq([o.num('userAccountControl'), o.list('memberOf'), o.str('displayName')], [512, [g('a')], `ana${run}`]);
  ok(await riv.read(`CN=dani\\, \\"x\\" ${run},${P}`, ['cn']), 'odd names');
});
await step('the plan warns about repeated, long and misplaced accounts', async () => {
  const p = await plans.create([user(`ana${run}`), user('x'.repeat(21)), user(`z${run}`, { ou: `OU=No,${T}` }), user(`dup${run}`), user(`dup${run}`, { attrs: { cn: 'other', sAMAccountName: `dup${run}` } })]);
  eq([p.error, p.ready], [4, 1]); plans.drop(p.id);
});
await step('made-up names move to a free number, also without accents', async () => {
  const mk = (cn: string, auto: string[]): NewObject => user(`ana${run}`, { attrs: { cn, sAMAccountName: `ana${run}`, userPrincipalName: `ana${run}@rivendell.test` }, auto });
  const all = ['cn', 'sAMAccountName', 'userPrincipalName'], p = await go(await plans.create([mk(`Áná${run}`, all), mk(`ana${run}`, all)])); eq([p.done, p.error], [2, 0]);
  const o = (await riv.read(`CN=ana${run} 3,${P}`, ['sAMAccountName', 'userPrincipalName', 'displayName']))!; eq([o.str('sAMAccountName'), o.str('displayName')], [`ana${run}3`, `ana${run}`]);
  const q = await plans.create([mk(`ana${run}`, []), mk(`new${run}`, ['sAMAccountName'])]); eq([q.error, q.ready], [2, 0]); plans.drop(q.id); await go(await plans.undo(p.id));
});
await step('a password that breaks the policy leaves no half-made account', async () => {
  const p = await plans.create([user(`weak${run}`, { password: 'abc' })]); await plans.run(p.id, OPTS); eq(plans.info(p.id)!.error, 1); eq(await riv.read(u('weak'), ['cn']), null);
});
await step('simulation changes nothing', async () => { const p = await plans.action({ do: 'disable' }, [{ conn: 'riv', dn: u('ana') }]); eq(p.ready, 1); eq((await riv.read(u('ana'), ['userAccountControl']))!.num('userAccountControl'), 512); });
await step('disable, undo, and nothing left to undo', async () => {
  const p = await act({ do: 'disable' }, [u('ana'), u('beto')]); await has('users-disabled', u('ana'));
  const un = await go(await plans.undo(p.id)); eq(un.done, 2); eq(plans.info(p.id)!.undone, 2); await has('users-disabled', u('ana'), false); await throws(() => plans.undo(p.id), /nothing that can be undone/);
});
await step('attributes: set with patterns, add, remove, clear, undo', async () => {
  const p = await act({ do: 'set', changes: [{ attr: 'title', mode: 'replace', values: ['Guardia %department%'] }, { attr: 'proxyAddresses', mode: 'add', values: ['smtp:uno@x.test', 'smtp:dos@x.test'] }] }, [u('ana')]).catch(e => { if (/undefinedAttributeType|noSuchAttribute/.test(String(e))) return null; throw e; });
  if (!p) await act({ do: 'set', changes: [{ attr: 'title', mode: 'replace', values: ['Guardia %department%'] }] }, [u('ana')]);
  eq((await riv.read(u('ana'), ['title']))!.str('title'), 'Guardia IT');
  await act({ do: 'set', changes: [{ attr: 'otherTelephone', mode: 'add', values: ['1', '2'] }] }, [u('ana')]); const q = await act({ do: 'set', changes: [{ attr: 'otherTelephone', mode: 'remove', values: ['1'] }] }, [u('ana')]); eq((await riv.read(u('ana'), ['otherTelephone']))!.list('otherTelephone'), ['2']);
  await go(await plans.undo(q.id)); eq((await riv.read(u('ana'), ['otherTelephone']))!.list('otherTelephone').sort(), ['1', '2']);
  await act({ do: 'set', changes: [{ attr: 'title', mode: 'clear', values: [] }] }, [u('ana')]); eq((await riv.read(u('ana'), ['title']))!.has('title'), false);
});
await step('a change made by someone else in between is not overwritten', async () => {
  const p = await plans.edit({ conn: 'riv', dn: u('ana') }, [{ attr: 'department', values: ['Ventas'] }]);
  await riv.modify(u('ana'), [{ op: 'replace', attr: 'department', values: ['Legal'] }]); await plans.run(p.id, OPTS); eq(plans.info(p.id)!.error, 1); eq((await riv.read(u('ana'), ['department']))!.str('department'), 'Legal');
});
await step('passwords: random, must change, never expires', async () => {
  const p = await act({ do: 'password', mode: 'random', mustChange: true, unlock: true }, [u('ana')]); const pw = plans.passwords(p.id)[0]![3]!; eq(pw.length, settings.passwordLength); await has('pwd-must-change', u('ana'));
  await act({ do: 'password', mode: 'same', password: 'Mellon-2026-x', mustChange: false, unlock: false }, [u('ana')]);
  const { LdapClient } = await import('../../src/main/ldap/client.ts'); const c = await LdapClient.connect({ host: AD, port: 636, security: 'ldaps', trust: async () => true }); await c.bind(`ana${run}@rivendell.test`, 'Mellon-2026-x'); await c.unbind();
  await act({ do: 'neverExpires', on: true }, [u('ana')]); await has('pwd-never-expires', u('ana')); await act({ do: 'neverExpires', on: false }, [u('ana')]);
  const text = readFileSync(plans.info(p.id)!.manifest!, 'utf8') + readFileSync(path.join(tmp, 'audit.jsonl'), 'utf8') + plans.asLdif(p.id) + plans.asPwsh(p.id); ok(!text.includes(pw) && !text.includes('Mellon'), 'a password was written to disk');
});
await step('groups: join, nested, circular, segregation, leave everything', async () => {
  await act({ do: 'join', groups: [g('b'), g('pagos'), g('aprobadores')] }, [u('ana'), u('beto')]); const again = await plans.action({ do: 'join', groups: [g('b')] }, [{ conn: 'riv', dn: u('ana') }]); eq(again.skip, 1);
  await act({ do: 'join', groups: [g('b')] }, [g('c')]); await act({ do: 'join', groups: [g('c')] }, [g('b')]); const loops = await report('groups-circular'); ok(loops.rows.some(r => String(r.cells[1]).includes(`c${run}`)), 'circular'); await act({ do: 'leave', groups: [g('c')] }, [g('b')]);
  await has('groups-sod', u('ana')); ok((await riv.groupsOf((await riv.read(u('ana')))!, true)).length >= 4, 'nested'); await has('groups-members', u('ana'));
  const moves = await report('chg-membership'); ok(moves.note || moves.rows.some(r => r.dn === u('ana')), 'membership dates');
  const p = await act({ do: 'leaveAll' }, [u('beto')]); eq((await riv.read(u('beto'), ['memberOf']))!.list('memberOf'), []); await go(await plans.undo(p.id)); eq((await riv.read(u('beto'), ['memberOf']))!.list('memberOf').length, 3);
});
await step('privileged access finds nested members', async () => {
  const da = `CN=Domain Admins,CN=Users,${R}`; await act({ do: 'join', groups: [da] }, [g('c')]); await act({ do: 'join', groups: [g('c')] }, [u('caro')]);
  const s = await has('priv-all', u('caro')); ok(String(s.rows.find(r => r.dn === u('caro'))!.cells.at(-1)).includes(`Domain Admins › c${run}`), 'path');
  const ch = await report('priv-changes'); ok(ch.note || ch.rows.some(r => r.dn === g('c')), 'privileged changes'); await act({ do: 'leave', groups: [da] }, [g('c')]);
});
await step('move, rename and undo', async () => {
  const p = await act({ do: 'move', to: `OU=Old,${T}` }, [u('eva')]); ok(await riv.read(`CN=eva${run},OU=Old,${T}`, ['cn']), 'moved'); await go(await plans.undo(p.id)); ok(await riv.read(u('eva'), ['cn']), 'moved back');
  const q = await act({ do: 'rename', name: `Eva, la 2ª ${run}` }, [u('eva')]); await go(await plans.undo(q.id)); ok(await riv.read(u('eva'), ['cn']), 'renamed back');
});
await step('deletion protection', async () => {
  const at = `OU=Empty,${T}`; await has('q-empty-ou', at); await act({ do: 'protect', on: true }, [at]); await has('perm-unprotected', at, false);
  const p = await plans.action({ do: 'delete' }, [{ conn: 'riv', dn: at }]); eq(p.skip, 1); await throws(() => riv.writer().then(c => c.delete(at)), /insufficientAccess|50/);
  const before = (await riv.acl(at, true)).aces.length; await act({ do: 'protect', on: false }, [at]); eq((await riv.acl(at, true)).aces.length, before - 1); await has('perm-unprotected', at);
});
await step('delegation: the help desk can reset passwords there, and nothing else', async () => {
  const at = P, sam = `caro${run}`, sign = async () => { const { LdapClient } = await import('../../src/main/ldap/client.ts'), c = await LdapClient.connect({ host: AD, port: 636, security: 'ldaps', trust: async () => true }); await c.bind(`${sam}@rivendell.test`, 'Mellon-2026-c'); return c; };
  await act({ do: 'password', mode: 'same', password: 'Mellon-2026-c', mustChange: false, unlock: false }, [u('caro')]); await act({ do: 'enable' }, [u('caro')]); const reset = async () => { const { encodePassword } = await import('../../src/main/ad/values.ts'), c = await sign(); try { await c.modify(u('beto'), [{ op: 'replace', attr: 'unicodePwd', values: [encodePassword('Otra-Clave-2026')] }]); } finally { await c.unbind(); } };
  await throws(reset, /insufficientAccess|50/); const before = (await riv.acl(at, true)).aces.length;
  await act({ do: 'join', groups: [g('a')] }, [u('caro')]); const p = await act({ do: 'delegate', to: g('a'), what: ['passwords', 'members'], on: true }, [at]); await reset();
  const c = await sign(); try { await throws(() => c.modify(u('beto'), [{ op: 'replace', attr: 'title', values: ['x'] }]), /insufficientAccess|50/); await throws(() => c.delete(u('beto')), /insufficientAccess|50/); } finally { await c.unbind(); }
  const again = await plans.action({ do: 'delegate', to: g('a'), what: ['passwords'], on: true }, [{ conn: 'riv', dn: at }]); eq(again.skip, 1); ok(plans.asPwsh(p.id).includes('AddAccessRule'), 'script');
  await go(await plans.undo(p.id)); eq((await riv.acl(at, true)).aces.length, before); await throws(reset, /insufficientAccess|50/);
  for (const w of ['unlock', 'enable', 'profile', 'users', 'groups', 'computers', 'gpo'] as const) { const d = await act({ do: 'delegate', to: u('caro'), what: [w], on: true }, [at]); eq(d.done, 1, w); await act({ do: 'delegate', to: u('caro'), what: [w], on: false }, [at]); } eq((await riv.acl(at, true)).aces.length, before); await act({ do: 'leave', groups: [g('a')] }, [u('caro')]);
});
await step('offboard and undo', async () => {
  const p = await act({ do: 'offboard', to: `OU=Old,${T}`, note: 'RH-55' }, [u('beto')]); const o = (await riv.read(`CN=beto${run},OU=Old,${T}`, ['memberOf', 'description', 'userAccountControl']))!; eq([o.list('memberOf').length, o.uac(2)], [0, true]); ok(o.str('description').includes('RH-55'), 'note');
  await go(await plans.undo(p.id)); const b = (await riv.read(u('beto'), ['memberOf', 'userAccountControl', 'description']))!; eq([b.list('memberOf').length, b.uac(2), b.str('description')], [3, false, 'pass: Secreta1']);
});
await step('delete and see it in the recycle bin', async () => {
  await act({ do: 'delete' }, [u('eva')]); eq(await riv.read(u('eva'), ['cn']), null); const s = await report('chg-deleted'), r = s.rows.find(x => String(x.cells[0]) === `eva${run}`); ok(r, 'deleted object');
  ok(await riv.read(r!.dn, ['cn'], [deletedControl]), 'tombstone'); const p = await plans.action({ do: 'restore' }, [{ conn: 'riv', dn: r!.dn }]); eq(p.ready, 1, plans.steps(p.id, 0, 1).steps[0]!.note); await plans.run(p.id, OPTS); const i = plans.info(p.id)!; return i.done ? 'restored' : `restore refused by Samba: ${plans.steps(p.id, 0, 1).steps[0]!.error}`;
});
await step('CSV: create and update', async () => {
  const p = await go(await plans.csv('riv', P, 'user', [['Nombre', 'Apellido', 'Departamento', 'Grupos'], ['José', `Núñez${run}`, 'Finanzas', `a${run}`], ['Ana', `Ruiz${run}`, 'Legal', '']], { mustChange: true, enabled: true, groups: [] }));
  eq(p.done, 2); const o = (await riv.read(`CN=José Núñez${run},${P}`, ['sAMAccountName', 'userPrincipalName', 'memberOf']))!; eq([o.str('sAMAccountName'), o.str('userPrincipalName'), o.list('memberOf').length], [`jnunez${run}`, `jose.nunez${run}@rivendell.test`, 1]);
  const q = await plans.csv('riv', '', 'update', [['sAMAccountName', 'department', 'title'], [`jnunez${run}`, 'Riesgos', ''], [`aruiz${run}`, '<vaciar>', 'Jefa'], ['nadie-asi', 'x', 'y']], { mustChange: false, enabled: true, groups: [] }); eq([q.ready, q.error], [2, 1]); await plans.run(q.id, OPTS); eq((await riv.read(`CN=Ana Ruiz${run},${P}`, ['department', 'title']))!.has('department'), false);
});
await step('LDIF: apply and undo', async () => {
  const p = await go(await plans.ldif('riv', `dn: CN=ldif${run},${P}\nchangetype: add\nobjectClass: contact\ndescription:: ${Buffer.from('ñandú').toString('base64')}\n\ndn: ${u('ana')}\nchangetype: modify\nreplace: title\ntitle: Desde LDIF\n-\n`)); eq(p.done, 2); eq((await riv.read(`CN=ldif${run},${P}`, ['description']))!.str('description'), 'ñandú');
  await go(await plans.undo(p.id)); eq(await riv.read(`CN=ldif${run},${P}`, ['cn']), null); await plans.ldif('riv', plans.asLdif(p.id));
});
await step('a read-only connection refuses everything', async () => { riv.conn.readOnly = true; try { await throws(() => plans.action({ do: 'disable' }, [{ conn: 'riv', dn: u('ana') }]), /read-only/); await throws(() => riv.modify(u('ana'), []), /read-only/); await throws(() => plans.ldif('riv', `dn: ${u('ana')}\nchangetype: delete\n`), /read-only/); } finally { riv.conn.readOnly = false; } });
await step(`${N} accounts at once, with a group of all of them`, async () => {
  const t = Date.now(), big = `OU=Big,${T}`; await go(await plans.create([{ kind: 'ou', conn: 'riv', ou: T, attrs: { ou: 'Big' } }]));
  const p = await go(await plans.create(Array.from({ length: N }, (_x, i) => ({ kind: 'user' as const, conn: 'riv', ou: big, enabled: false, attrs: { cn: `m${run}${i}`, sAMAccountName: `m${run}${i}`, givenName: 'Masa', sn: String(i), department: `D${i % 12}` } }))), { ...OPTS, parallel: 16 }); const made = Date.now() - t;
  const dns = plans.steps(p.id, 0, N).steps.map(s => s.dn); eq(dns.length, N); let k = Date.now(); await act({ do: 'join', groups: [g('big')] }, dns); const joined = Date.now() - k; eq((await riv.read(g('big'), ['member']))!.list('member').length, N);
  k = Date.now(); await act({ do: 'set', changes: [{ attr: 'title', mode: 'replace', values: ['Masa %sn%'] }] }, dns); return `create ${made} ms, join ${joined} ms, edit ${Date.now() - k} ms`;
});
await step('pause and cancel stop a run', async () => {
  const dns = (await riv.all({ base: `OU=Big,${T}`, filter: '(objectClass=user)', attrs: ['cn'] })).map(o => ({ conn: 'riv', dn: o.dn })), p = await plans.action({ do: 'set', changes: [{ attr: 'info', mode: 'replace', values: ['x'] }] }, dns), done = plans.run(p.id, { ...OPTS, parallel: 1, batch: 10 }); await new Promise(r => setTimeout(r, 100)); plans.pause(p.id, true); await new Promise(r => setTimeout(r, 150)); const at = plans.steps(p.id, 0, N, 'done').count; await new Promise(r => setTimeout(r, 200)); eq(plans.steps(p.id, 0, N, 'done').count, at, 'paused'); plans.cancel(p.id); await done; const i = plans.info(p.id)!; eq(i.state, 'cancelled'); ok(i.ready > 0 && i.done > 0, 'partial');
});
await step(`every report runs (${DEFS.length})`, async () => {
  ok(reportList([]).length === DEFS.length && new Set(DEFS.map(d => d.id)).size === DEFS.length, 'ids'); let rows = 0; const bad: string[] = [];
  for (const d of DEFS) try { rows += (await report(d.id)).rows.length; } catch (e) { bad.push(String(e)); } if (bad.length) throw new Error(bad.join('\n')); return `${rows} rows`;
});
await step('reports tell the truth on planted cases', async () => {
  await riv.modify(u('ana'), [{ op: 'replace', attr: 'userAccountControl', values: [String(512 | 32 | 4194304 | 128)] }, { op: 'replace', attr: 'servicePrincipalName', values: [`HTTP/x${run}`] }, { op: 'replace', attr: 'accountExpires', values: [toFileTime(Date.now() - 864e5)] }]); await riv.modify(u('beto'), [{ op: 'replace', attr: 'accountExpires', values: [toFileTime(Date.now() + 5 * 864e5)] }]);
  for (const r of ['sec-asrep', 'sec-kerberoast', 'pwd-reversible', 'pwd-not-required', 'users-expired-enabled', 'svc-all', 'svc-spn', 'q-dup-empid', 'chg-users-new', 'users-no-manager', 'never-logged']) await has(r, r === 'never-logged' ? u('beto') : u('ana')); await has('users-expiring', u('beto')); await has('users-expired', u('beto'), false); await has('sec-password-text', u('beto')); await has('groups-large', g('big'), N >= 500); await has('groups-empty', g('big'), false);
  await act({ do: 'disable' }, [u('ana')]); await has('users-disabled-groups', u('ana')); await has('chg-disabled', u('ana')); await has('groups-disabled-members', u('ana'));
});
await step('several domains in one report', async () => { const s = runReport(sets, 'priv-domain-admins', [riv, gon], {}, false, []); await s.done; eq(new Set(s.rows.map(r => r.conn)).size, 2); const m = runReport(sets, 'priv-all', [riv, shire], {}, false, []); await m.done; ok(m.rows.length && m.note?.includes('Shire'), 'the gap is announced'); });
await step('security review and overview', async () => { const h = await checkup(riv, true); const bad = h.findings.filter(f => f.error); eq(bad.map(f => `${f.id}: ${f.error}`), []); ok(h.findings.find(f => f.id === 'asrep')!.count === 0 && h.findings.find(f => f.id === 'textpwd')!.count > 0 && h.findings.find(f => f.id === 'quota')!.count === 1, 'findings'); const o = await overview(riv); ok(o.counts['users']! > N, 'overview'); return `score ${h.score}`; });
await step('object details', async () => { const t = await riv.children(null); ok(t.length >= 1 && (await riv.children(R)).some(n => n.kind === 'ou'), 'tree'); await riv.meta(u('ana')); ok((await riv.acl(u('ana'), true)).aces.length > 5, 'acl'); ok((await riv.schema()).get('samaccountname')?.single, 'schema'); ok((await riv.allowed(['user'])).may.includes('department'), 'allowed'); });
await step('OpenLDAP: people, groups, passwords, more than its size limit', async () => {
  const ou = `ou=${run},ou=people,${S}`; await go(await plans.create([{ kind: 'ou', conn: 'shire', ou: `ou=people,${S}`, attrs: { ou: run } }]));
  await go(await plans.create(Array.from({ length: 1200 }, (_x, i) => ({ kind: 'user' as const, conn: 'shire', ou, attrs: { uid: `h${run}${i}`, cn: `Hobbit ${i}`, sn: String(i) }, password: i ? undefined : 'Comarca-1' })))); eq((await shire.all({ base: ou, filter: '(objectClass=inetOrgPerson)', attrs: ['uid'] })).length, 1200);
  const one = `uid=h${run}0,${ou}`; await go(await plans.create([{ kind: 'group', conn: 'shire', ou: `ou=groups,${S}`, attrs: { cn: run, member: one } }])); await act({ do: 'join', groups: [`cn=${run},ou=groups,${S}`] }, [`uid=h${run}1,${ou}`], 'shire'); eq((await shire.groupsOf((await shire.read(one))!, false)).length, 1);
  await act({ do: 'set', changes: [{ attr: 'mail', mode: 'replace', values: ['%uid%@shire.test'] }] }, [one], 'shire'); for (const d of DEFS.filter(x => !x.ad)) await report(d.id, 'shire'); ok((await shire.allowed(['inetOrgPerson'])).may.includes('mail'), 'schema'); await overview(shire); const t = await shire.children(null); ok(t[0], 'tree');
});
await step('the log is intact and notices tampering', async () => { const v = await audit.verify(); ok(v.ok && v.checked > N, JSON.stringify(v)); const l = await audit.list(0, 5, `ana${run}`); ok(l.rows.length === 5 && l.rows[0]!.reason === 'CHG-1', 'list'); ok(readdirSync(path.join(tmp, 'manifests')).length > 20, 'manifests'); return `${v.checked} lines`; });
await step('clean up: a whole branch', async () => { const left = await riv.all({ base: T, filter: '(objectClass=*)', attrs: ['cn'] }); const p = await plans.action({ do: 'delete' }, left.map(o => ({ conn: 'riv', dn: o.dn }))); eq(p.skip, 0); await go(p); eq(await riv.read(T, ['cn']), null); return `${p.total} objects`; });
await finish();
