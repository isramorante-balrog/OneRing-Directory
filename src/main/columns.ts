import type { Cell, Col } from '../shared/types.ts';
import { canonical, nameOf, parentDn } from './ldap/dn.ts';
import { binaryAttr, groupType, Obj, pretty, UAC } from './ad/values.ts';

export interface Env { maxPwdAge: number | null; now: number }
export interface ColDef extends Col { need: string[]; get(o: Obj, e: Env): Cell }
const c = (key: string, es: string, en: string, type: Col['type'], need: string[], get: ColDef['get']): ColDef => ({ key, es, en, type, need, get });
const text = (key: string, es: string, en: string, a: string) => c(key, es, en, 'text', [a], o => o.str(a) || null);
const time = (key: string, es: string, en: string, a: string) => c(key, es, en, 'date', [a], o => o.time(a));
const flag = (key: string, es: string, en: string, bit: number) => c(key, es, en, 'bool', ['userAccountControl'], o => o.has('userAccountControl') ? o.uac(bit) : null);
const dn = (key: string, es: string, en: string, a: string) => c(key, es, en, 'dn', [a], o => o.str(a) || null);
const count = (key: string, es: string, en: string, a: string) => c(key, es, en, 'number', [a], o => o.raws(a).length);

/** The day a password stops working. Null when it never does. */
export function pwdExpires(o: Obj, e: Env): number | null {
  if (o.has('msDS-UserPasswordExpiryTimeComputed')) return o.time('msDS-UserPasswordExpiryTimeComputed');
  const set = o.time('pwdLastSet');
  return set && e.maxPwdAge && !o.uac(UAC.neverExpires) ? set + e.maxPwdAge : null;
}
export const COLS: Record<string, ColDef> = Object.fromEntries([
  c('name', 'Nombre', 'Name', 'text', ['name', 'cn', 'displayName'], o => o.str('displayName') || o.str('name') || o.str('cn') || nameOf(o.dn)),
  c('cn', 'Nombre', 'Name', 'text', [], o => nameOf(o.dn).replace(/\nDEL:.*$/s, '')),
  c('sam', 'Usuario', 'Logon name', 'text', ['sAMAccountName', 'uid'], o => o.str('sAMAccountName') || o.str('uid') || null),
  text('upn', 'UPN', 'UPN', 'userPrincipalName'), text('mail', 'Correo', 'Email', 'mail'), text('title', 'Puesto', 'Job title', 'title'), text('dept', 'Departamento', 'Department', 'department'), text('company', 'Empresa', 'Company', 'company'), text('office', 'Oficina', 'Office', 'physicalDeliveryOfficeName'),
  text('phone', 'Teléfono', 'Phone', 'telephoneNumber'), text('mobile', 'Celular', 'Mobile', 'mobile'), text('empId', 'Núm. de empleado', 'Employee ID', 'employeeID'), text('empNo', 'Núm. de personal', 'Employee number', 'employeeNumber'), text('empType', 'Tipo de empleado', 'Employee type', 'employeeType'), text('desc', 'Descripción', 'Description', 'description'), text('city', 'Ciudad', 'City', 'l'), text('state', 'Estado o provincia', 'State', 'st'), text('country', 'País', 'Country', 'co'), text('info', 'Notas', 'Notes', 'info'),
  text('first', 'Nombre de pila', 'First name', 'givenName'), text('last', 'Apellido', 'Last name', 'sn'), text('script', 'Script de inicio', 'Logon script', 'scriptPath'), text('profile', 'Perfil móvil', 'Roaming profile', 'profilePath'), text('home', 'Carpeta personal', 'Home folder', 'homeDirectory'), text('homeDrive', 'Unidad', 'Drive', 'homeDrive'), text('workstations', 'Equipos permitidos', 'Allowed computers', 'userWorkstations'),
  dn('manager', 'Jefe', 'Manager', 'manager'), dn('managedBy', 'Responsable', 'Managed by', 'managedBy'),
  c('enabled', 'Habilitada', 'Enabled', 'bool', ['userAccountControl', 'nsAccountLock', 'pwdAccountLockedTime', 'objectClass'], o => ['user', 'computer', 'service'].includes(o.kind) ? !o.disabled : null),
  c('ou', 'Ubicación', 'Location', 'text', [], o => canonical(parentDn(o.dn))), c('dn', 'DN', 'DN', 'dn', [], o => o.dn),
  c('lastParent', 'Estaba en', 'Was in', 'text', ['lastKnownParent'], o => o.has('lastKnownParent') ? canonical(o.str('lastKnownParent').replace(/\\0ADEL:[0-9a-f-]+/gi, '')).replace('/Deleted Objects/', '/').replace(/\nDEL:[0-9a-f-]+/gi, '') : null),
  c('kind', 'Tipo', 'Type', 'text', ['objectClass'], o => o.kind),
  c('created', 'Creación', 'Created', 'date', ['whenCreated', 'createTimestamp'], o => o.time('whenCreated') ?? o.time('createTimestamp')), c('changed', 'Modificación', 'Modified', 'date', ['whenChanged', 'modifyTimestamp'], o => o.time('whenChanged') ?? o.time('modifyTimestamp')),
  c('lastLogon', 'Último inicio de sesión', 'Last logon', 'date', ['lastLogonTimestamp', 'authTimestamp'], o => o.time('lastLogonTimestamp') ?? o.time('authTimestamp')), c('lastLogonAge', 'Días sin iniciar sesión', 'Days since logon', 'number', ['lastLogonTimestamp'], (o, e) => { const t = o.time('lastLogonTimestamp'); return t ? Math.floor((e.now - t) / 864e5) : null; }),
  c('pwdSet', 'Cambio de contraseña', 'Password last set', 'date', ['pwdLastSet', 'pwdChangedTime'], o => o.time('pwdLastSet') ?? o.time('pwdChangedTime')), c('pwdAge', 'Antigüedad de la contraseña (días)', 'Password age (days)', 'number', ['pwdLastSet'], (o, e) => { const t = o.time('pwdLastSet'); return t ? Math.floor((e.now - t) / 864e5) : null; }),
  c('pwdExpires', 'Vence la contraseña', 'Password expires', 'date', ['pwdLastSet', 'userAccountControl', 'msDS-UserPasswordExpiryTimeComputed'], pwdExpires), c('mustChange', 'Debe cambiarla', 'Must change it', 'bool', ['pwdLastSet'], o => o.has('pwdLastSet') ? o.str('pwdLastSet') === '0' : null),
  time('expires', 'Vence la cuenta', 'Account expires', 'accountExpires'), time('lockedAt', 'Bloqueada desde', 'Locked since', 'lockoutTime'), time('badPwdAt', 'Último intento fallido', 'Last bad password', 'badPasswordTime'),
  c('badPwd', 'Intentos fallidos', 'Bad passwords', 'number', ['badPwdCount'], o => o.num('badPwdCount')), c('logons', 'Inicios de sesión', 'Logon count', 'number', ['logonCount'], o => o.num('logonCount')),
  flag('neverExpires', 'Contraseña sin vencimiento', 'Password never expires', UAC.neverExpires), flag('noPassword', 'No exige contraseña', 'Password not required', UAC.noPassword), flag('smartcard', 'Exige tarjeta', 'Smart card required', UAC.smartcard), flag('sensitive', 'No delegable', 'Cannot be delegated', UAC.notDelegated),
  c('spn', 'SPN', 'SPN', 'list', ['servicePrincipalName'], o => o.list('servicePrincipalName')), c('memberOf', 'Grupos', 'Groups', 'dns', ['memberOf'], o => o.list('memberOf')), count('groups', 'Núm. de grupos', 'Groups count', 'memberOf'),
  c('members', 'Miembros', 'Members', 'number', ['member', 'uniqueMember', 'memberUid'], o => o.raws('member').length + o.raws('uniqueMember').length + o.raws('memberUid').length), c('groupType', 'Tipo de grupo', 'Group type', 'text', ['groupType'], o => o.has('groupType') ? groupType(o.num('groupType')) : null),
  text('os', 'Sistema operativo', 'Operating system', 'operatingSystem'), text('osVer', 'Versión', 'Version', 'operatingSystemVersion'), text('host', 'Nombre DNS', 'DNS name', 'dNSHostName'),
  c('encTypes', 'Cifrado Kerberos', 'Kerberos encryption', 'text', ['msDS-SupportedEncryptionTypes'], o => { if (!o.has('msDS-SupportedEncryptionTypes')) return null; const n = o.num('msDS-SupportedEncryptionTypes'); return [[1, 'DES-CRC'], [2, 'DES-MD5'], [4, 'RC4'], [8, 'AES128'], [16, 'AES256']].filter(([b]) => n & (b as number)).map(([, t]) => t).join(', ') || String(n); }),
  c('delegateTo', 'Delega hacia', 'Delegates to', 'list', ['msDS-AllowedToDelegateTo'], o => o.list('msDS-AllowedToDelegateTo')), c('sidHistory', 'Historial de SID', 'SID history', 'list', ['sIDHistory'], o => o.raws('sIDHistory').map(b => pretty('sIDHistory', b))), c('sid', 'SID', 'SID', 'text', ['objectSid'], o => o.sid() || null),
  c('adminCount', 'adminCount', 'adminCount', 'number', ['adminCount'], o => o.has('adminCount') ? o.num('adminCount') : null), c('proxies', 'Direcciones de correo', 'Email addresses', 'list', ['proxyAddresses'], o => o.list('proxyAddresses')), text('mailNick', 'Alias', 'Alias', 'mailNickname'),
].map(x => [x.key, x]));

/** Any attribute can be a column, even one the app knows nothing about. */
export function column(key: string): ColDef {
  const k = COLS[key]; if (k) return k;
  return { key, es: key, en: key, type: 'text', need: [key], get: o => {
    if (key.toLowerCase() === 'dn' || key.toLowerCase() === 'distinguishedname') return o.dn;
    const v = o.raws(key); if (!v.length) return null;
    const p = v.map(b => pretty(key, b));
    return p.length === 1 ? p[0]! : p;
  } };
}
export const needs = (cols: ColDef[]): string[] => [...new Set(['objectClass', 'userAccountControl', ...cols.flatMap(x => x.need)])];
export { binaryAttr };
