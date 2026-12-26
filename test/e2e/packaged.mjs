// Checks an installed or unpacked build: node test/e2e/packaged.mjs <path to the executable>
// The released app refuses the Node inspector, so it is driven through Chromium's own port instead.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { call, createVault, demo, step } from './driver.mjs';

const exe = process.argv[2];
const port = await new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const env = { ...process.env, ORD_DATA_DIR: mkdtempSync(path.join(os.tmpdir(), 'onering-pack-')) };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(exe, [`--remote-debugging-port=${port}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], { env, stdio: 'inherit' });
child.on('error', e => { console.log('FAIL start:', e.message); process.exit(1); });
let browser;
for (let i = 0; i < 60 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch { await new Promise(r => setTimeout(r, 500)); } }
if (!browser) { console.log('FAIL the app did not start'); child.kill(); process.exit(1); }
const ctx = browser.contexts()[0];
const page = ctx.pages()[0] ?? await ctx.waitForEvent('page');
page.setDefaultTimeout(20000);
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.waitForSelector('.gate form');
await step('create the vault', () => createVault(page));
await call(page, 'doc:settings', { lang: 'en' });
const server = await demo(300);
await step('connect, explore and run a report', async () => {
  await call(page, 'doc:put', 'conns', server.conn); await call(page, 'conn:open', 'demo');
  await page.locator('.rail button', { hasText: 'Explorer' }).click(); await page.locator('.node', { hasText: 'people' }).click(); await page.locator('.count', { hasText: '300' }).waitFor();
});
await step('PowerShell answers with objects', async () => {
  await page.locator('.rail button', { hasText: 'Console' }).click(); await page.locator('.seg button', { hasText: 'PowerShell' }).click();
  if (!(await call(page, 'ps:state')).shell) { console.log('     PowerShell is not installed here'); return; }
  await page.locator('.editor textarea').fill("[pscustomobject]@{ Base = $OneRing.BaseDN; Sum = 40 + 2 }"); await page.locator('#ps-run:enabled').click();
  await page.locator('.pstable td', { hasText: '42' }).waitFor({ timeout: 60000 }); await page.locator('.pstable td', { hasText: 'dc=demo,dc=test' }).waitFor();
});
await step('the browser address answers', async () => { await call(page, 'web:background', false); const w = await call(page, 'web:state'); if (typeof w.on !== 'boolean') throw new Error(JSON.stringify(w)); });
if (errors.length) { console.log('page errors:', errors); process.exitCode = 1; }
console.log(`version ${await call(page, 'app:version')}`);
server.close(); child.kill();
process.exit();
