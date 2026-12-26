import type { Delegation } from '../../shared/types.ts';
import { guidBytes, guidText, sidBytes, sidText } from './values.ts';

export interface Ace { allow: boolean; mask: number; sid: string; object?: string; inheritedType?: string; inherited: boolean; inheritOnly: boolean; type: number }
export interface Sd { owner: string; group: string; protected: boolean; dacl: Ace[] | null }

export function parseSd(b: Buffer): Sd {
  const control = b.readUInt16LE(2), owner = b.readUInt32LE(4), group = b.readUInt32LE(8), dacl = b.readUInt32LE(16);
  const out: Sd = { owner: owner ? sidText(b, owner) : '', group: group ? sidText(b, group) : '', protected: (control & 0x1000) !== 0, dacl: null };
  if (!(control & 4) || !dacl) return out;
  out.dacl = [];
  const n = b.readUInt16LE(dacl + 4);
  for (let i = 0, at = dacl + 8; i < n && at + 8 <= b.length; i++) {
    const type = b[at]!, flags = b[at + 1]!, size = b.readUInt16LE(at + 2), mask = b.readUInt32LE(at + 4);
    if (!size) break;
    const a: Ace = { type, allow: type === 0 || type === 5 || type === 9 || type === 11, mask, sid: '', inherited: (flags & 16) !== 0, inheritOnly: (flags & 8) !== 0 };
    let p = at + 8;
    if (type === 5 || type === 6 || type === 11 || type === 12) { const f = b.readUInt32LE(p); p += 4; if (f & 1) { a.object = guidText(b, p); p += 16; } if (f & 2) { a.inheritedType = guidText(b, p); p += 16; } }
    a.sid = sidText(b, p);
    if (type <= 1 || type === 5 || type === 6 || type === 9 || type === 10 || type === 11 || type === 12) out.dacl.push(a);
    at += size;
  }
  return out;
}
const DELETE = 0x10000, DELETE_TREE = 0x40, DELETE_CHILD = 2;
/** "Protect from accidental deletion": Everyone is denied delete and delete subtree. */
export const isProtected = (sd: Sd): boolean => !!sd.dacl?.some(a => !a.allow && a.sid === 'S-1-1-0' && !a.inherited && !a.inheritOnly && (a.mask & DELETE) !== 0);

const listOf = (b: Buffer): { control: number; revision: number; aces: Buffer[] } => {
  const control = b.readUInt16LE(2), dacl = b.readUInt32LE(16), aces: Buffer[] = [];
  if (!(control & 4) || !dacl) throw new Error('This object has no permission list');
  for (let i = 0, at = dacl + 8, n = b.readUInt16LE(dacl + 4); i < n; i++) { const size = b.readUInt16LE(at + 2); aces.push(Buffer.from(b.subarray(at, at + size))); at += size; }
  return { control, revision: b[dacl]!, aces };
};
function build(control: number, revision: number, aces: Buffer[]): Buffer {
  const body = Buffer.concat(aces), head = Buffer.alloc(8), sd = Buffer.alloc(20);
  head[0] = revision; head.writeUInt16LE(8 + body.length, 2); head.writeUInt16LE(aces.length, 4);
  sd[0] = 1; sd.writeUInt16LE(0x8004 | (control & 0x1500), 2); sd.writeUInt32LE(20, 16);
  return Buffer.concat([sd, head, body]);
}
function denyEveryone(bits: number): Buffer { const a = Buffer.alloc(20); a[0] = 1; a.writeUInt16LE(20, 2); a.writeUInt32LE(bits, 4); Buffer.from([1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]).copy(a, 8); return a; }

/** Adds or removes that protection without touching any other permission. */
export function setProtection(b: Buffer, on: boolean): Buffer {
  const { control, revision, aces } = listOf(b), bits = DELETE | DELETE_TREE, kept: Buffer[] = [];
  for (const a of aces) {
    if (a[0] !== 1 || a[1]! & 16 || sidText(a, 8) !== 'S-1-1-0') { kept.push(a); continue; }
    const left = (a.readUInt32LE(4) & ~bits) >>> 0;
    if (left) { a.writeUInt32LE(left, 4); kept.push(a); }
  }
  if (on) kept.unshift(denyEveryone(bits));
  return build(control, revision, kept);
}
/** The folder's half of the protection: nobody may delete children just for having rights over the folder. Null if it is already there. */
export function denyChildren(b: Buffer): Buffer | null {
  if (parseSd(b).dacl?.some(a => !a.allow && a.sid === 'S-1-1-0' && !a.object && !a.inheritOnly && (a.mask & DELETE_CHILD) !== 0)) return null;
  const { control, revision, aces } = listOf(b);
  return build(control, revision, [denyEveryone(DELETE_CHILD), ...aces]);
}

export const RIGHTS: Record<string, [string, string]> = {
  '1131f6aa-9c07-11d1-f79f-00c04fc2dcd2': ['Replicar cambios del directorio', 'Replicate directory changes'], '1131f6ad-9c07-11d1-f79f-00c04fc2dcd2': ['Replicar todos los cambios (DCSync)', 'Replicate all changes (DCSync)'],
  '89e95b76-444d-4c62-991a-0facbeda640c': ['Replicar cambios filtrados', 'Replicate changes in filtered set'], '00299570-246d-11d0-a768-00aa006e0529': ['Restablecer contraseña', 'Reset password'],
  'ab721a53-1e2f-11d0-9819-00aa0040529b': ['Cambiar contraseña', 'Change password'], 'bf9679c0-0de6-11d0-a285-00aa003049e2': ['Modificar miembros', 'Write members'], '0e10c968-78fb-11d2-90d4-00c04f79dc55': ['Inscribir certificados', 'Enroll certificates'],
  'a05b8cc2-17bc-4802-a710-e7c15ab866a2': ['Inscripción automática', 'Autoenroll'], 'f3a64788-5306-11d1-a9c5-0000f80367c1': ['Modificar SPN', 'Write SPN'], '5b47d60f-6090-40b2-9f37-2a4de88f3063': ['Modificar credenciales de llave', 'Write key credentials'],
  '3f78c3e5-f79a-46bd-a0b8-9d18116ddc79': ['Modificar delegación RBCD', 'Write RBCD delegation'], '4c164200-20c0-11d0-a768-00aa006e0529': ['Restricciones de cuenta', 'Account restrictions'], 'bf967a7f-0de6-11d0-a285-00aa003049e2': ['Certificado', 'Certificate'],
  'bf967aba-0de6-11d0-a285-00aa003049e2': ['Usuarios', 'Users'], 'bf967a86-0de6-11d0-a285-00aa003049e2': ['Equipos', 'Computers'], 'bf967a9c-0de6-11d0-a285-00aa003049e2': ['Grupos', 'Groups'], 'bf967aa5-0de6-11d0-a285-00aa003049e2': ['Unidades organizativas', 'Organizational units'],
  '28630ebf-41d5-11d1-a9c1-0000f80367c1': ['Desbloquear cuenta', 'Unlock account'], '77b5b886-944a-11d1-aebd-0000f80367c1': ['Información personal', 'Personal information'], 'e48d0154-bcf8-11d1-8702-00c04fb96050': ['Información pública', 'Public information'],
  '59ba2f42-79a2-11d0-9020-00c04fc2d3cf': ['Información general', 'General information'], '5f202010-79a5-11d0-9020-00c04fc2d4cf': ['Información de inicio de sesión', 'Logon information'], 'bc0ac240-79a9-11d0-9020-00c04fc2d4cf': ['Pertenencia a grupos', 'Group membership'],
};
export const GUID = { getChanges: '1131f6aa-9c07-11d1-f79f-00c04fc2dcd2', getChangesAll: '1131f6ad-9c07-11d1-f79f-00c04fc2dcd2', resetPassword: '00299570-246d-11d0-a768-00aa006e0529', member: 'bf9679c0-0de6-11d0-a285-00aa003049e2', enroll: '0e10c968-78fb-11d2-90d4-00c04f79dc55', keyLink: '5b47d60f-6090-40b2-9f37-2a4de88f3063', rbcd: '3f78c3e5-f79a-46bd-a0b8-9d18116ddc79', spn: 'f3a64788-5306-11d1-a9c5-0000f80367c1' };
const ALL = 0xf01ff, GENERIC_ALL = 0x10000000, GENERIC_WRITE = 0x40000000;
/** Names of the rights in a mask. */
export function rightsOf(a: Pick<Ace, 'mask' | 'object'>, es: boolean, more?: Map<string, string>): string[] {
  const m = a.mask, T = (x: string, y: string) => es ? x : y, name = a.object ? RIGHTS[a.object]?.[es ? 0 : 1] ?? more?.get(a.object) ?? a.object : '';
  if ((m & ALL) === ALL || m & GENERIC_ALL) return [T('Control total', 'Full control') + (name ? ` · ${name}` : '')];
  const o: string[] = [];
  if (m & 0x100) o.push(name || T('Todos los derechos extendidos', 'All extended rights'));
  if (m & 0x20 || m & GENERIC_WRITE) o.push(name ? `${T('Escribir', 'Write')}: ${name}` : T('Escribir todas las propiedades', 'Write all properties'));
  if (m & 8) o.push(T('Escritura validada', 'Validated write') + (name ? `: ${name}` : ''));
  if (m & 1) o.push(T('Crear objetos', 'Create objects') + (name ? `: ${name}` : ''));
  if (m & 2) o.push(T('Borrar objetos hijos', 'Delete child objects') + (name ? `: ${name}` : ''));
  if (m & DELETE) o.push(T('Borrar', 'Delete')); if (m & DELETE_TREE) o.push(T('Borrar subárbol', 'Delete subtree'));
  if (m & 0x40000) o.push(T('Cambiar permisos', 'Change permissions')); if (m & 0x80000) o.push(T('Tomar posesión', 'Take ownership'));
  if (!o.length) { if (m & 0x10) o.push(name ? `${T('Leer', 'Read')}: ${name}` : T('Leer propiedades', 'Read properties')); else if (m & 0x20000) o.push(T('Leer permisos', 'Read permissions')); else if (m & 4) o.push(T('Listar contenido', 'List contents')); else o.push(`0x${m.toString(16)}`); }
  return o;
}
/** Would this permission let someone take control of the object? */
export function isRisky(a: Ace): boolean {
  if (!a.allow) return false;
  const m = a.mask;
  if ((m & ALL) === ALL || m & GENERIC_ALL || m & GENERIC_WRITE || m & 0x40000 || m & 0x80000) return true;
  if (m & 0x20 && (!a.object || [GUID.member, GUID.keyLink, GUID.rbcd, GUID.spn].includes(a.object))) return true;
  return (m & 0x100) !== 0 && (!a.object || [GUID.resetPassword, GUID.getChangesAll].includes(a.object));
}
export const WELL_KNOWN: Record<string, [string, string]> = {
  'S-1-0-0': ['Nadie', 'Nobody'], 'S-1-1-0': ['Todos', 'Everyone'], 'S-1-3-0': ['Creador propietario', 'Creator owner'], 'S-1-5-7': ['Anónimo', 'Anonymous'], 'S-1-5-9': ['Controladores de dominio empresariales', 'Enterprise domain controllers'], 'S-1-5-10': ['El propio objeto', 'Self'], 'S-1-5-11': ['Usuarios autenticados', 'Authenticated users'], 'S-1-5-18': ['SYSTEM', 'SYSTEM'],
  'S-1-5-32-544': ['Administradores', 'Administrators'], 'S-1-5-32-545': ['Usuarios', 'Users'], 'S-1-5-32-546': ['Invitados', 'Guests'], 'S-1-5-32-548': ['Operadores de cuentas', 'Account operators'], 'S-1-5-32-549': ['Operadores de servidores', 'Server operators'], 'S-1-5-32-550': ['Operadores de impresión', 'Print operators'], 'S-1-5-32-551': ['Operadores de copia', 'Backup operators'], 'S-1-5-32-554': ['Acceso compatible con versiones anteriores a Windows 2000', 'Pre-Windows 2000 compatible access'], 'S-1-5-32-557': ['Creadores de confianza de bosque de entrada', 'Incoming forest trust builders'], 'S-1-5-32-560': ['Grupo de acceso de autorización de Windows', 'Windows authorization access group'], 'S-1-5-32-561': ['Servidores de licencias de TS', 'Terminal server license servers'],
};
/** Accounts that are expected to hold strong rights: SYSTEM, administrators and the built-in admin groups of the domain. */
export const isAdminSid = (sid: string): boolean => /^S-1-5-(18|9|10|32-544|32-548|32-550|32-551|32-549)$|^S-1-3-0$/.test(sid) || /^S-1-5-21-.*-(500|498|512|516|518|519|526|527)$/.test(sid);

/* ---------- delegation ---------- */
const CLASS = { user: 'bf967aba-0de6-11d0-a285-00aa003049e2', group: 'bf967a9c-0de6-11d0-a285-00aa003049e2', computer: 'bf967a86-0de6-11d0-a285-00aa003049e2' };
/** A permission for one kind of object under a folder. `attrs` are named and looked up in the schema of each domain. */
interface Grant { mask: number; object?: string; attr?: string; on?: string; optional?: boolean }
const RW = 0x30, READ = 0x10, CONTROL = 0x100, FULL = 0xf01ff, CHILD = 3, fields = (on: string, ...l: string[]): Grant[] => l.map(attr => ({ mask: RW, attr, on }));
export const GRANTS: Record<Delegation, Grant[]> = {
  passwords: [{ mask: CONTROL, object: GUID.resetPassword, on: CLASS.user }, ...fields(CLASS.user, 'pwdLastSet', 'lockoutTime')],
  unlock: fields(CLASS.user, 'lockoutTime'),
  enable: fields(CLASS.user, 'userAccountControl'),
  profile: fields(CLASS.user, 'displayName', 'givenName', 'sn', 'title', 'department', 'company', 'manager', 'physicalDeliveryOfficeName', 'telephoneNumber', 'mobile', 'mail', 'description', 'streetAddress', 'l', 'st', 'postalCode', 'co', 'employeeID'),
  users: [{ mask: CHILD, object: CLASS.user }, { mask: FULL, on: CLASS.user }],
  members: fields(CLASS.group, 'member'),
  groups: [{ mask: CHILD, object: CLASS.group }, { mask: FULL, on: CLASS.group }],
  computers: [{ mask: CHILD, object: CLASS.computer }, { mask: FULL, on: CLASS.computer }],
  laps: [{ mask: CONTROL | READ, attr: 'ms-Mcs-AdmPwd', on: CLASS.computer, optional: true }, { mask: CONTROL | READ, attr: 'msLAPS-Password', on: CLASS.computer, optional: true }, { mask: READ, attr: 'msLAPS-PasswordExpirationTime', on: CLASS.computer, optional: true }],
  gpo: [{ mask: RW, attr: 'gPLink' }, { mask: RW, attr: 'gPOptions' }],
};
/** The permission entries of some delegations. `guid` finds an attribute in the schema. Attributes the domain does not have are an error, unless they belong to an optional product. */
export function delegationAces(sid: string, what: Delegation[], guid: (attr: string) => string | undefined): Buffer[] {
  const out: Buffer[] = [];
  for (const w of what) {
    const before = out.length;
    for (const g of GRANTS[w]) {
      const object = g.attr ? guid(g.attr) : g.object;
      if (g.attr && !object) { if (g.optional) continue; throw new Error(`The schema has no attribute called ${g.attr}`); }
      // Rules about objects under the folder do not touch the folder itself.
      out.push(allowAce(sid, g.mask, object, g.on, g.on ? 2 | 8 : 2));
    }
    if (out.length === before) throw new Error('This domain does not have LAPS');
  }
  return out.filter((a, i) => out.findIndex(b => b.equals(a)) === i);
}
function allowAce(sid: string, mask: number, object: string | undefined, on: string | undefined, flags: number): Buffer {
  const s = sidBytes(sid), typed = object || on, head = Buffer.alloc(typed ? 12 : 8);
  head[0] = typed ? 5 : 0; head[1] = flags; head.writeUInt32LE(mask, 4);
  if (typed) head.writeUInt32LE((object ? 1 : 0) | (on ? 2 : 0), 8);
  const a = Buffer.concat([head, ...(object ? [guidBytes(object)] : []), ...(on ? [guidBytes(on)] : []), s]);
  a.writeUInt16LE(a.length, 2); return a;
}
export const hasAce = (b: Buffer, ace: Buffer): boolean => listOf(b).aces.some(a => a.equals(ace));
/** Adds or removes exactly these entries. The rest stays as it is, in the order Windows expects: denied, allowed, inherited. */
export function changeAces(b: Buffer, change: Buffer[], add: boolean): Buffer {
  const { control, revision, aces } = listOf(b), kept = aces.filter(a => !change.some(c => c.equals(a)));
  if (add) { const at = kept.findIndex(a => (a[1]! & 16) !== 0); kept.splice(at < 0 ? kept.length : at, 0, ...change); }
  return build(control, Math.max(revision, 4), kept);
}
/** One entry, taken apart for the PowerShell script. */
export function aceParts(a: Buffer): { sid: string; mask: number; object: string; on: string; below: boolean } {
  const typed = a[0] === 5, f = typed ? a.readUInt32LE(8) : 0; let p = typed ? 12 : 8, object = '', on = '';
  if (f & 1) { object = guidText(a, p); p += 16; } if (f & 2) { on = guidText(a, p); p += 16; }
  return { sid: sidText(a, p), mask: a.readUInt32LE(4), object, on, below: (a[1]! & 8) !== 0 };
}
