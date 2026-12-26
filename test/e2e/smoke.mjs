// The whole desktop app against real directory servers. Start them first: sudo test/lab/lab.sh up
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { call, createVault, launch, step } from './driver.mjs';

const { app, page, errors, profile } = await launch(), out = mkdtempSync(path.join(os.tmpdir(), 'onering-out-'));
page.setDefaultTimeout(20000);
const S = 'DC=rivendell,DC=test', run = Date.now().toString(36).slice(-5), OU = `OU=E2E ${run},${S}`, X = a => page.locator(`[aria-label="${a}"]`).first(), rail = t => page.locator('.rail button', { hasText: t }).click(), btn = t => page.locator('button:visible', { hasText: t }).first();
const eq = (a, b, why = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${why} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const until = async (f, why) => { for (let i = 0; i < 100; i++) { const v = await f(); if (v) return v; await page.waitForTimeout(100); } throw new Error(why); };
const attr = async (dn, a) => (await call(page, 'dir:get', { conn: 'riv', dn })).attrs.find(x => x.name === a)?.values ?? [];
const apply = async n => { await page.locator('.steps .step').first().waitFor(); if (await page.getByLabel(/to confirm$/).count()) await page.getByLabel(/to confirm$/).fill(String(n)); await page.locator('.dialog footer button', { hasText: /^Apply/ }).click(); await page.locator('.dialog header small', { hasText: /Finished/ }).waitFor({ timeout: 60000 }); eq(await page.locator('.step.error').count(), 0, 'errors'); };
const closeAll = async () => { for (let i = 0; i < 5 && await page.locator('.veil').count(); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(80); } };
// Save and open dialogs answer by themselves, inside a temporary folder.
await app.evaluate(({ dialog }, dir) => { globalThis.saved = []; dialog.showSaveDialog = async (_w, o) => { const f = `${dir}/${o.defaultPath.split(/[\\/]/).pop()}`; globalThis.saved.push(f); return { canceled: false, filePath: f }; }; dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [globalThis.toOpen] }); }, out);
const saved = () => app.evaluate(() => globalThis.saved.at(-1)), toOpen = f => app.evaluate((_e, x) => { globalThis.toOpen = x; }, f);

await step('create the vault', () => createVault(page));
await call(page, 'doc:settings', { lang: 'en' });
await step('add a domain, check its certificate and connect', async () => {
  await btn('Add domain').click(); await page.getByLabel('Servers (optional)').fill('10.77.0.2'); await page.getByLabel('Display name').fill('Rivendell'); await page.getByLabel('User', { exact: true }).fill('administrator@rivendell.test'); await page.getByLabel('Password', { exact: true }).fill('Wrong-1');
  await btn('Test connection').click(); await page.locator('.trust').waitFor(); await page.locator('.dialog', { has: page.locator('.trust') }).locator('footer .primary').click(); await page.locator('.dialog .bad, .dialog .note.bad').first().waitFor();
  await page.getByLabel('Password', { exact: true }).fill('Anillo-Unico-1'); await btn('Test connection').click(); await page.locator('.dialog .result').waitFor(); await btn('Save and connect').click(); await page.locator('.domain .dot.on').waitFor(); await page.locator('.tiles b', { hasText: /^\d/ }).first().waitFor();
  const doc = await call(page, 'doc:get'); eq(doc.conns[0].password, undefined, 'the password reached the window');
});
await call(page, 'doc:put', 'conns', { ...(await call(page, 'doc:get')).conns[0], id: 'riv', password: 'Anillo-Unico-1', hasPassword: undefined }); await call(page, 'doc:remove', 'conns', (await call(page, 'doc:get')).conns.find(c => c.id !== 'riv').id);
const conn = (id, name, host, security, username, port = 0) => call(page, 'doc:put', 'conns', { id, name, updatedAt: 0, hosts: [host], domain: '', port, security, username, password: 'Anillo-Unico-1', savePassword: true, baseDn: '', env: 'test', readOnly: false, order: 0, pageSize: 1000 });
await step('several directories at once, each with its own kind of security', async () => {
  await conn('gon', 'Gondor', '10.77.0.3', 'sealed', 'GONDOR\\administrator'); await conn('shi', 'Shire', '127.0.0.1', 'plain', 'cn=admin,dc=shire,dc=test', 3890);
  for (const c of ['riv', 'gon', 'shi']) eq((await call(page, 'conn:open', c)).state, 'on', c);
  eq(await page.locator('.domain .dot.on').count(), 3);
});
await step('create an OU from the tree', async () => {
  await rail('Explorer'); await page.locator('.node', { hasText: 'rivendell.test' }).click(); await btn('Create').click(); await page.locator('.menu button', { hasText: /organizational unit/i }).click();
  await page.locator('.dialog .grid').getByLabel('Name', { exact: true }).fill(`E2E ${run}`); await btn('Review').click(); await apply(1); await closeAll(); await page.locator('.node', { hasText: `E2E ${run}` }).click(); await page.locator('.gridempty').waitFor();
});
await step('import 300 people from a CSV with accents, quotes and repeated names', async () => {
  const f = path.join(out, 'people.csv'); writeFileSync(f, '\uFEFFgivenName,sn,department,title\r\n' + Array.from({ length: 300 }, (_x, i) => `José ${run},"Núñez, ${i % 100}",${i % 2 ? 'Quality' : 'Finance'},Analyst`).join('\r\n')); await toOpen(f);
  await btn('Import CSV').click(); await btn('Choose file').click(); await page.locator('.peek').waitFor(); await btn('Review').click(); await page.locator('.steps .step').first().waitFor({ timeout: 40000 }); await apply(300);
  await btn('Save passwords').click(); const t = readFileSync(await until(saved, 'no file'), 'utf8'); eq(t.trim().split('\n').length, 301, 'passwords file'); await closeAll();
  await until(async () => /300/.test(await page.locator('.count').innerText()), 'not listed');
});
await step('edit one person, see before and after, undo', async () => {
  await page.locator('.gr').nth(2).click(); const p = page.locator('.objpane'); await p.locator('.form').first().waitFor(); const id = await call(page, 'dir:list', 'riv', OU, false); await until(async () => !(await call(page, 'set:info', id)).running, 'still running'); const { dn } = (await call(page, 'set:rows', id, 2, 1, {})).rows[0];
  await p.getByLabel('Job title').fill('Lead Analyst'); await p.locator('.savebar .primary').click(); await page.locator('.diff .after', { hasText: 'Lead Analyst' }).waitFor(); eq((await page.locator('.diff .before').allInnerTexts()).some(t => t.includes('Analyst')), true, 'before'); await apply(1); eq(await attr(dn, 'title'), ['Lead Analyst']);
  await btn('Undo').click(); await apply(1); eq(await attr(dn, 'title'), ['Analyst']); await closeAll(); await p.locator('[aria-label="Close"]').click();
});
await step('select by filter and disable in bulk, with a typed confirmation', async () => {
  await page.locator('.grid-wrap .search input').fill('quality'); await page.waitForTimeout(150); await page.locator('.grid-wrap .search input').fill('nunez'); await page.waitForTimeout(400);
  await page.locator('.grid-wrap .search input').fill('José'); await page.waitForTimeout(400); await X('Select all').check(); await page.locator('.selbar button', { hasText: 'Disable' }).click(); await page.locator('.steps .step').first().waitFor();
  eq(await page.locator('.dialog footer .danger, .dialog footer .primary').last().isDisabled(), true, 'can be applied without confirming'); await apply(300);
  const f = readdirSync(path.join(profile, 'manifests')).filter(x => /^onering_manifest_disable_/.test(x)); eq(f.length, 1, 'manifest'); const m = JSON.parse(readFileSync(path.join(profile, 'manifests', f[0]), 'utf8')); eq(JSON.stringify(m).includes('Anillo-Unico'), false); await closeAll();
});
await step('delegate control of the folder, see who can, and undo it', async () => {
  const node = page.locator('.node', { hasText: `E2E ${run}` }), rights = async () => (await call(page, 'dir:acl', { conn: 'riv', dn: OU })).aces.length;
  const before = await rights(); await node.click({ button: 'right' }); await page.locator('.menu button', { hasText: 'Delegate control' }).click(); await page.locator('.dialog').getByPlaceholder('Search for a group').fill('Domain Users'); await page.locator('.dialog .finder button', { hasText: 'Domain Users' }).first().click();
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'delegate.png') }); await page.locator('.dialog footer .primary').click(); await apply(1); if (await rights() === before) throw new Error('nothing was delegated');
  await btn('Undo').click(); await apply(1); eq(await rights(), before, 'undo'); await closeAll();
});
await step('a report, its summary, and every export format', async () => {
  await rail('Reports'); await X('Search reports').fill('disabled users'); await page.locator('.reports li button:not(.ib)').first().click(); await until(async () => /result/.test(await page.locator('.count').innerText()) && !await page.locator('.count .spin').count(), 'no result');
  await X('Summary by column').click(); await page.locator('.summary li').first().waitFor();
  for (const [t, ext, sig] of [['Excel', 'xlsx', 'PK'], ['CSV', 'csv', '\uFEFF'], ['PDF', 'pdf', '%PDF'], ['HTML', 'html', '<!'], ['JSON', 'json', '{']]) {
    await page.locator('.grid-wrap .tools button', { hasText: 'Export' }).click(); await page.locator('.menu button', { hasText: t }).click(); const f = await until(async () => { const x = await saved(); return x?.endsWith(ext) && existsSync(x) && statSync(x).size > 100 ? x : 0; }, `${ext} not written`);
    const b = readFileSync(f, 'utf8'); if (!b.startsWith(sig)) throw new Error(`${ext} starts with ${JSON.stringify(b.slice(0, 8))}`);
  }
});
await step('an evidence package in a ZIP with fingerprints', async () => {
  await rail('Reports'); await page.locator('.library nav button', { hasText: 'PCI' }).click(); await page.locator('.reports input').nth(0).check(); await page.locator('.reports input').nth(1).check(); await btn('Download 2').click(); await btn('Generate 2').click(); await page.locator('.toasts', { hasText: 'Package saved' }).waitFor({ timeout: 60000 }); const f = await saved(); eq(f.endsWith('.zip'), true, f);
});
await step('a scheduled report writes its files', async () => {
  await call(page, 'doc:put', 'schedules', { id: 's1', name: 'Weekly', reports: ['users-disabled'], conns: ['riv'], formats: ['csv', 'pdf'], folder: path.join(out, 'sched'), params: {}, every: 'day', weekday: 1, monthday: 1, time: '00:00', on: true, updatedAt: 0 });
  const d = await call(page, 'schedule:run', 's1'); eq(readdirSync(d).some(f => f.endsWith('.pdf')), true, String(d)); await rail('Scheduled'); await page.locator('.rows li', { hasText: 'Weekly' }).waitFor();
});
await step('security review', async () => { await rail('Security'); await btn('Review now').click(); await page.locator('.findings li').first().waitFor({ timeout: 60000 }); });
await step('LDAP, SQL and LDIF consoles, with their errors', async () => {
  await rail('Console'); const ed = page.locator('.editor textarea'); await ed.fill(`(&(objectClass=user)(sn=Núñez, 1)`); await page.locator('.errline').waitFor(); await ed.fill(`(&(objectClass=user)(givenName=José ${run})(sn=Núñez, 1))`); await page.locator('.errline').waitFor({ state: 'detached' }); await ed.press('Control+Enter'); await page.locator('.count', { hasText: /^3 results/ }).waitFor();
  await page.locator('.seg button', { hasText: 'SQL' }).click(); await ed.fill(`SELECT COUNT(*) FROM users WHERE givenName = 'José ${run}' AND department = 'Finance'`); await ed.press('Control+Enter'); await page.locator('.gr', { hasText: '150' }).first().waitFor();
  await page.locator('.seg button', { hasText: 'LDIF' }).click(); await ed.fill(`dn: OU=Sub,${OU}\nchangetype: add\nobjectClass: organizationalUnit\n`); await btn('Review changes').click(); await apply(1); await closeAll();
});
await step('PowerShell: objects, warnings, errors, and nothing changed when simulating', async () => {
  const keep = path.join(out, 'keep.txt'); writeFileSync(keep, 'x'); await page.locator('.seg button', { hasText: 'PowerShell' }).click(); await page.locator('.editor textarea').fill(`$OneRing | Select-Object Server, BaseDN\nRemove-Item '${keep}'\nWrite-Warning 'careful'\nGet-Nothing`); await page.locator('#ps-run:enabled').click(); await page.locator('.ps-end').waitFor({ timeout: 60000 });
  await page.locator('.pstable td', { hasText: S }).first().waitFor(); eq(existsSync(keep), true, 'a simulation deleted a file'); await page.locator('.ps-warning', { hasText: 'careful' }).waitFor(); await page.locator('.ps-error', { hasText: 'Get-Nothing' }).waitFor();
  await page.locator('.editor textarea').fill('Start-Sleep 60'); await page.locator('#ps-run').click(); await btn('Stop').click(); await page.locator('.ps-end').nth(1).waitFor();
});
await step('the log has everything and its chain is intact', async () => {
  await rail('Change log'); await page.locator('.log .step').first().waitFor(); await btn('Verify integrity').click(); await page.locator('.toasts').first().waitFor(); const v = await call(page, 'audit:verify'); eq(v.ok, true); if (v.checked < 600) throw new Error(`only ${v.checked} records`);
});
await step('nothing secret is written on disk', () => { for (const f of readdirSync(profile, { recursive: true, withFileTypes: true })) if (f.isFile()) { const b = readFileSync(path.join(f.parentPath, f.name)); if (b.includes('Anillo-Unico-1') || b.includes('Maestra-123')) throw new Error(`password in ${f.name}`); } });
await step('lock, wrong password, unlock', async () => {
  await X('Lock').click(); const i = page.locator('.gate input[type=password]'); await i.waitFor(); await i.fill('nope-nope'); await i.press('Enter'); await page.locator('.gate .bad, .toasts .error').first().waitFor(); await i.fill('Maestra-123'); await i.press('Enter'); await page.locator('.bar').waitFor(); eq((await call(page, 'doc:get')).conns.length, 3);
});
await step('delete the whole branch', async () => {
  await call(page, 'conn:open', 'riv'); const p = await call(page, 'plan:action', { do: 'delete', tree: true }, { refs: [{ conn: 'riv', dn: OU }] }); await call(page, 'plan:run', p.id, { batch: 200, delay: 0, parallel: 4, stopAfter: 5, reason: 'e2e' }); await until(async () => (await call(page, 'plan:info', p.id)).state === 'done', 'not finished'); eq((await call(page, 'plan:info', p.id)).error, 0);
});
if (errors.length) { console.log('page errors:', errors); process.exitCode = 1; }
if (process.exitCode && process.env.ORD_SHOT) await page.screenshot({ path: process.env.ORD_SHOT });
await app.close();
