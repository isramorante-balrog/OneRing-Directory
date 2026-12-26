// Microsoft 365 and approvals in the real app, with two people and a stand-in for Microsoft. Runs on any system.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { call, createVault, demo, launch, step } from './driver.mjs';

const graph = spawn(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, '../graph.ts'), '60'], { stdio: ['ignore', 'pipe', 'inherit'] });
process.env.ORD_GRAPH_URL = process.env.ORD_LOGIN_URL = await new Promise((ok, no) => { graph.stdout.once('data', d => ok(String(d).trim())); graph.once('exit', () => no(new Error('the test organization did not start'))); });
const server = await demo(60), shared = mkdtempSync(path.join(os.tmpdir(), 'onering-shared-')), P = 'uid=p7,ou=people,dc=demo,dc=test';
const person = async (name, conn) => { const x = await launch(); if (process.env.WIDTH) await x.app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setBounds({ x: 0, y: 0, width, height: 720 }), Number(process.env.WIDTH)); x.page.setDefaultTimeout(Number(process.env.WAIT) || 20000); await createVault(x.page); await call(x.page, 'doc:settings', { lang: 'en', theme: process.env.SHOT_THEME ?? 'dark', approvals: shared, myName: name }); await call(x.page, 'doc:put', 'conns', { ...server.conn, ...conn }); await x.app.evaluate(({ shell }) => { shell.openExternal = async u => { void fetch(u); }; }); return x; };
const ana = await person('Ana Ruiz', { approve: true, username: 'cn=ana', env: 'prod' }), beto = await person('Beto Lara', { id: 'other', name: 'Corporate', username: 'cn=beto', env: 'prod' });
const rail = (p, t) => p.locator('.rail button', { hasText: t }).click(), { page } = ana, row = (p, t) => p.locator('.gr', { hasText: t }).first(), shot = async (p, n) => { if (process.env.SHOTS) { await p.waitForTimeout(250); await p.screenshot({ path: path.join(process.env.SHOTS, `${n}.png`) }); } };
const menuItem = (p, t) => p.locator('.menu button', { hasText: t }).first().click(), done = p => p.locator('.dialog.full', { hasText: 'Finished' }).waitFor(), close = p => p.locator('.dialog.full footer button', { hasText: 'Close' }).click();

await step('an organization is added and a person signs in', async () => {
  await rail(page, 'Microsoft 365'); await page.locator('.empty .primary').click(); await shot(page, 'tenant');
  await page.locator('.dialog .grid input').nth(0).fill('demo.test'); await page.locator('.dialog .grid input').nth(1).fill('11111111-2222-4333-8444-555555555555'); await page.locator('.dialog .check input').first().uncheck();
  await page.locator('.dialog footer .primary').click(); await page.locator('.rephead', { hasText: 'admin@demo.test' }).waitFor(); await page.locator('.count', { hasText: '60 results' }).waitFor(); await row(page, 'Ana Ruiz').waitFor(); await shot(page, 'cloud');
});
await step('every tab of the organization answers', async () => { for (const [t, x] of [['Groups', 'Proyecto Norte'], ['Devices', 'LAP-ANA'], ['Licenses', 'Microsoft 365 E3'], ['Administrators', 'Global Administrator'], ['Who changed what', 'Add member to role'], ['Users', 'Ana Ruiz']]) { await page.locator('.tabsrow button', { hasText: t }).first().click(); await page.locator('.gr', { hasText: x }).first().waitFor(); } });
await step('a cloud user opens, is edited, and the change is undone', async () => {
  await row(page, 'Ana Ruiz').click(); await page.locator('.objpane h2', { hasText: 'Ana Ruiz' }).waitFor(); await page.locator('.objpane', { hasText: 'Microsoft 365 E3' }).waitFor(); await shot(page, 'clouduser');
  await page.locator('.objpane .form label', { hasText: 'Job title' }).locator('input').fill('Manager'); await page.locator('.savebar .primary').click(); await page.locator('.diff .after', { hasText: 'Manager' }).waitFor(); await page.locator('.dialog.full footer .primary').click(); await done(page);
  await page.locator('.dialog.full footer button', { hasText: 'Undo' }).click(); await page.locator('.diff .after', { hasText: 'Analista' }).waitFor(); await page.locator('.dialog.full footer .primary, .dialog.full footer button.danger').last().click(); await done(page); await close(page); await page.keyboard.press('Escape');
});
await step('licenses and offboarding show what will happen', async () => {
  await row(page, 'Ana Ruiz').click({ button: 'right' }); await menuItem(page, 'Change licenses'); await page.locator('.licenses', { hasText: 'Microsoft 365 E3' }).waitFor(); await page.locator('.licenses button', { hasText: 'Remove' }).click(); await shot(page, 'licenses'); await page.locator('.dialog footer .primary').click(); await page.locator('.step', { hasText: 'Licenses' }).waitFor(); await page.keyboard.press('Escape');
  await row(page, 'Ana Ruiz').click({ button: 'right' }); await menuItem(page, 'Offboard'); await page.locator('.dialog footer .primary').click(); await page.locator('.step', { hasText: 'Open sessions' }).waitFor(); await shot(page, 'offboard'); await page.keyboard.press('Escape');
});
await step('users and groups are created in the cloud', async () => {
  // On a small screen the record covers the buttons of the list.
  await page.locator('.objpane [aria-label="Close"]').click(); await page.locator('.rephead .primary').click(); await page.locator('.dialog .grid input').nth(0).fill('Eva'); await page.locator('.dialog .grid input').nth(1).fill('Núñez'); await page.locator('.dialog footer .primary').click(); await page.locator('.diff', { hasText: 'eva.nunez@demo.test' }).waitFor(); await page.locator('.dialog.full footer .primary').click(); await done(page); await close(page); await row(page, 'Eva Núñez').waitFor();
});
await step('cloud reports are in the library', async () => { await page.locator('.rephead button', { hasText: 'Reports' }).click(); await shot(page, 'cloudreports'); await page.locator('.reports button', { hasText: 'Administrators without a second factor' }).first().click(); await row(page, 'Ana Ruiz').waitFor(); });
const change = async title => { await page.keyboard.press('Control+k'); await page.locator('.palette input').fill('Persona 7'); await page.locator('.palette button', { hasText: /^p7/ }).first().click(); await page.locator('.objpane .form label', { hasText: 'Email' }).locator('input').fill(title); await page.locator('.savebar .primary').click(); };
await step('a scheduled report is set up on screen and arrives by email', async () => {
  const post = spawn(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, '../smtp.ts')], { stdio: ['ignore', 'pipe', 'inherit'] }), lines = []; let got = () => {}; post.stdout.on('data', d => { lines.push(...String(d).trim().split('\n')); got(); });
  try {
    while (!lines.length) await new Promise(ok => { got = ok; }); const field = t => page.locator('.dialog label, .dialog .field', { hasText: t }).locator('input').first();
    await page.locator('[aria-label="Settings"]').first().click(); await page.locator('.dialog nav button', { hasText: 'Email' }).click(); await page.locator('.dialog button', { hasText: 'SMTP server' }).click(); await page.locator('.dialog button', { hasText: 'Unencrypted' }).click();
    await field('Port').fill(lines[0]); await field('Send from').fill('reports@demo.test'); await page.locator('.dialog input[placeholder="smtp.empresa.com"]').fill('127.0.0.1'); await page.locator('.dialog .row .primary').click(); await page.locator('.dialog [aria-label="Address for the test"]').fill('ana@demo.test'); await shot(page, 'mail'); await page.locator('.dialog button', { hasText: 'Send test' }).click(); while (lines.length < 2) await new Promise(ok => { got = ok; });
    await page.keyboard.press('Escape'); await rail(page, 'Scheduled'); await page.locator('.page .primary').first().click(); await page.locator('.dialog input').first().fill('Monthly review');
    await page.locator('.dialog select[aria-label="Add report"]').selectOption({ label: 'People' }); const demoPick = page.locator('.dialog .scopelist button', { hasText: 'Demo' }).first(); if (await demoPick.getAttribute('aria-checked') !== 'true') await demoPick.click();
    await page.locator('.dialog input[placeholder="auditoria@empresa.com"]').fill('ana@demo.test, beto@demo.test'); await shot(page, 'schedule'); await page.locator('.dialog footer .primary').click(); await page.locator('.dialog').waitFor({ state: 'detached' });
    await page.locator('.rows [aria-label="Run now"]').click(); while (lines.length < 3) await new Promise(ok => { got = ok; }); const m = JSON.parse(lines[2]); if (m.to.length !== 2 || !/filename="Monthly_review.*xlsx"/.test(m.raw)) throw new Error(JSON.stringify(m).slice(0, 400));
  } finally { post.kill(); }
});
await step('a change on a protected directory can only be requested', async () => {
  await change('finance@demo.test'); await page.locator('.dialog.full button', { hasText: 'Ask for approval' }).waitFor(); if (await page.locator('.dialog.full footer button', { hasText: 'Apply' }).count()) throw new Error('it can be applied without approval');
  await page.locator('.runbox input').first().fill('CHG-2041'); await shot(page, 'ask'); await page.locator('.dialog.full button', { hasText: 'Ask for approval' }).click(); await page.locator('.dialog.full').waitFor({ state: 'detached' });
  const r = await page.evaluate(async dn => { const p = await window.bridge.call('plan:edit', { conn: 'demo', dn }, [{ attr: 'title', values: ['x'] }]); return window.bridge.call('plan:run', p.value.id, { batch: 1, delay: 0, parallel: 1, stopAfter: 0, reason: '' }); }, P); if (r.ok || !/approved by another/.test(r.error)) throw new Error('the engine let it through');
});
await step('the other person reviews, approves, and both see it', async () => {
  const b = beto.page; await rail(b, 'Approvals'); await b.locator('.ap', { hasText: 'Ana Ruiz' }).waitFor(); await b.locator('.ap .main').first().click(); await b.locator('.ap .diff', { hasText: 'finance@demo.test' }).waitFor(); await shot(b, 'approvals'); await b.locator('.ap .primary').click(); await b.locator('.dialog.full', { hasText: 'CHG-2041' }).waitFor(); await shot(b, 'approve'); await b.locator('.dialog.full footer .primary').click(); await done(b); await close(b); await b.locator('.ap.done').waitFor();
  await rail(page, 'Approvals'); await page.locator('.ap.done', { hasText: 'Applied' }).waitFor(); await shot(page, 'approved');
});
await step('a rejection arrives with its reason', async () => { const b = beto.page; await change('nope@demo.test'); await page.locator('.dialog.full button', { hasText: 'Ask for approval' }).click(); await page.locator('.dialog.narrow input').fill('CHG-2042'); await page.locator('.dialog.narrow .primary').click(); await b.locator('.ap.pending button', { hasText: 'Reject' }).click(); await b.locator('.dialog.narrow input').fill('Missing ticket'); await b.locator('.dialog.narrow .primary').click(); await page.locator('.ap.rejected', { hasText: 'Missing ticket' }).waitFor(); });
await step('secrets never reach the interface', async () => { const d = JSON.stringify(await call(page, 'doc:get')); if (/"(refresh|secret|key)":/.test(d)) throw new Error('the interface received a secret'); });
for (const [n, x] of [['ana', ana], ['beto', beto]]) { if (x.errors.length) { console.log(`FAIL errors of ${n}:`, x.errors.slice(0, 5)); process.exitCode = 1; } await x.app.close(); }
server.close(); graph.kill();
