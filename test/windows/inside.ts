// Runs inside the test domain controller, as its administrator: what only Windows can do, against a real domain.
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { Obj } from '../../src/main/ad/values.ts';
import { Directory, type Host } from '../../src/main/directory.ts';
import { readLaps } from '../../src/main/laps.ts';
import { LdapClient } from '../../src/main/ldap/client.ts';
import { whoDid, whoTouched } from '../../src/main/logs.ts';
import { WinHost } from '../../src/main/win/index.ts';
import { newConn, type Conn } from '../../src/shared/types.ts';

const PW = 'Anillo-Unico-1', B = 'DC=rivendell,DC=test', dc = `${os.hostname()}.rivendell.test`, win = new WinHost(); let failed = 0;
const typedWho = { username: 'RIVENDELL\\administrator', password: PW };
const host: Host = { trusted: () => undefined, askTrust: async () => true, askPassword: async () => null, changed: () => {}, win };
const dir = (p: Partial<Conn>) => new Directory(newConn({ hosts: [dc], ...p }), host), ok = (v: unknown, what: string) => { if (!v) throw new Error(what); };
const step = async (name: string, f: () => Promise<unknown>) => { const t = Date.now(); try { console.log(`ok   ${name} (${Date.now() - t} ms) ${(await f()) ?? ''}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e instanceof Error ? e.stack?.split('\n').slice(0, 6).join('\n     ') : String(e)}`); } };
const session = dir({ auth: 'session', security: 'ldaps' }), sealed = dir({ auth: 'session', security: 'sealed' }), typed = dir({ security: 'ldaps', username: 'RIVENDELL\\administrator', password: PW });

async function main(): Promise<void> {
  console.log(os.version(), process.version, dc);
  for (const security of ['ldaps', 'sealed', 'starttls'] as const) await step(`the session of Windows enters with ${security}`, async () => {
    let pkg = () => ''; const c = await LdapClient.connect({ host: dc, port: security === 'ldaps' ? 636 : 389, security, trust: async () => true });
    try { await c.bindSession(async (spn, seal, binding) => { const s = await win.session(spn, undefined, seal, binding); pkg = () => s.pkg; return s; }); const who = (await c.extended('1.3.6.1.4.1.4203.1.11.3'))?.toString(); ok(/RIVENDELL\\administrator/i.test(who ?? ''), `who: ${who}`); return `${who} ${pkg()}`; } finally { await c.unbind(); }
  });
  for (const security of ['sealed', 'ldaps'] as const) await step(`an account typed for Windows uses Kerberos with ${security}`, async () => {
    const c = await LdapClient.connect({ host: dc, port: security === 'ldaps' ? 636 : 389, security, trust: async () => true }); let pkg = () => '';
    try { await c.bindSession(async (spn, seal, binding) => { const s = await win.session(spn, typedWho, seal, binding); pkg = () => s.pkg; return s; }); const n = (await c.all({ base: `CN=Schema,CN=Configuration,${B}`, attrs: ['*'] })).length; ok(n > 1500 && pkg() === 'Kerberos', `${n} ${pkg()}`); return `${pkg()} ${n}`; } finally { await c.unbind(); }
  });
  await step('a wrong binding is refused, so the sign-in is really tied to the certificate', async () => {
    const c = await LdapClient.connect({ host: dc, port: 636, security: 'ldaps', trust: async () => true });
    try { await c.bindSession((spn, seal) => win.session(spn, typedWho, seal, Buffer.concat([Buffer.from('tls-server-end-point:'), Buffer.alloc(32, 7)]))); } catch (e) { ok(!/sign\/seal/.test(String(e)), String(e)); return String(e); } finally { c.destroy(); } throw new Error('it was accepted');
  });
  await step('large answers and parallel work through the sealed session', async () => {
    await sealed.open(); const [a, b] = await Promise.all([sealed.all({ base: sealed.info.schema!, attrs: ['*'] }), session.open().then(() => session.all({ base: session.info.schema!, attrs: ['*'] }))]); ok(a.length > 1500 && a.length === b.length, `${a.length} and ${b.length}`);
    await Promise.all(Array.from({ length: 200 }, () => sealed.read(B, ['objectSid']))); return `${a.length} objects`;
  });
  const user = `CN=interno,CN=Users,${B}`, sam = 'interno';
  await step('changes through the session', async () => {
    await (await sealed.open()).add(user, { objectClass: ['user'], sAMAccountName: [sam], userAccountControl: ['514'] }); await sealed.modify(user, [{ op: 'replace', attr: 'title', values: ['Uno'] }]); await sealed.modify(user, [{ op: 'replace', attr: 'title', values: ['Dos'] }]);
    await sealed.modify(user, [{ op: 'replace', attr: 'unicodePwd', values: [Buffer.from('"Otra-Clave-9"', 'utf16le')] }]); await sealed.modify(user, [{ op: 'replace', attr: 'userAccountControl', values: ['512'] }]); await sealed.modify(`CN=Backup Operators,CN=Builtin,${B}`, [{ op: 'add', attr: 'member', values: [user] }]);
    const c = await LdapClient.connect({ host: dc, port: 636, security: 'ldaps', trust: async () => true }); await c.bind(`${sam}@rivendell.test`, 'mala').then(() => { throw new Error('entered'); }, () => {}); c.destroy(); await new Promise(r => setTimeout(r, 5000));
  });
  // The directory writes its own events down about ten seconds later than the accounts manager.
  await step('the log has every change', async () => {
    const t = Date.now(); while (!(await whoTouched(await session.open().then(() => session), { conn: 'x', dn: user }, 1, true)).rows.some(r => r.detail === 'title: Uno → Dos')) { ok(Date.now() - t < 9e4, 'the change of title never arrived'); await new Promise(r => setTimeout(r, 2000)); } return `${Math.round((Date.now() - t) / 1000)} s more`;
  });
  for (const [n, d] of [['the session', session], ['a typed password', typed]] as const) await step(`who did it, read with ${n}`, async () => {
    await d.open(); const { deeds, notes } = await whoDid(d, 'all', 1, true), mine = deeds.filter(x => x.name === sam || x.detail === sam), has = (what: string, detail = '') => ok(mine.some(x => x.what === what && x.detail.includes(detail) && /RIVENDELL\\administrator/i.test(x.who)), `${what} ${detail}: ${JSON.stringify(mine)}`);
    has('Creó el usuario'); has('Habilitó la cuenta'); has('Restableció la contraseña'); has('Agregó al grupo', sam); has('Creó el objeto'); has('Modificó un atributo', 'title: Uno → Dos'); ok(mine.every(x => x.dn), 'every row opens its object'); ok(!JSON.stringify(deeds).includes('Otra-Clave'), 'no password'); return `${deeds.length} deeds ${notes.join(' ')}`;
  });
  await step('who touched one object', async () => { const { rows } = await whoTouched(session, { conn: 'x', dn: user }, 1, true); ok(rows.some(r => r.detail === 'title: Uno → Dos') && rows.some(r => r.what === 'Agregó al grupo') && rows.some(r => r.what === 'Habilitó la cuenta'), JSON.stringify(rows)); return `${rows.length} rows`; });
  await step('failed sign-ins and policies', async () => { const { deeds } = await whoDid(session, 'failed', 1, true); ok(deeds.some(d => d.name.startsWith(sam)), JSON.stringify(deeds.slice(0, 5))); return `${JSON.stringify(deeds.find(d => d.name.startsWith(sam)))} policy ${(await whoDid(session, 'policy', 1, true)).deeds.length}`; });
  await step('what the domain encrypts for a group is opened', async () => {
    const b = await win.protect(`SID=${session.info.sid}-512`, Buffer.from('hola')); for (const [n, d] of [['session', session], ['typed', typed]] as const) ok((await d.decrypt(b).catch(e => { throw new Error(`${n}: ${String(e)}`); })).toString() === 'hola', n);
    const no = await win.protect(`SID=${session.info.sid}-501`, Buffer.from('no')); await session.decrypt(no).then(() => { throw new Error('opened'); }, e => ok(/not one of those/.test(String(e)), String(e)));
  });
  await step('Windows LAPS, as Windows itself stored it', async () => {
    const o = new Obj((await (await session.open()).read(`CN=${os.hostname()},OU=Domain Controllers,${B}`, ['msLAPS-EncryptedDSRMPassword']))!), b = o.raw('msLAPS-EncryptedDSRMPassword');
    if (!b) { const has = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Command Get-LapsADPassword -ErrorAction SilentlyContinue).Name']).toString().trim(); if (has) throw new Error('nothing was stored'); return 'this Windows has no LAPS'; }
    for (const d of [session, typed]) { const l = await readLaps(b, x => d.decrypt(x)); ok(l.password.length > 10 && l.at && Math.abs(Date.now() - l.at) < 864e5, `${l.account} ${l.at}`); } return 'opened';
  });
  if (failed) try { console.log(execFileSync('powershell', ['-NoProfile', '-Command', `auditpol /get /category:* /r | ConvertFrom-Csv | Select-Object -Property 'Subcategory','Inclusion Setting' | Where-Object 'Inclusion Setting' -ne 'No Auditing' | Format-Table -AutoSize; Import-Module ActiveDirectory; foreach ($Dn in '${B}', 'CN=Users,${B}', '${user}') { $Dn; (Get-Acl "AD:\\$Dn" -Audit).Audit | Format-Table IdentityReference, ActiveDirectoryRights, IsInherited, InheritanceType -AutoSize }; Get-WinEvent -LogName Security -MaxEvents 20000 | Group-Object Id | Sort-Object Count -Descending | Select-Object -First 40 Count, Name | Format-Table -AutoSize; foreach ($Id in 5136, 5137) { (Get-WinEvent -FilterHashtable @{ LogName = 'Security'; Id = $Id } -MaxEvents 1 -ErrorAction SilentlyContinue).ToXml() }`], { maxBuffer: 1 << 24, stdio: ['ignore', 'pipe', 'inherit'] }).toString()); } catch (e) { console.log(String((e as { stdout?: Buffer }).stdout ?? e)); }
  await (await sealed.open()).delete(user); for (const d of [session, sealed, typed]) await d.close(); win.close(); console.log(failed ? `${failed} failed` : 'all passed'); setTimeout(() => process.exit(failed ? 1 : 0), 500);
}
void main().catch(e => { console.log('FAIL', e); process.exit(1); });
