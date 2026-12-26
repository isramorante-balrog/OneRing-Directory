// The interface in a real browser: access control, files, and moving back and forth. Uses the directory in test/fake.ts, so it runs on any system.
import { chromium } from 'playwright-core';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { call, createVault, demo, launch, step } from './driver.mjs';

const { app, page, errors } = await launch(), server = await demo(2500);
page.setDefaultTimeout(20000);
await createVault(page);
await call(page, 'doc:settings', { lang: 'en' }); await call(page, 'doc:put', 'conns', server.conn);
// The address is caught here instead of opening the browser of whoever runs the test.
await app.evaluate(({ shell }) => { shell.openExternal = async u => { globalThis.opened = u; }; });
const own = process.env.ORD_CHROME ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : '');
const chrome = await chromium.launch(own ? { executablePath: own, args: ['--no-sandbox'] } : { channel: 'chrome' });
const ctx = await chrome.newContext({ locale: 'en-US', acceptDownloads: true, viewport: { width: 1360, height: 820 } });
const watch = p => { p.setDefaultTimeout(20000); p.on('pageerror', e => errors.push(`browser: ${e}`)); p.on('console', m => { if (m.type() === 'error' && !/ERR_CONNECTION_REFUSED|WebSocket connection/.test(m.text())) errors.push(`browser: ${m.text()}`); }); return p; };
const rail = (p, t) => p.locator('.rail button', { hasText: t }).click(), DEMO = 'ou=people,dc=demo,dc=test';
let web, url, b;

await step('the button opens the app in the browser', async () => {
  await page.locator('.bar .swap').click(); await page.locator('.dialog footer .primary').click();
  for (let i = 0; i < 100 && !url; i++) { url = await app.evaluate(() => globalThis.opened); await page.waitForTimeout(50); }
  web = new URL(url).origin; b = watch(await ctx.newPage()); await b.goto(url); await b.locator('.domain', { hasText: 'Demo' }).waitFor();
  if (b.url().includes('code=')) throw new Error('the code stayed in the address');
});
await step('the code works only once and other browsers are kept out', async () => {
  const other = await chrome.newContext({ locale: 'en-US' }), p = await other.newPage();
  await p.goto(url); await p.locator('.access', { hasText: 'no access yet' }).waitFor(); if (await p.locator('.domain').count()) throw new Error('domains visible without access');
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async o => { globalThis.asked = o.detail; return { response: 0 }; }; });
  await p.locator('.access button').click(); await p.locator('.access', { hasText: 'not approved' }).waitFor();
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async o => { globalThis.asked = o.detail; await new Promise(r => setTimeout(r, 700)); return { response: 1 }; }; });
  await p.locator('.access button').click(); const pin = await p.locator('.access b').innerText(); await p.locator('.domain', { hasText: 'Demo' }).waitFor();
  if (!(await app.evaluate(() => globalThis.asked)).includes(pin)) throw new Error('the numbers do not match'); await other.close();
});
await step('foreign sites and names are refused', async () => {
  const get = (headers, p = '/') => new Promise((ok, no) => http.get(`${web}${p}`, { headers }, r => { r.resume(); ok(r.statusCode); }).on('error', no));
  if (await get({ host: 'evil.test' }) !== 403) throw new Error('DNS rebinding'); if (await get({}, '/..%2f..%2fpackage.json') !== 404) throw new Error('path traversal');
  const up = origin => new Promise(ok => { const q = http.get(`${web}/ws`, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': 13, 'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==', origin } }); q.on('upgrade', (_r, s) => { s.destroy(); ok(true); }); q.on('error', () => ok(false)); q.on('response', () => ok(false)); });
  if (await up('https://evil.test')) throw new Error('foreign origin accepted'); if (!await up(web)) throw new Error('own origin refused');
});
await step('explore 2,500 people and scroll to the last one', async () => {
  await rail(b, 'Explorer'); await b.locator('.node', { hasText: 'people' }).click(); await b.locator('.count', { hasText: '2,500' }).waitFor(); await b.locator('.grid-wrap .grid').evaluate(e => { e.scrollTop = e.scrollHeight; }); await b.locator('.gr', { hasText: 'Persona 2500' }).waitFor();
});
await step('edit from the browser, see it in the directory, undo', async () => {
  await b.locator('.grid-wrap .search input').fill('uid=p77,'); await b.locator('.count', { hasText: '1 of' }).waitFor(); await b.locator('.gr', { hasText: 'Persona 77' }).first().click(); await b.locator('.objpane').getByLabel('Email').fill('nuevo@demo.test'); await b.locator('.savebar .primary').click(); await b.locator('.dialog footer button', { hasText: 'Apply 1' }).click(); await b.locator('.dialog header small', { hasText: 'Finished' }).waitFor();
  const mail = async () => (await call(page, 'dir:get', { conn: 'demo', dn: `uid=p77,${DEMO}` })).attrs.find(a => a.name === 'mail').values[0]; if (await mail() !== 'nuevo@demo.test') throw new Error('not saved');
  await b.locator('.dialog footer button', { hasText: 'Undo' }).click(); await b.locator('.steps .step').waitFor(); await b.locator('.dialog footer button', { hasText: 'Apply 1' }).click(); await b.locator('.dialog header small', { hasText: 'Finished' }).waitFor(); if (await mail() !== 'p77@demo.test') throw new Error('not undone');
  await b.keyboard.press('Escape');
});
await step('files: import a CSV and download an export', async () => {
  const f = path.join(mkdtempSync(path.join(os.tmpdir(), 'onering-b-')), 'new.csv'); writeFileSync(f, 'cn,sn,uid\nImportada Uno,Uno,imp1\nImportada Dos,Dos,imp2\n');
  await b.locator('button', { hasText: 'Import CSV' }).click(); const [c] = await Promise.all([b.waitForEvent('filechooser'), b.locator('.dialog button', { hasText: 'Choose file' }).click()]); await c.setFiles(f); await b.locator('.peek').waitFor();
  await b.locator('.dialog footer .primary').click(); await b.locator('.dialog footer button', { hasText: 'Apply 2' }).click(); await b.locator('.dialog header small', { hasText: 'Finished' }).waitFor(); if (await b.locator('.step.error').count()) throw new Error(await b.locator('.step.error').first().innerText()); await b.keyboard.press('Escape');
  await b.locator('.grid-wrap .search input').fill('importada'); await b.locator('.count', { hasText: '2 of 2,502' }).waitFor(); await b.locator('.grid-wrap .tools button', { hasText: 'Export' }).click();
  const [d] = await Promise.all([b.waitForEvent('download'), b.locator('.menu button', { hasText: 'CSV' }).click()]); if (!readFileSync(await d.path(), 'utf8').includes('Importada Dos')) throw new Error('empty export');
});
await step('a PDF is made from the browser too', async () => { await b.locator('.grid-wrap .tools button', { hasText: 'Export' }).click(); const [d] = await Promise.all([b.waitForEvent('download'), b.locator('.menu button', { hasText: 'PDF' }).click()]); if (!readFileSync(await d.path()).subarray(0, 4).equals(Buffer.from('%PDF'))) throw new Error('not a PDF'); });
await step('a server that drops the connection is reached again', async () => { server.drop(); await b.locator('.crumbs [aria-label="Refresh"]').click(); await b.locator('.count', { hasText: '2,502' }).waitFor(); });
await step('a reload keeps the access, and the bare address opens directly', async () => { await b.reload(); await b.locator('.bar').waitFor(); const p = watch(await ctx.newPage()); await p.goto(web.replace('127.0.0.1', 'localhost')); await p.locator('.domain', { hasText: 'Demo' }).waitFor(); await p.close(); });
if (process.env.ORD_SHOT) await b.screenshot({ path: process.env.ORD_SHOT });
await step('back to the app, and turning it off closes the browser', async () => { await b.locator('.bar .swap').click(); await b.waitForTimeout(300); await call(page, 'web:off'); await b.waitForTimeout(500); if (await fetch(web).then(() => true, () => false)) throw new Error('still answering'); });
if (errors.length) { console.log('page errors:', errors); process.exitCode = 1; }
await chrome.close(); await app.close(); server.close();
