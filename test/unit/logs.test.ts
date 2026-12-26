import { expect, test } from 'vitest';
import { endPoint } from '../../src/main/ldap/client.ts';
import { lapsBlob, readLaps } from '../../src/main/laps.ts';
import { logQuery, ranges, readDeeds, readEvent, TOPICS } from '../../src/main/logs.ts';
import { selfSigned } from '../smtp.ts';

const xml = (id: number, data: Record<string, string>, at = '2026-12-26T15:00:00.1234567Z') => `<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><Provider Name='x'/><EventID>${id}</EventID><TimeCreated SystemTime='${at}'/><Computer>dc1.demo.test</Computer></System><EventData>${Object.entries(data).map(([k, v]) => `<Data Name='${k}'>${v}</Data>`).join('')}<Data Name='Nada'/></EventData></Event>`;
const ana = { SubjectUserName: 'ana', SubjectDomainName: 'DEMO', SubjectUserSid: 'S-1-5-21-1-2-3-1100' };

test('events of the security log become who did what', () => {
  const change = (op: string, v: string, attr = 'title') => readEvent(xml(5136, { ...ana, OpCorrelationID: '{1}', ObjectDN: 'CN=Beto &amp; Co,OU=A,DC=x', ObjectClass: 'user', AttributeLDAPDisplayName: attr, AttributeValue: v, OperationType: op }));
  const l = readDeeds([change('%%14675', 'Viejo'), change('%%14674', 'Nuevo'), change('%%14674', 'Clave.1', 'ms-Mcs-AdmPwd'), readEvent(xml(4728, { ...ana, TargetUserName: 'Admins', TargetSid: 'S-1-5-21-1-2-3-512', MemberName: 'CN=Beto,OU=A,DC=x' }))], true);
  expect(l.map(d => [d.who, d.what, d.name, d.detail])).toEqual([['DEMO\\ana', 'Modificó un atributo', 'Beto & Co', 'title: Viejo → Nuevo'], ['DEMO\\ana', 'Modificó un atributo', 'Beto & Co', 'ms-Mcs-AdmPwd: ••••'], ['DEMO\\ana', 'Agregó al grupo', 'Admins', 'Beto']]);
  expect(l[0]).toMatchObject({ at: Date.parse('2026-12-26T15:00:00.123Z'), dc: 'dc1.demo.test', dn: 'CN=Beto & Co,OU=A,DC=x', kind: 'user' });
  const one = (id: number, d: Record<string, string>) => readDeeds([readEvent(xml(id, d))], false)[0];
  expect(one(4740, { ...ana, TargetUserName: 'beto', TargetDomainName: 'LAP-7' })).toMatchObject({ who: '', from: 'LAP-7' }); expect(one(4771, { TargetUserName: 'beto', Status: '0x18', IpAddress: '::ffff:10.0.0.9' })).toMatchObject({ detail: 'Wrong password', from: '10.0.0.9' });
  expect(one(4625, { TargetUserName: 'beto', Status: '0xc000006d', SubStatus: '0xc0000234', WorkstationName: 'PC', IpAddress: '-' })).toMatchObject({ detail: 'Account locked', from: 'PC' });
  expect(one(4742, { SubjectUserSid: 'S-1-5-18', TargetSid: 'S-1-5-21-1-2-3-1000' })).toBeUndefined(); expect(one(4738, { ...ana, TargetUserName: 'beto', DisplayName: 'Beto L', HomePath: '-', LogonHours: '%%1793' })?.detail).toBe('DisplayName: Beto L');
  const clear = readEvent("<Event><System><EventID>1102</EventID><TimeCreated SystemTime='2026-12-26T15:00:00Z'/><Computer>dc1</Computer></System><UserData><LogFileCleared xmlns='x'><SubjectUserSid>S-1</SubjectUserSid><SubjectUserName>ana</SubjectUserName><SubjectDomainName>DEMO</SubjectDomainName></LogFileCleared></UserData></Event>"); expect(readDeeds([clear], true)[0]).toMatchObject({ who: 'DEMO\\ana', name: 'dc1' });
});
test('the question stays inside what Windows accepts', () => {
  for (const ids of Object.values(TOPICS)) { const r = ranges(ids); expect(r.length).toBeLessThanOrEqual(10); for (const i of ids) expect(r.some(([a, b]) => i >= a && i <= b)).toBe(true); }
  expect(ranges([1, 2, 3, 9])).toEqual([[1, 3], [9, 9]]); expect(logQuery([4740], 1000)).toBe('*[System[(EventID=4740) and TimeCreated[timediff(@SystemTime) <= 1000]]]');
  const q = logQuery([5136], 1, { dn: "CN=O'Neil,DC=x", sid: 'S-1-5', guid: '' }); expect(q).toContain(`Data[@Name='ObjectDN']="CN=O'Neil,DC=x"`); expect(logQuery([5136], 1, { dn: `CN=a'b"c`, sid: 'S-1-5', guid: '' })).not.toContain('ObjectDN');
});
test('an encrypted LAPS password is opened, and a broken one is refused', async () => {
  const secret = Buffer.from('{"n":"Admin","t":"1d8161b41c41cde","p":"A6a3#7%eb!"}\0', 'utf16le'), b = Buffer.alloc(16 + secret.length); b.writeUInt32LE(secret.length, 8); secret.copy(b, 16);
  expect(await readLaps(b, async x => x)).toMatchObject({ account: 'Admin', password: 'A6a3#7%eb!' }); expect(new Date((await readLaps(b, async x => x)).at!).getUTCFullYear()).toBe(2022);
  expect(() => lapsBlob(b.subarray(0, 40))).toThrow(/format/); await expect(readLaps(b, async () => Buffer.from('x'))).rejects.toThrow(/format/);
});
test('the certificate of the connection is identified as the standard says', async () => {
  const { X509Certificate, createHash } = await import('node:crypto');
  for (const h of ['sha256', 'sha384'] as const) { const c = selfSigned(h); expect(new X509Certificate(c.cert).checkIP('127.0.0.1')).toBe('127.0.0.1'); expect(endPoint(c.der)).toEqual(Buffer.concat([Buffer.from('tls-server-end-point:'), createHash(h).update(c.der).digest()])); }
});
