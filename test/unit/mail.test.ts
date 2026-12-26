import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { Engine } from '../../src/main/engine.ts';
import { address, addresses, mime, smtp, word, type Letter } from '../../src/main/mail.ts';
import { emptyDoc } from '../../src/main/vault.ts';
import { DEFAULT_SETTINGS, newConn, newTenant, type Doc, type MailSettings, type PromptReq, type Schedule } from '../../src/shared/types.ts';
import { fake } from '../fake.ts';
import { fakeGraph } from '../graph.ts';
import { fakeSmtp, parts } from '../smtp.ts';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'onering-mail-')), base: MailSettings = { ...DEFAULT_SETTINGS.mail, how: 'smtp', host: '127.0.0.1', from: 'reportes@demo.test' }, yes = async () => true;
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const letter = (p: Partial<Letter> = {}): Letter => ({ from: 'reportes@demo.test', to: ['ana@demo.test', 'beto@demo.test'], subject: 'Revisión de accesos, año 2026', html: '<p>ñ</p>', text: '.hola\r\n.\r\nñ', files: [{ name: 'a b.csv', data: Buffer.from('\uFEFFx,y\r\n1,ñ\r\n') }], ...p });

test('a report arrives whole through each kind of server', async () => {
  for (const [mode, auth] of [['starttls', 'PLAIN'], ['tls', 'LOGIN'], ['none', '']] as const) {
    const s = await fakeSmtp(mode, { auth }); try {
      await smtp({ ...base, port: s.port, tls: mode, ...(auth ? { user: 'reportes', password: 'secreta' } : {}) }, letter(), yes); const m = s.mails[0]!, p = parts(m.raw);
      expect(m).toMatchObject({ from: 'reportes@demo.test', to: ['ana@demo.test', 'beto@demo.test'], secure: mode !== 'none', user: auth ? 'reportes' : '' });
      expect(p.map(x => [x.type, x.name])).toEqual([['text/plain', ''], ['text/html', ''], ['text/csv', 'a b.csv']]); expect(p[0]!.data.toString()).toBe('.hola\r\n.\r\nñ'); expect(p[2]!.data).toEqual(letter().files[0]!.data);
      expect(/^Subject: (.*)$/m.exec(m.raw)![1]).toContain('=?UTF-8?B?');
    } finally { s.close(); }
  }
});
test('nothing leaves when the server cannot be trusted or refuses', async () => {
  const s = await fakeSmtp('starttls', { max: 2000 }), m = { ...base, port: s.port, user: 'reportes', password: 'secreta' }; try {
    await expect(smtp(m, letter(), async () => false)).rejects.toThrow('CERT_REJECTED'); await expect(smtp({ ...m, password: 'otra' }, letter(), yes)).rejects.toThrow(/SMTP 535/); await expect(smtp({ ...m, tls: 'none' }, letter(), yes)).rejects.toThrow(/never sent without encryption/);
    await expect(smtp(m, letter({ to: ['nadie@demo.test'] }), yes)).rejects.toThrow(/SMTP 550/); await expect(smtp(m, letter({ files: [{ name: 'x.csv', data: Buffer.alloc(5000) }] }), yes)).rejects.toThrow('TOO_LARGE'); expect(s.mails).toHaveLength(0);
  } finally { s.close(); }
  const plain = await fakeSmtp('none'); try { await expect(smtp({ ...base, port: plain.port }, letter(), yes)).rejects.toThrow(/does not offer STARTTLS/); } finally { plain.close(); }
});
test('addresses and headers cannot smuggle anything', () => {
  for (const bad of ['', 'ana', 'ana@demo.test\r\nRCPT TO:<x@y.z>', 'a <b@c.d>', 'a@b.c>', 'ñ@demo.test']) expect(() => address(bad), bad).toThrow(/not a valid/); expect(addresses(['A@b.c', ' a@b.c'])).toEqual(['a@b.c']);
  expect(word('hola\r\nBcc: x@y.z')).toBe('hola Bcc: x@y.z'); for (const l of word('ñ'.repeat(200)).split('\r\n ')) expect(l.length).toBeLessThanOrEqual(75);
  const raw = mime(letter({ files: [{ name: 'a"\r\nX: 1.csv', data: Buffer.alloc(200) }] })).toString(); expect(raw).not.toMatch(/^X: 1/m); for (const l of raw.split('\r\n')) { expect(l.length).toBeLessThan(200); expect(l.startsWith('.')).toBe(false); }
});
test('a schedule saves, sends, stays quiet, and says what failed', async () => {
  const l = await fake(20), g = await fakeGraph(), s = await fakeSmtp('starttls'); process.env.ORD_GRAPH_URL = process.env.ORD_LOGIN_URL = g.url; const asked: string[] = [];
  const doc: Doc = emptyDoc(); doc.conns.push(newConn({ id: 'l', name: 'Demo', hosts: ['127.0.0.1'], port: l.port, security: 'plain', username: 'cn=admin', password: 'secreta' })); doc.tenants.push(newTenant({ id: 'ten', name: 'Demo 365', tenant: 'demo.test', clientId: 'c', mode: 'app', secret: 'secreto' }));
  const e = new Engine({ doc: () => doc, ask: async (r: PromptReq) => { asked.push(r.type); return { trust: 'always' }; }, trust: async (h, fingerprint) => { doc.trusted[h] = { fingerprint, addedAt: 0 }; }, tell: () => {}, pdf: async b => b, manifests: tmp, data: tmp, version: '0', fetch: (u, i) => fetch(u, i), commit: async () => {}, news: () => {}, userName: () => 'x', browse: async () => {} });
  const job = (p: Partial<Schedule>): Schedule => ({ id: 's', name: 'Revisión', reports: ['ldap-people'], conns: ['l'], formats: ['csv'], folder: '', params: {}, every: 'day', weekday: 1, monthday: 1, time: '08:00', on: true, updatedAt: 0, mailTo: ['ana@demo.test'], attach: true, ...p });
  try {
    await expect(e.runSchedule(job({}))).rejects.toThrow(/Set up the email/); doc.settings.mail = { ...base, port: s.port, user: 'reportes', password: 'secreta' };
    expect(await e.runSchedule(job({}))).toBe(''); expect(parts(s.mails[0]!.raw).map(p => p.name).filter(Boolean)).toHaveLength(2); expect(parts(s.mails[0]!.raw)[0]!.data.toString()).toMatch(/: 20/); await e.mailTest('ana@demo.test'); expect(asked).toEqual(['trust']);
    const dir = await e.runSchedule(job({ folder: path.join(tmp, 'out'), attach: false })); expect(readdirSync(dir)).toContain('manifest.json'); expect(parts(s.mails[2]!.raw).every(p => !p.name)).toBe(true); expect(parts(s.mails[2]!.raw)[0]!.data.toString()).toContain(dir);
    await e.runSchedule(job({ reports: ['ldap-dup-uid'], quiet: true })); expect(s.mails).toHaveLength(3);
    s.max = 1500; await expect(e.runSchedule(job({}))).rejects.toThrow(/too large/); s.max = 4000; await e.runSchedule(job({ folder: path.join(tmp, 'big'), formats: ['html'] })); expect(parts(s.mails.at(-1)!.raw)[0]!.data.toString()).toMatch(/pesan más/); s.max = 0;
    s.close(); await expect(e.runSchedule(job({ folder: path.join(tmp, 'kept') }))).rejects.toThrow(/Correo: .*ECONNREFUSED/); expect(readdirSync(path.join(tmp, 'kept'))).toHaveLength(1);
    doc.settings.mail = { ...base, how: 'graph', tenant: 'ten', from: '' }; await expect(e.runSchedule(job({}))).rejects.toThrow(/Write the mailbox/); doc.settings.mail.from = 'ana@demo.test'; await e.runSchedule(job({}));
    const m = g.mails[0] as { message: { toRecipients: unknown; attachments: { name: string }[] } }; expect(m.message.toRecipients).toEqual([{ emailAddress: { address: 'ana@demo.test' } }]); expect(m.message.attachments).toHaveLength(2);
  } finally { await e.lock(); l.close(); g.close(); s.close(); }
});
