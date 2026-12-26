import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { denyChildren, isProtected, parseSd, setProtection } from '../../src/main/ad/sd.ts';
import { encodePassword, fileTime, fillPattern, genTime, guidBytes, guidText, makePassword, plainName, sidBytes, sidText, toFileTime } from '../../src/main/ad/values.ts';
import { Audit } from '../../src/main/audit.ts';
import { replMeta } from '../../src/main/directory.ts';
import { csvCell, parseCsv, toCsv, toHtml, toXlsx, type Sheet } from '../../src/main/export.ts';
import { parseLdif, writeLdif } from '../../src/main/ldif.ts';
import { DEFS } from '../../src/main/reports/catalog.ts';
import { lastTurn } from '../../src/main/schedule.ts';
import { Sets } from '../../src/main/sets.ts';
import { parseSql } from '../../src/main/sql.ts';
import { parseFilter } from '../../src/main/ldap/filter.ts';
import { CATS, PACKS } from '../../src/shared/catalog.ts';

test('SQL becomes an LDAP filter', () => {
  const f = (w: string) => parseSql(`SELECT cn FROM objects WHERE ${w}`).filter;
  expect(f("a = 'x' AND (b <> '1' OR c IS NULL)")).toBe('(&(a=x)(|(!(b=1))(!(c=*))))'); expect(f("a LIKE 'Fin%' AND NOT b IN ('1','2')")).toBe('(&(a=Fin*)(!(|(b=1)(b=2))))');
  expect(f("a = '*)(cn=*'")).toBe('(a=\\2a\\29\\28cn=\\2a)'); expect(f('enabled = true')).toBe('(!(userAccountControl:1.2.840.113556.1.4.803:=2))');
  expect(parseSql("select * from users in 'OU=A,DC=x' scope onelevel order by cn desc limit 5;")).toMatchObject({ base: 'OU=A,DC=x', scope: 'one', limit: 5, order: { attr: 'cn', desc: true } });
  expect(parseSql('SELECT cn FROM objects WHERE lastLogonTimestamp < NOW() - 90 DAYS', 1e12).filter).toContain(toFileTime(1e12 - 90 * 864e5));
  for (const bad of ['', 'SELECT', 'SELECT cn FROM users WHERE', "SELECT cn FROM users WHERE a = 'x", 'DELETE FROM users', 'SELECT cn FROM users LIMIT 0', 'SELECT cn FROM users WHERE a = 1 b']) expect(() => parseSql(bad), bad).toThrow();
});
test('LDIF goes and comes back', () => {
  const ops = parseLdif('version: 1\n\n# note\ndn: CN=A,DC=x\nchangetype: modify\nreplace: title\ntitle:: w7FhbmTDug==\n-\nadd: member\nmember: CN=long\n  name,DC=x\n-\n\ndn: CN=B,DC=x\nobjectClass: user\ncn: B\n\ndn: CN=C,DC=x\nchangetype: delete\n\ndn: CN=D,DC=x\nchangetype: modrdn\nnewrdn: CN=E\ndeleteoldrdn: 1\nnewsuperior: OU=Z,DC=x\n');
  expect(ops.map(o => o.op)).toEqual(['modify', 'add', 'delete', 'rename']); expect(ops[0]).toMatchObject({ mods: [{ values: [Buffer.from('ñandú')] }, { values: ['CN=long name,DC=x'] }] });
  const again = parseLdif(writeLdif(ops)); expect(again).toEqual(ops); expect(parseLdif(writeLdif([{ op: 'add', dn: 'CN=Ñ,DC=x', attrs: { d: [' x', 'z'.repeat(400), 'a\nb'] } }]))[0]!.dn).toBe('CN=Ñ,DC=x');
  expect(() => parseLdif('dn: CN=A\nchangetype: modify\nfoo: x\n')).toThrow('line 3'); expect(() => parseLdif('hello')).toThrow('line 1');
});
test('dates, identifiers and passwords of Active Directory', () => {
  expect(fileTime('0')).toBeNull(); expect(fileTime('9223372036854775807')).toBeNull(); expect(fileTime(toFileTime(1700000000000))).toBe(1700000000000); expect(genTime('20261226044625.0Z')).toBe(Date.UTC(2026, 11, 26, 4, 46, 25));
  const s = 'S-1-5-21-3623811015-3361044348-30300820-1013', g = '6fcb5d1c-1a2b-4c3d-9e8f-0123456789ab'; expect(sidText(sidBytes(s))).toBe(s); expect(guidText(guidBytes(g))).toBe(g); expect(encodePassword('ñ').toString('hex')).toBe('2200f1002200');
  let n = 0; const random = (m: number) => n++ % m; for (let i = 0; i < 50; i++) { const p = makePassword(16, random); expect(p).toHaveLength(16); for (const r of [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/]) expect(p).toMatch(r); }
  expect(plainName(fillPattern('%givenName:1%%sn%', k => ({ givenName: 'Óscar', sn: 'Núñez Peña' })[k] ?? ''))).toBe('onunezpena');
});
test('protection against deletion is added and removed without touching the rest', () => {
  const ace = Buffer.alloc(8 + 28); ace[0] = 0; ace.writeUInt16LE(36, 2); ace.writeUInt32LE(0xf01ff, 4); sidBytes('S-1-5-21-1-2-3-512').copy(ace, 8);
  const sd = Buffer.alloc(28); sd[0] = 1; sd.writeUInt16LE(0x8004, 2); sd.writeUInt32LE(20, 16); sd[20] = 2; sd.writeUInt16LE(44, 22); sd.writeUInt16LE(1, 24); const b = Buffer.concat([sd, ace]);
  expect(isProtected(parseSd(b))).toBe(false); const on = setProtection(b, true); expect(isProtected(parseSd(on))).toBe(true); expect(parseSd(on).dacl).toHaveLength(2); expect(parseSd(setProtection(on, false)).dacl).toEqual(parseSd(b).dacl);
  const c = denyChildren(b)!; expect(parseSd(c).dacl![0]).toMatchObject({ allow: false, mask: 2 }); expect(denyChildren(c)).toBeNull();
});
test('replication details are read from what Windows publishes', () => {
  const x = '<DS_REPL_ATTR_META_DATA>\n\t<pszAttributeName>title</pszAttributeName>\n\t<dwVersion>3</dwVersion>\n\t<ftimeLastOriginatingChange>2026-05-01T10:00:00Z</ftimeLastOriginatingChange>\n\t<pszLastOriginatingDsaDN>CN=NTDS Settings,CN=DC1&amp;2,DC=x</pszLastOriginatingDsaDN>\n</DS_REPL_ATTR_META_DATA>\u0000';
  expect(replMeta([x, ''], 'DS_REPL_ATTR_META_DATA')).toEqual([{ pszAttributeName: 'title', dwVersion: '3', ftimeLastOriginatingChange: '2026-05-01T10:00:00Z', pszLastOriginatingDsaDN: 'CN=NTDS Settings,CN=DC1&2,DC=x' }]);
});
test('CSV: quotes, separators and formulas that would run in Excel', () => {
  expect(parseCsv('\uFEFFa;b\r\n"x;1";"di ""no"""\r\n')).toEqual([['a', 'b'], ['x;1', 'di "no"']]); expect(parseCsv('a,b\n"line\nbreak",2')).toEqual([['a', 'b'], ['line\nbreak', '2']]);
  expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"'); expect(csvCell('-5')).toBe('-5'); expect(csvCell('+52 55')).toBe("'+52 55");
});
const sheet = (cells: (string | number | boolean | null)[]): Sheet => ({ title: 'A/B: prueba [1] de un nombre larguísimo', cols: cells.map((_c, i) => ({ key: `c${i}`, es: `C${i}`, en: `C${i}`, type: i === 1 ? 'date' : 'text' })), rows: [{ conn: 'x', dn: 'CN=a', kind: 'user', off: false, cells }], connName: () => 'X', lang: 'es', meta: [] });
test('Excel and HTML escape what they are given', () => {
  const s = sheet(['<script>alert(1)</script> & \u0001', 1700000000000, null, true]), h = toHtml(s).toString(); expect(h).not.toContain('<script>alert'); expect(toCsv(s).toString()).toContain('<script>');
  const z = toXlsx([s, s]); const names: string[] = []; for (let i = 0; z.readUInt32LE(i) === 0x04034b50;) { const n = z.readUInt16LE(i + 26), size = z.readUInt32LE(i + 18), name = z.toString('utf8', i + 30, i + 30 + n), body = z.subarray(i + 30 + n, i + 30 + n + size), t = (z.readUInt16LE(i + 8) ? inflateRawSync(body) : body).toString(); names.push(name); if (name.includes('sheet1')) { expect(t).toContain('&lt;script&gt;'); expect(t).not.toContain('\u0001'); } if (name === 'xl/workbook.xml') { const l = [...t.matchAll(/<sheet name="([^"]+)"/g)].map(m => m[1]!); expect(new Set(l).size).toBe(2); expect(l.every(x => x.length <= 31 && !/[[\]/:]/.test(x))).toBe(true); } i += 30 + n + size; }
  expect(names).toContain('[Content_Types].xml');
});
test('the change log notices edited and missing lines', async () => {
  const f = path.join(mkdtempSync(path.join(os.tmpdir(), 'onering-a-')), 'audit.jsonl'), row = (dn: string) => ({ at: 1, who: 'a', conn: 'c', host: 'h', op: 'modify', dn, diff: [], ok: true }), a = new Audit(f);
  await Promise.all([a.add([row('1'), row('2')]), a.add([row('3')])]); expect(await a.verify()).toEqual({ ok: true, checked: 3 }); const l = readFileSync(f, 'utf8').trim().split('\n');
  writeFileSync(f, l.join('\n').replace('"dn":"2"', '"dn":"X"') + '\n'); expect(await new Audit(f).verify()).toMatchObject({ ok: false, brokenAt: 2 }); writeFileSync(f, [l[0], l[2]].join('\n') + '\n'); expect((await new Audit(f).verify()).ok).toBe(false);
  writeFileSync(f, l.join('\n') + '\n'); appendFileSync(f, 'junk\n'); expect((await new Audit(f).verify()).ok).toBe(false);
});
test('schedules run on their day, also in short months, and catch up once', () => {
  const at = (y: number, m: number, d: number, h = 0, n = 0) => new Date(y, m - 1, d, h, n).getTime(), s = (every: 'day' | 'week' | 'month', x = {}) => ({ every, weekday: 1, monthday: 31, time: '08:00', ...x });
  expect(lastTurn(s('day'), at(2026, 12, 26, 7))).toBe(at(2026, 12, 25, 8)); expect(lastTurn(s('day'), at(2026, 12, 26, 9))).toBe(at(2026, 12, 26, 8)); expect(lastTurn(s('week'), at(2026, 12, 26, 9))).toBe(at(2026, 12, 21, 8)); expect(lastTurn(s('week'), at(2026, 12, 21, 7))).toBe(at(2026, 12, 14, 8));
  expect(lastTurn(s('month'), at(2027, 3, 5))).toBe(at(2027, 2, 28, 8)); expect(lastTurn(s('month'), at(2027, 1, 31, 9))).toBe(at(2027, 1, 31, 8));
});
test('a hundred thousand rows are searched and sorted at once', () => {
  const s = new Sets(() => {}).make('t', [{ key: 'a', es: 'a', en: 'a', type: 'text' }, { key: 'n', es: 'n', en: 'n', type: 'number' }], ['c']);
  for (let i = 0; i < 100000; i++) s.push({ conn: 'c', dn: `CN=${i}`, kind: 'user', off: false, cells: [`Persona ${i}`, i % 7 ? i : null] }); s.running = false;
  const t = Date.now(), p = s.page(0, 3, { sort: 1, desc: true }); expect(p.rows.map(r => r.cells[1])).toEqual([99999, 99998, 99997]); expect(s.page(99999, 1, { sort: 1, desc: true }).rows[0]!.cells[1]).toBeNull();
  expect(s.page(0, 5, { find: 'persona 9999' }).count).toBe(19); expect(s.pick({ find: '9999', skip: [9999] })).toHaveLength(18); expect(Date.now() - t).toBeLessThan(5000);
});
test('the catalogue is complete: ids, filters, names and packs', () => {
  expect(DEFS.length).toBeGreaterThanOrEqual(190); expect(new Set(DEFS.map(d => d.id)).size).toBe(DEFS.length);
  for (const d of DEFS) { const p = Object.fromEntries(d.params.map(x => [x.key, x.value])), f = d.filter(p); if (f) parseFilter(f); expect(f || d.special, d.id).toBeTruthy(); expect(d.es && d.en && !!d.des === !!d.den, d.id).toBeTruthy(); expect(CATS.some(c => c[0] === d.cat), d.id).toBe(true); for (const t of d.tags) expect(PACKS.some(k => k.id === t), `${d.id} ${t}`).toBe(true); }
  for (const k of PACKS) expect(DEFS.filter(d => d.tags.includes(k.id)).length, k.id).toBeGreaterThan(5);
});
