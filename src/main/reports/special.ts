import { deedCells, whoDid, WHO_COLS, type Topic } from '../logs.ts';
import type { Cell, Col, ObjKind } from '../../shared/types.ts';
import { deletedControl, replMeta, sdControl, type Directory } from '../directory.ts';
import { canonical, nameOf, parentDn } from '../ldap/dn.ts';
import { escapeBytes, escapeFilter } from '../ldap/filter.ts';
import { column, needs, type Env } from '../columns.ts';
import { GUID, isAdminSid, isProtected, isRisky, parseSd, rightsOf } from '../ad/sd.ts';
import { fileTime, Obj, sidBytes, sidText, spanDays, UAC } from '../ad/values.ts';
import type { ResultSet } from '../sets.ts';
import { bit, C, G, ON, U, type Def, type P } from './catalog.ts';

export interface Run { dir: Directory; def: Def; p: P; set: ResultSet; es: boolean; env: Env; arg: string; emit(dn: string, kind: ObjKind, off: boolean, cells: Cell[]): void }
interface Special { cols: Col[]; run(x: Run): Promise<void> }
const col = (key: string, es: string, en: string, type: Col['type'] = 'text'): Col => ({ key, es, en, type });
const K = (s: string): Col[] => s.split(' ').map(k => { const { key, es, en, type } = column(k); return { key, es, en, type }; });
const low = (s: string) => s.toLowerCase();
const T = (x: Run, a: string, b: string) => x.es ? a : b;
const base = (x: Run): string => x.dir.info.base!;
const cellsOf = (x: Run, o: Obj, keys: string): Cell[] => keys.split(' ').map(k => column(k).get(o, x.env));
/** Runs the search of the definition and lets `pick` decide what to show. */
async function each(x: Run, extra: string[], f: (o: Obj) => void | Promise<void>, o: { filter?: string; base?: string; controls?: Parameters<Directory['search']>[0]['controls'] } = {}): Promise<void> {
  for await (const page of x.dir.search({ base: o.base ?? base(x), filter: o.filter ?? x.def.filter(x.p), attrs: ['objectClass', 'userAccountControl', ...extra], signal: x.set.abort.signal, controls: o.controls })) { for (const e of page) await f(e); x.set.tell(); }
}
const need = (keys: string) => needs(keys.split(' ').map(column));

/* ---------- privileged groups ---------- */
const ADMIN_RIDS = ['512', '518', '519', '520', 'b544', 'b548', 'b549', 'b550', 'b551'];
async function findGroup(x: Run, ref: string): Promise<Obj | null> {
  if (ref[0] === 'n') return (await x.dir.all({ base: base(x), filter: `(&${G}(sAMAccountName=${escapeFilter(ref.slice(1))}))`, attrs: ['objectSid', 'member', 'name'], limit: 1 }))[0] ?? null;
  const sid = ref[0] === 'b' ? `S-1-5-32-${ref.slice(1)}` : `${x.dir.info.sid}-${ref}`;
  return (await x.dir.all({ base: base(x), filter: `(objectSid=${escapeBytes(sidBytes(sid))})`, attrs: ['objectSid', 'member', 'name'], limit: 1 }))[0] ?? null;
}
interface Leaf { o: Obj; path: string[] }
/** Walks a group down to the people in it, remembering how each one got there. */
export async function expand(x: Pick<Run, 'dir'> & { set: { abort: AbortController } }, group: Obj, attrs: string[]): Promise<Leaf[]> {
  const out: Leaf[] = [], seen = new Set<string>([low(group.dn)]);
  let level: { dn: string; path: string[]; members: string[]; rid?: string }[] = [{ dn: group.dn, path: [nameOf(group.dn)], members: group.list('member'), rid: group.sid().split('-').at(-1) }];
  while (level.length) {
    const next: typeof level = [];
    for (const g of level) {
      const got = await x.dir.readMany(g.members, ['member', 'objectSid', ...attrs], x.set.abort.signal);
      const list = [...got.values()];
      // Accounts that have the group as primary do not appear in "member".
      if (g.rid && x.dir.info.sid) list.push(...await x.dir.all({ base: x.dir.info.base!, filter: `(primaryGroupID=${g.rid})`, attrs: ['objectClass', ...attrs], signal: x.set.abort.signal }));
      for (const o of list) {
        if (o.kind === 'group') { if (!seen.has(low(o.dn))) { seen.add(low(o.dn)); next.push({ dn: o.dn, path: [...g.path, nameOf(o.dn)], members: o.list('member'), rid: o.sid().split('-').at(-1) }); } }
        else out.push({ o, path: g.path });
      }
    }
    level = next;
  }
  return out;
}
async function privileged(x: Run, attrs: string[], refs = ADMIN_RIDS): Promise<Map<string, { o: Obj; via: Leaf[]; groups: Set<string> }>> {
  const m = new Map<string, { o: Obj; via: Leaf[]; groups: Set<string> }>();
  for (const r of refs) {
    const g = await findGroup(x, r); if (!g) continue;
    for (const l of await expand(x, g, attrs)) { const k = low(l.o.dn), e = m.get(k) ?? { o: l.o, via: [], groups: new Set<string>() }; e.via.push(l); e.groups.add(nameOf(g.dn)); m.set(k, e); }
  }
  return m;
}
const PRIV = 'name sam kind enabled lastLogon pwdSet pwdAge neverExpires';
const groupCols = [...K(PRIV), col('group', 'Grupo privilegiado', 'Privileged group'), col('path', 'Llega por', 'Through')];

/* ---------- duplicates ---------- */
const NICE: Record<string, [string, string, string]> = { serviceprincipalname: ['spnValue', 'SPN repetido', 'Duplicate SPN'], mail: ['mailValue', 'Correo', 'Email'], proxyaddresses: ['proxyValue', 'Dirección', 'Address'], userprincipalname: ['upnValue', 'UPN', 'UPN'], displayname: ['nameValue', 'Nombre', 'Name'], employeeid: ['idValue', 'Núm. de empleado', 'Employee ID'], uidnumber: ['uidValue', 'uidNumber', 'uidNumber'] };

/* ---------- permissions ---------- */
const ACL = [col('object', 'Objeto', 'Object'), col('kind', 'Tipo', 'Type'), col('who', 'Quién', 'Who'), col('rights', 'Permiso', 'Right', 'list'), col('applies', 'Se aplica a', 'Applies to'), col('risky', 'De alto riesgo', 'High risk', 'bool'), col('where', 'Ubicación', 'Location')];

/** Gives the date each member was added or removed. Only the server keeps this, in its replication data. */
function memberMoves(o: Obj, from: number): { dn: string; at: number; added: boolean }[] {
  return replMeta(o.list('msDS-ReplValueMetaData'), 'DS_REPL_VALUE_META_DATA').filter(m => low(m['pszAttributeName'] ?? '') === 'member').flatMap(m => {
    const del = Date.parse(m['ftimeDeleted'] ?? ''), made = Date.parse(m['ftimeCreated'] ?? ''), gone = del > 0, at = gone ? del : Date.parse(m['ftimeLastOriginatingChange'] ?? '') || made;
    return at >= from ? [{ dn: m['pszObjectDn'] ?? '', at, added: !gone }] : [];
  });
}
/** Some servers, such as Samba, do not publish these dates. Silence would look like "no changes". */
function noDates(x: Run, o: Obj): void { if (o.has('member') && !o.has('msDS-ReplValueMetaData')) x.set.note = T(x, 'Este servidor no publica las fechas de los cambios en grupos, así que el reporte puede estar incompleto.', 'This server does not publish the dates of group changes, so the report may be incomplete.'); }
const MOVES = [col('at', 'Fecha', 'Date', 'date'), col('what', 'Movimiento', 'Movement'), col('member', 'Miembro', 'Member', 'dn'), col('group', 'Grupo', 'Group'), col('where', 'Ubicación del grupo', 'Group location')];

/* ---------- group policy ---------- */
interface Link { ou: string; gpo: string; order: number; enforced: boolean; disabled: boolean }
async function links(x: Run): Promise<Link[]> {
  const out: Link[] = [];
  const read = (o: Obj) => { const l = [...o.str('gPLink').matchAll(/\[LDAP:\/\/([^;\]]+);(\d+)\]/gi)]; l.forEach((m, i) => out.push({ ou: o.dn, gpo: m[1]!, order: l.length - i, enforced: (Number(m[2]) & 2) !== 0, disabled: (Number(m[2]) & 1) !== 0 })); };
  await each(x, ['gPLink'], read, { filter: '(gPLink=*)' });
  if (x.dir.info.config) await each(x, ['gPLink'], read, { filter: '(gPLink=*)', base: `CN=Sites,${x.dir.info.config}` }).catch(() => {});
  return out;
}
const SOD: [RegExp, RegExp, string, string][] = [
  [/pago|payment|payable|cxp/i, /aprob|approv|autoriz/i, 'Pagar y aprobar', 'Pay and approve'], [/desarroll|develop|\bdev\b|dev[-_]/i, /produc|\bprod\b|[-_]prod/i, 'Desarrollo y producción', 'Development and production'],
  [/compra|purchas|procure/i, /tesorer|treasur|pago|payment/i, 'Compras y tesorería', 'Purchasing and treasury'], [/nomina|nómina|payroll/i, /rrhh|recursos.?humanos|\bhr\b|human.?resour/i, 'Nómina y recursos humanos', 'Payroll and human resources'],
  [/audit/i, /admin|operador|operator/i, 'Auditoría y administración', 'Audit and administration'], [/\bqa\b|calidad|quality/i, /manufact|producci[oó]n|lote|batch/i, 'Calidad y manufactura', 'Quality and manufacturing'],
];

export const SPECIAL: Record<string, Special> = {
  locked: { cols: K('name sam lockedAt badPwd badPwdAt dept ou'), async run(x) {
    const d = await x.dir.read(base(x), ['lockoutDuration']), min = spanDays(d?.str('lockoutDuration') ?? '');
    // The mark stays after the lock ends by itself, so the duration of the policy is applied here.
    await each(x, need('name sam lockedAt badPwd badPwdAt dept ou'), o => { const t = o.time('lockoutTime'); if (t && (min === null || t + min * 864e5 > x.env.now)) x.emit(o.dn, o.kind, o.disabled, cellsOf(x, o, 'name sam lockedAt badPwd badPwdAt dept ou')); });
  } },
  managerOff: { cols: K('name sam manager dept title ou'), run: x => pointsToDisabled(x, 'manager', 'name sam manager dept title ou') },
  ownerOff: { cols: K('cn managedBy members desc ou'), run: x => pointsToDisabled(x, 'managedBy', 'cn managedBy members desc ou') },
  defaultUsers: { cols: K('name sam enabled created lastLogon'), run: x => each(x, need('name sam enabled created lastLogon'), o => { if (!/true/i.test(o.str('isCriticalSystemObject'))) x.emit(o.dn, o.kind, o.disabled, cellsOf(x, o, 'name sam enabled created lastLogon')); }, { base: `CN=Users,${base(x)}` }) },
  defaultComputers: { cols: K('cn os created lastLogon'), run: x => each(x, need('cn os created lastLogon'), o => x.emit(o.dn, o.kind, o.disabled, cellsOf(x, o, 'cn os created lastLogon')), { base: `CN=Computers,${base(x)}` }) },
  realLogon: { cols: [...K('name sam'), col('real', 'Último inicio de sesión real', 'Real last logon', 'date'), col('dc', 'Controlador', 'Domain controller'), col('days', 'Días sin iniciar sesión', 'Days since logon', 'number'), ...K('dept ou')], async run(x) {
    const seen = new Map<string, { t: number; dc: string }>(), failed: string[] = [], dcs = await x.dir.domainControllers();
    await Promise.all(dcs.map(async d => {
      try { const c = dcs.length === 1 ? null : await x.dir.dial(d.host, 8000);
        const read = (o: Obj) => { const t = fileTime(o.str('lastLogon')) ?? 0, k = low(o.dn), was = seen.get(k); if (t && (!was || was.t < t)) seen.set(k, { t, dc: d.host }); };
        if (!c) await each(x, ['lastLogon'], read);
        else try { for await (const p of c.search({ base: base(x), filter: x.def.filter(x.p), attrs: ['lastLogon'], signal: x.set.abort.signal })) for (const e of p) read(new Obj(e)); } finally { void c.unbind(); }
      } catch (e) { x.set.check(); failed.push(`${d.host}: ${e instanceof Error ? e.message : String(e)}`); }
    }));
    // A partial answer would look like an inactive account, so it is always announced.
    if (failed.length) x.set.note = `${T(x, 'Faltan controladores, así que alguna fecha puede ser más reciente', 'Some controllers did not answer, so a date may be more recent')}: ${failed.join('; ')}`;
    await each(x, need('name sam dept ou'), o => { const r = seen.get(low(o.dn)), t = Math.max(r?.t ?? 0, 0); x.emit(o.dn, o.kind, o.disabled, [...cellsOf(x, o, 'name sam'), t || null, r?.dc ?? null, t ? Math.floor((x.env.now - t) / 864e5) : null, ...cellsOf(x, o, 'dept ou')]); });
  } },
  policies: { cols: [col('name', 'Directiva', 'Policy'), col('prec', 'Precedencia', 'Precedence', 'number'), col('min', 'Longitud mínima', 'Minimum length', 'number'), col('hist', 'Historial', 'History', 'number'), col('max', 'Vigencia máxima (días)', 'Maximum age (days)', 'number'), col('minage', 'Vigencia mínima (días)', 'Minimum age (days)', 'number'), col('complex', 'Complejidad', 'Complexity', 'bool'), col('rev', 'Cifrado reversible', 'Reversible encryption', 'bool'), col('lock', 'Intentos antes de bloquear', 'Attempts before lockout', 'number'), col('dur', 'Bloqueo (minutos)', 'Lockout (minutes)', 'number'), col('applies', 'Se aplica a', 'Applies to', 'dns')], async run(x) {
    const mins = (v: string) => { const d = spanDays(v); return d === null ? null : Math.round(d * 1440); }, dd = (v: string) => { const d = spanDays(v); return d === null ? null : +d.toFixed(1); };
    const d = await x.dir.read(base(x), ['minPwdLength', 'pwdHistoryLength', 'maxPwdAge', 'minPwdAge', 'pwdProperties', 'lockoutThreshold', 'lockoutDuration']);
    if (d) x.emit(d.dn, 'domain', false, [T(x, 'Directiva del dominio', 'Domain policy'), null, d.num('minPwdLength'), d.num('pwdHistoryLength'), dd(d.str('maxPwdAge')), dd(d.str('minPwdAge')), (d.num('pwdProperties') & 1) !== 0, (d.num('pwdProperties') & 16) !== 0, d.num('lockoutThreshold'), mins(d.str('lockoutDuration')), [base(x)]]);
    await each(x, ['msDS-*', 'cn', 'msDS-PasswordSettingsPrecedence', 'msDS-MinimumPasswordLength', 'msDS-PasswordHistoryLength', 'msDS-MaximumPasswordAge', 'msDS-MinimumPasswordAge', 'msDS-PasswordComplexityEnabled', 'msDS-PasswordReversibleEncryptionEnabled', 'msDS-LockoutThreshold', 'msDS-LockoutDuration', 'msDS-PSOAppliesTo'].filter(a => !a.includes('*')), o => x.emit(o.dn, 'other', false, [nameOf(o.dn), o.num('msDS-PasswordSettingsPrecedence'), o.num('msDS-MinimumPasswordLength'), o.num('msDS-PasswordHistoryLength'), dd(o.str('msDS-MaximumPasswordAge')), dd(o.str('msDS-MinimumPasswordAge')), /true/i.test(o.str('msDS-PasswordComplexityEnabled')), /true/i.test(o.str('msDS-PasswordReversibleEncryptionEnabled')), o.num('msDS-LockoutThreshold'), mins(o.str('msDS-LockoutDuration')), o.list('msDS-PSOAppliesTo')]), { filter: '(objectClass=msDS-PasswordSettings)' });
  } },
  privileged: { cols: groupCols, async run(x) { for (const { o, via, groups } of (await privileged(x, need(PRIV))).values()) x.emit(o.dn, o.kind, o.disabled, [...cellsOf(x, o, PRIV), [...groups].join('; '), via.map(v => v.path.join(' › ')).join('; ')]); } },
  group: { cols: groupCols, async run(x) { for (const r of x.arg.split(',')) { const g = await findGroup(x, r); if (g) for (const l of await expand(x, g, need(PRIV))) x.emit(l.o.dn, l.o.kind, l.o.disabled, [...cellsOf(x, l.o, PRIV), nameOf(g.dn), l.path.join(' › ')]); } } },
  notProtected: { cols: groupCols, async run(x) {
    const g = await findGroup(x, '525'), safe = new Set(g ? (await expand(x, g, [])).map(l => low(l.o.dn)) : []);
    for (const { o, via, groups } of (await privileged(x, need(PRIV))).values()) if (o.kind === 'user' && !o.disabled && !safe.has(low(o.dn))) x.emit(o.dn, o.kind, false, [...cellsOf(x, o, PRIV), [...groups].join('; '), via.map(v => v.path.join(' › ')).join('; ')]);
  } },
  orphans: { cols: K('name sam kind enabled changed ou'), async run(x) {
    const now = new Set<string>();
    for (const r of [...ADMIN_RIDS, '516', '521', 'b552']) { const g = await findGroup(x, r); if (!g) continue; now.add(low(g.dn)); for (const l of await expand(x, g, [])) now.add(low(l.o.dn)); for (const n of await nestedGroups(x, g.dn)) now.add(low(n)); }
    await each(x, need('name sam kind enabled changed ou'), o => { if (!now.has(low(o.dn)) && !/^krbtgt/i.test(o.str('sAMAccountName')) && !/true/i.test(o.str('isCriticalSystemObject'))) x.emit(o.dn, o.kind, o.disabled, cellsOf(x, o, 'name sam kind enabled changed ou')); }, { filter: '(&(adminCount=1)(|(objectCategory=person)(objectCategory=group)))' });
  } },
  privChanges: { cols: MOVES, async run(x) {
    const from = x.env.now - (x.p.days ?? 90) * 864e5, done = new Set<string>();
    for (const r of [...ADMIN_RIDS, 'nDnsAdmins']) {
      const g = await findGroup(x, r); if (!g) continue;
      for (const dn of [g.dn, ...await nestedGroups(x, g.dn)]) { if (done.has(low(dn))) continue; done.add(low(dn)); const o = await x.dir.read(dn, ['msDS-ReplValueMetaData', 'member']); if (o) noDates(x, o); if (o) for (const m of memberMoves(o, from)) x.emit(m.dn, 'other', false, [m.at, m.added ? T(x, 'Entró', 'Added') : T(x, 'Salió', 'Removed'), m.dn, nameOf(dn), canonical(parentDn(dn))]); }
    }
  } },
  who: { cols: WHO_COLS, async run(x) {
    const { deeds, notes } = await whoDid(x.dir, x.arg as Topic, x.p.days ?? 7, x.es, { signal: x.set.abort.signal });
    for (const d of deeds) x.emit(d.dn, d.kind, false, deedCells(d)); x.set.note = [x.set.note, ...notes].filter(Boolean).join('\n');
  } },
  memberChanges: { cols: MOVES, async run(x) {
    const from = x.env.now - (x.p.days ?? 30) * 864e5;
    await each(x, ['cn'], async g => { const o = await x.dir.read(g.dn, ['msDS-ReplValueMetaData', 'member']); if (o) noDates(x, o); if (o) for (const m of memberMoves(o, from)) x.emit(m.dn, 'other', false, [m.at, m.added ? T(x, 'Entró', 'Added') : T(x, 'Salió', 'Removed'), m.dn, nameOf(g.dn), canonical(parentDn(g.dn))]); });
  } },
  membership: { cols: [col('group', 'Grupo', 'Group'), col('gtype', 'Tipo de grupo', 'Group type'), ...K('name sam kind enabled title dept lastLogon')], async run(x) {
    // Members are read once and joined here: far quicker than asking group by group.
    const people = new Map<string, { o: Obj; c: Cell[] }>(), keys = 'name sam kind enabled title dept lastLogon';
    await each(x, need(keys), o => { people.set(low(o.dn), { o, c: cellsOf(x, o, keys) }); }, { filter: '(|(objectCategory=person)(objectCategory=computer)(objectCategory=group)(objectClass=msDS-GroupManagedServiceAccount))' });
    await each(x, ['member', 'groupType'], g => { for (const m of g.list('member')) { const e = people.get(low(m)); x.emit(m, e?.o.kind ?? 'other', e?.o.disabled ?? false, [nameOf(g.dn), column('groupType').get(g, x.env), ...(e?.c ?? [nameOf(m), null, 'other', null, null, null, null])]); } }, { filter: `(&${G}(member=*))` });
  } },
  circular: { cols: [col('group', 'Grupo', 'Group'), col('loop', 'Recorrido', 'Path'), col('where', 'Ubicación', 'Location')], async run(x) {
    const edges = new Map<string, string[]>(), real = new Map<string, string>();
    await each(x, ['memberOf'], o => { real.set(low(o.dn), o.dn); edges.set(low(o.dn), o.list('memberOf').map(low)); }, { filter: `(&${G}(memberOf=*))` });
    const state = new Map<string, 1 | 2>(), told = new Set<string>();
    for (const start of edges.keys()) {
      if (state.has(start)) continue;
      const path: string[] = [start], todo: string[][] = [[...edges.get(start)!]]; state.set(start, 1);
      while (path.length) {
        const n = todo.at(-1)!.pop();
        if (n === undefined) { state.set(path.pop()!, 2); todo.pop(); continue; }
        if (state.get(n) === 1) { const loop = path.slice(path.indexOf(n)), key = [...loop].sort().join('|'); if (!told.has(key)) { told.add(key); const dn = real.get(n) ?? n; x.emit(dn, 'group', false, [nameOf(dn), [...loop, n].map(d => nameOf(real.get(d) ?? d)).join(' › '), canonical(parentDn(dn))]); } continue; }
        if (!state.has(n) && edges.has(n)) { state.set(n, 1); path.push(n); todo.push([...edges.get(n)!]); }
      }
    }
  } },
  disabledMembers: { cols: [col('group', 'Grupo', 'Group'), ...K('name sam changed lastLogon manager ou')], run: x => each(x, [...need('name sam changed lastLogon manager ou'), 'memberOf'], o => { for (const g of o.list('memberOf')) x.emit(o.dn, o.kind, true, [nameOf(g), ...cellsOf(x, o, 'name sam changed lastLogon manager ou')]); }, { filter: `(&${U}${bit(2)}(memberOf=*))` }) },
  sod: { cols: [col('rule', 'Conflicto', 'Conflict'), ...K('name sam title dept'), col('a', 'Grupo A', 'Group A', 'list'), col('b', 'Grupo B', 'Group B', 'list')], run: x => each(x, [...need('name sam title dept'), 'memberOf'], o => {
    const g = o.list('memberOf').map(nameOf);
    for (const [a, b, es, en] of SOD) { const l = g.filter(n => a.test(n)), r = g.filter(n => b.test(n) && !l.includes(n)); if (l.length && r.length) x.emit(o.dn, o.kind, o.disabled, [x.es ? es : en, ...cellsOf(x, o, 'name sam title dept'), l, r]); }
  }, { filter: `(&${U}${ON}(memberOf=*))` }) },
  creators: { cols: [col('cn', 'Equipo', 'Computer'), col('creator', 'Lo unió', 'Joined by'), ...K('created os ou')], run: x => each(x, [...need('cn created os ou'), 'mS-DS-CreatorSID'], async o => { const b = o.raw('mS-DS-CreatorSID'); x.emit(o.dn, o.kind, o.disabled, [nameOf(o.dn), b ? await x.dir.sidName(sidText(b), x.es) : null, ...cellsOf(x, o, 'created os ou')]); }) },
  dup: { cols: [], async run(x) {
    const attr = x.arg, keys = x.def.cols.slice(1).join(' '), first = new Map<string, Obj>(), many = new Map<string, { v: string; l: Obj[] }>();
    await each(x, [...need(keys), attr], o => { for (const v of new Set(o.list(attr).map(s => s.trim()).filter(Boolean))) { const k = low(v), d = many.get(k); if (d) { d.l.push(o); continue; } const f = first.get(k); if (f) many.set(k, { v, l: [f, o] }); else first.set(k, o); } });
    for (const d of many.values()) for (const o of d.l) x.emit(o.dn, o.kind, o.disabled, [d.v, ...cellsOf(x, o, keys)]);
  } },
  rbcd: { cols: [...K('cn sam kind'), col('who', 'Pueden suplantar', 'Can impersonate', 'list'), ...K('enabled ou')], run: x => each(x, [...need('cn sam kind enabled ou'), 'msDS-AllowedToActOnBehalfOfOtherIdentity'], async o => { const b = o.raw('msDS-AllowedToActOnBehalfOfOtherIdentity'); const who = b ? await Promise.all((parseSd(b).dacl ?? []).filter(a => a.allow).map(a => x.dir.sidName(a.sid, x.es))) : []; x.emit(o.dn, o.kind, o.disabled, [...cellsOf(x, o, 'cn sam kind'), [...new Set(who)], ...cellsOf(x, o, 'enabled ou')]); }) },
  templates: { cols: [col('name', 'Plantilla', 'Template'), col('risk', 'Riesgo', 'Risk'), col('pub', 'Publicada', 'Published', 'bool'), col('who', 'Quién la puede pedir', 'Who can enroll', 'list'), col('eku', 'Usos', 'Usages', 'list'), col('approval', 'Pide aprobación', 'Needs approval', 'bool'), col('changed', 'Modificación', 'Modified', 'date')], async run(x) {
    const cfg = x.dir.info.config!, pki = `CN=Public Key Services,CN=Services,${cfg}`, out = new Set((await x.dir.all({ base: cfg, filter: '(objectClass=pKIEnrollmentService)', attrs: ['certificateTemplates'] })).flatMap(o => o.list('certificateTemplates').map(low)));
    if (!await x.dir.read(pki, ['cn'])) return;
    await each(x, ['cn', 'displayName', 'msPKI-Certificate-Name-Flag', 'msPKI-Enrollment-Flag', 'msPKI-RA-Signature', 'pKIExtendedKeyUsage', 'msPKI-Template-Schema-Version', 'nTSecurityDescriptor', 'whenChanged'], async o => {
      const b = o.raw('nTSecurityDescriptor'), sd = b ? parseSd(b) : null, eku = o.list('pKIExtendedKeyUsage');
      const can = (sd?.dacl ?? []).filter(a => a.allow && !isAdminSid(a.sid) && ((a.mask & 0x100 && (!a.object || a.object === GUID.enroll)) || (a.mask & 0xf01ff) === 0xf01ff));
      const own = (sd?.dacl ?? []).filter(a => a.allow && !isAdminSid(a.sid) && (((a.mask & 0xf01ff) === 0xf01ff) || a.mask & 0xc0000 || (a.mask & 0x20 && !a.object)));
      const subject = (o.num('msPKI-Certificate-Name-Flag') & 1) !== 0, approval = (o.num('msPKI-Enrollment-Flag') & 2) !== 0 || o.num('msPKI-RA-Signature') > 0;
      const any = !eku.length || eku.includes('2.5.29.37.0'), auth = any || eku.some(e => ['1.3.6.1.5.5.7.3.2', '1.3.6.1.5.2.3.4', '1.3.6.1.4.1.311.20.2.2'].includes(e)), agent = eku.includes('1.3.6.1.4.1.311.20.2.1');
      const risk = [subject && auth && !approval && can.length ? 'ESC1' : '', any && !approval && can.length ? 'ESC2' : '', agent && !approval && can.length ? 'ESC3' : '', own.length ? 'ESC4' : ''].filter(Boolean);
      if (risk.length) x.emit(o.dn, 'other', false, [o.str('displayName') || nameOf(o.dn), risk.join(', '), out.has(low(o.str('cn'))), await Promise.all([...new Set([...can, ...own].map(a => a.sid))].map(s => x.dir.sidName(s, x.es))), any ? [T(x, 'Cualquiera', 'Any')] : eku, approval, o.time('whenChanged')]);
    }, { base: pki, controls: [sdControl()] });
  } },
  settings: { cols: [col('name', 'Ajuste', 'Setting'), col('value', 'Valor', 'Value'), col('want', 'Recomendado', 'Recommended'), col('ok', 'Correcto', 'Correct', 'bool')], async run(x) {
    const d = await x.dir.read(base(x), ['ms-DS-MachineAccountQuota', 'minPwdLength', 'lockoutThreshold']), i = x.dir.info, dn = base(x);
    const row = (name: string, value: string, want: string, ok: boolean) => x.emit(dn, 'domain', false, [name, value, want, ok]);
    const quota = d?.has('ms-DS-MachineAccountQuota') ? d.num('ms-DS-MachineAccountQuota') : 10;
    row(T(x, 'Equipos que puede unir cualquier usuario', 'Computers any user can join'), String(quota), '0', quota === 0);
    row(T(x, 'Papelera de reciclaje', 'Recycle bin'), i.recycleBin ? T(x, 'Activada', 'On') : T(x, 'Desactivada', 'Off'), T(x, 'Activada', 'On'), !!i.recycleBin);
    row(T(x, 'Nivel funcional del dominio', 'Domain functional level'), level(i.domainLevel), '2016 +', (i.domainLevel ?? 0) >= 7);
    row(T(x, 'Nivel funcional del bosque', 'Forest functional level'), level(i.forestLevel), '2016 +', (i.forestLevel ?? 0) >= 7);
    row(T(x, 'Longitud mínima de contraseña', 'Minimum password length'), String(d?.num('minPwdLength') ?? 0), '12 +', (d?.num('minPwdLength') ?? 0) >= 12);
    row(T(x, 'Intentos antes de bloquear', 'Attempts before lockout'), String(d?.num('lockoutThreshold') ?? 0), '1 - 10', (d?.num('lockoutThreshold') ?? 0) > 0 && (d?.num('lockoutThreshold') ?? 0) <= 10);
    const ds = await x.dir.read(`CN=Directory Service,CN=Windows NT,CN=Services,${i.config}`, ['dSHeuristics']), h = ds?.str('dSHeuristics') ?? '';
    row(T(x, 'Operaciones LDAP anónimas', 'Anonymous LDAP operations'), h[6] === '2' ? T(x, 'Permitidas', 'Allowed') : T(x, 'Bloqueadas', 'Blocked'), T(x, 'Bloqueadas', 'Blocked'), h[6] !== '2');
  } },
  dcsync: { cols: [col('who', 'Quién', 'Who'), col('rights', 'Permiso', 'Right', 'list'), col('usual', 'Habitual', 'Expected', 'bool'), col('sid', 'SID', 'SID')], async run(x) {
    const o = await x.dir.read(base(x), ['nTSecurityDescriptor'], [sdControl()]), b = o?.raw('nTSecurityDescriptor');
    if (!b) throw new Error('You do not have permission to read the permissions of this object');
    const m = new Map<string, Set<string>>();
    for (const a of parseSd(b).dacl ?? []) if (a.allow && !a.inheritOnly && ((a.mask & 0xf01ff) === 0xf01ff || (a.mask & 0x100 && (!a.object || a.object === GUID.getChangesAll)))) { const s = m.get(a.sid) ?? new Set<string>(); rightsOf(a, x.es).forEach(r => s.add(r)); m.set(a.sid, s); }
    for (const [sid, r] of m) x.emit(base(x), 'domain', false, [await x.dir.sidName(sid, x.es), [...r], isAdminSid(sid) || sid === 'S-1-5-9', sid]);
  } },
  acl: { cols: ACL, run: x => each(x, ['nTSecurityDescriptor'], async o => {
    const b = o.raw('nTSecurityDescriptor'); if (!b) return;
    const by = new Map<string, { sid: string; r: Set<string>; on: string; risky: boolean }>();
    for (const a of parseSd(b).dacl ?? []) {
      if (!a.allow || a.inherited || isAdminSid(a.sid) || ['S-1-5-11', 'S-1-5-32-554', 'S-1-5-32-560', 'S-1-5-32-561'].includes(a.sid) && !isRisky(a)) continue;
      if (!(a.mask & 0xd016b) && !isRisky(a)) continue; // only reading
      const on = a.inheritedType ? rightsOf({ mask: 0x100, object: a.inheritedType }, x.es)[0]! : '', key = a.sid + on, e = by.get(key) ?? { sid: a.sid, r: new Set<string>(), on, risky: false };
      rightsOf(a, x.es).forEach(r => e.r.add(r)); e.risky ||= isRisky(a); by.set(key, e);
    }
    for (const e of by.values()) x.emit(o.dn, o.kind, false, [o.str('displayName') || nameOf(o.dn), o.kind, await x.dir.sidName(e.sid, x.es), [...e.r], e.on || T(x, 'Este objeto', 'This object'), e.risky, canonical(parentDn(o.dn))]);
  }, { controls: [sdControl()] }).then(() => {}) },
  inherit: { cols: K('cn managedBy changed dn'), run: x => each(x, [...need('cn managedBy changed'), 'nTSecurityDescriptor'], o => { const b = o.raw('nTSecurityDescriptor'); if (b && parseSd(b).protected) x.emit(o.dn, o.kind, false, cellsOf(x, o, 'cn managedBy changed dn')); }, { controls: [sdControl()] }) },
  unprotected: { cols: K('cn managedBy created dn'), run: x => each(x, [...need('cn managedBy created'), 'nTSecurityDescriptor'], o => { const b = o.raw('nTSecurityDescriptor'); if (b && !isProtected(parseSd(b))) x.emit(o.dn, o.kind, false, cellsOf(x, o, 'cn managedBy created dn')); }, { controls: [sdControl()] }) },
  owners: { cols: [col('cn', 'Equipo', 'Computer'), col('owner', 'Propietario', 'Owner'), ...K('os created ou')], run: x => each(x, [...need('os created ou'), 'nTSecurityDescriptor'], async o => { const b = o.raw('nTSecurityDescriptor'), own = b ? parseSd(b).owner : ''; if (own && !isAdminSid(own)) x.emit(o.dn, o.kind, o.disabled, [nameOf(o.dn), await x.dir.sidName(own, x.es), ...cellsOf(x, o, 'os created ou')]); }, { controls: [sdControl()] }) },
  disabledAt: { cols: [...K('name sam'), col('disabledAt', 'Deshabilitada el', 'Disabled on', 'date'), ...K('lastLogon manager ou')], run: x => each(x, need('name sam lastLogon manager ou'), async o => {
    const all = await x.dir.meta(o.dn), m = all.find(a => low(a.attr) === 'useraccountcontrol');
    if (!all.length) { x.set.note = T(x, 'Este servidor no publica la fecha exacta. Se muestran los deshabilitados que cambiaron en el periodo.', 'This server does not publish the exact date. Disabled accounts that changed in the period are shown.'); x.emit(o.dn, o.kind, true, [...cellsOf(x, o, 'name sam'), null, ...cellsOf(x, o, 'lastLogon manager ou')]); }
    if (m && m.at >= x.env.now - (x.p.days ?? 30) * 864e5) x.emit(o.dn, o.kind, true, [...cellsOf(x, o, 'name sam'), m.at, ...cellsOf(x, o, 'lastLogon manager ou')]);
  }) },
  emptyOu: { cols: K('cn created managedBy desc dn'), async run(x) {
    const full = new Set<string>(), ous: Obj[] = [];
    await each(x, ['cn'], o => { full.add(low(parentDn(o.dn))); }, { filter: '(objectClass=*)' });
    await each(x, need('cn created managedBy desc'), o => { ous.push(o); });
    for (const o of ous) if (!full.has(low(o.dn))) x.emit(o.dn, o.kind, false, cellsOf(x, o, 'cn created managedBy desc dn'));
  } },
  gpos: { cols: [col('name', 'Directiva', 'Policy'), col('status', 'Estado', 'Status'), col('links', 'Vínculos', 'Links', 'number'), col('where', 'Vinculada en', 'Linked to', 'list'), col('wmi', 'Filtro WMI', 'WMI filter'), col('ver', 'Versión usuario / equipo', 'User / computer version'), col('created', 'Creación', 'Created', 'date'), col('changed', 'Modificación', 'Modified', 'date'), col('guid', 'GUID', 'GUID')], async run(x) {
    const by = new Map<string, Link[]>(); for (const l of await links(x)) by.set(low(l.gpo), [...by.get(low(l.gpo)) ?? [], l]);
    await each(x, ['displayName', 'flags', 'versionNumber', 'gPCWQLFilter', 'whenCreated', 'whenChanged'], o => {
      const l = by.get(low(o.dn)) ?? [], f = o.num('flags') & 3, v = o.num('versionNumber');
      if ((x.arg === 'unlinked' && l.length) || (x.arg === 'disabled' && !f)) return;
      x.emit(o.dn, 'gpo', f === 3, [o.str('displayName'), [T(x, 'Habilitada', 'Enabled'), T(x, 'Usuario deshabilitado', 'User part disabled'), T(x, 'Equipo deshabilitado', 'Computer part disabled'), T(x, 'Deshabilitada', 'Disabled')][f]!, l.length, l.map(k => canonical(k.ou)), o.str('gPCWQLFilter') ? T(x, 'Sí', 'Yes') : null, `${v >>> 16} / ${v & 65535}`, o.time('whenCreated'), o.time('whenChanged'), nameOf(o.dn)]);
    }, { filter: '(objectClass=groupPolicyContainer)' });
  } },
  gpoLinks: { cols: [col('ou', 'Unidad organizativa', 'Organizational unit'), col('order', 'Orden', 'Order', 'number'), col('gpo', 'Directiva', 'Policy'), col('enforced', 'Exigida', 'Enforced', 'bool'), col('on', 'Vínculo habilitado', 'Link enabled', 'bool')], async run(x) {
    const l = await links(x), g = new Map((await x.dir.all({ base: base(x), filter: '(objectClass=groupPolicyContainer)', attrs: ['displayName'] })).map(o => [low(o.dn), o.str('displayName')]));
    for (const k of l) x.emit(k.ou, 'ou', false, [canonical(k.ou), k.order, g.get(low(k.gpo)) ?? T(x, `Ya no existe (${nameOf(k.gpo)})`, `No longer exists (${nameOf(k.gpo)})`), k.enforced, !k.disabled]);
  } },
  trusts: { cols: [col('name', 'Dominio', 'Domain'), col('dir', 'Dirección', 'Direction'), col('type', 'Tipo', 'Type'), col('trans', 'Transitiva', 'Transitive', 'bool'), col('sid', 'Filtrado de SID', 'SID filtering', 'bool'), col('sel', 'Autenticación selectiva', 'Selective authentication', 'bool'), col('aes', 'AES', 'AES', 'bool'), ...K('created changed')], run: x => each(x, ['trustDirection', 'trustType', 'trustAttributes', 'whenCreated', 'whenChanged', 'msDS-SupportedEncryptionTypes'], o => {
    const a = o.num('trustAttributes'), forest = (a & 8) !== 0, inside = (a & 32) !== 0;
    x.emit(o.dn, 'domain', false, [nameOf(o.dn), [T(x, 'Deshabilitada', 'Disabled'), T(x, 'Entrante', 'Inbound'), T(x, 'Saliente', 'Outbound'), T(x, 'Bidireccional', 'Two-way')][o.num('trustDirection')] ?? '?', forest ? T(x, 'Bosque', 'Forest') : inside ? T(x, 'Mismo bosque', 'Same forest') : o.num('trustType') === 3 ? 'Kerberos (MIT)' : T(x, 'Externa', 'External'), !(a & 1), forest ? !(a & 64) : inside ? null : (a & 4) !== 0, (a & 16) !== 0, (o.num('msDS-SupportedEncryptionTypes') & 24) !== 0, o.time('whenCreated'), o.time('whenChanged')]);
  }) },
  fsmo: { cols: [col('role', 'Rol', 'Role'), col('dc', 'Controlador de dominio', 'Domain controller'), col('scope', 'Alcance', 'Scope')], async run(x) {
    const i = x.dir.info, F = T(x, 'Bosque', 'Forest'), D = T(x, 'Dominio', 'Domain');
    for (const [dn, role, scope] of [[i.schema!, T(x, 'Maestro de esquema', 'Schema master'), F], [`CN=Partitions,${i.config}`, T(x, 'Maestro de nombres de dominio', 'Domain naming master'), F], [base(x), T(x, 'Emulador de PDC', 'PDC emulator'), D], [`CN=RID Manager$,CN=System,${base(x)}`, T(x, 'Maestro RID', 'RID master'), D], [`CN=Infrastructure,${base(x)}`, T(x, 'Maestro de infraestructura', 'Infrastructure master'), D]] as const) { const o = await x.dir.read(dn, ['fSMORoleOwner']), w = o?.str('fSMORoleOwner'); x.emit(dn, 'computer', false, [role, w ? nameOf(parentDn(w)) : '?', scope]); }
  } },
  replication: { cols: [col('part', 'Partición', 'Partition'), col('from', 'Socio', 'Partner'), col('ok', 'Correcta', 'Healthy', 'bool'), col('last', 'Último éxito', 'Last success', 'date'), col('try', 'Último intento', 'Last attempt', 'date'), col('fails', 'Fallos seguidos', 'Consecutive failures', 'number'), col('code', 'Error', 'Error')], async run(x) {
    const d = await x.dir.read('', ['msDS-ReplAllInboundNeighbors']), l = replMeta(d?.list('msDS-ReplAllInboundNeighbors') ?? [], 'DS_REPL_NEIGHBOR');
    if (!l.length) x.set.note = T(x, 'Este controlador no tiene socios de replicación o no informa de ellos.', 'This controller has no replication partners or does not report them.');
    for (const n of l) x.emit(n['pszNamingContext'] ?? '', 'domain', false, [canonical(n['pszNamingContext'] ?? ''), nameOf(parentDn(n['pszSourceDsaDN'] ?? '')), n['dwLastSyncResult'] === '0', Date.parse(n['ftimeLastSyncSuccess'] ?? '') || null, Date.parse(n['ftimeLastSyncAttempt'] ?? '') || null, Number(n['cNumConsecutiveSyncFailures'] ?? 0), n['dwLastSyncResult'] === '0' ? null : n['dwLastSyncResult'] ?? null]);
  } },
  levels: { cols: [col('name', 'Dato', 'Item'), col('value', 'Valor', 'Value')], async run(x) {
    const i = x.dir.info, s = await x.dir.read(i.schema!, ['objectVersion']), v = s?.num('objectVersion') ?? 0;
    const sch: Record<number, string> = { 47: '2008 R2', 56: '2012', 69: '2012 R2', 87: '2016', 88: '2019 / 2022', 91: '2025' };
    for (const [a, b] of [[T(x, 'Dominio', 'Domain'), i.dns ?? ''], ['NetBIOS', i.netbios ?? ''], ['SID', i.sid ?? ''], [T(x, 'Esquema', 'Schema'), `${v}${sch[v] ? ` (${sch[v]})` : ''}`], [T(x, 'Nivel del dominio', 'Domain level'), level(i.domainLevel)], [T(x, 'Nivel del bosque', 'Forest level'), level(i.forestLevel)], [T(x, 'Servidor consultado', 'Server asked'), i.host ?? '']]) x.emit(base(x), 'domain', false, [a!, b!]);
  } },
  dnsZones: { cols: K('cn created changed dn'), async run(x) { const seen = new Set<string>(); for (const b of [`DC=DomainDnsZones,${base(x)}`, `DC=ForestDnsZones,${x.dir.info.config!.replace(/^CN=Configuration,/i, '')}`, `CN=MicrosoftDNS,CN=System,${base(x)}`]) await each(x, need('cn created changed'), o => { if (!seen.has(low(o.dn))) { seen.add(low(o.dn)); x.emit(o.dn, 'other', false, cellsOf(x, o, 'cn created changed dn')); } }, { base: b }).catch(e => { x.set.check(); if (!/noSuchObject|referral/.test(String(e))) throw e; }); } },
};
export const level = (n?: number): string => n === undefined ? '?' : ({ 0: '2000', 1: '2003 interim', 2: '2003', 3: '2008', 4: '2008 R2', 5: '2012', 6: '2012 R2', 7: '2016', 10: '2025' } as Record<number, string>)[n] ?? String(n);
export function specialCols(def: Def): Col[] {
  const [name, arg = ''] = split(def.special!);
  if (name === 'dup') { const n = NICE[low(arg)]!; return [col(...n), ...K(def.cols.slice(1).join(' '))]; }
  return SPECIAL[name]!.cols;
}
export const split = (s: string): [string, string] => { const i = s.indexOf(':'); return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]; };
async function nestedGroups(x: Run, dn: string): Promise<string[]> { return (await x.dir.all({ base: base(x), filter: `(&${G}(memberOf:1.2.840.113556.1.4.1941:=${escapeFilter(dn)}))`, attrs: ['cn'], signal: x.set.abort.signal })).map(o => o.dn); }
async function pointsToDisabled(x: Run, attr: string, keys: string): Promise<void> {
  const off = new Set<string>();
  await each(x, ['cn'], o => { off.add(low(o.dn)); }, { filter: `(&${U}${bit(UAC.disabled)})` });
  await each(x, [...need(keys), attr], o => { if (off.has(low(o.str(attr)))) x.emit(o.dn, o.kind, o.disabled, cellsOf(x, o, keys)); });
}
export { C, deletedControl };
