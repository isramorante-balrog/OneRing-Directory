import { WinHost } from '../../src/main/win/index.ts';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { LdapClient } from '../../src/main/ldap/client.ts';
import { Reader, sizeOf, Writer } from '../../src/main/ldap/ber.ts';
import { canonical, escapeRdn, isUnder, nameOf, parentDn, sameDn, splitDn } from '../../src/main/ldap/dn.ts';
import { escapeFilter, parseFilter, writeFilter } from '../../src/main/ldap/filter.ts';
import { md4, ntHash, ntlmv2, Rc4 } from '../../src/main/ldap/ntlm.ts';
import { Directory } from '../../src/main/directory.ts';
import { newConn } from '../../src/shared/types.ts';
import { fake, type Fake } from '../fake.ts';

let f: Fake; beforeAll(async () => { f = await fake(2500); }); afterAll(() => f.close());
const open = async () => { const c = await LdapClient.connect({ host: '127.0.0.1', port: f.port, security: 'plain' }); await c.bind('cn=admin', 'secreta'); return c; };

test('results longer than a page arrive whole', async () => {
  const c = await open(), all = await c.all({ base: 'dc=demo,dc=test', filter: '(objectClass=inetOrgPerson)', pageSize: 700 });
  expect(all).toHaveLength(2500); expect(new Set(all.map(e => e.dn)).size).toBe(2500);
  expect(await c.all({ base: 'dc=demo,dc=test', filter: '(uid=p1*)', limit: 1050 })).toHaveLength(1050);
  await c.unbind();
});
test('many operations at once on one connection', async () => {
  const c = await open(), l = await Promise.all(Array.from({ length: 200 }, (_x, i) => c.read(`uid=p${i + 1},ou=people,dc=demo,dc=test`)));
  expect(l.every((e, i) => e?.attrs['uid']?.[0]?.toString() === `p${i + 1}`)).toBe(true); expect(await c.read('uid=nobody,ou=people,dc=demo,dc=test')).toBeNull(); await c.unbind();
});
test('searches that overlap do not mix their pages, even one inside another', async () => {
  const d = new Directory(newConn({ hosts: ['127.0.0.1'], port: f.port, security: 'plain', username: 'cn=admin', password: 'secreta', pageSize: 200 }), { trusted: () => undefined, askTrust: async () => true, askPassword: async () => null, changed: () => {}, win: new WinHost() }), o = { base: 'dc=demo,dc=test', filter: '(objectClass=inetOrgPerson)' };
  expect((await Promise.all(Array.from({ length: 12 }, () => d.all(o)))).map(l => l.length)).toEqual(Array(12).fill(2500));
  let n = 0; for await (const p of d.search({ ...o, pageSize: 1000 })) n += p.length + (await d.all(o)).length; expect(n).toBe(2500 * 4);
  await d.close();
});
test('add, modify and delete', async () => {
  const c = await open(), dn = 'uid=ñandú,ou=people,dc=demo,dc=test';
  await c.add(dn, { objectClass: ['inetOrgPerson'], cn: ['Ñandú (uno)'] }); await expect(c.add(dn, { cn: ['x'] })).rejects.toThrow('entryAlreadyExists');
  await c.modify(dn, [{ op: 'add', attr: 'mail', values: ['a@x', 'b@x'] }, { op: 'delete', attr: 'mail', values: ['a@x'] }]);
  expect((await c.all({ base: 'dc=demo,dc=test', filter: `(cn=${escapeFilter('Ñandú (uno)')})` }))[0]?.attrs['mail']?.map(String)).toEqual(['b@x']);
  await c.delete(dn); expect(await c.read(dn)).toBeNull(); await c.unbind();
});
test('wrong and empty passwords are refused, and a dropped connection fails what was waiting', async () => {
  const c = await LdapClient.connect({ host: '127.0.0.1', port: f.port, security: 'plain' });
  await expect(c.bind('cn=admin', 'mala')).rejects.toThrow('invalidCredentials'); await expect(c.bind('cn=admin', '')).rejects.toThrow('empty');
  const d = await open(); f.drop(); await expect(d.all({ base: 'dc=demo,dc=test' })).rejects.toThrow('closed the connection');
});
test('a search can be cancelled', async () => { const c = await open(), a = new AbortController(); a.abort(); await expect(c.all({ base: 'dc=demo,dc=test', signal: a.signal })).rejects.toThrow('CANCELLED'); await c.unbind(); });

test('BER numbers and lengths', () => {
  for (const n of [0, 1, 127, 128, 255, 256, 65535, 2147483647, -1, -128, -129, -2147483646]) expect(new Reader(new Writer().int(n).done()).int()).toBe(n);
  for (const n of [0, 127, 128, 300, 70000]) { const b = new Writer().str('x'.repeat(n)).done(); expect(sizeOf(b)).toBe(b.length); expect(sizeOf(b.subarray(0, -1))).toBe(0); expect(new Reader(b).str()).toHaveLength(n); }
});
test('names with odd characters', () => {
  const dn = 'CN=Ruiz\\, Ana \\"La Jefa\\",OU=A\\+B,DC=demo,DC=test';
  expect(splitDn(dn)).toHaveLength(4); expect(nameOf(dn)).toBe('Ruiz, Ana "La Jefa"'); expect(parentDn(dn)).toBe('OU=A\\+B,DC=demo,DC=test'); expect(canonical(dn)).toBe('demo.test/A+B/Ruiz, Ana "La Jefa"');
  for (const v of [' lead', 'trail ', '#x', 'a,b+c"d\\e<f>g;h=i', 'ñ\nDEL:1', ' ']) expect(nameOf(`CN=${escapeRdn(v)},DC=x`)).toBe(v);
  expect(sameDn('CN=a\\2Cb, DC=x', 'cn=A\\,B,dc=X')).toBe(true); expect(isUnder('CN=a,OU=ab,DC=x', 'OU=b,DC=x')).toBe(false);
});
test('filters: what is typed can never change their meaning', () => {
  const bytes = (t: string) => { const w = new Writer(); writeFilter(w, parseFilter(t)); return w.done().toString('hex'); };
  expect(bytes('(&(a=1)(!(b=*x*y))(c:1.2.840.113556.1.4.803:=2))')).toBe(bytes(' ( & (a=1) ( ! (b=*x*y) ) (c:1.2.840.113556.1.4.803:=2) ) '));
  expect(parseFilter(`(cn=${escapeFilter('*)(objectClass=*')})`)).toMatchObject({ op: '=', attr: 'cn' }); expect(bytes('cn=a')).toBe(bytes('(cn=a)'));
  for (const bad of ['', '(', '(a=1', '(a=1))', '(&)', '(a)', '(a b=1)', '(a=\\zz)', '(a=(b))']) expect(() => parseFilter(bad), bad).toThrow();
});
test('MD4, RC4 and NTLMv2 match the published examples', () => {
  expect(md4(Buffer.from('')).toString('hex')).toBe('31d6cfe0d16ae931b73c59d7e0c089c0'); expect(md4(Buffer.from('message digest')).toString('hex')).toBe('d9130a8164549fe818874806e1c7014b');
  expect(ntHash('Password').toString('hex')).toBe('a4f49c406510bdcab6824ee7c30fd852'); expect(ntlmv2('User', 'Domain', 'Password').toString('hex')).toBe('0c868a403bfd7a93a3001ef22ef02e3f');
  expect(new Rc4(Buffer.from('Key')).run(Buffer.from('Plaintext')).toString('hex')).toBe('bbf316e8d940af0ad3');
});
