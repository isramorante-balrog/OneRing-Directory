import { useState } from 'react';
import { Dices, Plus, Trash2 } from 'lucide-react';
import type { Action, Delegation, Ref } from '../../shared/types.ts';
import { DELEGATIONS } from '../../shared/catalog.ts';
import { call, L, num } from '../bridge.ts';
import { closeModal, connName, fail, showPlan, useStore, type Target } from '../store.ts';
import { Busy, Check, Chips, Dialog, Field, Finder, IconBtn, OuField, ScopePick, Seg } from '../ui/kit.tsx';

export const COMMON = ['title', 'department', 'company', 'description', 'physicalDeliveryOfficeName', 'telephoneNumber', 'mobile', 'mail', 'manager', 'employeeID', 'employeeType', 'streetAddress', 'l', 'st', 'postalCode', 'co', 'scriptPath', 'homeDirectory', 'homeDrive', 'profilePath', 'info', 'proxyAddresses', 'userPrincipalName', 'displayName', 'extensionAttribute1', 'extensionAttribute2', 'extensionAttribute3'];
/** Asks for whatever an action needs, then works out the preview. */
export function ActionDialog({ action, target, count, name }: { action: Action['do']; target: Target; count: number; name?: string }) {
  const conns = useStore(s => s.doc!.conns), one = 'refs' in target ? target.refs[0] : undefined;
  const [conn, setConn] = useState(one?.conn ?? conns[0]!.id), [busy, setBusy] = useState(false), [groups, setGroups] = useState<Ref[]>([]), [to, setTo] = useState(''), [text, setText] = useState(action === 'rename' ? name ?? '' : '');
  const [mode, setMode] = useState<'random' | 'same'>('random'), [must, setMust] = useState(true), [unlock, setUnlock] = useState(true), [tree, setTree] = useState(false), [date, setDate] = useState(''), [never, setNever] = useState(false);
  const [rows, setRows] = useState<{ attr: string; mode: 'replace' | 'add' | 'remove' | 'clear'; value: string }[]>([{ attr: '', mode: 'replace', value: '' }]);
  const [what, setWhat] = useState<Delegation[]>(['passwords']), [give, setGive] = useState<'on' | 'off'>('on');
  const who = count === 1 && name ? name : L(`${num(count)} objetos`, `${num(count)} objects`), across = !one || new Set('refs' in target ? target.refs.map(r => r.conn) : []).size > 1;
  const titles: Partial<Record<Action['do'], string>> = { password: L('Restablecer contraseña', 'Reset password'), join: L('Agregar a grupos', 'Add to groups'), leave: L('Quitar de grupos', 'Remove from groups'), move: L('Mover', 'Move'), rename: L('Renombrar', 'Rename'), expire: L('Vencimiento de la cuenta', 'Account expiration'), offboard: L('Dar de baja', 'Offboard'), delete: L('Borrar', 'Delete'), set: L('Editar atributos', 'Edit attributes'), delegate: L('Delegar control', 'Delegate control'), restore: L('Restaurar en otro lugar', 'Restore somewhere else') };
  const make = (): Action | null => {
    switch (action) {
      case 'password': return mode === 'same' && !text ? null : { do: 'password', mode, password: mode === 'same' ? text : undefined, mustChange: must, unlock };
      case 'join': case 'leave': return groups.length ? { do: action, groups: groups.map(g => g.dn) } : null;
      case 'move': return to ? { do: 'move', to } : null; case 'restore': return to ? { do: 'restore', to } : null;
      case 'rename': return text.trim() ? { do: 'rename', name: text.trim() } : null;
      case 'expire': return never ? { do: 'expire', at: null } : date ? { do: 'expire', at: new Date(`${date}T23:59:59`).getTime() } : null;
      case 'offboard': return { do: 'offboard', to: to || undefined, note: text.trim() };
      case 'delete': return { do: 'delete', tree };
      case 'delegate': return groups[0] && what.length ? { do: 'delegate', to: groups[0].dn, what, on: give === 'on' } : null;
      case 'set': { const l = rows.filter(r => r.attr.trim() && (r.mode === 'clear' || r.value)); return l.length ? { do: 'set', changes: l.map(r => ({ attr: r.attr.trim(), mode: r.mode, values: r.mode === 'clear' ? [] : r.value.split('\n').map(v => v.trim()).filter(Boolean) })) } : null; }
      default: return { do: action } as Action;
    }
  };
  const a = make(), submit = () => { if (!a || busy) return; setBusy(true); runActionAfter(a).catch(fail).finally(() => setBusy(false)); };
  const runActionAfter = async (x: Action) => { const p = await call('plan:action', x, target); closeModal(); showPlan(p); };
  const pickConn = across && ['join', 'leave', 'move', 'offboard', 'restore'].includes(action) && conns.length > 1 && <Field label={L('Dominio', 'Domain')} wide><ScopePick single value={[conn]} onChange={v => { setConn(v[0]!); setGroups([]); setTo(''); }} /></Field>;
  const move = (r: typeof rows[number], i: number, p: Partial<typeof rows[number]>) => setRows(rows.map((x, k) => k === i ? { ...r, ...p } : x));
  return <Dialog title={titles[action] ?? ''} sub={who} onSubmit={submit} size={['set', 'delegate'].includes(action) ? 'wide' : ''} foot={<><small className="lead">{L('Verás cada cambio antes de aplicarlo.', 'You will see every change before applying it.')}</small><i /><button type="button" onClick={closeModal}>{L('Cancelar', 'Cancel')}</button><button className="primary" disabled={!a || busy}>{busy && <Busy />}{L('Revisar cambios', 'Review changes')}</button></>}>
    {pickConn}
    {action === 'password' && <>
      <Seg label={L('Contraseña', 'Password')} value={mode} onChange={setMode} options={[['random', count > 1 ? L('Una distinta para cada uno', 'A different one for each') : L('Generada al azar', 'Randomly generated')], ['same', count > 1 ? L('La misma para todos', 'The same for all') : L('Escribirla', 'Type it')]]} />
      {mode === 'same' ? <Field label={L('Nueva contraseña', 'New password')}><input type="text" className="mono" value={text} autoFocus autoComplete="off" spellCheck={false} onChange={e => setText(e.target.value)} /></Field> : <p className="lead"><Dices size={14} /> {L('Al terminar podrás guardarlas en un archivo. No se escriben en ningún otro lado.', 'When it finishes you can save them to a file. They are not written anywhere else.')}</p>}
      <Check label={L('Debe cambiarla al iniciar sesión', 'Must change it at next logon')} value={must} onChange={setMust} /><Check label={L('Desbloquear la cuenta si lo está', 'Unlock the account if it is locked')} value={unlock} onChange={setUnlock} /></>}
    {(action === 'join' || action === 'leave') && <><Finder autoFocus conns={[conn]} kinds={['group']} placeholder={L(`Buscar un grupo en ${connName(conn)}`, `Search for a group in ${connName(conn)}`)} onPick={r => setGroups(g => g.some(x => x.dn === r.dn) ? g : [...g, { conn: r.conn, dn: r.dn }])} /><Chips refs={groups.map(g => ({ ...g, kind: 'group' }))} onRemove={r => setGroups(groups.filter(g => g.dn !== r.dn))} /></>}
    {(action === 'move' || action === 'restore') && <Field label={L('Nueva ubicación', 'New location')} wide><OuField conn={conn} value={to} onChange={setTo} /></Field>}
    {action === 'rename' && <Field label={L('Nuevo nombre', 'New name')} hint={L('Cambia el nombre del objeto (CN u OU). El usuario para iniciar sesión se queda igual.', 'Changes the name of the object (CN or OU). The logon name stays the same.')}><input value={text} autoFocus onChange={e => setText(e.target.value)} /></Field>}
    {action === 'expire' && <><Field label={L('Último día de la cuenta', 'Last day of the account')}><input type="date" value={date} disabled={never} onChange={e => setDate(e.target.value)} /></Field><Check label={L('Sin vencimiento', 'Never expires')} value={never} onChange={setNever} /></>}
    {action === 'offboard' && <><p>{L('Deshabilita la cuenta, quita sus grupos, anota la fecha en la descripción y, si quieres, la mueve a otra carpeta. Se puede deshacer completa.', 'Disables the account, removes its groups, notes the date in the description and, if you want, moves it to another folder. It can be undone completely.')}</p><Field label={L('Nota o ticket', 'Note or ticket')}><input value={text} autoFocus onChange={e => setText(e.target.value)} /></Field><Field label={L('Mover a (opcional)', 'Move to (optional)')} wide><OuField conn={conn} value={to} onChange={setTo} /></Field></>}
    {action === 'delete' && <><p>{L('Si tu dominio tiene activa la papelera de reciclaje, podrás restaurarlos desde ella. Si no, el borrado es definitivo.', 'If your domain has the recycle bin turned on, you can restore them from it. Otherwise deletion is permanent.')}</p><Check label={L('Borrar también todo lo que haya dentro', 'Also delete everything inside')} hint={L('Para unidades organizativas y contenedores.', 'For organizational units and containers.')} value={tree} onChange={setTree} /></>}
    {action === 'delegate' && <>
      <p>{L('El propio Active Directory hace cumplir estos permisos, con esta aplicación o con cualquier otra. Alcanzan a todo lo que hay dentro de la carpeta.', 'Active Directory itself enforces these permissions, with this application or any other. They reach everything inside the folder.')}</p>
      <Seg label={L('Operación', 'Operation')} value={give} onChange={setGive} options={[['on', L('Dar permiso', 'Give permission')], ['off', L('Quitar permiso', 'Remove permission')]]} />
      <Field label={L('Grupo o persona', 'Group or person')} hint={L('Conviene un grupo: después solo cambias quién está en él.', 'A group is better: later you only change who is in it.')} wide>{groups[0] ? <Chips refs={[groups[0]]} onRemove={() => setGroups([])} /> : <Finder autoFocus conns={[conn]} kinds={['group', 'user', 'service']} placeholder={L('Buscar un grupo o una persona', 'Search for a group or a person')} onPick={r => setGroups([{ conn: r.conn, dn: r.dn }])} />}</Field>
      <fieldset className="checks"><legend>{L('Qué podrá hacer', 'What they will be able to do')}</legend>{DELEGATIONS.map(([k, es, en, hes, hen]) => <Check key={k} label={L(es, en)} hint={L(hes, hen)} value={what.includes(k)} onChange={v => setWhat(v ? [...what, k] : what.filter(x => x !== k))} />)}</fieldset></>}
    {action === 'set' && <>
      <div className="attrs">{rows.map((r, i) => <div key={i} className="attrrow"><input list="attr-names" value={r.attr} autoFocus={!i} placeholder={L('Atributo', 'Attribute')} aria-label={L('Atributo', 'Attribute')} spellCheck={false} onChange={e => move(r, i, { attr: e.target.value })} />
        <select value={r.mode} aria-label={L('Operación', 'Operation')} onChange={e => move(r, i, { mode: e.target.value as typeof r.mode })}><option value="replace">{L('Reemplazar por', 'Replace with')}</option><option value="add">{L('Agregar valor', 'Add value')}</option><option value="remove">{L('Quitar valor', 'Remove value')}</option><option value="clear">{L('Vaciar', 'Clear')}</option></select>
        <input value={r.value} disabled={r.mode === 'clear'} placeholder={L('Valor', 'Value')} aria-label={L('Valor', 'Value')} onChange={e => move(r, i, { value: e.target.value })} /><IconBtn label={L('Quitar', 'Remove')} disabled={rows.length === 1} onClick={() => setRows(rows.filter((_x, k) => k !== i))}><Trash2 size={14} /></IconBtn></div>)}</div>
      <datalist id="attr-names">{COMMON.map(c => <option key={c} value={c} />)}</datalist>
      <div className="row"><button type="button" className="small" onClick={() => setRows([...rows, { attr: '', mode: 'replace', value: '' }])}><Plus size={13} />{L('Otro atributo', 'Another attribute')}</button></div>
      <small>{L('El valor puede usar datos de cada objeto: %givenName%.%sn%@empresa.com. Con %sn:3% tomas las primeras 3 letras.', 'The value can use data of each object: %givenName%.%sn%@company.com. Use %sn:3% to take the first 3 letters.')}</small></>}
  </Dialog>;
}
