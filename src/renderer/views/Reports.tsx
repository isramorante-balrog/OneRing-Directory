import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CalendarClock, Package, Pencil, Play, Plus, Search, Star } from 'lucide-react';
import type { CustomReport, ReportInfo, Schedule } from '../../shared/types.ts';
import { uid } from '../../shared/types.ts';
import { CATS, PACKS } from '../../shared/catalog.ts';
import { call, L, num } from '../bridge.ts';
import { act, get, open, openReport, runReport, set, useStore } from '../store.ts';
import { Busy, Empty, IconBtn } from '../ui/kit.tsx';
import { Grid } from '../ui/Grid.tsx';
import { isRestore } from './Cloud.tsx';

const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const newReport = (filter = '', columns: string[] = []): CustomReport => ({ id: uid(), name: '', category: 'mine', filter, columns: columns.length ? columns : ['name', 'sam', 'enabled', 'ou'], updatedAt: 0 });
export const newSchedule = (reports: string[], name = ''): Schedule => ({ id: uid(), name, reports, conns: get().scope, formats: ['xlsx'], folder: '', attach: true, params: {}, every: 'week', weekday: 1, monthday: 1, time: '08:00', on: true, updatedAt: 0 });
export function Reports() {
  const all = useStore(s => s.reports), cur = useStore(s => s.report), fav = useStore(s => s.doc!.favorites), tenants = useStore(s => s.doc!.tenants.length), [cat, pick] = useState(() => get().reportCat ?? 'all'), [find, setFind] = useState(''), [sel, setSel] = useState<string[]>([]);
  useEffect(() => set({ reportCat: undefined }), []);
  const setCat = (c: string) => { pick(c); setFind(''); }, pack = PACKS.find(p => `pack:${p.id}` === cat);
  const list = useMemo(() => { const w = fold(find).split(/\s+/).filter(Boolean); return all.filter(r => (w.length || cat === 'all' || (cat === 'fav' ? fav.includes(r.id) : pack ? r.tags.includes(pack.id) : r.cat === cat)) && w.every(x => fold(`${L(`${r.es} ${r.descEs}`, `${r.en} ${r.descEn}`)} ${r.id} ${r.tags.join(' ')}`).includes(x))); }, [all, cat, find, fav]);
  if (cur) return <Open key={cur.id} />;
  const cats: [string, string][] = [['mine', L('Míos', 'Mine')], ...CATS.filter(c => c[0] !== 'cloud' || tenants).map(([k, es, en]) => [k, L(es, en)] as [string, string])], count = (k: string) => all.filter(r => r.cat === k).length;
  const groups = cat === 'all' && !find ? cats.map(([k, t]) => [t, list.filter(r => r.cat === k)] as const).filter(([, l]) => l.length) : [['', list] as const];
  return <div className="library">
    <nav aria-label={L('Categorías', 'Categories')}>
      <button type="button" className={cat === 'all' ? 'on' : ''} onClick={() => setCat('all')}>{L('Todos', 'All')}<b>{all.length}</b></button><button type="button" className={cat === 'fav' ? 'on' : ''} onClick={() => setCat('fav')}>{L('Favoritos', 'Favorites')}<b>{fav.length}</b></button>
      {cats.map(([k, t]) => <button key={k} type="button" className={cat === k ? 'on' : ''} onClick={() => setCat(k)}>{t}<b>{count(k)}</b></button>)}
      <h3>{L('Por norma o industria', 'By standard or industry')}</h3>{PACKS.map(p => <button key={p.id} type="button" className={cat === `pack:${p.id}` ? 'on' : ''} onClick={() => setCat(`pack:${p.id}`)}>{L(p.es, p.en)}<b>{all.filter(r => r.tags.includes(p.id)).length}</b></button>)}
    </nav>
    <main><div className="tools"><div className="search wide"><Search size={14} /><input value={find} autoFocus placeholder={L('Buscar reportes', 'Search reports')} aria-label={L('Buscar reportes', 'Search reports')} onChange={e => setFind(e.target.value)} /></div><i />
      {sel.length > 0 && <><button type="button" className="link" onClick={() => setSel([])}>{L('Quitar selección', 'Clear selection')}</button><button type="button" onClick={() => open({ type: 'schedule', schedule: newSchedule(sel), isNew: true })}><CalendarClock size={14} />{L(`Programar ${sel.length}`, `Schedule ${sel.length}`)}</button><button type="button" onClick={() => open({ type: 'pack', ids: sel, title: L('Reportes de directorio', 'Directory reports') })}><Package size={14} />{L(`Descargar ${sel.length}`, `Download ${sel.length}`)}</button></>}
      <button type="button" onClick={() => open({ type: 'custom', report: newReport(), isNew: true })}><Plus size={14} />{L('Reporte propio', 'Your own report')}</button></div>
      <div className="scroll">{pack && !find && <div className="packhead"><div><h2>{L(pack.es, pack.en)}</h2><p>{L(pack.des, pack.den)}</p><small>{L('Es evidencia de apoyo para una auditoría, no una certificación de cumplimiento.', 'It is supporting evidence for an audit, not a certification of compliance.')}</small></div><button type="button" className="primary" onClick={() => open({ type: 'pack', ids: list.map(r => r.id), title: L(pack.es, pack.en) })}><Package size={14} />{L('Generar paquete de evidencia', 'Generate evidence package')}</button><button type="button" onClick={() => open({ type: 'schedule', schedule: newSchedule(list.map(r => r.id), L(pack.es, pack.en)), isNew: true })}><CalendarClock size={14} />{L('Programar', 'Schedule')}</button></div>}
        {groups.map(([t, l]) => <section key={t}>{t && <h2>{t}</h2>}<ul className="reports">{l.map(r => <Item key={r.id} r={r} fav={fav.includes(r.id)} on={sel.includes(r.id)} toggle={() => setSel(sel.includes(r.id) ? sel.filter(x => x !== r.id) : [...sel, r.id])} />)}</ul></section>)}
        {!list.length && <Empty title={cat === 'mine' && !find ? L('Aún no tienes reportes propios', 'You have no reports of your own yet') : cat === 'fav' && !find ? L('Marca con la estrella los reportes que más uses', 'Star the reports you use the most') : L('Ningún reporte coincide', 'No report matches')} />}</div></main>
  </div>;
}
function Item({ r, fav, on, toggle }: { r: ReportInfo; fav: boolean; on: boolean; toggle: () => void }) {
  return <li><input type="checkbox" checked={on} aria-label={L(`Elegir ${r.es}`, `Choose ${r.en}`)} onChange={toggle} /><button type="button" onClick={() => openReport(r.id)}><b>{L(r.es, r.en)}</b><small>{L(r.descEs, r.descEn)}</small></button><IconBtn label={fav ? L('Quitar de favoritos', 'Remove from favorites') : L('Agregar a favoritos', 'Add to favorites')} on={fav} onClick={act(() => call('doc:favorite', r.id, !fav))}><Star size={15} /></IconBtn></li>;
}
function Open() {
  const cur = useStore(s => s.report)!, r = useStore(s => s.reports).find(x => x.id === cur.id), scope = useStore(s => s.scope), info = useStore(s => cur.set ? s.sets[cur.set] : undefined), fav = useStore(s => s.doc!.favorites).includes(cur.id), mine = useStore(s => s.doc!.reports).find(x => x.id === cur.id);
  if (!r) return null; const changed = !r.cloud && info && JSON.stringify([...info.conns].sort()) !== JSON.stringify([...scope].sort());
  return <div className="report"><header className="rephead"><IconBtn label={L('Volver a los reportes', 'Back to reports')} onClick={() => set({ report: null })}><ArrowLeft size={17} /></IconBtn><div><h1>{L(r.es, r.en)}</h1><p>{L(r.descEs, r.descEn)}</p></div><i />
    <form className="row" onSubmit={e => { e.preventDefault(); void runReport(); }}>{r.params.map(p => <label key={p.key} className="param">{L(p.es, p.en)}<input type="number" min={0} value={cur.params[p.key] ?? p.value} onChange={e => set({ report: { ...cur, params: { ...cur.params, [p.key]: Number(e.target.value) } } })} /></label>)}
      <IconBtn label={fav ? L('Quitar de favoritos', 'Remove from favorites') : L('Agregar a favoritos', 'Add to favorites')} on={fav} onClick={act(() => call('doc:favorite', r.id, !fav))}><Star size={16} /></IconBtn>{mine && <IconBtn label={L('Editar', 'Edit')} onClick={() => open({ type: 'custom', report: mine, isNew: false })}><Pencil size={15} /></IconBtn>}
      <button type="button" onClick={() => open({ type: 'schedule', schedule: { ...newSchedule([r.id], L(r.es, r.en)), params: cur.params }, isNew: true })}><CalendarClock size={14} />{L('Programar', 'Schedule')}</button><button className={changed ? 'primary' : ''} disabled={info?.running}>{info?.running ? <Busy size={13} /> : <Play size={13} />}{L('Ejecutar', 'Run')}</button></form></header>
    {cur.set ? <Grid id={cur.set} restore={isRestore(r.id)} empty={L('Nada que reportar', 'Nothing to report')} extra={info && !info.running && !r.cloud && <small>{L(`Consultado ${num(info.conns.length)} de ${num(get().doc!.conns.length)} dominios`, `Queried ${num(info.conns.length)} of ${num(get().doc!.conns.length)} domains`)}</small>} /> : <div className="center"><Busy size={18} /></div>}</div>;
}
