import { useSyncExternalStore } from 'react';
import type { Action, Approval, Conn, Tenant, ConnInfo, Doc, Health, NewKind, Overview, PlanInfo, PromptReq, Ref, ReportInfo, Schedule, CustomReport, SetInfo, UpdateState, VaultStatus, View } from '../shared/types.ts';
import { uid } from '../shared/types.ts';
import { call, explain, L, on, setLang } from './bridge.ts';

export type Page = 'home' | 'explorer' | 'reports' | 'security' | 'console' | 'plans' | 'schedules' | 'recycle' | 'audit' | 'conns' | 'cloud' | 'approvals';
/** Objects chosen for an action: a short list, or everything a result holds. */
export type Target = { refs: Ref[] } | { set: string; view: View; picked?: number[] };
export type Modal =
  | { type: 'conn'; conn: Conn; isNew: boolean } | { type: 'settings'; tab?: string } | { type: 'palette' } | { type: 'browser' } | { type: 'update' }
  | { type: 'tenant'; tenant: Tenant; isNew: boolean } | { type: 'cloudnew'; kind: 'user' | 'group'; conn: string } | { type: 'cloudcsv'; conn: string } | { type: 'plan'; id: string } | { type: 'action'; action: Action['do']; target: Target; count: number; name?: string }
  | { type: 'new'; kind: NewKind; conn: string; ou: string } | { type: 'csv'; conn: string; ou: string }
  | { type: 'schedule'; schedule: Schedule; isNew: boolean } | { type: 'custom'; report: CustomReport; isNew: boolean } | { type: 'pack'; ids: string[]; title: string }
  | { type: 'confirm'; title: string; body: string; ok: string; danger?: boolean; done: (y: boolean) => void }
  | { type: 'input'; title: string; label: string; value: string; password?: boolean; done: (v: string | null) => void };

export interface ReportState { id: string; params: Record<string, number>; set?: string }
export interface State {
  vault: VaultStatus | null; doc: Doc | null; page: Page; scope: string[]; conns: Record<string, ConnInfo>; sets: Record<string, SetInfo>; plans: Record<string, PlanInfo>;
  object: Ref | null; trail: Ref[]; modals: Modal[]; prompts: { id: string; req: PromptReq }[]; toasts: { id: string; text: string; kind: 'ok' | 'error' }[];
  update: UpdateState; reports: ReportInfo[]; report: ReportState | null; health: Record<string, Health>; overview: Record<string, Overview>;
  /** Category the report library opens on. */ reportCat?: string;
  approvals: Approval[]; cloud: { tenant: string; tab: string; set?: string } | null;
  explorer: { conn: string; dn: string; set?: string; deep: boolean } | null;
  /** Goes up every time an operation changes something, so that open views read again. */
  bump: number;
}
const empty = { conns: {}, sets: {}, plans: {}, object: null, trail: [], modals: [], prompts: [], report: null, health: {}, overview: {}, explorer: null, approvals: [], cloud: null };
let state: State = { vault: null, doc: null, page: 'home', scope: [], toasts: [], update: { status: 'idle' }, reports: [], bump: 0, ...empty };
const subs = new Set<() => void>();
export const get = (): State => state;
export const set = (p: Partial<State>): void => { state = { ...state, ...p }; subs.forEach(f => f()); };
export const useStore = <T,>(f: (s: State) => T): T => useSyncExternalStore(cb => { subs.add(cb); return () => { subs.delete(cb); }; }, () => f(state));

export function toast(text: string, kind: 'ok' | 'error' = 'ok'): void {
  const id = uid();
  set({ toasts: [...state.toasts.filter(t => t.text !== text).slice(-3), { id, text, kind }] });
  setTimeout(() => set({ toasts: state.toasts.filter(t => t.id !== id) }), kind === 'error' ? 9000 : 3500);
}
export const fail = (e: unknown): void => { if (!(e instanceof Error && e.message === 'CANCELLED')) toast(explain(e), 'error'); };
/** For buttons: runs the action and shows any error. */
export const act = (f: () => Promise<unknown>) => (): void => { f().catch(fail); };

export const open = (m: Modal): void => set({ modals: [...state.modals, m] });
export const closeModal = (): void => {
  const m = state.modals.at(-1);
  set({ modals: state.modals.slice(0, -1) });
  if (m?.type === 'confirm') m.done(false);
  if (m?.type === 'input') m.done(null);
};
const once = <T,>(f: (v: T) => void) => { let d = false; return (v: T) => { if (!d) { d = true; f(v); } }; };
export const confirm = (title: string, body: string, ok: string, danger = false): Promise<boolean> => new Promise(r => open({ type: 'confirm', title, body, ok, danger, done: once(r) }));
export const ask = (title: string, label: string, value = '', password = false): Promise<string | null> => new Promise(r => open({ type: 'input', title, label, value, password, done: once(r) }));

const SCOPE = 'onering-scope';
export function setScope(scope: string[]): void { localStorage.setItem(SCOPE, JSON.stringify(scope)); set({ scope }); }
export function setDoc(doc: Doc): void {
  setLang(doc.settings.lang);
  document.documentElement.dataset['theme'] = doc.settings.theme;
  const ids = doc.conns.map(c => c.id), before = state.doc?.conns.map(c => c.id) ?? [];
  // New connections join the scope by themselves. If nothing is left, everything is chosen.
  let scope = state.scope.filter(i => ids.includes(i)); if (before.length || state.doc) scope = [...scope, ...ids.filter(i => !before.includes(i))]; if (!scope.length) scope = ids;
  const custom = JSON.stringify(state.doc?.reports) !== JSON.stringify(doc.reports) || state.doc?.settings.lang !== doc.settings.lang || state.doc?.tenants.length !== doc.tenants.length;
  set({ doc, scope });
  if (custom) void call('report:list').then(reports => set({ reports }), fail);
}
export const connName = (id: string): string => state.doc?.conns.find(c => c.id === id)?.name ?? state.doc?.tenants.find(t => t.id === id)?.name ?? id;
/** True for an organization of Microsoft 365. */
export const isTenant = (id: string | undefined): boolean => !!id && !!state.doc?.tenants.some(t => t.id === id);
export const connsOf = (t: Target): string[] => 'refs' in t ? [...new Set(t.refs.map(r => r.conn))] : state.sets[t.set]?.conns ?? [];
export const go = (page: Page): void => set({ page });

/* ---------- objects ---------- */
export const showObject = (r: Ref | null): void => { const cur = state.object; set({ object: r, trail: r && cur && (cur.dn !== r.dn || cur.conn !== r.conn) ? [...state.trail.slice(-20), cur] : r ? state.trail : [] }); };
export const backObject = (): void => set({ object: state.trail.at(-1) ?? null, trail: state.trail.slice(0, -1) });

/* ---------- operations ---------- */
export function showPlan(p: PlanInfo): void { set({ plans: { ...state.plans, [p.id]: p } }); open({ type: 'plan', id: p.id }); }
export async function runAction(a: Action, target: Target): Promise<void> { showPlan(await call('plan:action', a, target)); }
export function openReport(id: string, params?: Record<string, number>, conns?: string[]): void {
  const r = state.reports.find(x => x.id === id); if (!r) return;
  if (conns) setScope(conns);
  const p = { ...Object.fromEntries(r.params.map(x => [x.key, x.value])), ...params };
  set({ page: 'reports', report: { id, params: p } });
  void runReport();
}
export async function runReport(): Promise<void> {
  const r = state.report; if (!r) return;
  if (r.set) void call('set:drop', r.set);
  try { const id = await call('report:run', r.id, state.scope, r.params); if (state.report?.id === r.id) set({ report: { ...state.report, set: id } }); } catch (e) { fail(e); }
}

/* ---------- start ---------- */
async function load(doc: Doc): Promise<void> {
  try { state = { ...state, scope: JSON.parse(localStorage.getItem(SCOPE) ?? '[]') as string[] }; } catch { /* everything */ }
  setDoc(doc);
  const [conns, plans, health, home] = await Promise.all([call('conn:states'), call('plan:list'), call('health:last'), call('home:last')]);
  if (doc.settings.approvals) call('approval:list').then(approvals => set({ approvals }), () => {});
  set({ conns: Object.fromEntries(conns.map(c => [c.id, c])), plans: Object.fromEntries(plans.map(p => [p.id, p])), health: Object.fromEntries(health.map(h => [h.conn, h])), overview: Object.fromEntries(home.map(o => [o.conn, o])) });
}
export async function enter(f: () => Promise<Doc>): Promise<void> { const d = await f(); await load(d); set({ vault: await call('vault:status') }); }
export function start(): void {
  on('doc', d => { if (state.doc) setDoc(d); else void load(d).then(() => call('vault:status')).then(vault => set({ vault }), fail); });
  on('locked', () => { set({ doc: null, ...empty, page: 'home' }); void call('vault:status').then(vault => set({ vault }), fail); });
  on('conn', c => set({ conns: { ...state.conns, [c.id]: c } }));
  on('set', i => set({ sets: { ...state.sets, [i.id]: i } }));
  on('approvals', approvals => set({ approvals }));
  on('health', h => set({ health: { ...state.health, [h.conn]: h } }));
  on('plan', p => {
    const was = state.plans[p.id]?.state;
    set({ plans: { ...state.plans, [p.id]: p } });
    if ((p.state === 'done' || p.state === 'cancelled') && (was === 'running' || was === 'paused') && p.done) set({ bump: state.bump + 1 });
  });
  on('prompt', (id, req) => set({ prompts: [...state.prompts, { id, req }] }));
  on('update', update => set({ update }));
  void call('update:state').then(update => set({ update }), () => {});
  void call('vault:status').then(async vault => { if (vault.state === 'open') await load(await call('doc:get')); set({ vault }); }).catch(fail);
}
/** A connection used for the first time in an action shows its state while it connects. */
export const stateOf = (id: string): ConnInfo => state.conns[id] ?? { id, state: 'off' };
export const errorOf = (id: string): string => { const e = stateOf(id).error; return e ? explain(new Error(e)) : L('Sin conexión', 'Not connected'); };
