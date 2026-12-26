import { useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import type { CustomReport, Format, Schedule } from '../../shared/types.ts';
import { call, explain, inBrowser, L } from '../bridge.ts';
import { act, closeModal, fail, openReport, toast, useStore } from '../store.ts';
import { Busy, Dialog, Field, IconBtn, ScopePick, Seg } from '../ui/kit.tsx';

const FORMATS: [Format, string][] = [['xlsx', 'Excel'], ['csv', 'CSV'], ['pdf', 'PDF'], ['html', 'HTML'], ['json', 'JSON']];
export const Formats = ({ value, onChange }: { value: Format[]; onChange: (f: Format[]) => void }) => <div className="scopelist">{FORMATS.map(([f, t]) => <button key={f} type="button" role="checkbox" aria-checked={value.includes(f)} className={value.includes(f) ? 'on' : ''} onClick={() => onChange(value.includes(f) ? value.filter(x => x !== f) : [...value, f])}>{t}</button>)}</div>;
function ReportPick({ ids, onChange }: { ids: string[]; onChange: (v: string[]) => void }) {
  const all = useStore(s => s.reports), name = (id: string) => { const r = all.find(x => x.id === id); return r ? L(r.es, r.en) : id; };
  return <><select value="" aria-label={L('Agregar reporte', 'Add report')} onChange={e => { if (e.target.value) onChange([...ids, e.target.value]); }}><option value="">{L('Agregar reporte', 'Add report')}</option>{all.filter(r => !ids.includes(r.id)).map(r => <option key={r.id} value={r.id}>{L(r.es, r.en)}</option>)}</select>
    <div className="chips tallchips">{ids.map(id => <span key={id}>{name(id)}<IconBtn label={L('Quitar', 'Remove')} onClick={() => onChange(ids.filter(x => x !== id))}><X size={12} /></IconBtn></span>)}</div></>;
}
export function PackDialog(m: { ids: string[]; title: string }) {
  const [ids, setIds] = useState(m.ids), [scope, setScope] = useState(useStore(s => s.scope)), [formats, setFormats] = useState<Format[]>(['xlsx', 'pdf']), [title, setTitle] = useState(m.title), [busy, setBusy] = useState(false);
  const run = async () => { setBusy(true); try { if (await call('report:pack', ids, scope, formats, title)) { toast(L('Paquete guardado', 'Package saved')); closeModal(); } } catch (e) { fail(e); if (e instanceof Error && e.message.startsWith('PACK_PARTIAL')) closeModal(); } finally { setBusy(false); } };
  return <Dialog size="wide" title={L('Paquete de evidencia', 'Evidence package')} sub={L('Un ZIP con los reportes y un manifiesto con la huella SHA-256 de cada archivo', 'A ZIP with the reports and a manifest with the SHA-256 fingerprint of each file')} onSubmit={() => { if (ids.length && scope.length && formats.length && !busy) void run(); }} foot={<><i /><button type="button" onClick={closeModal}>{L('Cancelar', 'Cancel')}</button><button className="primary" disabled={!ids.length || !scope.length || !formats.length || busy}>{busy && <Busy />}{busy ? L('Generando', 'Generating') : L(`Generar ${ids.length} reportes`, `Generate ${ids.length} reports`)}</button></>}>
    <Field label={L('Título', 'Title')}><input value={title} onChange={e => setTitle(e.target.value)} /></Field>
    <Field label={L('Dominios', 'Domains')} wide><ScopePick value={scope} onChange={setScope} /></Field><Field label={L('Formatos', 'Formats')} wide><Formats value={formats} onChange={setFormats} /></Field><Field label={L('Reportes', 'Reports')} wide><ReportPick ids={ids} onChange={setIds} /></Field>
  </Dialog>;
}
export function ScheduleDialog(m: { schedule: Schedule; isNew: boolean }) {
  const [s, setS] = useState(m.schedule), conns = useStore(x => x.doc!.conns), up = (p: Partial<Schedule>) => setS({ ...s, ...p }), missing = conns.filter(c => s.conns.includes(c.id) && c.username && !c.hasPassword);
  const days = [1, 2, 3, 4, 5, 6, 0].map(d => [d, new Date(2024, 0, 7 + d).toLocaleDateString(L('es', 'en'), { weekday: 'long' })] as const), ok = !!s.name.trim() && !!s.reports.length && !!s.conns.length && !!s.formats.length && !!s.folder.trim();
  return <Dialog size="wide" title={m.isNew ? L('Programar reportes', 'Schedule reports') : s.name} onSubmit={() => { if (ok) act(async () => { await call('doc:put', 'schedules', s); closeModal(); toast(L('Programado', 'Scheduled')); })(); }} foot={<><small className="lead">{L('Corre mientras la app esté abierta o en segundo plano, con la bóveda abierta.', 'Runs while the app is open or in the background, with the vault open.')}</small><i /><button type="button" onClick={closeModal}>{L('Cancelar', 'Cancel')}</button><button className="primary" disabled={!ok}>{L('Guardar', 'Save')}</button></>}>
    <Field label={L('Nombre', 'Name')}><input value={s.name} autoFocus onChange={e => up({ name: e.target.value })} /></Field>
    <div className="grid"><Field label={L('Cada', 'Every')}><Seg label={L('Cada', 'Every')} value={s.every} onChange={every => up({ every })} options={[['day', L('Día', 'Day')], ['week', L('Semana', 'Week')], ['month', L('Mes', 'Month')]]} /></Field><Field label={L('Hora', 'Time')}><input type="time" value={s.time} onChange={e => up({ time: e.target.value || '08:00' })} /></Field>
      {s.every === 'week' && <Field label={L('Día de la semana', 'Day of the week')}><select value={s.weekday} onChange={e => up({ weekday: Number(e.target.value) })}>{days.map(([d, t]) => <option key={d} value={d}>{t}</option>)}</select></Field>}{s.every === 'month' && <Field label={L('Día del mes', 'Day of the month')} hint={L('En meses más cortos usa el último día.', 'In shorter months it uses the last day.')}><input type="number" min={1} max={31} value={s.monthday} onChange={e => up({ monthday: Math.max(1, Math.min(31, Number(e.target.value) || 1)) })} /></Field>}</div>
    <Field label={L('Dominios', 'Domains')} wide><ScopePick value={s.conns} onChange={v => up({ conns: v })} /></Field>
    {missing.length > 0 && <p className="note">{L(`Guarda la contraseña de ${missing.map(c => c.name).join(', ')} en su conexión: nadie estará para escribirla.`, `Save the password of ${missing.map(c => c.name).join(', ')} in its connection: nobody will be there to type it.`)}</p>}
    <Field label={L('Reportes', 'Reports')} wide><ReportPick ids={s.reports} onChange={reports => up({ reports })} /></Field><Field label={L('Formatos', 'Formats')} wide><Formats value={s.formats} onChange={formats => up({ formats })} /></Field>
    <Field label={L('Carpeta', 'Folder')} wide hint={L('Puede ser una carpeta compartida o sincronizada.', 'It can be a shared or synced folder.')}><div className="joined"><input className="mono" value={s.folder} spellCheck={false} onChange={e => up({ folder: e.target.value })} />{!inBrowser && <button type="button" onClick={act(async () => { const f = await call('report:folder'); if (f) up({ folder: f }); })}><FolderOpen size={14} />{L('Elegir', 'Browse')}</button>}</div></Field>
  </Dialog>;
}
export function CustomDialog(m: { report: CustomReport; isNew: boolean }) {
  const [r, setR] = useState(m.report), [cols, setCols] = useState(m.report.columns.join(', ')), [err, setErr] = useState('');
  const save = async () => { const c = await call('query:check', 'ldap', r.filter); if (!r.filter.trim() || !c.ok) { setErr(c.error ? explain(new Error(c.error)) : L('Escribe un filtro.', 'Write a filter.')); return; } const next = { ...r, name: r.name.trim(), columns: cols.split(/[\s,;]+/).filter(Boolean) }; await call('doc:put', 'reports', next); closeModal(); toast(L('Reporte guardado', 'Report saved')); setTimeout(() => openReport(next.id), 150); };
  return <Dialog size="wide" title={m.isNew ? L('Reporte propio', 'Your own report') : r.name} onSubmit={() => { if (r.name.trim()) save().catch(fail); }} foot={<>{!m.isNew && <button type="button" onClick={act(async () => { await call('doc:remove', 'reports', r.id); closeModal(); })}>{L('Borrar reporte', 'Delete report')}</button>}<i /><button type="button" onClick={closeModal}>{L('Cancelar', 'Cancel')}</button><button className="primary" disabled={!r.name.trim()}>{L('Guardar y ejecutar', 'Save and run')}</button></>}>
    <Field label={L('Nombre', 'Name')}><input value={r.name} autoFocus onChange={e => setR({ ...r, name: e.target.value })} /></Field>
    <Field label={L('Filtro LDAP', 'LDAP filter')} wide hint={err || undefined} bad><textarea className="mono" rows={4} spellCheck={false} value={r.filter} onChange={e => { setR({ ...r, filter: e.target.value }); setErr(''); }} /></Field>
    <Field label={L('Columnas', 'Columns')} wide hint={L('Atributos separados por coma. También valen las columnas calculadas: name, enabled, lastLogon, pwdSet, pwdExpires, ou, memberOf.', 'Attributes separated by commas. Calculated columns work too: name, enabled, lastLogon, pwdSet, pwdExpires, ou, memberOf.')}><input className="mono" value={cols} spellCheck={false} onChange={e => setCols(e.target.value)} /></Field>
    <Field label={L('Base (opcional)', 'Base (optional)')} wide><input className="mono" value={r.base ?? ''} spellCheck={false} onChange={e => setR({ ...r, base: e.target.value || undefined })} /></Field>
  </Dialog>;
}
