import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ConnInfo, Tenant } from '../../shared/types.ts';

export type Json = Record<string, unknown>;
export interface Http { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; body?: Json; /** The body carries a password. */ secret?: boolean }
export interface CloudHost {
  fetch(url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: 'manual' }): Promise<Response>;
  browse(url: string): Promise<unknown>; changed(i: ConnInfo): void;
  /** Keeps the new session of a tenant in the vault. */
  keep(id: string, p: { refresh?: string; account?: string }): Promise<void>;
}
export class GraphError extends Error { constructor(public status: number, public code: string, text: string) { super(`Graph ${status} ${code}: ${text}`); } }

/** Tests answer in place of Microsoft, but only from this same computer. */
const local = (v: string | undefined, real: string): string => v && /^http:\/\/127\.0\.0\.1:\d+$/.test(v) ? v : real;
const loginUrl = () => local(process.env.ORD_LOGIN_URL, 'https://login.microsoftonline.com'), graphUrl = () => local(process.env.ORD_GRAPH_URL, 'https://graph.microsoft.com');
const wait = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((ok, no) => { if (signal?.aborted) { no(new Error('CANCELLED')); return; } const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); no(new Error('CANCELLED')); }, { once: true }); });
const TRIES = 6;
const b64 = (b: Buffer): string => b.toString('base64url');

/** One Microsoft Entra ID organization, through Microsoft Graph. */
export class Cloud {
  info: ConnInfo; private access?: { token: string; until: number }; private asking?: Promise<string>; private opening?: Promise<void>; private skuList?: { at: number; l: Sku[] };
  constructor(readonly t: Tenant, private h: CloudHost) { this.info = { id: t.id, state: 'off' }; }
  get who(): string { return this.t.mode === 'app' ? `app ${this.t.clientId}` : this.t.account ?? ''; }
  private set(p: Partial<ConnInfo>): void { this.info = { ...this.info, ...p }; this.h.changed(this.info); }
  private get authority(): string { return `${loginUrl()}/${encodeURIComponent(this.t.tenant.trim())}/oauth2/v2.0`; }

  /* ---------- session ---------- */
  private async grant(form: Record<string, string>): Promise<{ access_token: string; expires_in: number; refresh_token?: string; id_token?: string }> {
    const r = await this.h.fetch(`${this.authority}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: this.t.clientId.trim(), ...form }).toString(), signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => ({})) as Json;
    if (!r.ok || typeof j['access_token'] !== 'string') { const e = String(j['error'] ?? r.status); if (form['grant_type'] === 'refresh_token' && /invalid_grant|interaction_required/.test(e)) throw new Error('SIGN_IN'); throw new Error(`Microsoft: ${String(j['error_description'] ?? e).split(/\r?\n/)[0]}`); }
    return j as unknown as { access_token: string; expires_in: number };
  }
  private token(): Promise<string> {
    if (this.access && this.access.until > Date.now() + 120000) return Promise.resolve(this.access.token);
    return this.asking ??= (async () => {
      const app = this.t.mode === 'app';
      if (app ? !this.t.secret : !this.t.refresh) throw new Error(app ? 'This organization has no client secret' : 'SIGN_IN');
      const r = await this.grant(app ? { grant_type: 'client_credentials', client_secret: this.t.secret!, scope: 'https://graph.microsoft.com/.default' } : { grant_type: 'refresh_token', refresh_token: this.t.refresh!, scope: SCOPE });
      this.access = { token: r.access_token, until: Date.now() + r.expires_in * 1000 };
      if (r.refresh_token && r.refresh_token !== this.t.refresh) { this.t.refresh = r.refresh_token; await this.h.keep(this.t.id, { refresh: r.refresh_token }); }
      return r.access_token;
    })().finally(() => { this.asking = undefined; });
  }
  /** Signs a person in with their browser. The app never sees the password. */
  async signIn(): Promise<void> {
    const verifier = b64(randomBytes(48)), state = b64(randomBytes(24)), nonce = b64(randomBytes(16)); let port = 0;
    const code = await new Promise<string>((ok, no) => {
      const page = (t: string) => `<!doctype html><meta charset="utf-8"><title>OneRing Directory</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh"><p>${t}</p>`;
      const srv = http.createServer((q, s) => {
        const u = new URL(q.url ?? '/', 'http://localhost'); if (u.pathname !== '/' || u.searchParams.get('state') !== state) { s.writeHead(404).end(); return; }
        const c = u.searchParams.get('code'), e = u.searchParams.get('error_description') ?? u.searchParams.get('error');
        s.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" }).end(page(c ? 'Listo. Ya puedes volver a OneRing Directory. / Done. You can go back to OneRing Directory.' : 'No se pudo entrar. Vuelve a OneRing Directory. / Sign-in failed. Go back to OneRing Directory.'));
        end(); if (c) ok(c); else no(new Error(`Microsoft: ${(e ?? '').split(/\r?\n/)[0]}`));
      });
      const six = http.createServer((q, s) => srv.emit('request', q, s)), late = setTimeout(() => { end(); no(new Error('The sign-in was not completed in time')); }, 5 * 60000), end = () => { clearTimeout(late); srv.close(); six.close(); };
      six.on('error', () => {}); srv.on('error', e => { end(); no(e); });
      srv.listen(0, '127.0.0.1', () => {
        port = (srv.address() as AddressInfo).port; six.listen(port, '::1');
        this.h.browse(`${this.authority}/authorize?${new URLSearchParams({ client_id: this.t.clientId.trim(), response_type: 'code', redirect_uri: `http://localhost:${port}`, response_mode: 'query', scope: SCOPE, state, nonce, prompt: 'select_account', code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' })}`).catch((e: unknown) => { end(); no(e instanceof Error ? e : new Error(String(e))); });
      });
    });
    const r = await this.grant({ grant_type: 'authorization_code', code, redirect_uri: `http://localhost:${port}`, code_verifier: verifier, scope: SCOPE });
    // The token came straight from Microsoft over TLS, so its claims can be read as they are.
    const claims = r.id_token ? JSON.parse(Buffer.from(r.id_token.split('.')[1] ?? '', 'base64url').toString() || '{}') as Json : {};
    if (claims['nonce'] !== nonce) throw new Error('Microsoft: nonce');
    this.access = { token: r.access_token, until: Date.now() + r.expires_in * 1000 }; this.t.refresh = r.refresh_token; this.t.account = String(claims['preferred_username'] ?? claims['name'] ?? '');
    await this.h.keep(this.t.id, { refresh: r.refresh_token, account: this.t.account }); this.set({ state: 'off', error: undefined }); await this.open();
  }
  open(): Promise<void> {
    if (this.info.state === 'on') return Promise.resolve();
    return this.opening ??= (async () => {
      this.set({ state: 'connecting', error: undefined });
      try {
        const o = ((await this.get('/organization?$select=id,displayName,verifiedDomains'))['value'] as Json[])[0] ?? {}, d = (o['verifiedDomains'] as { name: string; isDefault?: boolean }[] | undefined) ?? [];
        this.set({ state: 'on', kind: undefined, host: 'graph.microsoft.com', vendor: 'Microsoft Entra ID', base: String(o['id'] ?? ''), dns: d.find(x => x.isDefault)?.name ?? d[0]?.name, netbios: String(o['displayName'] ?? ''), whoami: this.who, bases: d.map(x => x.name) });
      } catch (e) { this.set({ state: 'error', error: e instanceof Error ? e.message : String(e) }); throw e; }
    })().finally(() => { this.opening = undefined; });
  }
  close(): void { this.access = undefined; this.set({ state: 'off', error: undefined }); }

  /* ---------- requests ---------- */
  private url(p: string): string {
    if (!/^https?:/i.test(p)) return `${graphUrl()}/v1.0${p}`;
    // The next page comes written by the server. The token only goes to Microsoft Graph.
    if (!p.startsWith(`${graphUrl()}/`)) throw new Error('Graph 0 BadLink: unexpected address'); return p;
  }
  private async call(q: Http, signal?: AbortSignal, redirect?: 'manual', patience = 0): Promise<Response> {
    for (let i = 0; ; i++) {
      const token = await this.token(); let r: Response;
      try {
        r = await this.h.fetch(this.url(q.path), { method: q.method, redirect, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(100000)]) : AbortSignal.timeout(100000), body: q.body && JSON.stringify(q.body), headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(q.body ? { 'content-type': 'application/json' } : {}), ...(/[?&]\$(search|count)=/.test(q.path) ? { ConsistencyLevel: 'eventual' } : {}) } });
      } catch (e) { if (signal?.aborted) throw new Error('CANCELLED'); if (q.method !== 'GET' || i >= 2) throw e; await wait(1000 * 2 ** i, signal); continue; }
      if (r.ok || r.status === 302) return r;
      if (r.status === 401 && i === 0) { this.access = undefined; continue; }
      const busy = r.status === 429 || r.status === 503 || r.status === 504 && q.method === 'GET', fresh = r.status === 404 && i < patience;
      if ((busy && i < TRIES) || fresh) { const s = Number(r.headers.get('retry-after')); await r.arrayBuffer().catch(() => null); await wait(s > 0 ? Math.min(s, 300) * 1000 : Math.min(1000 * 2 ** i, 60000), signal); continue; }
      const j = await r.json().catch(() => ({})) as { error?: { code?: string; message?: string } }; throw new GraphError(r.status, j.error?.code ?? '', j.error?.message ?? r.statusText);
    }
  }
  async get(path: string, signal?: AbortSignal): Promise<Json> { return await (await this.call({ method: 'GET', path }, signal)).json() as Json; }
  /** `patience` waits for an object that was just created and has not reached every server yet. */
  async send(q: Http, patience = 0): Promise<Json | null> { const r = await this.call(q, undefined, undefined, patience), t = await r.text(); return t ? JSON.parse(t) as Json : null; }
  async *pages(path: string, signal?: AbortSignal): AsyncGenerator<Json[]> { for (let p: string | undefined = path; p;) { const j: Json = await this.get(p, signal); yield (j['value'] as Json[] | undefined) ?? []; p = j['@odata.nextLink'] as string | undefined; } }
  async all(path: string, signal?: AbortSignal): Promise<Json[]> { const out: Json[] = []; for await (const p of this.pages(path, signal)) out.push(...p); return out; }
  /** Reads many things in groups of 20. What does not exist comes back empty. */
  async batch(paths: string[], signal?: AbortSignal): Promise<(Json | null)[]> {
    const out: (Json | null)[] = Array.from({ length: paths.length }, () => null), groups: number[][] = []; for (let i = 0; i < paths.length; i += 20) groups.push(paths.slice(i, i + 20).map((_p, k) => i + k));
    const work = async () => {
      for (let g = groups.shift(); g; g = groups.shift()) {
        let left = g;
        for (let n = 0; left.length; n++) {
          const r = await this.send({ method: 'POST', path: '/$batch', body: { requests: left.map(i => ({ id: String(i), method: 'GET', url: paths[i]! })) } }), again: number[] = []; let pause = 0;
          for (const x of (r?.['responses'] as { id: string; status: number; headers?: Record<string, string>; body?: Json }[] | undefined) ?? []) {
            const i = Number(x.id); if (x.status === 200) out[i] = x.body ?? null; else if (x.status === 404) out[i] = null;
            else if ((x.status === 429 || x.status === 503) && n < TRIES) { again.push(i); pause = Math.max(pause, Number(Object.entries(x.headers ?? {}).find(([k]) => k.toLowerCase() === 'retry-after')?.[1]) || 2 ** n); }
            else { const e = x.body?.['error'] as { code?: string; message?: string } | undefined; throw new GraphError(x.status, e?.code ?? '', e?.message ?? ''); }
          }
          left = again; if (left.length) await wait(Math.min(pause, 300) * 1000, signal);
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, work)); return out;
  }
  /** Usage reports are CSV files: Graph answers with a temporary address that must not receive the token. */
  async csv(path: string, signal?: AbortSignal): Promise<string> {
    const r = await this.call({ method: 'GET', path }, signal, 'manual'), to = r.headers.get('location'); if (r.status !== 302 || !to) return r.text();
    if (!/^https:\/\//.test(to) && !/^http:\/\/127\.0\.0\.1:/.test(to)) throw new Error('Graph 0 BadLink: unexpected address');
    const f = await this.h.fetch(to, { method: 'GET', headers: {}, signal: signal ?? AbortSignal.timeout(100000) }); if (!f.ok) throw new GraphError(f.status, 'Download', f.statusText); return f.text();
  }
  async skus(fresh = false): Promise<Sku[]> {
    if (!fresh && this.skuList && Date.now() - this.skuList.at < 60000) return this.skuList.l;
    const l = (await this.all('/subscribedSkus')).map((s): Sku => { const u = s['prepaidUnits'] as Record<string, number> | undefined, part = String(s['skuPartNumber']); return { id: String(s['skuId']), part, name: SKU[part] ?? part, total: (u?.['enabled'] ?? 0) + (u?.['warning'] ?? 0), used: Number(s['consumedUnits'] ?? 0), status: String(s['capabilityStatus'] ?? '') }; }).sort((a, b) => a.name.localeCompare(b.name));
    this.skuList = { at: Date.now(), l }; return l;
  }
}
export interface Sku { id: string; part: string; name: string; total: number; used: number; status: string }
const SCOPE = 'https://graph.microsoft.com/.default openid profile offline_access';
/** Commercial names of the most common licenses. Any other one shows its technical name. */
const SKU: Record<string, string> = {
  SPE_E5: 'Microsoft 365 E5', SPE_E3: 'Microsoft 365 E3', SPE_F1: 'Microsoft 365 F3', ENTERPRISEPREMIUM: 'Office 365 E5', ENTERPRISEPACK: 'Office 365 E3', STANDARDPACK: 'Office 365 E1', DESKLESSPACK: 'Office 365 F3',
  SPB: 'Microsoft 365 Business Premium', O365_BUSINESS_PREMIUM: 'Microsoft 365 Business Standard', O365_BUSINESS_ESSENTIALS: 'Microsoft 365 Business Basic', O365_BUSINESS: 'Microsoft 365 Apps for business', OFFICESUBSCRIPTION: 'Microsoft 365 Apps for enterprise',
  AAD_PREMIUM: 'Microsoft Entra ID P1', AAD_PREMIUM_P2: 'Microsoft Entra ID P2', EMS: 'Enterprise Mobility + Security E3', EMSPREMIUM: 'Enterprise Mobility + Security E5', INTUNE_A: 'Microsoft Intune Plan 1', EXCHANGESTANDARD: 'Exchange Online (Plan 1)', EXCHANGEENTERPRISE: 'Exchange Online (Plan 2)',
  POWER_BI_STANDARD: 'Power BI (free)', POWER_BI_PRO: 'Power BI Pro', FLOW_FREE: 'Power Automate Free', PROJECTPROFESSIONAL: 'Project Plan 3', VISIOCLIENT: 'Visio Plan 2', DEVELOPERPACK_E5: 'Microsoft 365 E5 Developer', Microsoft_365_Copilot: 'Microsoft 365 Copilot',
};
