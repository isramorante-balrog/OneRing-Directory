import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net as enet, Notification, powerMonitor, protocol, safeStorage, session, shell, Tray, type WebContents } from 'electron';
import { promises as fs, unwatchFile, watchFile } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { uid, type Doc, type MailSettings, type PromptReq, type PromptRes, type Rpc, type Schedule, type VaultStatus } from '../shared/types.ts';
import type { CloudHost } from './cloud/graph.ts';
import { emit, errText, type Peer } from './context.ts';
import { discover, useSystemCertificates } from './directory.ts';
import { Engine } from './engine.ts';
import { csvCell, fileName, parseCsv } from './export.ts';
import { whoTouched } from './logs.ts';
import { Updates } from './updates.ts';
import { exportBackup, importBackup, Vault } from './vault.ts';
import { BrowserPeer, Web } from './web.ts';

if (process.env.ORD_DATA_DIR) app.setPath('userData', process.env.ORD_DATA_DIR);
// The app only talks to the directories you add: no Chromium component or dictionary downloads.
for (const f of ['disable-component-update', 'disable-background-networking', 'no-pings']) app.commandLine.appendSwitch(f);
app.on('session-created', s => { s.setSpellCheckerLanguages([]); s.setSpellCheckerEnabled(false); });
app.setAppUserModelId('io.github.isramorante.oneringdirectory');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (!app.requestSingleInstanceLock()) app.exit(0);

const osAvailable = () => { try { return safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'); } catch { return false; } };
const vault = new Vault(path.join(app.getPath('userData'), 'vault.json'), {
  available: osAvailable,
  protect: b => safeStorage.encryptString(b.toString('base64')),
  unprotect: b => Buffer.from(safeStorage.decryptString(b), 'base64'),
});
const home = () => process.env.ORD_DATA_DIR ?? path.join(app.getPath('documents'), 'OneRing Directory');

const windows = new Set<BrowserWindow>();
const peers = (): Peer[] => [...[...windows].filter(w => !w.isDestroyed()).map(w => w.webContents), ...web.peers];
const need = (): Doc => { if (!vault.doc) throw new Error('The vault is locked'); return vault.doc; };
const hide = ({ password, ...m }: MailSettings): MailSettings => ({ ...m, hasPassword: !!password });
/** What the interface gets: everything except the passwords. */
const redact = (d: Doc): Doc => ({ ...d, identity: d.identity && { pub: d.identity.pub }, settings: { ...d.settings, mail: hide(d.settings.mail) }, tenants: d.tenants.map(({ secret, refresh, ...t }) => ({ ...t, hasSecret: !!secret, signedIn: !!refresh })), conns: d.conns.map(({ password, ...c }) => ({ ...c, hasPassword: !!password })) });
async function commit(): Promise<Doc> {
  await vault.save();
  const d = redact(need());
  for (const p of peers()) emit(p, 'doc', d);
  return d;
}

const prompts = new Map<string, { done: (r: PromptRes) => void; to: Peer }>();
const engine = new Engine({
  doc: need, version: app.getVersion(), data: app.getPath('userData'), manifests: path.join(home(), 'manifests'),
  ask: (req: PromptReq) => new Promise(ok => {
    const to = engine.caller.getStore() as Peer | undefined;
    if (!to || to.isDestroyed()) return ok(null);
    const id = uid(); prompts.set(id, { done: ok, to }); emit(to, 'prompt', id, req);
  }),
  trust: async (host, fingerprint) => { need().trusted[host] = { fingerprint, addedAt: Date.now() }; await commit(); },
  tell: (ch, ...a) => { for (const p of peers()) emit(p, ch, ...a); },
  pdf, fetch: graphFetch, browse: u => shell.openExternal(u), commit, userName: () => os.userInfo().username,
  news: a => {
    const es = need().settings.lang === 'es', n = new Notification({ title: 'OneRing Directory', body: a.state === 'pending' ? es ? `${a.by} pide tu aprobación: ${a.title}` : `${a.by} asks for your approval: ${a.title}` : a.state === 'rejected' ? es ? `Rechazaron tu solicitud: ${a.title}` : `Your request was rejected: ${a.title}` : es ? `Se aplicó tu solicitud: ${a.title}` : `Your request was applied: ${a.title}` });
    n.on('click', () => void showWindow()); n.show();
  },
});
/** Uses the proxy and the certificates of the system, like the browser does. */
async function graphFetch(url: string, init: Parameters<CloudHost['fetch']>[1]): Promise<Response> {
  if (init.redirect !== 'manual') return enet.fetch(url, { method: init.method, headers: init.headers, body: init.body, signal: init.signal, credentials: 'omit', cache: 'no-store' });
  // The address of a redirection is only visible with this other way of asking.
  return new Promise((ok, no) => {
    const q = enet.request({ url, method: init.method, redirect: 'manual', credentials: 'omit' }); for (const [k, v] of Object.entries(init.headers)) q.setHeader(k, v);
    q.on('redirect', (_s, _m, to) => { ok(new Response(null, { status: 302, headers: { location: to } })); q.abort(); }); q.on('error', no); init.signal?.addEventListener('abort', () => { q.abort(); no(new Error('CANCELLED')); }, { once: true });
    q.on('response', r => { const b: Buffer[] = []; r.on('data', d => b.push(d)); r.on('error', no); r.on('end', () => ok(new Response([204, 304].includes(r.statusCode) ? null : Buffer.concat(b), { status: r.statusCode, statusText: r.statusMessage, headers: Object.entries(r.headers).map(([k, v]): [string, string] => [k, [v].flat().join(', ')]) }))); });
    q.end();
  });
}

/** Prints a page without scripts in a hidden window. */
async function pdf(html: Buffer): Promise<Buffer> {
  const f = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'onering-pdf-')), 'report.html');
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } });
  try {
    await fs.writeFile(f, html, { mode: 0o600 }); await w.loadFile(f);
    return Buffer.from(await w.webContents.printToPDF({ landscape: true, printBackground: true, preferCSSPageSize: false, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: '<div style="font-size:8px;width:100%;text-align:right;padding-right:32px;color:#777"><span class="pageNumber"></span> / <span class="totalPages"></span></div>', margins: { top: 0.4, bottom: 0.6, left: 0.3, right: 0.3 } }));
  } finally { w.destroy(); await fs.rm(path.dirname(f), { recursive: true, force: true }); }
}

let watch: NodeJS.Timeout | undefined, idle: NodeJS.Timeout | undefined, clock: NodeJS.Timeout | undefined;
async function lock(): Promise<void> {
  clearInterval(idle); clearInterval(clock); clearInterval(watch);
  unwatchFile(vault.file);
  for (const p of prompts.values()) p.done(null);
  prompts.clear();
  await engine.lock();
  await vault.lock();
  for (const p of peers()) emit(p, 'locked');
}
function opened(peer: Peer): Doc {
  const d = need();
  watchFile(vault.file, { interval: 3000 }, () => {
    void vault.refresh().then(ch => { if (ch) { const r = redact(need()); for (const p of peers()) emit(p, 'doc', r); } }).catch(() => {});
  });
  clearInterval(idle); clearInterval(clock); clearInterval(watch);
  let looking = false; const look = () => { if (looking || !vault.doc?.settings.approvals) return; looking = true; engine.approvals.list().catch(() => {}).finally(() => { looking = false; }); };
  watch = setInterval(look, 20000); setTimeout(look, 2000).unref();
  idle = setInterval(() => { const m = vault.doc?.settings.autoLockMinutes ?? 0; if (m > 0 && vault.mode === 'password' && !engine.plans.busy() && powerMonitor.getSystemIdleTime() >= m * 60) void lock(); }, 15000);
  const turn = () => { if (vault.doc) for (const s of engine.dueNow()) void scheduled(s).catch(() => {}); };
  clock = setInterval(turn, 30000); setTimeout(turn, 5000).unref();
  updates.start();
  for (const p of peers()) if (p !== peer) emit(p, 'doc', redact(d));
  return redact(d);
}
async function scheduled(s: Schedule): Promise<string> {
  // The turn counts from its start, so a failure waits for the next one instead of repeating every minute.
  const mark = (error?: string) => { const x = vault.doc?.schedules.find(y => y.id === s.id); if (x) { x.lastRun = Date.now(); x.lastError = error; } return vault.doc ? commit() : undefined; };
  await mark(s.lastError);
  try { const dir = await engine.runSchedule(s); await mark(); return dir; } catch (e) { await mark(errText(e)); throw e; }
}

const status = async (): Promise<VaultStatus> => {
  const p = await vault.peek();
  return { state: vault.doc ? 'open' : p.exists ? 'locked' : 'new', mode: p.mode, osAvailable: osAvailable(), path: vault.file };
};

/** The interface never had the password, so without a new one the old one stays, but only for the same server and user. */
const ownMail = ({ hasPassword: _h, ...m }: MailSettings, old: MailSettings): MailSettings => ({ ...m, password: m.user ? m.password ?? (m.host === old.host && m.user === old.user ? old.password : undefined) : undefined });

const handlers = new Map<string, (peer: Peer, ...a: never[]) => unknown>();
function handle<K extends keyof Rpc>(ch: K, f: (peer: Peer, ...a: Parameters<Rpc[K]>) => Promise<ReturnType<Rpc[K]>> | ReturnType<Rpc[K]>): void {
  handlers.set(ch, f as never);
  ipcMain.handle(ch, async (e, ...a) => {
    if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame || !e.senderFrame.url.startsWith('app://main/')) throw new Error('Forbidden');
    // Electron adds noise to thrown errors, so they travel as plain data.
    try { return { ok: true, value: await engine.caller.run(e.sender, () => f(e.sender, ...a as Parameters<Rpc[K]>)) }; } catch (err) { return { ok: false, error: errText(err) }; }
  });
}

/** File dialogs belong to a window. A browser picks and downloads files by itself. */
const winOf = (p: Peer) => { const w = p instanceof BrowserPeer ? null : BrowserWindow.fromWebContents(p as WebContents); if (!w) throw new Error('Do this in the app window'); return w; };
async function saveAs(p: Peer, name: string, data: string | Uint8Array): Promise<string | null> {
  if (p instanceof BrowserPeer) { p.send('download', name, typeof data === 'string' ? new TextEncoder().encode(data) : data); return name; }
  const r = await dialog.showSaveDialog(winOf(p), { defaultPath: name });
  if (!r.filePath) return null;
  await fs.writeFile(r.filePath, data, { mode: 0o600 });
  return r.filePath;
}
/** Excel saves CSV files in the old Windows encoding unless told otherwise. */
function text(b: Buffer): string {
  if (b[0] === 0xff && b[1] === 0xfe) return b.toString('utf16le').replace(/^\uFEFF/, '');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return new TextDecoder('windows-1252').decode(b); }
}

function wire(): void {
  handle('vault:status', status);
  handle('vault:create', async (p, mode, pw) => { await vault.create(mode, pw); return opened(p); });
  handle('vault:unlock', async (p, pw) => { if (!vault.doc) await vault.unlock(pw); return opened(p); });
  handle('vault:lock', lock);
  handle('vault:changePassword', async (_p, mode, cur, next) => { need(); if (vault.mode === 'password' && !await vault.verify(cur)) throw new Error('WRONG_PASSWORD'); await vault.rewrap(mode, next); });

  handle('doc:get', () => redact(need()));
  handle('doc:settings', (_p, s) => { const d = need(); if (s.approvals !== undefined && s.approvals !== d.settings.approvals) engine.approvals.reset(); if (s.mail) s = { ...s, mail: ownMail(s.mail, d.settings.mail) }; d.settings = { ...d.settings, ...s }; d.settingsAt = Date.now(); return commit(); });
  handle('doc:favorite', (_p, id, on) => { const d = need(); d.favorites = [...d.favorites.filter(x => x !== id), ...(on ? [id] : [])]; d.settingsAt = Date.now(); return commit(); });
  handle('doc:forget', (_p, h) => { delete need().trusted[h]; return commit(); });
  handle('doc:put', async (_p, list, item) => {
    const d = need(); if (!['conns', 'queries', 'templates', 'reports', 'schedules', 'tenants'].includes(list)) throw new Error('Unknown kind');
    const l = d[list] as { id: string; updatedAt: number }[], at = l.findIndex(x => x.id === item.id);
    let next = { ...item, updatedAt: Date.now() } as (typeof l)[number];
    if (list === 'conns') {
      const { hasPassword: _h, ...c } = next as Doc['conns'][number], old = d.conns[at];
      // Undefined means "not touched": the interface never had the password.
      const password = c.password ?? old?.password;
      if (!c.savePassword && c.password) engine.remember(c.id, c.password);
      next = { ...c, password: c.savePassword ? password || undefined : undefined } as (typeof l)[number];
      await engine.changedConn(c.id);
    }
    if (list === 'tenants') {
      const { hasSecret: _h, signedIn: _s, ...t } = next as Doc['tenants'][number], old = d.tenants[at], same = old && old.tenant === t.tenant && old.clientId === t.clientId;
      // Another organization or another application needs its own session.
      next = { ...t, secret: t.mode === 'app' ? t.secret ?? (same ? old.secret : undefined) : undefined, refresh: t.mode === 'user' && same ? old.refresh : undefined, account: t.mode === 'user' && same ? old.account : undefined } as (typeof l)[number]; await engine.changedConn(t.id);
    }
    if (at < 0) l.push(next); else l[at] = next;
    return commit();
  });
  handle('doc:remove', async (_p, list, id) => {
    const d = need(); if (!['conns', 'queries', 'templates', 'reports', 'schedules', 'tenants'].includes(list)) throw new Error('Unknown kind');
    if (list === 'conns' || list === 'tenants') { await engine.changedConn(id); for (const s of d.schedules) s.conns = s.conns.filter(c => c !== id); }
    (d[list] as { id: string }[]) = (d[list] as { id: string }[]).filter(x => x.id !== id);
    d.deleted[id] = Date.now();
    return commit();
  });

  handle('conn:test', (_p, { hasPassword: _h, ...c }) => engine.test({ ...c, password: c.password ?? need().conns.find(x => x.id === c.id)?.password }));
  handle('conn:open', (_p, id) => engine.openAny(id));
  handle('conn:close', (_p, id) => engine.closeAny(id));
  handle('cloud:signIn', async (p, id) => { const i = await engine.signIn(id); if (!(p instanceof BrowserPeer)) await showWindow(); return i; });
  handle('cloud:skus', (_p, id, fresh) => engine.skus(id, fresh));
  handle('cloud:csv', (_p, c, kind, t, o) => engine.plans.csv(c, '', kind, parseCsv(t), o));
  handle('conn:states', () => engine.states());
  handle('conn:discover', (_p, d) => discover(d));
  handle('conn:localDomain', () => process.env.USERDNSDOMAIN?.toLowerCase() ?? (/^[^.]+\.(.+\..+)$/.exec(os.hostname())?.[1] ?? ''));

  handle('tree:children', (_p, c, dn) => engine.dir(c).children(dn));
  handle('dir:list', (_p, c, dn, deep) => engine.list(c, dn, deep));
  handle('dir:get', (_p, r) => engine.object(r));
  handle('dir:find', (_p, t, c, k, n) => engine.find(t, c, k, n));
  handle('dir:acl', (_p, r) => engine.dir(r.conn).acl(r.dn, need().settings.lang === 'es'));
  handle('dir:meta', (_p, r) => engine.dir(r.conn).meta(r.dn));
  handle('mail:test', (_p, to) => engine.mailTest(to));
  handle('dir:who', async (_p, r, days) => { const d = engine.dir(r.conn); await d.open(); return whoTouched(d, r, days, need().settings.lang === 'es'); });
  handle('dir:secret', (_p, r, w) => engine.secret(r, w));
  handle('dir:nested', (_p, r, up) => engine.nested(r, up));
  handle('dir:schema', async (_p, c) => { await engine.dir(c).open(); return [...(await engine.dir(c).schema()).values()].map(a => ({ name: a.name, desc: a.desc, type: a.syntax, single: a.single })).sort((a, b) => a.name.localeCompare(b.name)); });

  handle('set:info', (_p, id) => engine.sets.peek(id)?.info() ?? null);
  handle('set:rows', (_p, id, from, n, v) => engine.sets.get(id).page(from, Math.min(n, 1000), v));
  handle('set:groups', (_p, id, c, v) => engine.sets.get(id).groups(c, v));
  handle('set:refs', (_p, id, view, picked) => new Set(engine.refs({ set: id, view, picked }).map(r => `${r.conn}|${r.dn.toLowerCase()}`)).size);
  handle('set:cancel', (_p, id) => { engine.sets.peek(id)?.abort.abort(); });
  handle('set:drop', (_p, id) => engine.sets.drop(id));
  handle('set:export', async (p, id, f, v, picked) => { const x = await engine.export(id, f, v, picked); return saveAs(p, x.name, x.data); });

  handle('query:ldap', (_p, c, q) => engine.ldap(c, q));
  handle('query:sql', (_p, c, t) => engine.sql(c, t));
  handle('query:check', (_p, m, t) => engine.check(m, t));
  handle('query:recent', (_p, mode, t) => {
    const d = need(), v = t.trim().slice(0, 20000);
    // A script may carry a password in clear text, so those lines are not kept.
    if (v && !/-AsPlainText|userPassword|unicodePwd/i.test(v)) { d.history = [{ at: Date.now(), mode, text: v }, ...d.history.filter(h => h.mode !== mode || h.text !== v)].slice(0, 200); return commit(); }
    return redact(d);
  });

  handle('report:list', () => engine.reports());
  handle('report:run', (_p, id, c, params) => engine.report(id, c, params));
  handle('report:pack', async (p, ids, conns, formats, title) => {
    const { files, errors } = await engine.pack(ids, conns, formats, {}, title);
    const f = await saveAs(p, `${fileName(title)}_${new Date().toISOString().slice(0, 10)}.zip`, engine.zip(files));
    if (f && errors.length) throw new Error(`PACK_PARTIAL: ${errors.join('\n')}`);
    return f;
  });
  handle('report:folder', async p => (await dialog.showOpenDialog(winOf(p), { properties: ['openDirectory', 'createDirectory'], defaultPath: home() })).filePaths[0] ?? null);
  handle('schedule:run', (_p, id) => { const s = need().schedules.find(x => x.id === id); if (!s) throw new Error('This scheduled report no longer exists'); return scheduled(s); });

  handle('health:run', (_p, c) => engine.health(c));
  handle('health:last', () => engine.lastHealth());
  handle('home:run', (_p, c) => engine.home(c));
  handle('home:last', () => engine.lastHome());

  handle('plan:action', (_p, a, t) => engine.plans.action(a, engine.refs(t)));
  handle('plan:create', (_p, n) => engine.plans.create(n));
  handle('plan:csv', (_p, c, ou, kind, t, o) => engine.plans.csv(c, ou, kind, parseCsv(t), o));
  handle('plan:ldif', (_p, c, t) => engine.plans.ldif(c, t));
  handle('plan:edit', (_p, r, c) => engine.plans.edit(r, c));
  handle('plan:undo', (_p, id) => engine.plans.undo(id));
  handle('plan:list', () => engine.plans.list());
  handle('plan:info', (_p, id) => engine.plans.info(id));
  handle('plan:steps', (_p, id, from, n, only) => engine.plans.steps(id, from, Math.min(n, 1000), only));
  handle('plan:run', (_p, id, o) => engine.plans.run(id, o));
  handle('plan:pause', (_p, id, on) => engine.plans.pause(id, on));
  handle('plan:cancel', (_p, id) => engine.plans.cancel(id));
  handle('plan:retry', (_p, id) => engine.plans.retry(id));
  handle('plan:drop', (_p, id) => engine.plans.drop(id));
  handle('plan:export', (p, id, what) => {
    const pl = engine.plans.get(id), base = `onering_${what}_${pl.info.action}_${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`;
    if (what === 'manifest') return saveAs(p, `${base}.json`, engine.plans.manifestText(pl));
    if (what === 'ldif') return saveAs(p, `${base}.ldif`, engine.plans.asLdif(id));
    if (what === 'pwsh') return saveAs(p, `${base}.ps1`, '\uFEFF' + engine.plans.asPwsh(id));
    return saveAs(p, `${base}.csv`, '\uFEFF' + [['Name', 'sAMAccountName', 'userPrincipalName', 'Password', 'DN'], ...engine.plans.passwords(id)].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n');
  });

  handle('plan:ask', (_p, id, reason) => engine.askApproval(id, reason));
  handle('approval:list', () => engine.approvals.list());
  handle('approval:review', (_p, id) => engine.review(id));
  handle('approval:reject', (_p, id, c) => engine.reject(id, c));
  handle('approval:withdraw', (_p, id) => engine.withdraw(id));
  handle('approval:me', async () => { const { name, print } = await engine.approvals.me(); return { name, print }; });
  handle('audit:list', (_p, from, n, find) => engine.audit.list(from, Math.min(n, 1000), find));
  handle('audit:verify', () => engine.audit.verify());
  handle('audit:export', async p => saveAs(p, `onering_audit_${new Date().toISOString().slice(0, 10)}.csv`, '\uFEFF' + [['N', 'Date', 'Account', 'Directory', 'Server', 'Operation', 'DN', 'Changes', 'OK', 'Error', 'Reason', 'Plan', 'Hash'], ...(await engine.audit.everything()).map(r => [String(r.n), new Date(r.at).toISOString(), r.who, r.conn, r.host, r.op, r.dn, r.diff.map(d => `${d.attr}: ${d.before.join('; ')} -> ${d.after.join('; ')}`).join(' | '), String(r.ok), r.error ?? '', r.reason ?? '', r.plan ?? '', r.hash])].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'));

  handle('ps:state', () => engine.ps.state());
  handle('ps:run', async (_p, s, c, script, simulate) => { const d = c ? engine.dir(c) : null; if (d) { if (d.conn.approve && !simulate) throw new Error('This directory only accepts changes approved by another person'); if (d.conn.readOnly && !simulate) throw new Error('This connection is read-only. Turn on simulation to run the script'); await d.open(); } return engine.ps.run(s, d, script, simulate); });
  handle('ps:stop', (_p, s) => engine.ps.stop(s));

  handle('io:open', async (p, kind) => {
    const r = await dialog.showOpenDialog(winOf(p), { properties: ['openFile'], filters: [...(kind === 'csv' ? [{ name: 'CSV', extensions: ['csv', 'txt'] }] : kind === 'ldif' ? [{ name: 'LDIF', extensions: ['ldif', 'ldf', 'txt'] }] : []), { name: '*', extensions: ['*'] }] });
    const f = r.filePaths[0]; if (!f) return null;
    if ((await fs.stat(f)).size > 200 << 20) throw new Error('The file is larger than 200 MB');
    return { name: path.basename(f), text: text(await fs.readFile(f)) };
  });
  handle('io:decode', (_p, name, data) => ({ name: path.basename(name), text: text(Buffer.from(data)) }));
  handle('io:backup', async (p, pw) => saveAs(p, `onering-directory-backup-${new Date().toISOString().slice(0, 10)}.json`, await exportBackup(need(), pw)));
  handle('io:restore', async (_p, t, pw) => {
    const b = await importBackup(t, pw), d = need(), now = Date.now();
    const add = <T extends { id: string; updatedAt: number }>(cur: T[], inc: T[]) => { for (const x of inc ?? []) if (!cur.some(y => y.id === x.id)) { cur.push({ ...x, updatedAt: now }); delete d.deleted[x.id]; } };
    add(d.conns, b.conns); add(d.queries, b.queries); add(d.templates, b.templates); add(d.reports, b.reports); add(d.schedules, b.schedules); add(d.tenants, b.tenants);
    d.trusted = { ...b.trusted, ...d.trusted }; d.favorites = [...new Set([...d.favorites, ...b.favorites])];
    return commit();
  });

  handle('prompt:answer', (_p, id, r) => { prompts.get(id)?.done(r); prompts.delete(id); });
  handle('app:external', async (_p, u) => { if (/^https?:\/\//i.test(u)) await shell.openExternal(u); });
  handle('app:version', () => app.getVersion());
  handle('app:saveFile', (p, name, data) => saveAs(p, path.basename(name), data));
  // Only what the app itself wrote can be shown, never an arbitrary path.
  handle('app:reveal', (_p, f) => { const ok = [home(), ...(vault.doc?.schedules.map(s => s.folder) ?? [])].some(d => d && (path.resolve(f) + path.sep).startsWith(path.resolve(d) + path.sep)); if (!ok) throw new Error('Forbidden'); shell.showItemInFolder(path.resolve(f)); });
  handle('clip:write', (_p, t) => clipboard.writeText(t));
  handle('update:state', () => updates.state);
  handle('update:check', () => updates.check());
  handle('update:install', () => updates.install());
  handle('web:state', () => web.state());
  handle('web:open', async p => { await web.start(); await shell.openExternal(web.invite()); if (!(p instanceof BrowserPeer)) winOf(p).minimize(); });
  handle('web:leave', async () => { await showWindow(); });
  handle('web:background', async (_p, on) => { if (on) await web.start(); web.setBackground(on); await startWithSystem(on); return web.state(); });
  handle('web:off', async () => { await startWithSystem(false); if (!windows.size) await showWindow(); web.stop(); return web.state(); });
  handle('web:revoke', (_p, id) => { web.revoke(id); return web.state(); });
}

const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ws://127.0.0.1:*; frame-src 'none'; base-uri 'none'; form-action 'none'";

/** Questions asked to a window or tab that is gone are answered with a no. */
function leave(p: Peer): void { for (const [k, x] of prompts) if (x.to === p) { x.done(null); prompts.delete(k); } }
const web = new Web({
  file: path.join(app.getPath('userData'), 'browser.json'), root: path.join(import.meta.dirname, '../renderer'), csp: CSP, platform: process.platform, version: app.getVersion(),
  call: async (p, ch, args) => { const f = handlers.get(ch); if (!f) throw new Error('Unknown call'); return engine.caller.run(p, () => f(p, ...args as never[])); },
  approve: async (name, code) => {
    const es = (vault.doc?.settings.lang ?? app.getLocale()).startsWith('es');
    app.focus({ steal: true });
    const r = await dialog.showMessageBox({
      type: 'question', title: 'OneRing Directory', message: es ? `¿Dejar entrar a ${name}?` : `Let ${name} in?`,
      detail: es ? `Podrá administrar todos tus dominios desde este equipo. Permítelo solo si lo acabas de pedir y el navegador muestra el número ${code}.` : `It will be able to manage all your domains from this computer. Allow it only if you just asked for it and the browser shows the number ${code}.`,
      buttons: es ? ['No permitir', 'Permitir'] : ['Do not allow', 'Allow'], defaultId: 0, cancelId: 0, noLink: true,
    });
    return r.response === 1;
  },
  gone: leave,
  changed: () => { for (const p of peers()) emit(p, 'web', web.state()); tray(); },
});

const updates = new Updates({
  version: app.getVersion(), exe: process.execPath, packaged: app.isPackaged,
  fetch: u => enet.fetch(u, { headers: { 'User-Agent': 'onering-directory' }, cache: 'no-store', credentials: 'omit' }),
  wanted: () => vault.doc?.settings.checkUpdates ?? false,
  changed: s => { for (const p of peers()) emit(p, 'update', s); },
  restart: exe => {
    // Comes back the way it was: with a window, or only serving the browser.
    if (exe) app.relaunch({ execPath: exe, args: windows.size ? [] : ['--background'] });
    app.quit();
  },
});

let icon: Tray | undefined;
function tray(): void {
  if (!web.on) { icon?.destroy(); icon = undefined; return; }
  if (icon) return;
  try { icon = new Tray(nativeImage.createFromPath(path.join(import.meta.dirname, '../renderer/icon.png')).resize({ width: process.platform === 'darwin' ? 18 : 24 })); } catch { return; }
  const es = app.getLocale().startsWith('es');
  icon.setToolTip('OneRing Directory');
  icon.setContextMenu(Menu.buildFromTemplate([
    { label: es ? 'Abrir en el navegador' : 'Open in the browser', click: () => void shell.openExternal(web.invite()) },
    { label: es ? 'Abrir la ventana' : 'Open the window', click: () => void showWindow() },
    { type: 'separator' }, { label: es ? 'Salir' : 'Quit', click: () => app.quit() },
  ]));
  icon.on('click', () => { if (process.platform !== 'darwin') void showWindow(); });
}
async function showWindow(): Promise<void> {
  const w = [...windows][0];
  if (!w) { await createWindow(); return; }
  if (w.isMinimized()) w.restore();
  w.show(); w.focus();
}
async function startWithSystem(on: boolean): Promise<void> {
  if (!app.isPackaged) return;
  if (process.platform !== 'linux') { app.setLoginItemSettings({ openAtLogin: on, args: ['--background'] }); return; }
  const dir = path.join(app.getPath('appData'), 'autostart'), f = path.join(dir, 'onering-directory.desktop');
  if (!on) { await fs.rm(f, { force: true }); return; }
  await fs.mkdir(dir, { recursive: true });
  const exe = (process.env.APPIMAGE ?? process.execPath).replace(/(["`$\\])/g, '\\$1');
  await fs.writeFile(f, `[Desktop Entry]\nType=Application\nName=OneRing Directory\nExec="${exe}" --background\nX-GNOME-Autostart-enabled=true\n`);
}

async function createWindow(): Promise<BrowserWindow> {
  const mac = process.platform === 'darwin';
  const w = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 560, show: false, backgroundColor: '#11151c',
    icon: path.join(import.meta.dirname, '../renderer/icon.png'),
    titleBarStyle: mac ? 'hiddenInset' : 'hidden', trafficLightPosition: { x: 13, y: 15 },
    ...(mac ? {} : { titleBarOverlay: { color: '#11151c', symbolColor: '#a4aebf', height: 44 } }),
    webPreferences: { preload: path.join(import.meta.dirname, '../preload/preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  windows.add(w);
  const wc = w.webContents, gone = () => leave(wc);
  w.once('ready-to-show', () => w.show());
  wc.on('destroyed', gone); wc.on('render-process-gone', gone);
  w.on('close', e => {
    if (!engine.plans.busy() || web.on || quitting) return;
    const es = vault.doc?.settings.lang !== 'en';
    const r = dialog.showMessageBoxSync(w, { type: 'warning', message: es ? 'Hay una operación en curso' : 'An operation is running', detail: es ? 'Si sales se detiene donde va. Lo ya aplicado se queda aplicado y registrado en la bitácora.' : 'If you quit, it stops where it is. What was already applied stays applied and recorded in the log.', buttons: es ? ['Seguir aquí', 'Detener y salir'] : ['Stay here', 'Stop and quit'], defaultId: 0, cancelId: 0, noLink: true });
    if (r === 0) e.preventDefault();
  });
  w.on('closed', () => windows.delete(w));
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', e => e.preventDefault());
  await w.loadURL('app://main/index.html');
  return w;
}

app.on('second-instance', (_e, argv) => { if (!argv.includes('--background')) void showWindow(); });
// With browser access on, the app keeps serving it from the tray.
app.on('window-all-closed', () => { if (!web.on) app.quit(); });
app.on('activate', () => { if (!windows.size) void createWindow(); });
let quitting = false;
app.on('before-quit', e => {
  if (quitting) return;
  e.preventDefault(); quitting = true;
  // Pending writes finish before leaving.
  web.stop(false);
  void lock().catch(() => {}).finally(() => { engine.win.close(); app.quit(); });
});

void app.whenReady().then(async () => {
  useSystemCertificates();
  const root = path.join(import.meta.dirname, '../renderer');
  protocol.handle('app', async req => {
    const u = new URL(req.url);
    const f = path.normalize(path.join(root, decodeURIComponent(u.pathname)));
    if (u.host !== 'main' || !f.startsWith(root + path.sep)) return new Response('Not found', { status: 404 });
    const r = await enet.fetch(pathToFileURL(f).toString()).catch(() => null);
    if (!r?.ok) return new Response('Not found', { status: 404 });
    const h = new Headers(r.headers);
    if (f.endsWith('.html')) h.set('Content-Security-Policy', CSP);
    return new Response(r.body, { headers: h });
  });
  session.defaultSession.setPermissionRequestHandler((_w, _perm, cb) => cb(false)); session.defaultSession.setPermissionCheckHandler(() => false);
  // macOS needs an Edit menu for copy and paste.
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  wire();
  if (web.wanted) await web.start().catch(() => {});
  const hidden = process.argv.includes('--background') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);
  if (!hidden || !web.on) await createWindow();
});
