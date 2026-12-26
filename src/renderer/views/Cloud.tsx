import { useEffect } from 'react';
import { Cloud as CloudIcon, FileBarChart, FileUp, LogIn, Plus, RefreshCw } from 'lucide-react';
import { newTenant } from '../../shared/types.ts';
import { call, explain, L } from '../bridge.ts';
import { act, fail, get, go, open, set, stateOf, useStore } from '../store.ts';
import { Busy, Empty, EnvTag, Head, IconBtn } from '../ui/kit.tsx';
import { Grid } from '../ui/Grid.tsx';

const TABS: [string, string, string][] = [['cl-users', 'Usuarios', 'Users'], ['cl-groups', 'Grupos', 'Groups'], ['cl-devices', 'Dispositivos', 'Devices'], ['cl-skus', 'Licencias', 'Licenses'], ['cl-roles', 'Administradores', 'Administrators'], ['cl-audits', 'Quién cambió qué', 'Who changed what'], ['cl-deleted-users', 'Usuarios borrados', 'Deleted users'], ['cl-deleted-groups', 'Grupos borrados', 'Deleted groups']];
export const isRestore = (report: string): boolean => report === 'chg-deleted' || report.startsWith('cl-deleted-');
export const signIn = (id: string) => act(async () => { await call('cloud:signIn', id); set({ bump: get().bump + 1 }); });

/** The organizations of Microsoft 365, with the same lists, selections and previews as a domain. */
export function CloudView() {
  const tenants = useStore(s => s.doc!.tenants), cur = useStore(s => s.cloud), bump = useStore(s => s.bump), states = useStore(s => s.conns), t = tenants.find(x => x.id === cur?.tenant) ?? tenants[0], tab = cur?.tab ?? 'cl-users', st = t && (states[t.id] ?? stateOf(t.id));
  const load = async () => {
    if (!t) return; const old = get().cloud?.set; if (old) void call('set:drop', old);
    set({ cloud: { tenant: t.id, tab } }); if (t.mode === 'user' && !t.signedIn) return;
    const id = await call('report:run', tab, [t.id], {}), now = get().cloud; if (now?.tenant === t.id && now.tab === tab) set({ cloud: { ...now, set: id } }); else void call('set:drop', id);
  };
  useEffect(() => { load().catch(fail); }, [t?.id, tab, bump, t?.signedIn]);
  if (!t) return <div className="page"><Head title="Microsoft 365" /><Empty icon={CloudIcon} title={L('Agrega tu organización', 'Add your organization')} text={L('Usuarios, grupos, licencias, dispositivos y reportes de Microsoft Entra ID y Microsoft 365, con la misma vista previa y el mismo deshacer que tus dominios.', 'Users, groups, licenses, devices and reports of Microsoft Entra ID and Microsoft 365, with the same preview and undo as your domains.')}><button type="button" className="primary" onClick={() => open({ type: 'tenant', tenant: newTenant(), isNew: true })}><Plus size={14} />{L('Agregar organización', 'Add organization')}</button></Empty></div>;
  const out = t.mode === 'user' && !t.signedIn || st?.error === 'SIGN_IN';
  return <div className="report"><header className="rephead"><div><h1>{tenants.length > 1 ? <select value={t.id} aria-label={L('Organización', 'Organization')} onChange={e => set({ cloud: { tenant: e.target.value, tab } })}>{tenants.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select> : t.name}</h1><p>{[st?.dns ?? t.tenant, t.mode === 'app' ? L('Como aplicación', 'As an application') : t.account].filter(Boolean).join(' · ')} <EnvTag env={t.env} ro={t.readOnly} /></p></div><i />
    <div className="row">{!t.readOnly && !out && <><button type="button" onClick={() => open({ type: 'cloudcsv', conn: t.id })}><FileUp size={14} />{L('Importar CSV', 'Import CSV')}</button><button type="button" className="primary" onClick={() => open({ type: 'cloudnew', kind: tab === 'cl-groups' ? 'group' : 'user', conn: t.id })}><Plus size={14} />{L('Crear', 'Create')}</button></>}<button type="button" onClick={() => { go('reports'); set({ report: null, reportCat: 'cloud' }); }}><FileBarChart size={14} />{L('Reportes', 'Reports')}</button><IconBtn label={L('Actualizar', 'Refresh')} onClick={act(load)}><RefreshCw size={15} /></IconBtn></div></header>
    <div className="tabsrow" role="tablist">{TABS.map(([k, es, en]) => <button key={k} type="button" role="tab" aria-selected={k === tab} className={k === tab ? 'on' : ''} onClick={() => { if (k === tab) set({ bump: bump + 1 }); else set({ cloud: { tenant: t.id, tab: k } }); }}>{L(es, en)}</button>)}</div>
    {out ? <Empty icon={LogIn} title={L(`Entra a ${t.name}`, `Sign in to ${t.name}`)} text={st?.error && st.error !== 'SIGN_IN' ? explain(new Error(st.error)) : L('Se abre tu navegador en la página de Microsoft. Esta aplicación nunca ve tu contraseña.', 'Your browser opens on the Microsoft page. This application never sees your password.')}><button type="button" className="primary" onClick={signIn(t.id)}><LogIn size={14} />{L('Entrar con Microsoft', 'Sign in with Microsoft')}</button></Empty> : cur?.set ? <Grid id={cur.set} restore={isRestore(tab)} empty={L('Nada que mostrar', 'Nothing to show')} /> : <div className="center"><Busy size={18} /></div>}</div>;
}
