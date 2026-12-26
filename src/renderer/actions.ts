import type { Action, ObjKind } from '../shared/types.ts';
import { L } from './bridge.ts';
import { act, connsOf, isTenant, open, runAction, type Target } from './store.ts';
import type { MenuItem } from './ui/kit.tsx';

const ACCOUNT = ['user', 'computer', 'service'];
/** What can be done with these objects, most used first. Every one ends in a preview before changing anything. */
export function actionsFor(kind: ObjKind | 'mixed' | 'deleted', target: Target, count: number, name?: string): MenuItem[] {
  const now = (a: Action) => act(() => runAction(a, target)), ask = (action: Action['do']) => () => open({ type: 'action', action, target, count, name });
  if (kind === 'deleted') return isTenant(connsOf(target)[0]) ? [{ label: L('Restaurar', 'Restore'), run: now({ do: 'restore' }) }] : [{ label: L('Restaurar', 'Restore'), run: now({ do: 'restore' }) }, { label: L('Restaurar en otro lugar', 'Restore somewhere else'), run: ask('restore') }];
  if (isTenant(connsOf(target)[0])) {
    if (kind === 'computer' || kind === 'service') return [];
    const user = kind === 'user' || kind === 'mixed', sep = { label: '', sep: true };
    return [
      ...(user ? [{ label: L('Restablecer contraseña', 'Reset password'), run: ask('password') }, { label: L('Deshabilitar', 'Disable'), run: now({ do: 'disable' }) }, { label: L('Habilitar', 'Enable'), run: now({ do: 'enable' }) }, { label: L('Cerrar todas sus sesiones', 'Sign out everywhere'), run: now({ do: 'revoke' }) }] : []),
      { label: L('Cambiar licencias', 'Change licenses'), run: ask('license') }, { label: L('Agregar a grupos', 'Add to groups'), run: ask('join') }, { label: L('Quitar de grupos', 'Remove from groups'), run: ask('leave') }, sep,
      { label: L('Editar atributos', 'Edit attributes'), run: ask('set') }, sep,
      ...(user ? [{ label: L('Dar de baja', 'Offboard'), run: ask('offboard'), danger: true }, { label: L('Quitar de todos los grupos', 'Remove from every group'), run: now({ do: 'leaveAll' }), danger: true }] : []), { label: L('Borrar', 'Delete'), run: ask('delete'), danger: true },
    ];
  }
  const any = kind === 'mixed', account = any || ACCOUNT.includes(kind), user = any || kind === 'user', member = account || kind === 'group' || kind === 'contact', sep = { label: '', sep: true };
  return [
    ...(user ? [{ label: L('Restablecer contraseña', 'Reset password'), run: ask('password') }, { label: L('Desbloquear', 'Unlock'), run: now({ do: 'unlock' }) }] : []),
    ...(account ? [{ label: L('Deshabilitar', 'Disable'), run: now({ do: 'disable' }) }, { label: L('Habilitar', 'Enable'), run: now({ do: 'enable' }) }] : []),
    ...(member ? [{ label: L('Agregar a grupos', 'Add to groups'), run: ask('join') }, { label: L('Quitar de grupos', 'Remove from groups'), run: ask('leave') }] : []),
    sep,
    { label: L('Editar atributos', 'Edit attributes'), run: ask('set') }, { label: L('Mover', 'Move'), run: ask('move') },
    ...(count === 1 ? [{ label: L('Renombrar', 'Rename'), run: ask('rename') }] : []),
    ...(user ? [{ label: L('Vencimiento de la cuenta', 'Account expiration'), run: ask('expire') }, { label: L('Pedir cambio de contraseña', 'Require password change'), run: now({ do: 'mustChange', on: true }) }, { label: L('Permitir que la contraseña venza', 'Let the password expire'), run: now({ do: 'neverExpires', on: false }) }] : []),
    { label: L('Proteger contra borrado', 'Protect from deletion'), run: now({ do: 'protect', on: true }) }, { label: L('Quitar protección', 'Remove protection'), run: now({ do: 'protect', on: false }) },
    ...(['ou', 'container', 'domain'].includes(kind) ? [{ label: L('Delegar control', 'Delegate control'), run: ask('delegate') }] : []),
    sep,
    ...(user ? [{ label: L('Dar de baja', 'Offboard'), run: ask('offboard'), danger: true }] : []), ...(member ? [{ label: L('Quitar de todos los grupos', 'Remove from every group'), run: now({ do: 'leaveAll' }), danger: true }] : []),
    { label: L('Borrar', 'Delete'), run: ask('delete'), danger: true },
  ];
}
