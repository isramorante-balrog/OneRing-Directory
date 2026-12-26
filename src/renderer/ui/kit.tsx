import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Box, Building2, Check as Tick, FileCog, Folder, FolderTree, Globe, Loader2, Monitor, ServerCog, User, Users, X, Contact, type LucideIcon } from 'lucide-react';
import type { NewKind, ObjKind, Ref, Row } from '../../shared/types.ts';
import { call, L, leaf } from '../bridge.ts';
import { closeModal, connName, stateOf, useStore } from '../store.ts';

const KINDS: Record<ObjKind, LucideIcon> = { user: User, group: Users, computer: Monitor, ou: FolderTree, container: Folder, contact: Contact, domain: Globe, gpo: FileCog, service: ServerCog, other: Box };
export const kindName = (k: ObjKind): string => ({ user: L('Usuario', 'User'), group: L('Grupo', 'Group'), computer: L('Equipo', 'Computer'), ou: L('Unidad organizativa', 'Organizational unit'), container: L('Contenedor', 'Container'), contact: L('Contacto', 'Contact'), domain: L('Dominio', 'Domain'), gpo: L('Directiva', 'Group policy'), service: L('Cuenta de servicio', 'Service account'), other: L('Otro', 'Other') })[k];
export const KindIcon = ({ k, off, size = 15 }: { k: ObjKind; off?: boolean; size?: number }) => { const I = KINDS[k] ?? Box; return <span className={`kind k-${k} ${off ? 'off' : ''}`} title={`${kindName(k)}${off ? L(', deshabilitada', ', disabled') : ''}`}><I size={size} strokeWidth={1.8} aria-label={kindName(k)} /></span>; };
export const newName = (k: NewKind): string => ({ user: L('usuario', 'user'), group: L('grupo', 'group'), computer: L('equipo', 'computer'), ou: L('unidad organizativa', 'organizational unit'), contact: L('contacto', 'contact') })[k];

export const IconBtn = ({ label, on, children, ...p }: { label: string; on?: boolean; children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) =>
  <button type="button" title={label} aria-label={label} aria-pressed={on} {...p} className={`ib ${on ? 'on' : ''} ${p.className ?? ''}`}>{children}</button>;
export const Field = ({ label, hint, children, wide, bad }: { label: string; hint?: ReactNode; children: ReactNode; wide?: boolean; bad?: boolean }) =>
  <label className={`field ${wide ? 'wide' : ''}`}><span>{label}</span>{children}{hint && <small className={bad ? 'bad' : ''}>{hint}</small>}</label>;
export const Check = ({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) =>
  <label className={`check ${disabled ? 'dis' : ''}`}><input type="checkbox" checked={value} disabled={disabled} onChange={e => onChange(e.target.checked)} /><span>{label}{hint && <small>{hint}</small>}</span></label>;
export const Seg = <T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) =>
  <div className="seg" role="radiogroup" aria-label={label}>{options.map(([v, t]) => <button key={v} type="button" role="radio" aria-checked={v === value} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{t}</button>)}</div>;
export const Busy = ({ size = 15 }: { size?: number }) => <Loader2 size={size} className="spin" aria-label={L('Trabajando', 'Working')} />;
export const Empty = ({ icon: I, title, text, children }: { icon?: LucideIcon; title: string; text?: ReactNode; children?: ReactNode }) =>
  <div className="empty">{I && <I size={26} strokeWidth={1.4} />}<h3>{title}</h3>{text && <p>{text}</p>}{children && <div className="row">{children}</div>}</div>;
export const Head = ({ title, text, children }: { title: string; text?: ReactNode; children?: ReactNode }) => <header className="head"><div><h1>{title}</h1>{text && <p>{text}</p>}</div><div className="row">{children}</div></header>;

export function Dialog({ title, children, foot, size = '', onSubmit, onClose = closeModal, sub }: { title: string; sub?: ReactNode; children: ReactNode; foot?: ReactNode; size?: string; onSubmit?: () => void; onClose?: () => void }) {
  const ref = useRef<HTMLFormElement>(null), close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null, el = ref.current!;
    if (!el.contains(document.activeElement)) (el.querySelector<HTMLElement>('[autofocus],.body input:not([type=checkbox]),.body textarea,.body select') ?? el.querySelector<HTMLElement>('footer .primary') ?? el).focus();
    // A control that disables itself drops the focus on the page: Escape must still work from there.
    const lost = (e: KeyboardEvent) => { if (e.key === 'Escape' && document.activeElement === document.body && el === [...document.querySelectorAll('form.dialog')].at(-1)) close.current(); };
    addEventListener('keydown', lost);
    return () => { removeEventListener('keydown', lost); before?.focus?.(); };
  }, []);
  return <div className="veil" onMouseDown={e => { if (e.target === e.currentTarget && !onSubmit) onClose(); }}>
    <form ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={`dialog ${size}`} onSubmit={e => { e.preventDefault(); e.stopPropagation(); onSubmit?.(); }}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
        if (e.key === 'Tab') {
          const f = [...ref.current!.querySelectorAll<HTMLElement>('button,input,select,textarea,[tabindex="0"]')].filter(x => !(x as HTMLButtonElement).disabled && x.offsetParent);
          const a = f[0], z = f.at(-1);
          if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z?.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a?.focus(); }
        }
      }}>
      <header><div><h2>{title}</h2>{sub && <small>{sub}</small>}</div><IconBtn label={L('Cerrar', 'Close')} onClick={onClose}><X size={16} /></IconBtn></header>
      <div className="body">{children}</div>
      {foot && <footer>{foot}</footer>}
    </form>
  </div>;
}

export interface MenuItem { label: string; run?: () => void; danger?: boolean; disabled?: boolean; sep?: boolean }
let openMenu: ((m: { x: number; y: number; items: MenuItem[] } | null) => void) | null = null;
export const menu = (e: { clientX: number; clientY: number; currentTarget?: EventTarget | null; preventDefault(): void; stopPropagation(): void }, items: MenuItem[], under = false): void => {
  e.preventDefault(); e.stopPropagation();
  const r = under && e.currentTarget instanceof Element ? e.currentTarget.getBoundingClientRect() : null;
  openMenu?.({ x: r ? r.left : e.clientX, y: r ? r.bottom + 4 : e.clientY, items });
};
export function MenuHost() {
  const [m, setM] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null), ref = useRef<HTMLDivElement>(null);
  useEffect(() => { openMenu = setM; return () => { openMenu = null; }; }, []);
  useEffect(() => {
    if (!m) return;
    const el = ref.current!;
    el.style.left = Math.max(6, Math.min(m.x, innerWidth - el.offsetWidth - 6)) + 'px';
    el.style.top = Math.max(6, Math.min(m.y, innerHeight - el.offsetHeight - 6)) + 'px';
    el.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    const off = (e: Event) => { if (!el.contains(e.target as Node)) setM(null); };
    addEventListener('mousedown', off, true); addEventListener('blur', off); addEventListener('resize', off);
    return () => { removeEventListener('mousedown', off, true); removeEventListener('blur', off); removeEventListener('resize', off); };
  }, [m]);
  if (!m) return null;
  return <div ref={ref} className="menu" role="menu" onKeyDown={e => {
    if (e.key === 'Escape') { e.stopPropagation(); setM(null); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const b = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')], i = b.indexOf(document.activeElement as HTMLElement); b[(i + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length]?.focus(); }
  }}>{m.items.map((i, k) => i.sep ? <hr key={k} /> : <button key={k} role="menuitem" type="button" className={i.danger ? 'danger' : ''} disabled={i.disabled} onClick={() => { setM(null); i.run?.(); }}>{i.label}</button>)}</div>;
}

/** Search box that finds objects while typing. Used wherever a person, group or folder has to be chosen. */
export function Finder({ conns, kinds, placeholder, onPick, autoFocus, id }: { conns: string[]; kinds?: ObjKind[]; placeholder: string; onPick: (r: Row) => void; autoFocus?: boolean; id?: string }) {
  const [t, setT] = useState(''), [rows, setRows] = useState<Row[] | null>(null), [busy, setBusy] = useState(false), [at, setAt] = useState(0), key = conns.join() + (kinds?.join() ?? '');
  useEffect(() => {
    if (t.trim().length < 2) { setRows(null); setBusy(false); return; }
    let live = true; setBusy(true);
    const h = setTimeout(() => { call('dir:find', t, conns, kinds, 12).then(r => { if (live) { setRows(r); setAt(0); setBusy(false); } }, () => { if (live) { setRows([]); setBusy(false); } }); }, 220);
    return () => { live = false; clearTimeout(h); };
  }, [t, key]);
  const pick = (r: Row) => { setT(''); setRows(null); onPick(r); };
  return <div className="finder">
    <input id={id} value={t} autoFocus={autoFocus} role="combobox" aria-expanded={!!rows} aria-label={placeholder} placeholder={placeholder} onChange={e => setT(e.target.value)} onBlur={() => setTimeout(() => setRows(null), 150)}
      onKeyDown={e => { if (!rows) return; if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(at + 1, rows.length - 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, at - 1)); } if (e.key === 'Enter') { e.preventDefault(); if (rows[at]) pick(rows[at]); } if (e.key === 'Escape') { e.stopPropagation(); setRows(null); } }} />
    {busy && <Busy />}
    {rows && <div className="drop" role="listbox">{rows.map((r, i) => <button type="button" role="option" aria-selected={i === at} key={r.conn + r.dn} className={i === at ? 'on' : ''} onMouseDown={e => e.preventDefault()} onClick={() => pick(r)}><KindIcon k={r.kind} off={r.off} /><span>{String(r.cells[0])}<small>{[r.cells[1], conns.length > 1 ? connName(r.conn) : r.cells[3]].filter(Boolean).join(' · ')}</small></span></button>)}{!rows.length && <p className="none">{L('Sin coincidencias', 'No matches')}</p>}</div>}
  </div>;
}
/** One folder of a directory, chosen from the tree or by its DN. */
export function OuField({ conn, value, onChange }: { conn: string; value: string; onChange: (dn: string) => void }) {
  const [openTree, setOpen] = useState(false);
  return <div className="oufield"><div className="joined"><input className="mono" value={value} spellCheck={false} onChange={e => onChange(e.target.value)} aria-label={L('Ubicación', 'Location')} /><button type="button" onClick={() => setOpen(!openTree)}>{openTree ? L('Cerrar', 'Close') : L('Elegir', 'Browse')}</button></div>{openTree && <div className="treebox"><Tree conn={conn} selected={value} onPick={dn => { onChange(dn); }} /></div>}</div>;
}
export function Tree({ conn, selected, onPick, onMenu, bump = 0 }: { conn: string; selected?: string; onPick: (dn: string) => void; onMenu?: (e: React.MouseEvent, dn: string, kind: ObjKind) => void; bump?: number }) {
  return <div role="tree" aria-label={connName(conn)}><Branch {...{ conn, selected, onPick, onMenu, bump }} dn={null} depth={0} /></div>;
}
import type { TreeNode } from '../../shared/types.ts';
import { ChevronRight } from 'lucide-react';
import { explain } from '../bridge.ts';
interface BranchProps { conn: string; dn: string | null; depth: number; selected?: string; onPick: (dn: string) => void; onMenu?: (e: React.MouseEvent, dn: string, kind: ObjKind) => void; bump: number }
function Branch(p: BranchProps) {
  const [l, setL] = useState<TreeNode[] | null>(null), [err, setErr] = useState('');
  useEffect(() => { let live = true; call('tree:children', p.conn, p.dn).then(x => { if (live) { setL(x); setErr(''); } }, e => { if (live) setErr(explain(e)); }); return () => { live = false; }; }, [p.conn, p.dn, p.bump]);
  if (err) return <p className="treeerr">{err}</p>;
  if (!l) return <p className="treeload" style={{ paddingLeft: p.depth * 14 + 8 }}><Busy size={13} /></p>;
  if (!l.length) return <p className="treeload" style={{ paddingLeft: p.depth * 14 + 26 }}>{L('Sin subcarpetas', 'No subfolders')}</p>;
  return <>{l.map(n => <Node key={n.dn} n={n} {...p} />)}</>;
}
function Node({ n, ...p }: BranchProps & { n: TreeNode }) {
  const sel = p.selected?.toLowerCase(), me = n.dn.toLowerCase(), inside = !!sel && sel !== me && sel.endsWith(',' + me), [openIt, setOpen] = useState(p.depth === 0 && /^dc=/i.test(n.dn) || inside);
  useEffect(() => { if (inside) setOpen(true); }, [inside]);
  return <><div role="treeitem" tabIndex={sel === me ? 0 : -1} aria-selected={sel === me} aria-expanded={openIt} className={`node ${sel === me ? 'sel' : ''}`} style={{ paddingLeft: p.depth * 14 + 4 }} title={n.dn}
    onClick={() => p.onPick(n.dn)} onDoubleClick={() => setOpen(!openIt)} onContextMenu={e => p.onMenu?.(e, n.dn, n.kind)}
    onKeyDown={e => { if (e.key === 'ArrowRight') setOpen(true); if (e.key === 'ArrowLeft') setOpen(false); if (e.key === 'Enter') p.onPick(n.dn); if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const all = [...e.currentTarget.closest('[role=tree]')!.querySelectorAll<HTMLElement>('[role=treeitem]')], x = all[all.indexOf(e.currentTarget) + (e.key === 'ArrowDown' ? 1 : -1)]; x?.focus(); x?.click(); } }}>
    <button type="button" tabIndex={-1} className={`chev ${openIt ? 'down' : ''}`} aria-label={openIt ? L('Contraer', 'Collapse') : L('Expandir', 'Expand')} onClick={e => { e.stopPropagation(); setOpen(!openIt); }}><ChevronRight size={14} /></button><KindIcon k={n.kind} /><span>{n.name}</span>
  </div>{openIt && <Branch {...p} dn={n.dn} depth={p.depth + 1} />}</>;
}
export const Chips = ({ refs, onRemove }: { refs: (Ref & { kind?: ObjKind; name?: string })[]; onRemove: (r: Ref) => void }) => <div className="chips">{refs.map(r => <span key={r.conn + r.dn} title={r.dn}>{r.kind && <KindIcon k={r.kind} size={13} />}{r.name ?? leaf(r.dn)}<IconBtn label={L('Quitar', 'Remove')} onClick={() => onRemove(r)}><X size={12} /></IconBtn></span>)}</div>;
/** Which directories an answer comes from. */
export function ScopePick({ value, onChange, single, items }: { value: string[]; onChange: (v: string[]) => void; single?: boolean; items?: { id: string; name: string }[] }) {
  const all = useStore(s => s.doc!.conns), conns = items ?? all; useStore(s => s.conns);
  return <div className="scopelist">{conns.map(c => { const on = value.includes(c.id); return <button key={c.id} type="button" role={single ? 'radio' : 'checkbox'} aria-checked={on} className={on ? 'on' : ''} onClick={() => onChange(single ? [c.id] : on ? value.filter(x => x !== c.id) : [...value, c.id])}>{on ? <Tick size={13} /> : <Building2 size={13} />}{c.name}<i className={`dot ${stateOf(c.id).state}`} /></button>; })}</div>;
}
export const EnvTag = ({ env, ro }: { env: string; ro?: boolean }) => <><span className={`tag env-${env}`}>{env === 'prod' ? L('Producción', 'Production') : env === 'test' ? L('Pruebas', 'Test') : L('Desarrollo', 'Development')}</span>{ro && <span className="tag">{L('Solo lectura', 'Read-only')}</span>}</>;
