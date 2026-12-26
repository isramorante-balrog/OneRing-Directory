import { useEffect, useMemo, useState } from 'react';
import { AppWindow, Copy, Globe, Search, ShieldAlert, ShieldQuestion, Trash2 } from 'lucide-react';
import type { PromptReq, Row, WebAccess } from '../../shared/types.ts';
import { newConn, newTenant } from '../../shared/types.ts';
import { call, explain, inBrowser, L, on, when } from '../bridge.ts';
import { act, closeModal, confirm, connName, fail, get, go, open, openReport, set, showObject, toast, useStore, type Page } from '../store.ts';
import { Busy, Check, Dialog, Field, IconBtn, KindIcon, kindName } from '../ui/kit.tsx';

export function ConfirmDialog(m: { title: string; body: string; ok: string; danger?: boolean; done: (y: boolean) => void }) {
  const end = (y: boolean) => { m.done(y); closeModal(); };
  return <Dialog title={m.title} size="narrow" onClose={() => end(false)} onSubmit={() => end(true)} foot={<><i /><button type="button" onClick={() => end(false)}>{L('Cancelar', 'Cancel')}</button><button className={m.danger ? 'danger' : 'primary'}>{m.ok}</button></>}><p>{m.body}</p></Dialog>;
}
export function InputDialog(m: { title: string; label: string; value: string; password?: boolean; done: (v: string | null) => void }) {
  const [v, setV] = useState(m.value), end = (x: string | null) => { m.done(x); closeModal(); };
  return <Dialog title={m.title} size="narrow" onClose={() => end(null)} onSubmit={() => { if (v) end(v); }} foot={<><i /><button type="button" onClick={() => end(null)}>{L('Cancelar', 'Cancel')}</button><button className="primary" disabled={!v}>{L('Aceptar', 'OK')}</button></>}><Field label={m.label}><input type={m.password ? 'password' : 'text'} value={v} autoFocus autoComplete="off" onChange={e => setV(e.target.value)} /></Field></Dialog>;
}
export function Prompt({ id, req }: { id: string; req: PromptReq }) {
  const [user, setUser] = useState(req.type === 'credentials' ? req.username : ''), [pw, setPw] = useState('');
  const end = (r: Parameters<typeof call<'prompt:answer'>>[2]) => { set({ prompts: get().prompts.filter(p => p.id !== id) }); void call('prompt:answer', id, r).catch(fail); };
  if (req.type === 'credentials') return <Dialog title={L(`Entrar a ${req.name}`, `Sign in to ${req.name}`)} sub={req.host} size="narrow" onClose={() => end(null)} onSubmit={() => end({ username: user, password: pw })} foot={<><i /><button type="button" onClick={() => end(null)}>{L('Cancelar', 'Cancel')}</button><button className="primary">{L('Entrar', 'Sign in')}</button></>}><Field label={L('Usuario', 'User')}><input value={user} autoFocus={!user} spellCheck={false} onChange={e => setUser(e.target.value)} /></Field><Field label={L('Contraseña', 'Password')}><input type="password" value={pw} autoFocus={!!user} onChange={e => setPw(e.target.value)} /></Field></Dialog>;
  const alarm = !!req.previous;
  return <Dialog title={alarm ? L('El certificado cambió', 'The certificate changed') : L('Certificado desconocido', 'Unknown certificate')} onClose={() => end(null)} foot={<><button type="button" className={alarm ? 'primary' : ''} onClick={() => end(null)}>{L('No conectar', 'Do not connect')}</button><i /><button type="button" onClick={() => end({ trust: 'once' })}>{L('Solo esta vez', 'Only this time')}</button><button type="button" className={alarm ? 'danger' : 'primary'} onClick={() => end({ trust: 'always' })}>{L('Confiar siempre', 'Always trust')}</button></>}>
    <div className={`trust ${alarm ? 'alarm' : ''}`}>{alarm ? <ShieldAlert size={34} /> : <ShieldQuestion size={34} />}<p>{alarm ? L(`${req.host} presenta un certificado distinto al que aceptaste. Puede ser una renovación, o alguien en medio. Confírmalo con quien administra el servidor.`, `${req.host} shows a different certificate from the one you accepted. It may be a renewal, or someone in the middle. Confirm it with whoever manages the server.`) : L(`Tu sistema no confía en el certificado de ${req.host}. Compara la huella con la del servidor antes de aceptarlo.`, `Your system does not trust the certificate of ${req.host}. Compare the fingerprint with the one on the server before accepting it.`)}</p></div>
    <dl><dt>{L('Emitido para', 'Issued to')}</dt><dd>{req.subject || '-'}</dd><dt>{L('Emitido por', 'Issued by')}</dt><dd>{req.issuer || '-'}</dd><dt>{L('Válido hasta', 'Valid until')}</dt><dd>{req.until}</dd><dt>{L('Motivo', 'Reason')}</dt><dd>{req.why}</dd><dt>SHA-256</dt><dd className="mono">{req.fingerprint}</dd>{req.previous && <><dt>{L('Anterior', 'Previous')}</dt><dd className="mono">{req.previous}</dd></>}</dl>
  </Dialog>;
}

const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** One box to reach every object, report and screen. */
export function Palette() {
  const doc = useStore(s => s.doc!), reports = useStore(s => s.reports), scope = useStore(s => s.scope), where = [...scope, ...doc.tenants.filter(x => x.mode === 'app' || x.signedIn).map(x => x.id)], [t, setT] = useState(''), [rows, setRows] = useState<Row[]>([]), [busy, setBusy] = useState(false), [at, setAt] = useState(0);
  useEffect(() => { if (t.trim().length < 2 || !where.length) { setRows([]); return; } let live = true; setBusy(true); const h = setTimeout(() => { call('dir:find', t, where, undefined, 12).then(r => { if (live) { setRows(r); setBusy(false); } }, () => { if (live) setBusy(false); }); }, 200); return () => { live = false; clearTimeout(h); }; }, [t]);
  const items = useMemo(() => {
    const words = fold(t).split(/\s+/).filter(Boolean), hit = (x: string) => words.every(w => fold(x).includes(w));
    const pages: [Page, string][] = [['home', L('Inicio', 'Home')], ['explorer', L('Explorador', 'Explorer')], ['cloud', 'Microsoft 365'], ['approvals', L('Aprobaciones', 'Approvals')], ['reports', L('Reportes', 'Reports')], ['security', L('Seguridad', 'Security')], ['console', L('Consola', 'Console')], ['plans', L('Operaciones', 'Operations')], ['schedules', L('Programados', 'Scheduled')], ['recycle', L('Papelera', 'Recycle bin')], ['audit', L('Bitácora', 'Change log')], ['conns', L('Conexiones', 'Connections')]];
    const c = scope[0] ?? doc.conns[0]?.id, does: [string, () => void][] = [...(c ? [[L('Crear usuario', 'Create user'), () => open({ type: 'new', kind: 'user', conn: c, ou: '' })], [L('Crear grupo', 'Create group'), () => open({ type: 'new', kind: 'group', conn: c, ou: '' })], [L('Importar CSV', 'Import CSV'), () => open({ type: 'csv', conn: c, ou: '' })]] as [string, () => void][] : []), [L('Agregar dominio', 'Add domain'), () => open({ type: 'conn', conn: newConn(), isNew: true })], [L('Agregar organización de Microsoft 365', 'Add Microsoft 365 organization'), () => open({ type: 'tenant', tenant: newTenant(), isNew: true })], [L('Ajustes', 'Settings'), () => open({ type: 'settings' })]];
    return [
      ...rows.map(r => ({ key: r.conn + r.dn, icon: <KindIcon k={r.kind} off={r.off} />, text: String(r.cells[0]), sub: [r.cells[1], connName(r.conn)].filter(Boolean).join(' · ') || kindName(r.kind), run: () => showObject({ conn: r.conn, dn: r.dn }) })),
      ...reports.filter(r => words.length && hit(L(`${r.es} ${r.descEs}`, `${r.en} ${r.descEn}`))).slice(0, 8).map(r => ({ key: r.id, icon: <span className="glyph">R</span>, text: L(r.es, r.en), sub: L('Reporte', 'Report'), run: () => openReport(r.id) })),
      ...does.filter(([x]) => hit(x)).map(([x, run]) => ({ key: x, icon: <span className="glyph">+</span>, text: x, sub: L('Acción', 'Action'), run })),
      ...pages.filter(([, x]) => hit(x)).map(([p, x]) => ({ key: p, icon: <span className="glyph">›</span>, text: x, sub: L('Ir a', 'Go to'), run: () => go(p) })),
    ];
  }, [t, rows, reports]);
  useEffect(() => setAt(0), [items]);
  const run = (i: number) => { const x = items[i]; if (!x) return; closeModal(); x.run(); };
  return <div className="veil top" onMouseDown={e => { if (e.target === e.currentTarget) closeModal(); }}><div className="palette" role="dialog" aria-modal="true" aria-label={L('Buscar', 'Search')} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); closeModal(); } if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(items.length - 1, at + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, at - 1)); } if (e.key === 'Enter') { e.preventDefault(); run(at); } if (e.key === 'Tab') e.preventDefault(); }}>
    <div className="search"><Search size={16} /><input autoFocus value={t} placeholder={L('Persona, grupo, equipo, DN, reporte o acción', 'Person, group, computer, DN, report or action')} aria-label={L('Buscar', 'Search')} onChange={e => setT(e.target.value)} />{busy && <Busy />}</div>
    <div role="listbox">{items.map((x, i) => <button key={x.key} type="button" role="option" aria-selected={i === at} className={i === at ? 'on' : ''} ref={e => { if (i === at) e?.scrollIntoView({ block: 'nearest' }); }} onMouseMove={() => setAt(i)} onClick={() => run(i)}>{x.icon}<span>{x.text}</span><small>{x.sub}</small></button>)}{!items.length && !busy && <p className="none">{L('Sin coincidencias', 'No matches')}</p>}</div>
  </div></div>;
}

/** The notes come in both languages; shows the one in use, as plain text. */
function plain(notes: string): string {
  const parts = notes.replace(/\r/g, '').split(/^\*\*(Español|English)\*\*$/m), at = parts.indexOf(L('Español', 'English'));
  return (at < 0 ? notes : parts[at + 1]!).replace(/^- /gm, '• ').replace(/\*\*|`|(?<!\w)\*|\*(?!\w)/g, '').trim();
}
export function UpdateDialog() {
  const u = useStore(s => s.update), n = useStore(s => Object.values(s.plans).some(p => p.state === 'running' || p.state === 'paused')), busy = u.status === 'working';
  return <Dialog title={L(`Versión ${u.version ?? ''} disponible`, `Version ${u.version ?? ''} available`)} onSubmit={act(() => u.manual ? call('app:external', u.url!) : call('update:install'))}
    foot={<><button type="button" onClick={act(() => call('app:external', u.url!))}>{L('Ver en GitHub', 'See on GitHub')}</button><i /><button className="primary" disabled={busy || n}>{busy ? L('Descargando', 'Downloading') : u.manual ? L('Descargar', 'Download') : L('Actualizar y reiniciar', 'Update and restart')}</button></>}>
    {u.notes && <div className="notes" tabIndex={0}>{plain(u.notes)}</div>}
    <p className="lead">{n ? L('Hay una operación en marcha. Actualiza cuando termine.', 'An operation is running. Update when it finishes.') : u.manual ? L('Esta copia no está instalada, así que descarga la nueva y reemplázala.', 'This copy is not installed, so download the new one and replace it.') : L('Tus conexiones y ajustes se conservan.', 'Your connections and settings are kept.')}</p>
    {busy && <div className="meter" role="progressbar" aria-valuenow={u.progress}><i style={{ width: `${u.progress ?? 0}%` }} /></div>}
    {u.error && <p className="note bad" role="alert">{explain(new Error(u.error))}</p>}
  </Dialog>;
}
export function BrowserDialog() {
  const [w, setW] = useState<WebAccess | null>(null);
  useEffect(() => { void call('web:state').then(setW, fail); return on('web', setW); }, []);
  const off = async () => { if (await confirm(L('¿Desactivar el acceso desde el navegador?', 'Turn off browser access?'), L('La dirección dejará de funcionar.', 'The address will stop working.'), L('Desactivar', 'Turn off'), true)) setW(await call('web:off')); };
  const swap = async () => { await call(inBrowser ? 'web:leave' : 'web:open'); closeModal(); };
  return <Dialog title={inBrowser ? L('Volver a la aplicación', 'Back to the app') : L('Usar desde el navegador', 'Use from the browser')} onSubmit={act(swap)}
    foot={<>{w?.on && <button type="button" onClick={act(off)}>{L('Desactivar acceso', 'Turn off access')}</button>}<i /><button className="primary">{inBrowser ? <AppWindow size={14} /> : <Globe size={14} />}{inBrowser ? L('Ir a la aplicación', 'Go to the app') : L('Ir al navegador', 'Go to the browser')}</button></>}>
    <p className="lead">{inBrowser ? L('Sigue trabajando en la ventana de la aplicación.', 'Keep working in the app window.') : L('Administra tus dominios desde tu navegador, en este mismo equipo. Nadie más en la red puede entrar.', 'Manage your domains from your browser, on this same computer. Nobody else on the network can get in.')}</p>
    {w?.on && <><h3>{L('Tu dirección', 'Your address')}</h3><div className="address"><code>{w.url}</code><IconBtn label={L('Copiar', 'Copy')} onClick={() => { call('clip:write', w.url).then(() => toast(L('Copiada', 'Copied')), fail); }}><Copy size={14} /></IconBtn></div></>}
    <Check label={L('Iniciar con el equipo, en segundo plano', 'Start with the computer, in the background')} hint={L('Así la dirección siempre responde y puedes entrar directo desde el navegador.', 'This way the address always answers and you can go straight in from the browser.')} value={!!w?.background} onChange={v => { call('web:background', v).then(setW, fail); }} />
    {!!w?.browsers.length && <><h3>{L('Navegadores con acceso', 'Browsers with access')}</h3><ul className="list">{w.browsers.map(b => <li key={b.id}><div><b>{b.name}</b><small>{b.connected ? L('Conectado ahora', 'Connected now') : `${L('Última vez', 'Last used')}: ${when(b.lastUsed)}`}</small></div><IconBtn label={L('Quitar acceso', 'Remove access')} onClick={() => { call('web:revoke', b.id).then(setW, fail); }}><Trash2 size={14} /></IconBtn></li>)}</ul></>}
  </Dialog>;
}
