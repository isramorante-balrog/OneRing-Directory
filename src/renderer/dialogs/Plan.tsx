import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronRight, CircleDashed, CircleSlash, Download, FolderOpen, Pause, Play, RotateCcw, Square, Undo2, XCircle } from 'lucide-react';
import type { PlanInfo, RunOpts, Step, StepState } from '../../shared/types.ts';
import { call, explain, inBrowser, L, num, when } from '../bridge.ts';
import { act, closeModal, connName, fail, showPlan, toast, useStore } from '../store.ts';
import { Busy, Dialog, Field, KindIcon, menu } from '../ui/kit.tsx';

const icon: Record<StepState, typeof CheckCircle2> = { ready: CircleDashed, skip: CircleSlash, done: CheckCircle2, error: XCircle, undone: Undo2 };
export const stateName = (s: StepState): string => ({ ready: L('Pendiente', 'Pending'), skip: L('Sin cambios', 'No change'), done: L('Hecho', 'Done'), error: 'Error', undone: L('Deshecho', 'Undone') })[s];
export const planState = (p: PlanInfo): string => ({ building: L('Preparando', 'Preparing'), ready: L('En revisión', 'In review'), running: L('En marcha', 'Running'), paused: L('En pausa', 'Paused'), done: p.error ? L('Terminó con errores', 'Finished with errors') : L('Terminada', 'Finished'), cancelled: L('Detenida', 'Stopped') })[p.state];
const PAGE = 100;
export function PlanDialog({ id }: { id: string }) {
  const p = useStore(s => s.plans[id]), must = useStore(s => s.doc!.settings.requireReason), [steps, setSteps] = useState<Step[]>([]), [count, setCount] = useState(0), [from, setFrom] = useState(0), [only, setOnly] = useState<StepState | ''>(''), [shown, setShown] = useState<number | null>(null);
  const [o, setO] = useState<RunOpts>({ batch: 100, delay: 0, parallel: 4, stopAfter: 10, reason: '' }), [typed, setTyped] = useState(''), [more, setMore] = useState(false);
  const tick = p ? `${p.state}/${p.done}/${p.error}/${p.undone}` : '';
  useEffect(() => { let live = true; const t = setTimeout(() => { call('plan:steps', id, from, PAGE, only || undefined).then(r => { if (live) { setSteps(r.steps); setCount(r.count); } }, fail); }, p?.state === 'running' ? 250 : 0); return () => { live = false; clearTimeout(t); }; }, [id, from, only, tick]);
  if (!p) return null;
  const live = p.state === 'running' || p.state === 'paused', review = p.state === 'ready' || p.state === 'cancelled', heavy = p.ready >= 100 || (p.danger && (p.ready > 1 || p.action === 'delete')), word = String(p.ready), okTyped = !heavy || typed.trim() === word, ended = p.done + p.error, todo = p.ready + ended;
  const go = () => { if (!review || !p.ready || !okTyped) return; if (must && !o.reason.trim()) { toast(L('Escribe el motivo o ticket.', 'Write the reason or ticket.'), 'error'); return; } setTyped(''); call('plan:run', id, o).catch(fail); };
  const close = () => { closeModal(); if (p.state === 'ready' && !p.startedAt) void call('plan:drop', id).catch(() => {}); };
  const save = (what: 'manifest' | 'passwords' | 'ldif' | 'pwsh') => act(async () => { if (await call('plan:export', id, what)) toast(L('Archivo guardado', 'File saved')); });
  const n = (k: keyof RunOpts, v: string) => setO({ ...o, [k]: Math.max(0, Number(v) || 0) });
  const tabs: [StepState | '', string, number][] = [['', L('Todos', 'All'), p.total], ['ready', L('Por aplicar', 'To apply'), p.ready], ['done', L('Hechos', 'Done'), p.done], ['error', L('Con error', 'With errors'), p.error], ['skip', L('Sin cambios', 'No change'), p.skip], ['undone', L('Deshechos', 'Undone'), p.undone]];
  return <Dialog size="full" title={p.title} sub={<>{p.conns.map(connName).join(', ')} · {planState(p)}{p.endedAt ? ` · ${when(p.endedAt)}` : ''}</>} onClose={close} onSubmit={go} foot={<>
    <button type="button" onClick={e => menu(e, [{ label: L('Manifiesto JSON', 'JSON manifest'), run: save('manifest') }, { label: 'LDIF', run: save('ldif') }, { label: L('Script de PowerShell', 'PowerShell script'), run: save('pwsh') }], true)}><Download size={14} />{L('Exportar', 'Export')}</button>
    {p.manifest && !inBrowser && <button type="button" onClick={act(() => call('app:reveal', p.manifest!))}><FolderOpen size={14} />{L('Ver manifiesto', 'Show manifest')}</button>}
    <i />
    {live ? <><button type="button" onClick={act(() => call('plan:pause', id, p.state === 'running'))}>{p.state === 'running' ? <Pause size={14} /> : <Play size={14} />}{p.state === 'running' ? L('Pausar', 'Pause') : L('Continuar', 'Continue')}</button><button type="button" className="danger" onClick={act(() => call('plan:cancel', id))}><Square size={13} />{L('Detener', 'Stop')}</button></>
      : <>{!!p.startedAt && p.canUndo && <button type="button" onClick={act(async () => { const u = await call('plan:undo', id); closeModal(); showPlan(u); })}><Undo2 size={14} />{L('Deshacer', 'Undo')}</button>}
        {!!p.startedAt && p.error > 0 && <button type="button" onClick={act(() => call('plan:retry', id))}><RotateCcw size={14} />{L(`Reintentar ${num(p.error)}`, `Retry ${num(p.error)}`)}</button>}
        {p.hasPasswords && p.done > 0 && <button type="button" className="primary" onClick={save('passwords')}><Download size={14} />{L('Guardar contraseñas', 'Save passwords')}</button>}
        <button type="button" onClick={close}>{p.startedAt ? L('Cerrar', 'Close') : L('Cancelar', 'Cancel')}</button>
        {review && p.ready > 0 && <button className={p.danger ? 'danger' : 'primary'} disabled={!okTyped}>{p.startedAt ? L(`Continuar con ${num(p.ready)}`, `Continue with ${num(p.ready)}`) : L(`Aplicar ${num(p.ready)} ${p.ready === 1 ? 'cambio' : 'cambios'}`, `Apply ${num(p.ready)} ${p.ready === 1 ? 'change' : 'changes'}`)}</button>}</>}
  </>}>
    {(live || !!p.startedAt) && <div className="progress"><div className="meter" role="progressbar" aria-valuenow={ended} aria-valuemax={todo}><i style={{ width: `${todo ? ended / todo * 100 : 100}%` }} /></div><span>{p.state === 'running' && <Busy size={13} />}{L(`${num(p.done)} hechos, ${num(p.error)} con error, ${num(p.ready)} pendientes`, `${num(p.done)} done, ${num(p.error)} with errors, ${num(p.ready)} pending`)}</span></div>}
    {p.note && <p className="note" role="status">{p.note}</p>}
    {review && p.prod && p.ready > 0 && <p className="note prod"><AlertTriangle size={14} />{L('Los cambios se aplican en producción.', 'The changes apply to production.')}</p>}
    {!p.ready && !p.startedAt && <p className="note">{L('No hay nada que aplicar. Revisa los avisos de cada objeto.', 'There is nothing to apply. Check the notice of each object.')}</p>}
    <div className="tabsrow" role="tablist">{tabs.filter(([k, , c]) => !k || c).map(([k, t, c]) => <button key={k} type="button" role="tab" aria-selected={only === k} className={only === k ? 'on' : ''} onClick={() => { setOnly(k); setFrom(0); }}>{t}<b>{num(c)}</b></button>)}</div>
    <div className="steps" tabIndex={0}>{steps.map(s => { const I = icon[s.state], op = shown === s.i || (p.total === 1 && shown !== -1); return <div key={s.i} className={`step ${s.state}`}>
      <button type="button" className="stephead" aria-expanded={op} onClick={() => setShown(op ? -1 : s.i)}><ChevronRight size={13} className={op ? 'down' : ''} /><I size={15} aria-label={stateName(s.state)} /><KindIcon k={s.kind} size={14} /><b>{s.name}</b><span>{s.error ? explain(new Error(s.error)) : s.note ?? s.diff.map(d => d.attr).join(', ')}</span></button>
      {op && <div className="diff"><code>{s.dn}</code>{s.diff.map((d, i) => <div key={i}><b>{d.attr}</b><span className="before">{d.before.join('\n') || L('(vacío)', '(empty)')}</span><span className="after">{d.after.join('\n') || L('(vacío)', '(empty)')}</span></div>)}{s.note && s.error && <p>{s.note}</p>}</div>}
    </div>; })}</div>
    {count > PAGE && <div className="row pager"><button type="button" className="small" disabled={!from} onClick={() => setFrom(Math.max(0, from - PAGE))}>{L('Anteriores', 'Previous')}</button><span>{num(from + 1)} – {num(Math.min(count, from + PAGE))} / {num(count)}</span><button type="button" className="small" disabled={from + PAGE >= count} onClick={() => setFrom(from + PAGE)}>{L('Siguientes', 'Next')}</button></div>}
    {review && p.ready > 0 && <div className="runbox">
      <Field label={must ? L('Motivo o ticket', 'Reason or ticket') : L('Motivo o ticket (opcional)', 'Reason or ticket (optional)')}><input value={o.reason} required={must} onChange={e => setO({ ...o, reason: e.target.value })} /></Field>
      {heavy && <Field label={L(`Escribe ${word} para confirmar`, `Type ${word} to confirm`)}><input value={typed} inputMode="numeric" autoComplete="off" onChange={e => setTyped(e.target.value)} /></Field>}
      {p.ready > 1 && <button type="button" className="link" aria-expanded={more} onClick={() => setMore(!more)}>{L('Ritmo de ejecución', 'Execution pace')}</button>}
      {more && p.ready > 1 && <div className="grid4"><Field label={L('Objetos por lote', 'Objects per batch')}><input type="number" min={1} max={10000} value={o.batch} onChange={e => n('batch', e.target.value)} /></Field><Field label={L('Pausa entre lotes (s)', 'Pause between batches (s)')}><input type="number" min={0} max={3600} value={o.delay} onChange={e => n('delay', e.target.value)} /></Field><Field label={L('A la vez', 'At the same time')}><input type="number" min={1} max={32} value={o.parallel} onChange={e => n('parallel', e.target.value)} /></Field><Field label={L('Detener tras errores seguidos', 'Stop after errors in a row')} hint={L('0 no detiene', '0 never stops')}><input type="number" min={0} value={o.stopAfter} onChange={e => n('stopAfter', e.target.value)} /></Field></div>}
    </div>}
  </Dialog>;
}
