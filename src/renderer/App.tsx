import { useEffect, useState } from 'react';
import { AppWindow, ArrowUpCircle, BadgeCheck, Cloud, CalendarClock, ClipboardList, Globe, House, KeyRound, ListTree, Lock, Moon, PlugZap, Recycle as Bin, Search, Settings, ShieldCheck, Sun, SquareTerminal, FileBarChart, Workflow, ChevronDown, X, type LucideIcon } from 'lucide-react';
import { call, getLang, inBrowser, isMac, L, setLang } from './bridge.ts';
import { act, enter, fail, get, go, open, set, setScope, stateOf, toast, useStore, type Page } from './store.ts';
import { Busy, Check, Field, IconBtn, MenuHost } from './ui/kit.tsx';
import { ActionDialog } from './dialogs/Action.tsx';
import { CloudCsvDialog, CloudNewDialog, TenantDialog } from './dialogs/Cloud.tsx';
import { ConnDialog } from './dialogs/Conn.tsx';
import { BrowserDialog, ConfirmDialog, InputDialog, Palette, Prompt, UpdateDialog } from './dialogs/Misc.tsx';
import { CsvDialog, NewDialog } from './dialogs/New.tsx';
import { PlanDialog } from './dialogs/Plan.tsx';
import { CustomDialog, PackDialog, ScheduleDialog } from './dialogs/Reports.tsx';
import { SettingsDialog } from './dialogs/Settings.tsx';
import { Approvals } from './views/Approvals.tsx';
import { CloudView } from './views/Cloud.tsx';
import { Console } from './views/Console.tsx';
import { Explorer } from './views/Explorer.tsx';
import { Home, Welcome } from './views/Home.tsx';
import { Audit, Conns, Plans, Recycle, Schedules } from './views/Lists.tsx';
import { ObjectPane } from './views/ObjectPane.tsx';
import { Reports } from './views/Reports.tsx';
import { Security } from './views/Security.tsx';

const NAV: ([Page, LucideIcon, string, string] | null)[] = [['home', House, 'Inicio', 'Home'], ['explorer', ListTree, 'Explorador', 'Explorer'], ['cloud', Cloud, 'Microsoft 365', 'Microsoft 365'], ['reports', FileBarChart, 'Reportes', 'Reports'], ['security', ShieldCheck, 'Seguridad', 'Security'], ['console', SquareTerminal, 'Consola', 'Console'], null, ['plans', Workflow, 'Operaciones', 'Operations'], ['approvals', BadgeCheck, 'Aprobaciones', 'Approvals'], ['schedules', CalendarClock, 'Programados', 'Scheduled'], ['recycle', Bin, 'Papelera', 'Recycle bin'], ['audit', ClipboardList, 'Bitácora', 'Change log'], null, ['conns', PlugZap, 'Conexiones', 'Connections']];
const VIEWS: Record<Page, () => React.ReactNode> = { home: () => <Home />, explorer: () => <Explorer />, reports: () => <Reports />, security: () => <Security />, console: () => <Console />, plans: () => <Plans />, schedules: () => <Schedules />, recycle: () => <Recycle />, audit: () => <Audit />, conns: () => <Conns />, cloud: () => <CloudView />, approvals: () => <Approvals /> };
const FREE: Page[] = ['home', 'conns', 'audit', 'plans', 'schedules', 'cloud', 'approvals'];

export function App() {
  const vault = useStore(s => s.vault), doc = useStore(s => s.doc), page = useStore(s => s.page), modals = useStore(s => s.modals), prompts = useStore(s => s.prompts), toasts = useStore(s => s.toasts), object = useStore(s => s.object), plans = useStore(s => s.plans), approvals = useStore(s => s.approvals);
  useEffect(() => { const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && get().doc) { e.preventDefault(); if (!get().modals.length) open({ type: 'palette' }); } }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, []);
  const cls = `app ${isMac ? 'mac' : ''} ${inBrowser ? 'inbrowser' : ''}`, tips = <><div className="toasts" role="status">{toasts.map(t => <div key={t.id} className={t.kind}><span>{t.text}</span><IconBtn label={L('Cerrar', 'Close')} onClick={() => set({ toasts: get().toasts.filter(x => x.id !== t.id) })}><X size={13} /></IconBtn></div>)}</div><MenuHost /></>;
  if (!vault) return <div className={cls}>{!inBrowser && <div className="drag" />}{tips}</div>;
  if (!doc) return <div className={cls}>{!inBrowser && <div className="drag" />}<Gate />{tips}</div>;
  const wait = approvals.filter(a => !a.mine && a.state === 'pending').length;
  const busy = Object.values(plans).filter(p => p.state === 'running').length;
  return <div className={cls}><Bar />
    <div className="main"><nav className="rail" aria-label={L('Secciones', 'Sections')}>{NAV.map((n, i) => { if (!n) return <hr key={i} />; const [p, I, es, en] = n; return <button key={p} type="button" className={page === p ? 'on' : ''} aria-current={page === p ? 'page' : undefined} title={L(es, en)} onClick={() => { if (p === 'reports' && page === 'reports') set({ report: null }); go(p); }}><I size={17} strokeWidth={1.8} /><span>{L(es, en)}</span>{p === 'plans' && busy > 0 && <Busy size={13} />}{p === 'approvals' && wait > 0 && <em className="badge">{wait}</em>}</button>; })}</nav>
      <div className="view" key={page}>{doc.conns.length || FREE.includes(page) || page === 'reports' && doc.tenants.length ? VIEWS[page]() : <Welcome />}</div>{object && <ObjectPane at={object} />}</div>
    {modals.map((m, i) => { switch (m.type) {
      case 'conn': return <ConnDialog key={i} {...m} />; case 'settings': return <SettingsDialog key={i} tab={m.tab} />; case 'palette': return <Palette key={i} />; case 'browser': return <BrowserDialog key={i} />; case 'update': return <UpdateDialog key={i} />;
      case 'tenant': return <TenantDialog key={i} {...m} />; case 'cloudnew': return <CloudNewDialog key={i} {...m} />; case 'cloudcsv': return <CloudCsvDialog key={i} {...m} />;
      case 'plan': return <PlanDialog key={i} id={m.id} />; case 'action': return <ActionDialog key={i} {...m} />; case 'new': return <NewDialog key={i} {...m} />; case 'csv': return <CsvDialog key={i} {...m} />;
      case 'schedule': return <ScheduleDialog key={i} {...m} />; case 'custom': return <CustomDialog key={i} {...m} />; case 'pack': return <PackDialog key={i} {...m} />; case 'confirm': return <ConfirmDialog key={i} {...m} />; case 'input': return <InputDialog key={i} {...m} />;
    } })}
    {prompts[0] && <Prompt key={prompts[0].id} {...prompts[0]} />}{tips}</div>;
}
function Bar() {
  const up = useStore(s => s.update), theme = useStore(s => s.doc!.settings.theme);
  return <header className="bar"><div className="brand"><Ring /><b>OneRing Directory</b></div><ScopeMenu />
    <button type="button" className="goto" onClick={() => open({ type: 'palette' })}><Search size={14} /><span>{L('Buscar en todos tus dominios', 'Search all your domains')}</span><kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd></button><i />
    {up.status !== 'idle' && up.status !== 'current' && <button type="button" className="swap" onClick={() => open({ type: 'update' })}><ArrowUpCircle size={14} />{up.status === 'working' ? `${up.progress ?? 0}%` : L(`Actualizar a ${up.version}`, `Update to ${up.version}`)}</button>}
    <button type="button" className="swap" onClick={() => open({ type: 'browser' })}>{inBrowser ? <AppWindow size={14} /> : <Globe size={14} />}{inBrowser ? L('Ir a la aplicación', 'Go to the app') : L('Usar en el navegador', 'Use in the browser')}</button>
    <IconBtn label={theme === 'dark' ? L('Tema claro', 'Light theme') : L('Tema oscuro', 'Dark theme')} onClick={act(() => call('doc:settings', { theme: theme === 'dark' ? 'light' : 'dark' }))}>{theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}</IconBtn>
    <IconBtn label={L('Ajustes', 'Settings')} onClick={() => open({ type: 'settings' })}><Settings size={16} /></IconBtn><IconBtn label={L('Bloquear', 'Lock')} onClick={act(() => call('vault:lock'))}><Lock size={16} /></IconBtn></header>;
}
const Ring = () => <svg width="20" height="20" viewBox="0 0 512 512" aria-hidden="true"><circle cx="256" cy="256" r="196" fill="none" stroke="var(--gold)" strokeWidth="58" /><g fill="currentColor"><circle cx="256" cy="180" r="34" /><circle cx="186" cy="320" r="32" /><circle cx="326" cy="320" r="32" /></g><path d="M256 190v60M186 310v-30q0-30 30-30h80q30 0 30 30v30" fill="none" stroke="currentColor" strokeWidth="20" /></svg>;
/** Which domains take part in searches, reports and reviews. */
function ScopeMenu() {
  const conns = useStore(s => s.doc!.conns), scope = useStore(s => s.scope), states = useStore(s => s.conns), [show, setShow] = useState(false);
  useEffect(() => { if (!show) return; const off = (e: MouseEvent | KeyboardEvent) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as Element).closest('.scope')) setShow(false); }; addEventListener('mousedown', off); addEventListener('keydown', off); return () => { removeEventListener('mousedown', off); removeEventListener('keydown', off); }; }, [show]);
  if (!conns.length) return null;
  const names = conns.filter(c => scope.includes(c.id)), prod = names.some(c => c.env === 'prod'), worst = names.some(c => states[c.id]?.state === 'error') ? 'error' : names.some(c => states[c.id]?.state === 'connecting') ? 'connecting' : names.some(c => states[c.id]?.state === 'on') ? 'on' : 'off';
  return <div className="scope"><button type="button" aria-expanded={show} aria-haspopup="true" className={prod ? 'prod' : ''} onClick={() => setShow(!show)}><i className={`dot ${worst}`} /><span>{names.length === conns.length && conns.length > 1 ? L(`Todos los dominios (${conns.length})`, `All domains (${conns.length})`) : names.length > 2 ? L(`${names.length} dominios`, `${names.length} domains`) : names.map(c => c.name).join(' + ')}</span><ChevronDown size={13} /></button>
    {show && <div className="pop">{conns.map(c => <Check key={c.id} label={c.name} hint={stateOf(c.id).state === 'on' ? stateOf(c.id).dns ?? stateOf(c.id).host : c.domain || c.hosts[0]} value={scope.includes(c.id)} onChange={v => { const n = v ? [...scope, c.id] : scope.filter(x => x !== c.id); if (n.length) setScope(n); else toast(L('Deja al menos un dominio.', 'Leave at least one domain.'), 'error'); }} />)}<div className="row"><button type="button" className="small" onClick={() => setScope(conns.map(c => c.id))}>{L('Todos', 'All')}</button><button type="button" className="small" onClick={() => { setShow(false); go('conns'); }}>{L('Administrar', 'Manage')}</button></div></div>}</div>;
}
function Gate() {
  const v = useStore(s => s.vault)!, [pw, setPw] = useState(''), [again, setAgain] = useState(''), [mode, setMode] = useState<'password' | 'os'>(v.osAvailable ? 'os' : 'password'), [busy, setBusy] = useState(false), [err, setErr] = useState(''), fresh = v.state === 'new', os = !fresh && v.mode === 'os', [, lang] = useState(0);
  const send = async () => { if (fresh && mode === 'password' && pw !== again) { setErr(L('Las contraseñas no coinciden.', 'The passwords do not match.')); return; } setBusy(true); setErr(''); const chosen = getLang(); try { await enter(() => fresh ? call('vault:create', mode, mode === 'os' ? '' : pw) : call('vault:unlock', os ? '' : pw)); if (fresh && chosen !== get().doc?.settings.lang) await call('doc:settings', { lang: chosen }); } catch (e) { fail(e); setPw(''); setAgain(''); } finally { setBusy(false); } };
  return <div className="gate"><form onSubmit={e => { e.preventDefault(); void send(); }}><div className="gatemark"><Ring /></div><h1>OneRing Directory</h1><p>{fresh ? L('Tus conexiones se guardan cifradas en este equipo. Elige cómo abrirlas.', 'Your connections are kept encrypted on this computer. Choose how to open them.') : os ? L('Tus conexiones se abren con tu sesión de este equipo.', 'Your connections open with your session on this computer.') : L('Escribe tu contraseña maestra.', 'Type your master password.')}</p>
    {fresh && <><label className={`opt ${mode === 'os' ? 'on' : ''} ${v.osAvailable ? '' : 'off'}`}><input type="radio" name="mode" disabled={!v.osAvailable} checked={mode === 'os'} onChange={() => setMode('os')} /><span><b>{L('Con mi sesión de este equipo', 'With my session on this computer')}</b><small>{v.osAvailable ? L('Sin otra contraseña. Solo se abre aquí y con tu usuario.', 'No other password. It only opens here and with your user.') : L('Este equipo no tiene un almacén de claves disponible.', 'This computer has no keystore available.')}</small></span></label><label className={`opt ${mode === 'password' ? 'on' : ''}`}><input type="radio" name="mode" checked={mode === 'password'} onChange={() => setMode('password')} /><span><b>{L('Con una contraseña maestra', 'With a master password')}</b><small>{L('Se pide al abrir la app. Si la olvidas no se puede recuperar.', 'Asked for when the app opens. If you forget it, it cannot be recovered.')}</small></span></label></>}
    {(fresh ? mode === 'password' : !os) && <Field label={L('Contraseña maestra', 'Master password')}><input type="password" value={pw} autoFocus minLength={fresh ? 8 : 1} required onChange={e => setPw(e.target.value)} /></Field>}{fresh && mode === 'password' && <Field label={L('Otra vez', 'Once more')}><input type="password" value={again} required onChange={e => setAgain(e.target.value)} /></Field>}
    {err && <p className="bad" role="alert">{err}</p>}<button className="primary big" disabled={busy}>{busy ? <Busy /> : <KeyRound size={14} />}{fresh ? L('Empezar', 'Start') : L('Abrir', 'Open')}</button>{fresh && <button type="button" className="link" onClick={() => { setLang(L('en', 'es') as 'es' | 'en'); lang(n => n + 1); }}>{L('English', 'Español')}</button>}</form></div>;
}
