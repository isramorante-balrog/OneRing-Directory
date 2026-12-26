import { useEffect, useState } from 'react';
import { ChevronDown, FileUp, Plus, RefreshCw } from 'lucide-react';
import type { NewKind, ObjKind } from '../../shared/types.ts';
import { call, explain, L, leaf, levels } from '../bridge.ts';
import { act, connName, fail, get, open, runAction, set, showObject, useStore } from '../store.ts';
import { Busy, Check, Empty, IconBtn, menu, newName, Tree, type MenuItem } from '../ui/kit.tsx';
import { Grid } from '../ui/Grid.tsx';

export async function openFolder(conn: string, dn: string, deep = get().explorer?.deep ?? false): Promise<void> {
  const old = get().explorer?.set; set({ explorer: { conn, dn, deep } }); if (old) void call('set:drop', old);
  const id = await call('dir:list', conn, dn, deep), e = get().explorer; if (e?.dn === dn && e.conn === conn && e.deep === deep) set({ explorer: { conn, dn, deep, set: id } }); else void call('set:drop', id);
}
export const newItems = (conn: string, ou: string): MenuItem[] => (['user', 'group', 'computer', 'ou', 'contact'] as NewKind[]).map(kind => ({ label: L(`Crear ${newName(kind)}`, `Create ${newName(kind)}`), run: () => open({ type: 'new', kind, conn, ou }) }));
export function Explorer() {
  const conns = useStore(s => s.doc!.conns), states = useStore(s => s.conns), ex = useStore(s => s.explorer), bump = useStore(s => s.bump), conn = ex?.conn ?? conns[0]?.id, [err, setErr] = useState(''), [busy, setBusy] = useState(false), st = conn ? states[conn] : undefined;
  const start = (id: string) => { setErr(''); setBusy(true); call('conn:open', id).then(i => openFolder(id, i.base ?? '')).catch(e => setErr(explain(e))).finally(() => setBusy(false)); };
  useEffect(() => { if (!ex && conn) start(conn); }, []);
  useEffect(() => { if (ex && bump) openFolder(ex.conn, ex.dn, ex.deep).catch(fail); }, [bump]);
  const context = (e: React.MouseEvent, dn: string, kind: ObjKind) => { if (!conn) return; const t = { refs: [{ conn, dn }] }; menu(e, [{ label: L('Abrir ficha', 'Open record'), run: () => showObject({ conn, dn }) }, { label: '', sep: true }, ...newItems(conn, dn), { label: L('Importar CSV aquí', 'Import CSV here'), run: () => open({ type: 'csv', conn, ou: dn }) }, ...(get().conns[conn]?.kind === 'ad' && ['ou', 'container', 'domain'].includes(kind) ? [{ label: L('Delegar control', 'Delegate control'), run: () => open({ type: 'action', action: 'delegate', target: t, count: 1, name: leaf(dn) }) }] : []), ...(kind === 'ou' ? [{ label: '', sep: true }, { label: L('Renombrar', 'Rename'), run: () => open({ type: 'action', action: 'rename', target: t, count: 1, name: leaf(dn) }) }, { label: L('Mover', 'Move'), run: () => open({ type: 'action', action: 'move', target: t, count: 1, name: leaf(dn) }) }, { label: L('Proteger contra borrado', 'Protect from deletion'), run: act(() => runAction({ do: 'protect', on: true }, t)) }, { label: L('Borrar', 'Delete'), danger: true, run: () => open({ type: 'action', action: 'delete', target: t, count: 1, name: leaf(dn) }) }] : [])]); };
  const base = st?.bases?.filter(b => ex && ex.dn.toLowerCase().endsWith(b.toLowerCase())).sort((a, b) => b.length - a.length)[0] ?? st?.base ?? '', path = ex ? levels(ex.dn).filter(d => d.length >= base.length) : [];
  return <div className="explorer">
    <aside className="treepane"><select value={conn} aria-label={L('Dominio', 'Domain')} onChange={e => start(e.target.value)}>{conns.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      {conn && st?.state === 'on' ? <Tree key={conn} conn={conn} selected={ex?.dn} bump={bump} onPick={dn => { openFolder(conn, dn).catch(fail); }} onMenu={context} /> : busy || st?.state === 'connecting' ? <div className="center"><Busy size={18} /></div> : null}</aside>
    <main>{err && !ex ? <Empty title={L(`No se pudo abrir ${connName(conn!)}`, `${connName(conn!)} could not be opened`)} text={err}><button type="button" onClick={() => start(conn!)}>{L('Reintentar', 'Retry')}</button><button type="button" onClick={() => open({ type: 'conn', conn: conns.find(c => c.id === conn)!, isNew: false })}>{L('Editar conexión', 'Edit connection')}</button></Empty>
      : ex && <><nav className="crumbs" aria-label={L('Ruta', 'Path')}>{path.map((d, i) => <span key={d}>{i > 0 && <em>/</em>}<button type="button" aria-current={i === path.length - 1} onClick={() => { openFolder(ex.conn, d).catch(fail); }}>{i === 0 ? connName(ex.conn) : leaf(d)}</button></span>)}<i />
        <Check label={L('Incluir subcarpetas', 'Include subfolders')} value={ex.deep} onChange={v => { openFolder(ex.conn, ex.dn, v).catch(fail); }} /><IconBtn label={L('Actualizar', 'Refresh')} onClick={() => { openFolder(ex.conn, ex.dn).catch(fail); }}><RefreshCw size={15} /></IconBtn><button type="button" title={L('Importar CSV', 'Import CSV')} aria-label={L('Importar CSV', 'Import CSV')} onClick={() => open({ type: 'csv', conn: ex.conn, ou: ex.dn })}><FileUp size={14} /><span className="lbl">{L('Importar CSV', 'Import CSV')}</span></button><button type="button" className="primary" onClick={e => menu(e, newItems(ex.conn, ex.dn), true)}><Plus size={14} />{L('Crear', 'Create')}<ChevronDown size={13} /></button></nav>
        {ex.set ? <Grid id={ex.set} empty={L('Esta carpeta está vacía', 'This folder is empty')} /> : <div className="center"><Busy size={18} /></div>}</>}</main>
  </div>;
}
