// A small stand-in for Microsoft sign-in and Microsoft Graph, kept in memory, so that the cloud side can be tested without an organization.
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';

type O = Record<string, unknown>;
export const SKU = '05e9a617-0261-4cee-bb44-138d3ef5d965', GLOBAL = '62e90394-69f5-4237-9190-012177145e10';
export interface FakeGraph { url: string; users: Map<string, O>; groups: Map<string, O>; members: Map<string, Set<string>>; deleted: Map<string, O>; log: string[]; mails: O[]; /** The next requests answer that there are too many. */ busy: number; /** New objects take these many requests to appear. */ lag: number; leaked: boolean; close(): void }
export async function fakeGraph(people = 30): Promise<FakeGraph> {
  const old = new Date(Date.now() - 400 * 864e5).toISOString(), now = new Date().toISOString(), users = new Map<string, O>(), groups = new Map<string, O>(), devices = new Map<string, O>(), members = new Map<string, Set<string>>(), deleted = new Map<string, O>(), codes = new Map<string, string>(), late = new Map<string, number>();
  const lic = (group: string | null = null) => ({ assignedLicenses: [{ skuId: SKU, disabledPlans: [] }], licenseAssignmentStates: [{ skuId: SKU, assignedByGroup: group, disabledPlans: [], state: 'Active', error: 'None' }] });
  const user = (p: O): O => { const id = randomUUID(), o: O = { id, accountEnabled: true, userType: 'Member', usageLocation: 'MX', createdDateTime: old, lastPasswordChangeDateTime: old, onPremisesSyncEnabled: null, assignedLicenses: [], licenseAssignmentStates: [], passwordPolicies: null, businessPhones: [], signInActivity: { lastSignInDateTime: now }, ...p }; users.set(id, o); return o; };
  const group = (p: O, m: string[] = []): O => { const id = randomUUID(), o: O = { id, groupTypes: [], securityEnabled: true, mailEnabled: false, onPremisesSyncEnabled: null, createdDateTime: old, assignedLicenses: [], ...p }; groups.set(id, o); members.set(id, new Set(m)); return o; };
  const ana = user({ displayName: 'Ana Ruiz', givenName: 'Ana', surname: 'Ruiz', userPrincipalName: 'ana@demo.test', mail: 'ana@demo.test', jobTitle: 'Analista', department: 'Finanzas', ...lic() }), local = user({ displayName: 'Luis Local', userPrincipalName: 'luis@demo.test', onPremisesSyncEnabled: true, ...lic() }), guest = user({ displayName: 'Vera Externa', userPrincipalName: 'vera_x.com#EXT#@demo.test', mail: 'vera@x.com', userType: 'Guest', externalUserState: 'PendingAcceptance', usageLocation: null }), idle = user({ displayName: 'Iván Inactivo', userPrincipalName: 'ivan@demo.test', accountEnabled: true, signInActivity: { lastSignInDateTime: old } });
  user({ displayName: 'Dora Baja', userPrincipalName: 'dora@demo.test', accountEnabled: false, signInActivity: undefined, ...lic() }); for (let i = users.size; i < people; i++) user({ displayName: `Persona ${i}`, userPrincipalName: `p${i}@demo.test`, department: i % 2 ? 'Ventas' : 'TI' });
  group({ displayName: 'Finanzas', description: 'Equipo de finanzas' }, [ana['id'] as string]); group({ displayName: 'Todos MX', groupTypes: ['DynamicMembership'], membershipRule: 'user.country -eq "MX"' }, [ana['id'] as string]); group({ displayName: 'Proyecto Norte', groupTypes: ['Unified'], mailEnabled: true, securityEnabled: false, visibility: 'Public', mail: 'norte@demo.test' }, [ana['id'] as string]); group({ displayName: 'Vacío' }); group({ displayName: 'Del dominio', onPremisesSyncEnabled: true });
  for (const [n, os, ok] of [['LAP-ANA', 'Windows', true], ['IPHONE-7', 'iOS', false]] as const) { const id = randomUUID(); devices.set(id, { id, displayName: n, operatingSystem: os, operatingSystemVersion: '10', accountEnabled: true, isManaged: ok, isCompliant: ok, trustType: 'AzureAd', approximateLastSignInDateTime: ok ? now : old }); }
  const out: FakeGraph = { url: '', users, groups, members, deleted, log: [], mails: [], busy: 0, lag: 0, leaked: false, close: () => { srv.close(); srv.closeAllConnections(); } };
  const kindOf = (id: string) => users.has(id) ? { '@odata.type': '#microsoft.graph.user', ...users.get(id) } : groups.has(id) ? { '@odata.type': '#microsoft.graph.group', ...groups.get(id) } : { '@odata.type': '#microsoft.graph.device', ...devices.get(id) };
  const err = (status: number, code: string, message = code) => ({ status, body: { error: { code, message } } as O });
  const answer = (method: string, url: string, body: O): { status: number; body?: O; location?: string } => {
    const u = new URL(url, 'http://x'), p = decodeURIComponent(u.pathname), q = u.searchParams, seg = p.split('/').filter(Boolean), filter = q.get('$filter') ?? '';
    out.log.push(`${method} ${p}`);
    const page = (l: O[], size = 10): { status: number; body: O } => {
      const words = [...filter.matchAll(/startswith\((\w+),'((?:[^']|'')*)'\)/g)], hit = words.length ? l.filter(o => words.some(([, k, v]) => String(o[k!] ?? '').toLowerCase().startsWith(v!.replaceAll("''", "'").toLowerCase()))) : l, at = Number(q.get('$skiptoken') ?? 0), next = at + size < hit.length && !words.length;
      if (next) u.searchParams.set('$skiptoken', String(at + size)); return { status: 200, body: { '@odata.count': hit.length, value: hit.slice(at, words.length ? undefined : at + size), ...(next ? { '@odata.nextLink': `${out.url}/v1.0${u.pathname}${u.search}` } : {}) } };
    };
    const [a, id, sub, sid] = seg, all = a === 'users' ? users : a === 'groups' ? groups : devices;
    if (a === 'organization') return page([{ id: 'aaaaaaaa-0000-4000-8000-000000000001', displayName: 'Demo', verifiedDomains: [{ name: 'demo.test', isDefault: true }] }]);
    if (a === 'subscribedSkus') return page([{ skuId: SKU, skuPartNumber: 'SPE_E3', capabilityStatus: 'Enabled', prepaidUnits: { enabled: 5 }, consumedUnits: [...users.values()].filter(o => (o['assignedLicenses'] as O[]).length).length }]);
    if (a === 'directory') { const o = deleted.get(id === 'deletedItems' ? sub! : ''); if (sub?.startsWith('microsoft.graph.')) return page([...deleted.values()].filter(x => sub.endsWith('user') === !!x['userPrincipalName'])); if (!o) return err(404, 'Request_ResourceNotFound'); if (sid === 'restore') { deleted.delete(sub!); (o['userPrincipalName'] ? users : groups).set(sub!, o); return { status: 200, body: o }; } return { status: 200, body: o }; }
    if (p === '/roleManagement/directory/roleDefinitions') return page([{ id: GLOBAL, displayName: 'Global Administrator' }]);
    if (p === '/roleManagement/directory/roleAssignments') return page([ana, guest].map(o => ({ roleDefinitionId: GLOBAL, principalId: o['id'], directoryScopeId: '/', principal: { '@odata.type': '#microsoft.graph.user', ...o } })));
    if (p === '/reports/authenticationMethods/userRegistrationDetails') return page([ana, local].map((o, i) => ({ id: o['id'], userDisplayName: o['displayName'], userPrincipalName: o['userPrincipalName'], isAdmin: !i, isMfaRegistered: !!i, isMfaCapable: !!i, methodsRegistered: i ? ['microsoftAuthenticatorPush'] : [] })));
    if (p.startsWith('/reports/get')) return { status: 302, location: `${out.url}/file` };
    if (p === '/applications') return page([{ id: randomUUID(), appId: 'x', displayName: 'Facturas', owners: [], passwordCredentials: [{ displayName: 'clave', endDateTime: new Date(Date.now() + 5 * 864e5).toISOString() }], keyCredentials: [] }]);
    if (p === '/identity/conditionalAccess/policies') return page([{ id: 'p', displayName: 'MFA para todos', state: 'enabled', grantControls: { builtInControls: ['mfa'] }, conditions: { users: { includeUsers: ['All'] }, applications: { includeApplications: ['All'] } } }]);
    if (p === '/auditLogs/signIns') return q.get('$filter') ? page([{ createdDateTime: now, userPrincipalName: 'ana@demo.test', appDisplayName: 'Teams', status: { errorCode: 50126, failureReason: 'Invalid password' }, ipAddress: '203.0.113.9' }]) : err(400, 'BadRequest');
    if (p === '/auditLogs/directoryAudits') return page([{ activityDateTime: now, activityDisplayName: 'Add member to role', category: 'RoleManagement', result: 'success', initiatedBy: { user: { userPrincipalName: 'ana@demo.test' } }, targetResources: [{ userPrincipalName: 'ivan@demo.test', modifiedProperties: [{ displayName: 'Role.DisplayName', oldValue: null, newValue: '"Global Administrator"' }] }] }]);
    if (!id && method === 'GET') return page([...all.values()].map(o => a === 'groups' ? { ...o, members: [...members.get(o['id'] as string) ?? []].map(x => ({ id: x })), owners: [] } : o));
    if (!id && method === 'POST') {
      if (a === 'users') { const pw = (body['passwordProfile'] as O | undefined)?.['password']; if (!pw || !body['mailNickname']) return err(400, 'Request_BadRequest', 'A password must be specified'); if ([...users.values()].some(o => o['userPrincipalName'] === body['userPrincipalName'])) return err(400, 'Request_BadRequest', 'Another object with the same value for property userPrincipalName already exists.'); const o = user(body); late.set(o['id'] as string, out.lag); return { status: 201, body: o }; }
      return { status: 201, body: group(body) };
    }
    const o = all.get(id!) ?? (a === 'users' ? [...users.values()].find(x => x['userPrincipalName'] === id) : undefined); if (!o) return err(404, 'Request_ResourceNotFound'); const oid = o['id'] as string;
    if (sub === 'memberOf') return page([...groups.values()].filter(g => members.get(g['id'] as string)?.has(oid)).map(g => ({ '@odata.type': '#microsoft.graph.group', ...g })), 100);
    if (sub === 'members' && method === 'GET') return page([...members.get(oid)!].map(kindOf));
    if (sub === 'members') {
      const m = members.get(oid)!; if (method === 'DELETE') return m.delete(sid!) ? { status: 204 } : err(404, 'Request_ResourceNotFound');
      const who = String(body['@odata.id']).split('/').at(-1)!, n = late.get(who) ?? 0; if (n > 0) { late.set(who, n - 1); return err(404, 'Request_ResourceNotFound'); }
      if (m.has(who)) return err(400, 'Request_BadRequest', "One or more added object references already exist for the following modified properties: 'members'."); m.add(who); return { status: 204 };
    }
    if (sub === 'assignLicense') { const add = body['addLicenses'] as O[], del = body['removeLicenses'] as string[]; if (add.length && !o['usageLocation']) return err(400, 'Request_BadRequest', 'License assignment cannot be done for user with invalid usage location.'); Object.assign(o, add.length ? lic() : del.length ? { assignedLicenses: [], licenseAssignmentStates: [] } : {}); return { status: 200, body: o }; }
    if (sub === 'sendMail') { out.mails.push(body); return { status: 202 }; }
    if (sub === 'revokeSignInSessions') return { status: 200, body: { value: true } };
    if (method === 'PATCH') { if (o['onPremisesSyncEnabled']) return err(400, 'Request_BadRequest', 'Unable to update the specified properties for on-premises mastered Directory Sync objects'); const { passwordProfile, ...rest } = body; if (passwordProfile) o['_password'] = (passwordProfile as O)['password']; Object.assign(o, rest); return { status: 204 }; }
    if (method === 'DELETE') { all.delete(oid); deleted.set(oid, { ...o, deletedDateTime: now }); return { status: 204 }; }
    return { status: 200, body: o };
  };
  const srv = http.createServer((q, s) => {
    let raw = ''; q.on('data', d => { raw += String(d); }); q.on('end', () => {
      const send = (status: number, b?: O, h: Record<string, string> = {}) => { s.writeHead(status, { 'content-type': 'application/json', ...h }).end(b ? JSON.stringify(b) : undefined); }, u = new URL(q.url!, 'http://x');
      if (u.pathname.endsWith('/authorize')) { const code = randomUUID(), back = u.searchParams.get('redirect_uri')!; codes.set(code, JSON.stringify([u.searchParams.get('code_challenge'), u.searchParams.get('nonce'), back])); s.writeHead(302, { location: `${back}/?code=${code}&state=${u.searchParams.get('state')}` }).end(); return; }
      if (u.pathname.endsWith('/token')) {
        const f = new URLSearchParams(raw), type = f.get('grant_type'); let nonce = '';
        if (type === 'authorization_code') { const [c, n, back] = JSON.parse(codes.get(f.get('code')!) ?? '[]') as string[]; nonce = n ?? ''; if (c !== createHash('sha256').update(f.get('code_verifier')!).digest('base64url') || back !== f.get('redirect_uri')) { send(400, { error: 'invalid_grant', error_description: 'bad code' }); return; } }
        if (type === 'client_credentials' && f.get('client_secret') !== 'secreto' || type === 'refresh_token' && !f.get('refresh_token')?.startsWith('r-')) { send(400, { error: type === 'refresh_token' ? 'invalid_grant' : 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.\r\nTrace' }); return; }
        send(200, { access_token: 'good', expires_in: 3600, ...(type === 'client_credentials' ? {} : { refresh_token: `r-${randomUUID()}`, id_token: `x.${Buffer.from(JSON.stringify({ nonce, preferred_username: 'admin@demo.test' })).toString('base64url')}.x` }) }); return;
      }
      if (u.pathname === '/file') { if (q.headers.authorization) out.leaked = true; s.writeHead(q.headers.authorization ? 400 : 200, { 'content-type': 'text/csv' }).end('\uFEFFReport Refresh Date,User Principal Name,Storage Used (Byte),Last Activity Date\r\n2026-12-20,ana@demo.test,1048576,2026-12-19\r\n'); return; }
      if (q.headers.authorization !== 'Bearer good') { send(401, { error: { code: 'InvalidAuthenticationToken', message: 'x' } }); return; }
      const path = q.url!.replace(/^\/v1\.0/, ''), body = raw ? JSON.parse(raw) as O : {};
      if (out.busy > 0) { out.busy--; send(429, { error: { code: 'TooManyRequests', message: 'x' } }, { 'retry-after': '1' }); return; }
      if (path === '/$batch') { let slow = 0; send(200, { responses: (body['requests'] as { id: string; method: string; url: string }[]).map((r, i) => i === 1 && out.log.length % 7 === 3 && !slow++ ? { id: r.id, status: 429, headers: { 'Retry-After': '1' } } : { id: r.id, ...answer(r.method, r.url, {}) }) }); return; }
      const r = answer(q.method!, path, body); if (r.location) s.writeHead(302, { location: r.location }).end(); else send(r.status, r.body);
    });
  });
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok)); out.url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`; void idle; return out;
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) { const g = await fakeGraph(Number(process.argv[2]) || 30); console.log(g.url); }
