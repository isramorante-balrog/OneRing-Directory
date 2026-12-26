import { useEffect, useState } from 'react';
import { AlertTriangle, KeyRound, LockOpen, PlugZap, RefreshCw, ShieldCheck, Star } from 'lucide-react';
import type { Conn, Overview, Row } from '../../shared/types.ts';
import { newConn } from '../../shared/types.ts';
import { ago, call, L, num } from '../bridge.ts';
import { act, connName, errorOf, get, go, open, openReport, runAction, set, showObject, useStore } from '../store.ts';
import { Busy, EnvTag, Finder, Head, IconBtn, KindIcon } from '../ui/kit.tsx';

const TILES: [string, string, string, string, Record<string, number>?][] = [
  ['users', 'Usuarios', 'Users', 'users-all'], ['groups', 'Grupos', 'Groups', 'groups-all'], ['computers', 'Equipos', 'Computers', 'computers-all'], ['locked', 'Bloqueados', 'Locked', 'users-locked'],
  ['disabled', 'Deshabilitados', 'Disabled', 'users-disabled'], ['inactive', 'Inactivos 90 días', 'Inactive 90 days', 'inactive-90', { days: 90 }], ['neverExpires', 'Contraseña sin vencimiento', 'Password never expires', 'pwd-never-expires'], ['newUsers', 'Nuevos en 7 días', 'New in 7 days', 'chg-users-new', { days: 7 }],
];
const LDAP: Record<string, string> = { users: 'ldap-people', groups: 'ldap-groups', ous: 'ldap-ous' };
export async function refresh(id: string): Promise<void> { const o = await call('home:run', id); set({ overview: { ...get().overview, [id]: o } }); }
export function Home() {
  const doc = useStore(s => s.doc!), scope = useStore(s => s.scope), reports = useStore(s => s.reports), bump = useStore(s => s.bump), plans = useStore(s => s.plans), [who, setWho] = useState<Row | null>(null);
  const conns = doc.conns.filter(c => scope.includes(c.id)), broken = doc.schedules.filter(s => s.on && s.lastError), running = Object.values(plans).filter(p => p.state === 'running' || p.state === 'paused');
  const fav = doc.favorites.map(id => reports.find(r => r.id === id)).filter(r => !!r), start = ['users-locked', 'pwd-expiring', 'inactive-90', 'priv-domain-admins', 'chg-membership', 'users-access-review'].map(id => reports.find(r => r.id === id)).filter(r => !!r);
  if (!doc.conns.length) return <Welcome />;
  return <div className="page"><Head title={L('Inicio', 'Home')} />
    <section className="desk-help"><label htmlFor="quick-person">{L('Ayuda rápida a un usuario', 'Quick help for a user')}</label>
      <Finder id="quick-person" conns={scope} kinds={['user']} placeholder={L('Nombre, usuario, correo o número de empleado', 'Name, logon name, email or employee ID')} onPick={setWho} />
      {who && <div className="person"><KindIcon k={who.kind} off={who.off} size={18} /><div><b>{String(who.cells[0])}</b><small>{[who.cells[1], connName(who.conn), who.off ? L('Deshabilitada', 'Disabled') : ''].filter(Boolean).join(' · ')}</small></div><button type="button" onClick={act(() => runAction({ do: 'unlock' }, { refs: [who] }))}><LockOpen size={14} />{L('Desbloquear', 'Unlock')}</button><button type="button" onClick={() => open({ type: 'action', action: 'password', target: { refs: [{ conn: who.conn, dn: who.dn }] }, count: 1, name: String(who.cells[0]) })}><KeyRound size={14} />{L('Restablecer contraseña', 'Reset password')}</button><button type="button" onClick={() => showObject({ conn: who.conn, dn: who.dn })}>{L('Abrir ficha', 'Open record')}</button></div>}
    </section>
    {(running.length > 0 || broken.length > 0) && <section className="alerts">{running.map(p => <button key={p.id} type="button" onClick={() => open({ type: 'plan', id: p.id })}><Busy size={14} /><b>{p.title}</b><span>{num(p.done + p.error)} / {num(p.done + p.error + p.ready)}</span></button>)}{broken.map(s => <button key={s.id} type="button" onClick={() => go('schedules')}><AlertTriangle size={14} className="bad" /><b>{s.name}</b><span>{L('El reporte programado falló', 'The scheduled report failed')}</span></button>)}</section>}
    <section className="domains">{conns.map(c => <Domain key={c.id} c={c} bump={bump} />)}</section>
    <section><h2>{fav.length ? L('Tus reportes', 'Your reports') : L('Reportes para empezar', 'Reports to start with')}</h2><div className="cards">{(fav.length ? fav : start).map(r => <button key={r.id} type="button" className="card" onClick={() => openReport(r.id)}>{fav.length ? <Star size={14} className="star" /> : null}<span><b>{L(r.es, r.en)}</b><small>{L(r.descEs, r.descEn)}</small></span></button>)}</div></section>
  </div>;
}
function Domain({ c, bump }: { c: Conn; bump: number }) {
  const st = useStore(s => s.conns[c.id]) ?? { id: c.id, state: 'off' as const }, o: Overview | undefined = useStore(s => s.overview[c.id]), h = useStore(s => s.health[c.id]), [busy, setBusy] = useState(false), ad = st.kind !== 'ldap';
  const load = () => { setBusy(true); refresh(c.id).catch(() => {}).finally(() => setBusy(false)); };
  // Connecting on its own only when it will not ask for anything.
  useEffect(() => { if (!get().overview[c.id] && st.state !== 'error' && (c.hasPassword || !c.username || st.state === 'on')) load(); }, [c.id]);
  useEffect(() => { if (bump) load(); }, [bump]);
  const tiles = TILES.filter(([k]) => !o || k in o.counts || ad).filter(([k]) => ad || k in LDAP || k === 'ous');
  return <article className="domain"><header><i className={`dot ${st.state}`} /><div><h2>{c.name}</h2><small>{st.state === 'on' ? `${st.host}${st.dns ? ` · ${st.dns}` : ''}` : st.state === 'error' ? errorOf(c.id) : st.state === 'connecting' ? L('Conectando', 'Connecting') : L('Sin conexión', 'Not connected')}</small></div><i className="push" /><EnvTag env={c.env} ro={c.readOnly} />
    {ad && st.state === 'on' && <button type="button" className="small" onClick={() => go('security')}><ShieldCheck size={13} />{h ? L(`Seguridad: ${h.score} de 100`, `Security: ${h.score} of 100`) : L('Revisar seguridad', 'Review security')}</button>}
    {st.state === 'on' ? <IconBtn label={o ? `${L('Actualizar', 'Refresh')} (${ago(o.at)})` : L('Actualizar', 'Refresh')} disabled={busy} onClick={load}>{busy ? <Busy size={14} /> : <RefreshCw size={14} />}</IconBtn> : <button type="button" className="small" disabled={busy || st.state === 'connecting'} onClick={() => { setBusy(true); act(async () => { try { await refresh(c.id); } finally { setBusy(false); } })(); }}>{busy ? <Busy size={13} /> : <PlugZap size={13} />}{L('Conectar', 'Connect')}</button>}</header>
    <div className="tiles">{tiles.map(([k, es, en, report, params]) => <button key={k} type="button" disabled={!o} onClick={() => openReport(ad ? report : LDAP[k]!, ad ? params : undefined, [c.id])}><b>{o ? num(o.counts[k] ?? 0) : '–'}</b><span>{L(es, en)}</span></button>)}</div></article>;
}
export function Welcome() {
  return <div className="page welcome"><h1>{L('Agrega tu primer dominio', 'Add your first domain')}</h1><p>{L('Escribe el nombre DNS de tu dominio y una cuenta. La app encuentra los controladores, y puedes empezar en modo de solo lectura.', 'Type the DNS name of your domain and an account. The app finds the controllers, and you can start in read-only mode.')}</p><div className="row"><button type="button" className="primary big" onClick={() => open({ type: 'conn', conn: newConn(), isNew: true })}>{L('Agregar dominio', 'Add domain')}</button></div><p>{L('También funciona con OpenLDAP, 389 Directory Server y otros servidores LDAP v3.', 'It also works with OpenLDAP, 389 Directory Server and other LDAP v3 servers.')}</p></div>;
}
