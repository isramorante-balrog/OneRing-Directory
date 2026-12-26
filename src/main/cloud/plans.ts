import { randomInt } from 'node:crypto';
import type { Action, Diff, NewObject, ObjKind, Step, StepState } from '../../shared/types.ts';
import { fillPattern, makePassword, plainName } from '../ad/values.ts';
import type { Cloud, Http, Json } from './graph.ts';
import { GROUP, groupType, skuNames, USER } from './reports.ts';

/** Requests of one step. `{id}` stands for the object the first one creates. */
export interface CloudWork { run: Http[]; undo?: Http[]; password?: string; login?: string; /** The first request creates the object. */ creates?: 'users' | 'groups' }
export interface Out { put(s: Omit<Step, 'i' | 'state' | 'canUndo'> & { state?: StepState }, w: CloudWork): void; T(es: string, en: string): string; passwords(): void; length: number }

const s = (v: unknown): string => typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
const list = (o: Json | null, k: string): Json[] => (o?.[k] as Json[] | undefined) ?? [], types = (o: Json): string[] => (o['groupTypes'] as string[] | undefined) ?? [];
const KIND: Record<string, ObjKind> = { users: 'user', groups: 'group', devices: 'computer', applications: 'service' };
/** Attributes of Active Directory by their name in Graph, so that the same CSV files work in both. */
const NAMES: Record<string, string> = { sn: 'surname', title: 'jobTitle', company: 'companyName', physicaldeliveryofficename: 'officeLocation', telephonenumber: 'businessPhones', mobile: 'mobilePhone', employeeid: 'employeeId', l: 'city', st: 'state', co: 'country', cn: 'displayName', c: 'usageLocation', displayname: 'displayName', givenname: 'givenName', surname: 'surname', jobtitle: 'jobTitle', department: 'department', companyname: 'companyName', officelocation: 'officeLocation', businessphones: 'businessPhones', mobilephone: 'mobilePhone', city: 'city', state: 'state', country: 'country', usagelocation: 'usageLocation', streetaddress: 'streetAddress', postalcode: 'postalCode', employeetype: 'employeeType', preferredlanguage: 'preferredLanguage', description: 'description', userprincipalname: 'userPrincipalName', mailnickname: 'mailNickname', visibility: 'visibility' };
export const graphName = (k: string): string => NAMES[k.toLowerCase()] ?? k;
const USERS = new Set(['displayName', 'givenName', 'surname', 'jobTitle', 'department', 'companyName', 'officeLocation', 'businessPhones', 'mobilePhone', 'employeeId', 'employeeType', 'usageLocation', 'city', 'state', 'country', 'streetAddress', 'postalCode', 'preferredLanguage', 'userPrincipalName', 'mailNickname']), GROUPS = new Set(['displayName', 'description', 'visibility', 'mailNickname']);
const value = (attr: string, v: string[]): unknown => attr === 'businessPhones' ? v.slice(0, 1) : v[0] ?? null;
const EDIT = `${USER},givenName,surname,officeLocation,businessPhones,mobilePhone,employeeType,city,state,streetAddress,postalCode,preferredLanguage,mailNickname`;
const member = (g: string, id: string, add: boolean, base: string): Http => add ? { method: 'POST', path: `/groups/${g}/members/$ref`, body: { '@odata.id': `${base}/directoryObjects/${id}` } } : { method: 'DELETE', path: `/groups/${g}/members/${id}/$ref` };
const ODATA = 'https://graph.microsoft.com/v1.0', idOf = (dn: string): string => { const m = /^[a-z]+\/([0-9a-f-]{36})$/i.exec(dn); if (!m) throw new Error('This object no longer exists'); return m[1]!; };

export async function buildCloud(a: Action, cloud: Cloud, dns: string[], out: Out): Promise<void> {
  const { T } = out, conn = cloud.t.id; await cloud.open();
  if (a.do === 'join' || a.do === 'leave') { await members(a.groups, a.do === 'join', cloud, dns, out); return; }
  if (!['enable', 'disable', 'password', 'delete', 'restore', 'set', 'revoke', 'license', 'leaveAll', 'offboard'].includes(a.do)) throw new Error('This action does not exist in Microsoft 365');
  const skus = a.do === 'license' || a.do === 'offboard' ? await cloud.skus(true) : [], names = skuNames(skus), wants = a.do === 'leaveAll' || a.do === 'offboard';
  const path = (dn: string) => { const id = idOf(dn), of = dn.split('/')[0]; return a.do === 'restore' ? `/directory/deletedItems/${id}` : of === 'users' ? `/users/${id}?$select=${EDIT}` : of === 'groups' ? `/groups/${id}?$select=${GROUP},mailNickname` : `/${of}/${id}`; };
  const got = await cloud.batch(dns.map(path)), up = wants ? await cloud.batch(dns.map(d => `/users/${idOf(d)}/memberOf/microsoft.graph.group?$select=${GROUP}&$top=999`)) : [];
  const left = new Map(skus.map(k => [k.id, k.total - k.used]));
  dns.forEach((dn, n) => {
    const o = got[n] ?? null, of = dn.split('/')[0]!, id = idOf(dn), kind = KIND[of] ?? 'other', name = s(o?.['displayName']) || dn, base = { conn, dn, name, kind }, p = `/${of}/${id}`;
    const skip = (note: string) => out.put({ ...base, op: 'modify', diff: [], state: 'skip', note }, { run: [] });
    if (!o) { skip(T('Ya no existe', 'No longer exists')); return; }
    const user = of === 'users', synced = o['onPremisesSyncEnabled'] === true, guest = o['userType'] === 'Guest', patch = (body: Json, before: Json, diff: Diff[], extra: Partial<CloudWork> = {}) => out.put({ ...base, op: 'modify', diff }, { run: [{ method: 'PATCH', path: p, body }], undo: [{ method: 'PATCH', path: p, body: before }], ...extra });
    // Whatever comes from the local domain would be overwritten by the next synchronization, or refused.
    const local = () => skip(T('Se administra desde el dominio local: haz el cambio en Active Directory', 'It is managed from the local domain: make the change in Active Directory'));
    const state = (on: boolean) => { if (o['accountEnabled'] === on) skip(T('Ya estaba así', 'Already like that')); else patch({ accountEnabled: on }, { accountEnabled: !on }, [{ attr: 'accountEnabled', before: [String(!on)], after: [String(on)] }]); };
    const revoke = () => out.put({ ...base, op: 'modify', diff: [{ attr: T('Sesiones abiertas', 'Open sessions'), before: [], after: [T('Cerradas', 'Closed')] }], note: T('Los accesos ya concedidos pueden durar hasta una hora', 'Access already granted can last up to one hour') }, { run: [{ method: 'POST', path: `${p}/revokeSignInSessions` }] });
    const groups = (): boolean => {
      let any = false; for (const g of list(up[n] ?? null, 'value')) {
        any = true; const gname = s(g['displayName']), fixed = types(g).includes('DynamicMembership') ? T('es dinámico: su regla decide quién está', 'is dynamic: its rule decides who is in it') : g['onPremisesSyncEnabled'] === true ? T('se administra desde el dominio local', 'is managed from the local domain') : g['mailEnabled'] && !types(g).includes('Unified') ? T('se administra desde Exchange', 'is managed from Exchange') : '';
        if (fixed) skip(`${gname}: ${fixed}`); else out.put({ ...base, op: 'modify', diff: [{ attr: T('Grupo', 'Group'), before: [gname], after: [] }] }, { run: [member(s(g['id']), id, false, ODATA)], undo: [member(s(g['id']), id, true, ODATA)] });
      } return any;
    };
    const direct = list(o, 'licenseAssignmentStates').filter(x => !x['assignedByGroup']), plans = (k: string) => (direct.find(x => s(x['skuId']) === k)?.['disabledPlans'] as string[] | undefined) ?? [], have = new Set(user ? direct.map(x => s(x['skuId'])) : list(o, 'assignedLicenses').map(x => s(x['skuId'])));
    const license = (add: string[], remove: string[]) => {
      const label = (l: string[]) => l.map(k => names.get(k) ?? k), body = (x: string[], y: string[]): Json => ({ addLicenses: x.map(skuId => ({ skuId, disabledPlans: plans(skuId) })), removeLicenses: y });
      if (user) for (const k of add) left.set(k, (left.get(k) ?? 0) - 1); for (const k of user ? remove : []) left.set(k, (left.get(k) ?? 0) + 1);
      const short = add.filter(k => (left.get(k) ?? 0) < 0);
      if (short.length) { out.put({ ...base, op: 'modify', diff: [], state: 'error', error: T(`No quedan licencias de ${label(short).join(', ')}`, `There are no licenses left of ${label(short).join(', ')}`) }, { run: [] }); return; }
      out.put({ ...base, op: 'modify', diff: [{ attr: T('Licencias', 'Licenses'), before: label(remove), after: label(add) }] }, { run: [{ method: 'POST', path: `${p}/assignLicense`, body: body(add, remove) }], undo: [{ method: 'POST', path: `${p}/assignLicense`, body: body(remove, add) }] });
    };
    if (of === 'devices' || of === 'applications') { skip(T('Se administra desde Intune o el portal de Entra', 'It is managed from Intune or the Entra portal')); return; }
    switch (a.do) {
      case 'enable': case 'disable': if (!user) skip(T('No es una cuenta', 'Not an account')); else if (synced) local(); else state(a.do === 'enable'); break;
      case 'revoke': if (!user) skip(T('No es una cuenta', 'Not an account')); else revoke(); break;
      case 'password': {
        if (!user) { skip(T('No es una cuenta', 'Not an account')); break; } if (synced) { local(); break; } if (guest) { skip(T('Es un invitado: su contraseña está en su propia organización', 'It is a guest: its password lives in its own organization')); break; }
        const pw = a.mode === 'random' ? makePassword(Math.max(12, out.length), randomInt) : a.password ?? ''; if (!pw) throw new Error('The password is empty'); if (a.mode === 'random') out.passwords();
        out.put({ ...base, op: 'password', diff: [{ attr: T('Contraseña', 'Password'), before: [], after: ['••••'] }, ...(a.mustChange ? [{ attr: 'forceChangePasswordNextSignIn', before: [], after: ['true'] }] : [])] }, { run: [{ method: 'PATCH', path: p, secret: true, body: { passwordProfile: { password: pw, forceChangePasswordNextSignIn: a.mustChange } } }], password: pw, login: s(o['userPrincipalName']) }); break;
      }
      case 'set': {
        if (synced) { local(); break; } const can = user ? USERS : GROUPS, now: Json = {}, was: Json = {}, diff: Diff[] = [];
        for (const c of a.changes) {
          const k = graphName(c.attr); if (!can.has(k)) throw new Error(`Microsoft Graph does not let you change ${c.attr} here`);
          const cur = ([o[k] ?? []].flat() as unknown[]).map(s).filter(Boolean), v = c.values.map(x => fillPattern(x, q => s([o[graphName(q)] ?? ''].flat()[0]))).filter(Boolean), next = c.mode === 'clear' ? [] : c.mode === 'remove' ? cur.filter(x => !v.includes(x)) : v;
          if (JSON.stringify(cur) === JSON.stringify(next)) continue; if (!next.length && ['displayName', 'userPrincipalName', 'mailNickname'].includes(k)) throw new Error(`${k} cannot be empty`);
          now[k] = value(k, next); was[k] = value(k, cur); diff.push({ attr: k, before: cur, after: next });
        }
        if (diff.length) patch(now, was, diff); else skip(T('Ya estaba así', 'Already like that')); break;
      }
      case 'delete': {
        if (synced) { local(); break; } const back = user || types(o).includes('Unified');
        out.put({ ...base, op: 'delete', diff: [], note: back ? T('Se podrá restaurar durante 30 días', 'It can be restored for 30 days') : T('Microsoft puede no permitir recuperarlo', 'Microsoft may not allow recovering it') }, { run: [{ method: 'DELETE', path: p }], undo: back ? [{ method: 'POST', path: `/directory/deletedItems/${id}/restore`, body: {} }] : undefined }); break;
      }
      case 'restore': out.put({ ...base, op: 'restore', diff: [] }, { run: [{ method: 'POST', path: `/directory/deletedItems/${id}/restore`, body: {} }], undo: [{ method: 'DELETE', path: p }] }); break;
      case 'license': {
        if (user && a.add.length && !o['usageLocation']) { skip(T('Le falta la ubicación de uso (usageLocation), que Microsoft exige para asignar licencias', 'It has no usage location (usageLocation), which Microsoft requires to assign licenses')); break; }
        const add = a.add.filter(k => !have.has(k)), remove = a.remove.filter(k => have.has(k)); if (!add.length && !remove.length) { skip(a.remove.some(k => list(o, 'licenseAssignmentStates').some(x => s(x['skuId']) === k)) ? T('La recibe de un grupo: quítala ahí', 'It receives it from a group: remove it there') : T('Ya estaba así', 'Already like that')); break; }
        license(add, remove); break;
      }
      case 'leaveAll': if (!user) skip(T('No es una cuenta', 'Not an account')); else if (!groups()) skip(T('No está en ningún grupo', 'In no groups')); break;
      case 'offboard': if (!user) { skip(T('No es un usuario', 'Not a user')); break; } if (synced) local(); else state(false); revoke(); groups(); if (a.licenses && have.size) license([], [...have]); break;
    }
  });
}
async function members(gs: string[], add: boolean, cloud: Cloud, dns: string[], out: Out): Promise<void> {
  const { T } = out, conn = cloud.t.id; if (!gs.length) throw new Error('Choose at least one group');
  const of = (d: string) => d.split('/')[0]!, objs = await cloud.batch(dns.map(d => of(d) === 'users' ? `/users/${idOf(d)}?$select=id,displayName` : `/${of(d)}/${idOf(d)}`));
  for (const gdn of gs) {
    const gid = idOf(gdn), g = await cloud.get(`/groups/${gid}?$select=${GROUP}`), gname = s(g['displayName']);
    if (types(g).includes('DynamicMembership')) throw new Error(`The group ${gname} is dynamic: its rule decides who is in it`); if (g['onPremisesSyncEnabled'] === true) throw new Error(`The group ${gname} is managed from the local domain`); if (g['mailEnabled'] && !types(g).includes('Unified')) throw new Error(`The group ${gname} is managed from Exchange`);
    const have = new Set((await cloud.all(`/groups/${gid}/members?$select=id&$top=999`)).map(x => s(x['id'])));
    dns.forEach((dn, i) => {
      const o = objs[i], id = idOf(dn), base = { conn, dn, name: s(o?.['displayName']) || dn, kind: KIND[of(dn)] ?? 'other' as ObjKind, op: 'modify' as const }, skip = (note: string) => out.put({ ...base, diff: [], state: 'skip', note }, { run: [] });
      if (!o && add) skip(T('Ya no existe', 'No longer exists')); else if (have.has(id) === add) skip(add ? T(`Ya está en ${gname}`, `Already in ${gname}`) : T(`No está en ${gname}`, `Not in ${gname}`));
      else if (add && types(g).includes('Unified') && of(dn) !== 'users') skip(T('Los grupos de Microsoft 365 solo aceptan personas', 'Microsoft 365 groups only accept people'));
      else out.put({ ...base, diff: [{ attr: T('Grupo', 'Group'), before: add ? [] : [gname], after: add ? [gname] : [] }] }, { run: [member(gid, id, add, ODATA)], undo: [member(gid, id, !add, ODATA)] });
    });
  }
}
/** New users and groups. Everything that can be known beforehand is checked before creating the first one. */
export async function createCloud(l: NewObject[], cloud: Cloud, out: Out): Promise<void> {
  const { T } = out, conn = cloud.t.id; await cloud.open(); const taken = new Set<string>();
  const rows = l.map(n => { const a: Json = {}; for (const [k, v] of Object.entries(n.attrs)) { const x = [v].flat().map(y => y.trim()).filter(Boolean), g = graphName(k); if (x.length) a[g] = value(g, x); } return { n, a, one: (k: string) => s([a[k] ?? ''].flat()[0]) }; });
  for (const { n, a, one } of rows) {
    if (!['user', 'group'].includes(n.kind)) throw new Error('Microsoft 365 only creates users and groups'); if (!one('displayName')) { const v = [one('givenName'), one('surname')].filter(Boolean).join(' '); if (v) a['displayName'] = v; }
    if (n.kind === 'user') { if (!one('userPrincipalName')) { const v = plainName([one('givenName'), one('surname')].filter(Boolean).join('.') || one('displayName').replace(/\s+/g, '.')); if (v) a['userPrincipalName'] = v; } const u = one('userPrincipalName'); if (u && !u.includes('@') && cloud.info.dns) a['userPrincipalName'] = `${u}@${cloud.info.dns}`; }
    if (!one('mailNickname')) a['mailNickname'] = plainName((one('userPrincipalName').split('@')[0] || one('displayName')).replace(/\s+/g, '-')).slice(0, 64) || 'group';
  }
  const people = rows.filter(r => r.n.kind === 'user' && r.one('userPrincipalName')), hit = await cloud.batch(people.map(r => `/users/${encodeURIComponent(r.one('userPrincipalName'))}?$select=id`)); people.forEach((r, i) => { if (hit[i]) taken.add(r.one('userPrincipalName').toLowerCase()); });
  const gids = [...new Set(l.flatMap(n => n.groups ?? []))], gs = new Map((await cloud.batch(gids.map(g => `/groups/${idOf(g)}?$select=${GROUP}`))).map((g, i) => [gids[i]!, g]));
  for (const { n, a, one } of rows) {
    const user = n.kind === 'user', can = user ? USERS : GROUPS, name = one('displayName'), base = { conn, dn: `${user ? 'users' : 'groups'}/${one('userPrincipalName') || name}`, name: name || '?', kind: n.kind as ObjKind, op: 'add' as const }, bad = (error: string) => out.put({ ...base, diff: [], state: 'error', error }, { run: [] });
    if (!name) { bad(T('Falta el nombre', 'The name is missing')); continue; }
    const extra = Object.keys(a).find(k => !can.has(k)); if (extra) { bad(T(`Microsoft 365 no usa la columna ${extra}`, `Microsoft 365 does not use the column ${extra}`)); continue; }
    const upn = one('userPrincipalName').toLowerCase(); if (user && !upn) { bad(T('Falta el nombre de usuario', 'The user name is missing')); continue; } if (user && taken.has(upn)) { bad(T(`El usuario ${upn} ya existe`, `The user ${upn} already exists`)); continue; } taken.add(upn);
    if (user && !(cloud.info.bases ?? []).some(b => upn.endsWith(`@${b.toLowerCase()}`))) { bad(T(`El dominio de ${upn} no es de esta organización`, `The domain of ${upn} does not belong to this organization`)); continue; }
    const wrong = (n.groups ?? []).find(g => { const x = gs.get(g); return !x || types(x).includes('DynamicMembership') || x['onPremisesSyncEnabled'] === true; }); if (wrong) { bad(T('Uno de los grupos no acepta miembros directos', 'One of the groups does not accept direct members')); continue; }
    const pw = user ? n.password || makePassword(Math.max(12, out.length), randomInt) : undefined; if (user && !n.password) out.passwords(); const m365 = !user && n.groupType === 365;
    const body: Json = user ? { ...a, accountEnabled: n.enabled !== false, passwordProfile: { password: pw, forceChangePasswordNextSignIn: n.mustChange !== false } } : { ...a, groupTypes: m365 ? ['Unified'] : [], mailEnabled: m365, securityEnabled: !m365, ...(m365 ? { visibility: one('visibility') || 'Private' } : {}) };
    const diff: Diff[] = Object.entries(a).map(([attr, v]) => ({ attr, before: [], after: [v].flat().map(s) })); if (pw) diff.push({ attr: T('Contraseña', 'Password'), before: [], after: [n.password ? '••••' : T('Generada al azar', 'Randomly generated')] }); if (!user) diff.push({ attr: T('Tipo', 'Type'), before: [], after: [groupType(body, T('es', 'en') === 'es')] }); if (n.groups?.length) diff.push({ attr: T('Grupos', 'Groups'), before: [], after: n.groups.map(g => s(gs.get(g)?.['displayName'])) });
    const of = user ? 'users' : 'groups'; out.put({ ...base, diff }, { creates: of, password: pw, login: one('userPrincipalName'), run: [{ method: 'POST', path: `/${of}`, body, secret: user }, ...(n.groups ?? []).map(g => member(idOf(g), '{id}', true, ODATA))], undo: [{ method: 'DELETE', path: `/${of}/{id}` }] });
  }
}
/** Does one step. Returns the identifier of what it created. */
export async function runCloudStep(cloud: Cloud, w: CloudWork): Promise<string | undefined> {
  let id: string | undefined; const put = (q: Http): Http => id ? JSON.parse(JSON.stringify(q).replaceAll('{id}', id)) as Http : q;
  try {
    for (const [i, q] of w.run.entries()) {
      try { const r = await cloud.send(put(q), id ? 6 : 0); if (!i && w.creates) id = s(r?.['id']); }
      // Doing twice what is already done is not a mistake: a retry can arrive after the first attempt worked.
      catch (e) { if (!/already exist|One or more added object references/i.test(e instanceof Error ? e.message : '') || w.creates && !i) throw e; }
    }
  } catch (e) { if (id && w.creates) { const gone = await cloud.send({ method: 'DELETE', path: `/${w.creates}/${id}` }, 6).then(() => true, () => false); if (!gone && e instanceof Error) e.message += ` (${w.creates}/${id})`; } throw e; }
  if (id) { w.run = w.run.map(put); w.undo = w.undo?.map(put); } return id;
}
