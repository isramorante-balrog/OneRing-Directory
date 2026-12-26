import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, BarChart3, Download, Search, Square, X } from 'lucide-react';
import type { Cell, Col, Format, Row, View } from '../../shared/types.ts';
import { call, explain, getLang, L, leaf, num, when } from '../bridge.ts';
import { act, fail, get, isTenant, set, showObject, toast, useStore, type Target } from '../store.ts';
import { actionsFor } from '../actions.ts';
import { Busy, Empty, IconBtn, KindIcon, kindName, menu } from './kit.tsx';

const H = 32, PAGE = 200, MAX = 12e6;
const kinds = ['user', 'group', 'computer', 'ou', 'container', 'contact', 'domain', 'gpo', 'service', 'other'];
export function cellView(c: Cell | undefined, col: Col): { text: string; node?: ReactNode } {
  if (c === null || c === undefined || c === '') return { text: '' };
  if (typeof c === 'boolean') return { text: c ? L('Sí', 'Yes') : 'No' };
  if (col.type === 'date' && typeof c === 'number') return { text: when(c) };
  if (typeof c === 'number') return { text: num(c) };
  if (Array.isArray(c)) { const l = col.type === 'dns' ? c.map(leaf) : c; return { text: l.join(', ') }; }
  if (col.key === 'kind' && kinds.includes(c)) return { text: kindName(c as never) };
  return { text: col.type === 'dn' && col.key !== 'dn' ? leaf(c) : c };
}
const width = (c: Col, i: number): number => c.key === 'desc' || c.key === 'detail' ? 260 : i === 0 ? 230 : c.key === 'dn' || c.type === 'dns' ? 300 : c.type === 'date' ? 165 : c.type === 'bool' ? 110 : c.type === 'number' ? 120 : c.type === 'list' ? 240 : 165;

/** A table that only asks for the rows on screen, so it feels the same with ten rows or a million. */
export function Grid({ id, empty, extra, restore }: { id: string; empty?: string; extra?: ReactNode; restore?: boolean }) {
  const info = useStore(s => s.sets[id]), doc = useStore(s => s.doc), object = useStore(s => s.object);
  const [view, setView] = useState<View>({}), [find, setFind] = useState(''), [pages, setPages] = useState<Map<number, Row[]>>(new Map()), [count, setCount] = useState(0), [top, setTop] = useState(0), [h, setH] = useState(400);
  const [sel, setSel] = useState<{ all: boolean; set: Set<number>; last: number }>({ all: false, set: new Set(), last: -1 }), [sum, setSum] = useState<number | null>(null), [focus, setFocus] = useState(0), [wide, setWide] = useState<Record<string, number>>({}), [lost, setLost] = useState('');
  const box = useRef<HTMLDivElement>(null), asked = useRef(new Set<number>()), token = useRef(0);
  const cols = info?.cols ?? [], total = info?.count ?? 0, running = info?.running ?? true;

  useEffect(() => { if (!info) call('set:info', id).then(i => { if (!i) setLost(L('Este resultado ya no está en memoria. Vuelve a ejecutarlo.', 'This result is no longer in memory. Run it again.')); else set({ sets: { ...get().sets, [id]: i } }); }, fail); }, [id]);
  useEffect(() => { setView({}); setFind(''); setSum(null); setFocus(0); setSel({ all: false, set: new Set(), last: -1 }); setLost(''); if (box.current) box.current.scrollTop = 0; }, [id]);
  useEffect(() => { const t = setTimeout(() => setView(v => (v.find ?? '') === find ? v : { ...v, find }), 200); return () => clearTimeout(t); }, [find]);
  useLayoutEffect(() => { const el = box.current; if (!el) return; const r = new ResizeObserver(() => setH(el.clientHeight)); r.observe(el); setH(el.clientHeight); return () => r.disconnect(); }, [!!info]);

  const real = count * H, scale = real > MAX ? real / MAX : 1, body = Math.min(real, MAX), first = Math.max(0, Math.floor(top * scale / H) - 6), last = Math.min(count, first + Math.ceil(h / H) + 14);
  const key = JSON.stringify([id, view]);
  const load = useCallback((p: number, fresh: boolean) => {
    if (!fresh && asked.current.has(p)) return; asked.current.add(p); const t = token.current;
    call('set:rows', id, p * PAGE, PAGE, view).then(r => { if (t !== token.current) return; setCount(r.count); setPages(m => new Map(m).set(p, r.rows)); }, e => { if (t === token.current) setLost(explain(e)); });
  }, [key]);
  // A new order or search starts over; rows that keep arriving only refresh what is on screen.
  useEffect(() => { token.current++; asked.current.clear(); setPages(new Map()); if (box.current) box.current.scrollTop = 0; setTop(0); load(0, true); }, [key]);
  useEffect(() => { asked.current.clear(); for (let p = Math.floor(first / PAGE); p <= Math.floor(Math.max(0, last - 1) / PAGE); p++) load(p, true); }, [total, running]);
  useEffect(() => { for (let p = Math.floor(first / PAGE); p <= Math.floor(Math.max(0, last - 1) / PAGE); p++) load(p, false); }, [first, last, load]);
  useEffect(() => { if (!running) setSel({ all: false, set: new Set(), last: -1 }); }, [running]);

  const at = (n: number): Row | undefined => pages.get(Math.floor(n / PAGE))?.[n % PAGE];
  const isOn = (r: Row) => sel.all !== sel.set.has(r.i), chosen = sel.all ? count - sel.set.size : sel.set.size;
  const target = (): Target => sel.all ? { set: id, view: { ...view, skip: [...sel.set] } } : { set: id, view, picked: [...sel.set] };
  const toggle = (n: number, r: Row, e: { shiftKey: boolean }) => {
    const s = new Set(sel.set);
    if (e.shiftKey && sel.last >= 0 && !sel.all) {
      const [a, b] = [Math.min(sel.last, n), Math.max(sel.last, n)];
      void (async () => { for (let k = a; k <= b; k += 1000) for (const x of (await call('set:rows', id, k, Math.min(1000, b - k + 1), view)).rows) s.add(x.i); setSel({ all: false, set: s, last: n }); })().catch(fail); return;
    }
    if (s.has(r.i)) s.delete(r.i); else s.add(r.i); setSel({ ...sel, set: s, last: n });
  };
  const openRow = (r: Row) => { if (r.dn && !restore) showObject({ conn: r.conn, dn: r.dn }); };
  const sort = (i: number) => setView(v => v.sort === i ? v.desc ? { find: v.find } : { ...v, desc: true } : { ...v, sort: i, desc: false });
  const exportAs = (e: React.MouseEvent) => {
    const names: [Format, string][] = [['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV'], ['pdf', 'PDF'], ['html', 'HTML'], ['json', 'JSON']];
    menu(e, names.map(([f, label]) => ({ label, run: act(async () => { const p = await call('set:export', id, f, sel.all ? { ...view, skip: [...sel.set] } : view, sel.all || !sel.set.size ? undefined : [...sel.set]); if (p) toast(L('Archivo guardado', 'File saved')); }) })), true);
  };
  const rowMenu = (e: React.MouseEvent, n: number, r: Row) => {
    if (!r.dn) return; const many = isOn(r) && chosen > 1; if (!many) { setFocus(n); }
    const t: Target = many ? target() : { refs: [{ conn: r.conn, dn: r.dn }] };
    menu(e, [...(many || restore ? [] : [{ label: L('Abrir', 'Open'), run: () => openRow(r) }, { label: isTenant(r.conn) ? L('Copiar identificador', 'Copy identifier') : L('Copiar DN', 'Copy DN'), run: () => { call('clip:write', isTenant(r.conn) ? r.dn.split('/')[1]! : r.dn).then(() => toast(L('Copiado', 'Copied')), fail); } }, { label: '', sep: true }]), ...actionsFor(restore ? 'deleted' : many ? 'mixed' : r.kind, t, many ? chosen : 1, many ? undefined : String(r.cells[0] ?? leaf(r.dn)))]);
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.target !== box.current) return; const move = (n: number) => { e.preventDefault(); const f = Math.max(0, Math.min(count - 1, n)); setFocus(f); const el = box.current!, y = f * H / scale; if (y < el.scrollTop) el.scrollTop = y; else if (y + H > el.scrollTop + h - H) el.scrollTop = y - h + 2 * H; };
    if (e.key === 'ArrowDown') move(focus + 1); else if (e.key === 'ArrowUp') move(focus - 1); else if (e.key === 'PageDown') move(focus + Math.floor(h / H) - 2); else if (e.key === 'PageUp') move(focus - Math.floor(h / H) + 2); else if (e.key === 'Home') move(0); else if (e.key === 'End') move(count - 1);
    else if (e.key === 'Enter') { const r = at(focus); if (r) openRow(r); } else if (e.key === ' ') { e.preventDefault(); const r = at(focus); if (r) toggle(focus, r, e); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); setSel({ all: true, set: new Set(), last: -1 }); } else if (e.key === 'Escape' && chosen) { e.stopPropagation(); setSel({ all: false, set: new Set(), last: -1 }); }
  };
  const multi = (info?.conns.length ?? 0) > 1, names = useMemo(() => new Map([...doc?.conns ?? [], ...doc?.tenants ?? []].map(c => [c.id, c.name])), [doc]);
  const w = (c: Col, i: number) => wide[c.key] ?? width(c, i), template = `38px ${cols.map((c, i) => `${w(c, i)}px`).join(' ')}${multi ? ' 150px' : ''}`, full = 38 + cols.reduce((a, c, i) => a + w(c, i), 0) + (multi ? 150 : 0);
  const drag = (e: React.PointerEvent, c: Col, i: number) => { e.preventDefault(); e.stopPropagation(); const x = e.clientX, from = w(c, i), el = e.currentTarget; el.setPointerCapture(e.pointerId); const mv = (m: Event) => setWide(o => ({ ...o, [c.key]: Math.max(56, from + (m as PointerEvent).clientX - x) })); el.addEventListener('pointermove', mv); el.addEventListener('pointerup', () => el.removeEventListener('pointermove', mv), { once: true }); };

  if (lost) return <Empty title={lost} />;
  if (!info) return <div className="center"><Busy size={20} /></div>;
  const offset = top * (1 - scale) + first * H, acts = chosen ? actionsFor(restore ? 'deleted' : 'mixed', target(), chosen) : [];
  return <section className="grid-wrap">
    <div className="tools">
      <div className="search"><Search size={14} /><input value={find} placeholder={L('Filtrar estos resultados', 'Filter these results')} aria-label={L('Filtrar estos resultados', 'Filter these results')} onChange={e => setFind(e.target.value)} />{find && <IconBtn label={L('Limpiar', 'Clear')} onClick={() => setFind('')}><X size={13} /></IconBtn>}</div>
      <span className="count" role="status">{running && <Busy size={13} />}{view.find ? L(`${num(count)} de ${num(total)}`, `${num(count)} of ${num(total)}`) : `${num(total)} ${total === 1 ? L('resultado', 'result') : L('resultados', 'results')}`}{!running && info.ms > 0 && <small>{(info.ms / 1000).toFixed(info.ms < 1000 ? 2 : 1)} s</small>}</span><i />
      {extra}
      {running && <button type="button" onClick={act(() => call('set:cancel', id))}><Square size={12} />{L('Detener', 'Stop')}</button>}
      <IconBtn label={L('Resumen por columna', 'Summary by column')} on={sum !== null} disabled={!total} onClick={() => setSum(sum === null ? Math.max(0, cols.findIndex(c => ['dept', 'kind', 'os', 'enabled', 'title', 'groupType'].includes(c.key))) : null)}><BarChart3 size={16} /></IconBtn>
      <button type="button" disabled={!total || running} onClick={exportAs}><Download size={14} />{chosen ? L(`Exportar ${num(chosen)}`, `Export ${num(chosen)}`) : L('Exportar', 'Export')}</button>
    </div>
    {info.error && <p className="note bad" role="alert">{explain(new Error(info.error))}</p>}
    {info.note && <p className="note" role="status">{info.note === 'CANCELLED' ? L('Se detuvo antes de terminar: faltan resultados.', 'It was stopped before finishing: results are missing.') : info.note.split('\n').map(x => x === 'LIMIT' ? L('Se alcanzó el límite de filas: hay más resultados.', 'The row limit was reached: there are more results.') : explain(new Error(x))).join('\n')}</p>}
    <div className="gridrow">
      <div className="grid" ref={box} role="grid" tabIndex={0} aria-label={info.title} aria-rowcount={count} onScroll={e => setTop(e.currentTarget.scrollTop)} onKeyDown={keys}>
        <div className="gh" role="row" style={{ gridTemplateColumns: template, minWidth: full }}>
          <span className="gc"><input type="checkbox" aria-label={L('Seleccionar todo', 'Select all')} disabled={running || !count} checked={count > 0 && chosen === count} ref={e => { if (e) e.indeterminate = chosen > 0 && chosen < count; }} onChange={() => setSel({ all: chosen < count, set: new Set(), last: -1 })} /></span>
          {cols.map((c, i) => <span key={c.key} role="columnheader" aria-sort={view.sort === i ? view.desc ? 'descending' : 'ascending' : 'none'}><button type="button" title={c[getLang()]} onClick={() => sort(i)}>{c[getLang()]}{view.sort === i && (view.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}</button><b onPointerDown={e => drag(e, c, i)} /></span>)}
          {multi && <span role="columnheader">{L('Dominio', 'Domain')}</span>}
        </div>
        <div style={{ height: body, position: 'relative', minWidth: full }}><div style={{ position: 'absolute', top: offset, left: 0, right: 0 }}>
          {Array.from({ length: Math.max(0, last - first) }, (_x, k) => { const n = first + k, r = at(n); if (!r) return <div key={n} className="gr load" style={{ gridTemplateColumns: template }}><span /><span><em /></span></div>; const on = isOn(r) && !running;
            return <div key={n} role="row" aria-rowindex={n + 1} aria-selected={on} className={`gr ${on ? 'on' : ''} ${n === focus ? 'cur' : ''} ${object?.dn === r.dn && r.dn ? 'open' : ''}`} style={{ gridTemplateColumns: template }} onClick={e => { setFocus(n); if (e.ctrlKey || e.metaKey || e.shiftKey) toggle(n, r, e); else openRow(r); }} onContextMenu={e => rowMenu(e, n, r)}>
              <span className="gc" onClick={e => e.stopPropagation()}><input type="checkbox" tabIndex={-1} disabled={running} aria-label={L('Seleccionar', 'Select')} checked={on} onChange={() => {}} onClick={e => toggle(n, r, e)} /></span>
              {cols.map((c, i) => { const v = cellView(r.cells[i], c); return <span key={c.key} role="gridcell" className={`t-${c.type} ${typeof r.cells[i] === 'boolean' ? r.cells[i] ? 'yes' : 'no' : ''}`} title={Array.isArray(r.cells[i]) ? (r.cells[i] as string[]).join('\n') : typeof r.cells[i] === 'string' ? r.cells[i] as string : v.text}>{i === 0 && r.dn && <KindIcon k={r.kind} off={r.off} size={14} />}{v.text}</span>; })}
              {multi && <span role="gridcell">{names.get(r.conn)}</span>}
            </div>; })}
        </div></div>
        {!running && !count && <div className="gridempty"><Empty title={total ? L('Nada coincide con el filtro', 'Nothing matches the filter') : info.error ? L('No se pudo completar', 'It could not be completed') : empty ?? L('Sin resultados', 'No results')} /></div>}
      </div>
      {sum !== null && cols[sum] && <Summary id={id} cols={cols} col={sum} setCol={setSum} view={view} total={count} onPick={v => setFind(v)} running={running} />}
    </div>
    {chosen > 0 && <div className="selbar" role="toolbar" aria-label={L('Acciones para la selección', 'Actions for the selection')}>
      <b>{num(chosen)} {chosen === 1 ? L('seleccionado', 'selected') : L('seleccionados', 'selected')}</b>
      {acts.filter(a => !a.sep).slice(0, 5).map(a => <button type="button" key={a.label} onClick={a.run}>{a.label}</button>)}
      {acts.filter(a => !a.sep).length > 5 && <button type="button" onClick={e => menu(e, acts.slice(acts.indexOf(acts.filter(a => !a.sep)[5]!)), true)}>{L('Más', 'More')}</button>}
      <i /><button type="button" className="link" onClick={() => setSel({ all: false, set: new Set(), last: -1 })}>{L('Quitar selección', 'Clear selection')}</button>
    </div>}
  </section>;
}
/** How many rows share each value of a column. */
function Summary({ id, cols, col, setCol, view, total, onPick, running }: { id: string; cols: Col[]; col: number; setCol: (n: number) => void; view: View; total: number; onPick: (v: string) => void; running: boolean }) {
  const [g, setG] = useState<{ label: string; n: number }[]>([]), c = cols[col]!;
  useEffect(() => { let live = true; call('set:groups', id, col, view).then(x => { if (live) setG(x); }, fail); return () => { live = false; }; }, [id, col, view.find, total, running]);
  const max = g[0]?.n ?? 1, shown = g.slice(0, 200), text = (v: string) => v === '' ? L('(vacío)', '(empty)') : c.type === 'bool' ? v === 'true' ? L('Sí', 'Yes') : 'No' : c.key === 'kind' && kinds.includes(v) ? kindName(v as never) : c.type === 'dn' ? leaf(v) : v;
  return <aside className="summary" aria-label={L('Resumen', 'Summary')}>
    <select value={col} aria-label={L('Agrupar por', 'Group by')} onChange={e => setCol(Number(e.target.value))}>{cols.map((x, i) => <option key={x.key} value={i}>{x[getLang()]}</option>)}</select>
    <small>{L(`${num(g.length)} valores distintos`, `${num(g.length)} different values`)}</small>
    <ul>{shown.map(x => <li key={x.label}><button type="button" title={`${text(x.label)}: ${num(x.n)} (${(x.n / Math.max(1, total) * 100).toFixed(1)}%)`} disabled={!x.label || c.type === 'bool' || c.type === 'date'} onClick={() => onPick(x.label)}><span>{text(x.label)}</span><b>{num(x.n)}</b><em style={{ width: `${Math.max(1, x.n / max * 100)}%` }} /></button></li>)}</ul>
    {g.length > shown.length && <small>{L(`Se muestran los ${shown.length} más comunes.`, `Showing the ${shown.length} most common.`)}</small>}
  </aside>;
}
