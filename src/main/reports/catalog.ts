import type { Param } from '../../shared/types.ts';
import type { Obj } from '../ad/values.ts';
import { fileTime, toFileTime, toGenTime, UAC } from '../ad/values.ts';
import type { Env } from '../columns.ts';
import { pwdExpires } from '../columns.ts';

export type P = Record<string, number>;
export interface Def {
  id: string; cat: string; es: string; en: string; des: string; den: string; tags: string[]; ad: boolean; params: Param[];
  /** Where to look: the domain, its configuration or its schema. */
  base: 'domain' | 'config' | 'schema' | string; filter(p: P): string; cols: string[]; keep?: (o: Obj, e: Env, p: P) => boolean;
  /** Attributes needed by `keep` that are not shown. */
  need: string[];
  /** Reports that one search cannot answer. The name of a function in special.ts. */
  special?: string; deleted?: boolean;
  /** Needs what only Windows can do. */
  win?: boolean;
}

const bit = (b: number) => `(userAccountControl:1.2.840.113556.1.4.803:=${b})`;
const U = '(objectCategory=person)(objectClass=user)', ON = `(!${bit(2)})`, OFF = bit(2), G = '(objectCategory=group)', C = '(objectCategory=computer)', SVC = '(|(objectClass=msDS-ManagedServiceAccount)(objectClass=msDS-GroupManagedServiceAccount)(objectClass=msDS-DelegatedManagedServiceAccount))';
const SERVER = '(operatingSystem=*server*)', DC = '(|(primaryGroupID=516)(primaryGroupID=521))';
const and = (...f: string[]) => `(&${f.join('')})`;
const ago = (d = 0) => toFileTime(Date.now() - d * 864e5), ahead = (d = 0) => toFileTime(Date.now() + d * 864e5), gen = (d = 0) => toGenTime(Date.now() - d * 864e5);
const days = (value: number, es = 'Días', en = 'Days'): Param => ({ key: 'days', es, en, value });

const USER = 'name sam upn mail dept title enabled lastLogon ou', ACC = 'name sam enabled dept manager lastLogon pwdSet created ou', PW = 'name sam enabled pwdSet pwdAge pwdExpires neverExpires lastLogon ou', GR = 'cn groupType members managedBy desc created changed ou', PC = 'cn host os osVer enabled lastLogon lastLogonAge managedBy ou', SV = 'name sam enabled spn pwdSet pwdAge lastLogon encTypes desc ou';
type Opt = Partial<Pick<Def, 'base' | 'keep' | 'special' | 'deleted' | 'win'>> & { p?: Param[]; need?: string; any?: boolean };
const D: Def[] = [];
const add = (cat: string) => (id: string, es: string, en: string, des: string, den: string, tags: string, filter: string | ((p: P) => string), cols: string, o: Opt = {}) => {
  D.push({ id, cat, es, en, des, den, tags: tags.split(' ').filter(Boolean), ad: !o.any, params: o.p ?? [], base: o.base ?? 'domain', filter: typeof filter === 'string' ? () => filter : filter, cols: cols.split(' '), keep: o.keep, need: (o.need ?? '').split(' ').filter(Boolean), special: o.special, deleted: o.deleted, win: o.win });
};

/* ---------- users ---------- */
const u = add('users');
u('users-all', 'Todos los usuarios', 'All users', 'El padrón completo de cuentas de persona.', 'The complete list of user accounts.', 'sox iso part11 hipaa gdpr nist bank pharma edu', and(U), USER);
u('users-enabled', 'Usuarios habilitados', 'Enabled users', 'Cuentas que hoy pueden iniciar sesión.', 'Accounts that can sign in today.', 'sox pci iso bank', and(U, ON), USER);
u('users-disabled', 'Usuarios deshabilitados', 'Disabled users', 'Cuentas dadas de baja que siguen en el directorio.', 'Disabled accounts that are still in the directory.', 'sox pci iso part11 hipaa gdpr nist bank pharma edu', and(U, OFF), 'name sam dept manager lastLogon changed desc ou');
u('users-disabled-groups', 'Deshabilitados que conservan grupos', 'Disabled users still in groups', 'Bajas incompletas: la cuenta está deshabilitada pero mantiene accesos asignados.', 'Incomplete leavers: the account is disabled but keeps its access.', 'sox pci iso part11 nist bank pharma', and(U, OFF, '(memberOf=*)'), 'name sam groups memberOf changed ou');
u('users-locked', 'Usuarios bloqueados', 'Locked out users', 'Cuentas bloqueadas ahora mismo por intentos fallidos.', 'Accounts locked right now by failed attempts.', 'sox pci hipaa nist bank edu', and(U, '(lockoutTime>=1)'), 'name sam lockedAt badPwd badPwdAt dept ou', { special: 'locked' });
u('users-expired', 'Cuentas vencidas', 'Expired accounts', 'Cuentas cuya fecha de vencimiento ya pasó.', 'Accounts whose expiry date has passed.', 'sox pci iso part11 hipaa nist bank pharma edu', () => and(U, '(accountExpires>=1)', `(accountExpires<=${ago()})`), 'name sam enabled expires manager empType lastLogon ou');
u('users-expired-enabled', 'Vencidas que siguen habilitadas', 'Expired but still enabled', 'Vencieron y nadie las deshabilitó.', 'They expired and nobody disabled them.', 'sox pci nist bank edu', () => and(U, ON, '(accountExpires>=1)', `(accountExpires<=${ago()})`), 'name sam expires manager lastLogon ou');
u('users-expiring', 'Cuentas por vencer', 'Accounts about to expire', 'Contratistas y temporales que vencen pronto.', 'Contractors and temporary staff expiring soon.', 'sox iso part11 pharma edu bank', p => and(U, ON, `(accountExpires>=${ago()})`, `(accountExpires<=${ahead(p.days)})`), 'name sam expires manager empType company ou', { p: [days(30)] });
u('users-no-expiry', 'Sin fecha de vencimiento', 'With no expiry date', 'Cuentas habilitadas que nunca vencen.', 'Enabled accounts that never expire.', 'bank', and(U, ON, '(|(accountExpires=0)(accountExpires=9223372036854775807)(!(accountExpires=*)))'), 'name sam empType manager company ou');
u('users-contractors', 'Externos y contratistas', 'External staff and contractors', 'Por tipo de empleado, descripción o puesto. Incluye su fecha de vencimiento.', 'By employee type, description or job title. Includes their expiry date.', 'sox iso part11 bank pharma gdpr', and(U, '(|(employeeType=*contract*)(employeeType=*extern*)(employeeType=*vendor*)(employeeType=*tempor*)(employeeType=*proveedor*)(title=*contract*)(title=*externo*)(description=*contract*)(description=*extern*)(description=*vendor*)(description=*proveedor*)(sAMAccountName=ext-*)(sAMAccountName=ext.*)(sAMAccountName=x-*))'), 'name sam enabled empType company manager expires lastLogon desc ou');
u('users-contractors-open', 'Externos sin vencimiento', 'External staff with no expiry', 'Un externo activo sin fecha de salida.', 'An active external account with no end date.', 'sox pci iso part11 bank pharma', and(U, ON, '(|(employeeType=*contract*)(employeeType=*extern*)(employeeType=*vendor*)(employeeType=*proveedor*)(description=*contract*)(description=*extern*)(sAMAccountName=ext-*))', '(|(accountExpires=0)(accountExpires=9223372036854775807)(!(accountExpires=*)))'), 'name sam empType company manager lastLogon desc ou');
u('users-shared', 'Posibles cuentas compartidas o genéricas', 'Possible shared or generic accounts', 'Nombres como admin, prueba, recepción o soporte. Revísalas una por una.', 'Names such as admin, test, reception or support. Review them one by one.', 'sox pci part11 hipaa iso bank pharma', and(U, `(|${['admin', 'test', 'prueba', 'temp', 'generic', 'shared', 'compartid', 'recepcion', 'reception', 'soporte', 'support', 'helpdesk', 'scan', 'kiosk', 'training', 'capacitacion', 'guest', 'invitado', 'demo', 'caja', 'sala'].map(w => `(sAMAccountName=*${w}*)`).join('')}(displayName=*shared*)(displayName=*compartid*)(displayName=*generic*))`), 'name sam enabled desc manager lastLogon pwdSet ou');
u('users-no-manager', 'Sin jefe asignado', 'With no manager', 'Nadie puede certificar los accesos de estas cuentas.', 'Nobody can certify the access of these accounts.', 'sox iso bank', and(U, ON, '(!(manager=*))'), 'name sam dept title company created ou');
u('users-manager-disabled', 'Con jefe deshabilitado', 'Whose manager is disabled', 'El responsable ya no está. Hay que reasignarlo.', 'The person in charge has left and must be replaced.', 'sox iso bank', and(U, ON, '(manager=*)'), 'name sam manager dept title ou', { special: 'managerOff' });
u('users-by-manager', 'Usuarios y su jefe', 'Users and their manager', 'Base para la revisión periódica de accesos.', 'The basis for a periodic access review.', 'sox pci iso part11 bank pharma', and(U, ON, '(manager=*)'), 'manager name sam dept title memberOf');
u('users-access-review', 'Revisión de accesos por usuario', 'Access review by user', 'Cada usuario con todos sus grupos directos, listo para firmar.', 'Every user with all direct groups, ready to sign off.', 'sox pci iso part11 hipaa gdpr bank pharma', and(U, ON), 'name sam title dept manager groups memberOf lastLogon');
u('users-default-ou', 'En el contenedor predeterminado', 'In the default container', 'Cuentas en CN=Users, donde las directivas no llegan.', 'Accounts in CN=Users, out of reach of your policies.', 'nist', and(U), 'name sam enabled created lastLogon', { special: 'defaultUsers' });
u('users-many-groups', 'Con demasiados grupos', 'With too many groups', 'La acumulación de accesos y los tokens Kerberos demasiado grandes.', 'Access accumulation and oversized Kerberos tokens.', 'sox bank pharma', and(U, '(memberOf=*)'), 'name sam groups dept title memberOf', { p: [{ key: 'min', es: 'Mínimo de grupos', en: 'Minimum groups', value: 50 }], keep: (o, _e, p) => o.raws('memberOf').length >= (p.min ?? 50) });
u('users-no-groups', 'Sin ningún grupo', 'In no groups', 'Solo tienen su grupo primario.', 'They only have their primary group.', '', and(U, ON, '(!(memberOf=*))'), USER);
u('users-photo', 'Con fotografía', 'With a photo', 'Datos personales guardados en el directorio.', 'Personal data kept in the directory.', 'gdpr edu', and(U, '(|(thumbnailPhoto=*)(jpegPhoto=*))'), 'name sam enabled dept ou');
u('users-personal', 'Datos personales en el directorio', 'Personal data in the directory', 'Teléfonos personales, direcciones y notas.', 'Personal phones, addresses and notes.', 'gdpr edu', and(U, '(|(homePhone=*)(homePostalAddress=*)(info=*)(mobile=*))'), 'name sam enabled mobile homePhone homePostalAddress info ou');
u('users-logon-script', 'Con script de inicio', 'With a logon script', 'Scripts heredados asignados a la cuenta.', 'Legacy scripts assigned to the account.', '', and(U, '(scriptPath=*)'), 'name sam enabled script profile home homeDrive ou');
u('users-home', 'Con carpeta personal o perfil móvil', 'With home folder or roaming profile', '', '', '', and(U, '(|(homeDirectory=*)(profilePath=*))'), 'name sam enabled homeDrive home profile ou');
u('users-workstations', 'Limitados a ciertos equipos', 'Limited to certain computers', '', '', 'pci bank', and(U, '(userWorkstations=*)'), 'name sam workstations enabled ou');
u('users-dialin', 'Con acceso remoto permitido', 'With dial-in allowed', 'Acceso por VPN o marcado concedido en la cuenta.', 'VPN or dial-in access granted on the account.', 'pci nist bank', and(U, '(msNPAllowDialin=TRUE)'), 'name sam enabled dept lastLogon ou');
u('contacts', 'Contactos', 'Contacts', 'Personas externas dadas de alta como contacto.', 'External people stored as contacts.', 'gdpr', '(objectClass=contact)', 'name mail company phone created ou');

/* ---------- activity ---------- */
const l = add('logon');
const inactive = (p: P) => `(|(lastLogonTimestamp<=${ago(p.days)})(&(!(lastLogonTimestamp=*))(whenCreated<=${gen(p.days)})))`;
l('inactive-90', 'Usuarios inactivos', 'Inactive users', 'Habilitados que no han iniciado sesión en el plazo. PCI DSS 8.2.6 pide 90 días.', 'Enabled users who have not signed in within the period. PCI DSS 8.2.6 asks for 90 days.', 'sox pci iso part11 hipaa gdpr nist bank pharma edu', p => and(U, ON, inactive(p)), 'name sam lastLogon lastLogonAge created manager dept ou', { p: [days(90)] });
l('never-logged', 'Nunca han iniciado sesión', 'Never signed in', 'Altas que nadie ha usado.', 'Accounts that nobody has used.', 'sox pci iso part11 nist bank pharma edu', and(U, ON, '(!(lastLogonTimestamp=*))'), 'name sam created manager dept desc ou');
l('recent-logon', 'Con actividad reciente', 'Recently active', '', '', 'sox hipaa', p => and(U, `(lastLogonTimestamp>=${ago(p.days)})`), 'name sam lastLogon dept title ou', { p: [days(7)] });
l('real-last-logon', 'Último inicio de sesión real', 'Real last logon', 'Pregunta a cada controlador de dominio y se queda con la fecha más reciente. Tarda más.', 'Asks every domain controller and keeps the latest date. Takes longer.', 'sox pci bank', and(U, ON), 'name sam', { special: 'realLogon' });
l('bad-passwords', 'Intentos fallidos recientes', 'Recent failed attempts', 'Cuentas con contraseñas mal escritas en el controlador consultado.', 'Accounts with bad passwords on the server asked.', 'pci hipaa nist bank', p => and(U, '(badPwdCount>=1)', `(badPasswordTime>=${ago(p.days)})`), 'name sam badPwd badPwdAt lockedAt enabled ou', { p: [days(7)] });
l('logon-count', 'Cuentas más usadas', 'Most used accounts', 'Inicios de sesión contados por el controlador consultado.', 'Sign-ins counted by the server asked.', '', and(U, '(logonCount>=1)'), 'name sam logons lastLogon dept ou');
l('computers-inactive', 'Equipos inactivos', 'Inactive computers', 'Equipos que no hablan con el dominio.', 'Computers that no longer talk to the domain.', 'sox pci iso nist bank edu', p => and(C, ON, inactive(p)), PC, { p: [days(90)] });
l('inactive-privileged', 'Administradores inactivos', 'Inactive administrators', 'Cuentas protegidas por AdminSDHolder sin uso.', 'Accounts protected by AdminSDHolder that are not used.', 'sox pci iso nist bank risk', p => and(U, ON, '(adminCount=1)', inactive(p)), ACC, { p: [days(60)] });
l('disabled-recent-logon', 'Bajas con actividad previa cercana', 'Leavers with recent activity', 'Deshabilitados que iniciaron sesión hace poco.', 'Disabled accounts that signed in not long ago.', 'sox pci bank', p => and(U, OFF, `(lastLogonTimestamp>=${ago(p.days)})`), 'name sam lastLogon changed manager ou', { p: [days(30)] });

/* ---------- passwords ---------- */
const w = add('password');
w('pwd-never-expires', 'Contraseña que nunca vence', 'Password never expires', 'Incluye cuentas de servicio que deberían ser gMSA.', 'Includes service accounts that should be gMSA.', 'sox pci iso part11 hipaa nist bank pharma risk', and(U, ON, bit(UAC.neverExpires)), PW);
w('pwd-expired', 'Contraseñas vencidas', 'Expired passwords', 'Según la directiva que aplica a cada cuenta.', 'According to the policy that applies to each account.', 'sox pci part11 edu', and(U, ON), PW, { need: 'msDS-UserPasswordExpiryTimeComputed', keep: (o, e) => { const t = pwdExpires(o, e); return !!t && t < e.now; } });
w('pwd-expiring', 'Contraseñas por vencer', 'Passwords about to expire', 'Para avisar antes de que llamen a la mesa de ayuda.', 'So you can warn people before they call the help desk.', 'edu', and(U, ON), 'name sam mail pwdExpires pwdSet manager ou', { p: [days(14)], need: 'userAccountControl msDS-UserPasswordExpiryTimeComputed', keep: (o, e, p) => { const t = pwdExpires(o, e); return !!t && t >= e.now && t <= e.now + (p.days ?? 14) * 864e5; } });
w('pwd-old', 'Contraseñas antiguas', 'Old passwords', 'Sin cambio en el plazo.', 'Not changed within the period.', 'sox pci iso part11 nist bank pharma risk', p => and(U, ON, '(pwdLastSet>=1)', `(pwdLastSet<=${ago(p.days)})`), PW, { p: [days(90)] });
w('pwd-not-required', 'No exige contraseña', 'Password not required', 'La cuenta puede tener una contraseña vacía.', 'The account may have an empty password.', 'sox pci iso part11 hipaa nist bank risk', and(U, bit(UAC.noPassword)), PW);
w('pwd-must-change', 'Debe cambiarla al entrar', 'Must change at next logon', '', '', 'part11 edu', and(U, ON, '(pwdLastSet=0)'), 'name sam created lastLogon manager ou');
w('pwd-changed', 'Cambios de contraseña recientes', 'Recent password changes', '', '', 'sox part11 hipaa pharma', p => and(U, `(pwdLastSet>=${ago(p.days)})`), 'name sam pwdSet dept ou', { p: [days(7)] });
w('pwd-never-changed', 'Nunca cambió su contraseña inicial', 'Never changed the first password', 'La contraseña es del mismo día del alta.', 'The password dates from the day the account was created.', 'pci part11 bank pharma edu', and(U, ON, '(pwdLastSet>=1)'), 'name sam created pwdSet lastLogon ou', { need: 'whenCreated', keep: (o, e) => { const a = o.time('pwdLastSet'), b = o.time('whenCreated'); return !!a && !!b && Math.abs(a - b) < 36e5 && e.now - b > 864e5; } });
w('pwd-reversible', 'Cifrado reversible', 'Reversible encryption', 'La contraseña se puede recuperar en claro.', 'The password can be recovered in clear text.', 'pci iso nist risk bank', and(U, bit(UAC.reversible)), PW);
w('pwd-smartcard', 'Con tarjeta inteligente obligatoria', 'Smart card required', '', '', 'bank nist', and(U, bit(UAC.smartcard)), 'name sam enabled pwdSet pwdAge lastLogon ou');
w('pwd-laps', 'Equipos con LAPS', 'Computers with LAPS', 'Contraseña de administrador local gestionada y cuándo vence.', 'Managed local administrator password and when it expires.', 'pci iso nist risk bank', and(C, '(|(ms-Mcs-AdmPwdExpirationTime=*)(msLAPS-PasswordExpirationTime=*))'), 'cn os ms-Mcs-AdmPwdExpirationTime msLAPS-PasswordExpirationTime lastLogon ou');
w('pwd-no-laps', 'Equipos sin LAPS', 'Computers without LAPS', 'Su administrador local puede tener la misma contraseña que los demás.', 'Their local administrator may share a password with others.', 'pci iso nist risk bank', and(C, ON, `(!${DC})`, '(!(ms-Mcs-AdmPwdExpirationTime=*))', '(!(msLAPS-PasswordExpirationTime=*))'), PC);
w('pwd-policy', 'Directivas de contraseña', 'Password policies', 'La del dominio y las específicas (PSO), con su alcance.', 'The domain policy and the fine-grained ones (PSO), with their scope.', 'sox pci iso part11 hipaa nist bank pharma edu', '', '', { special: 'policies' });
w('pwd-pso-users', 'Usuarios con directiva específica', 'Users with a fine-grained policy', '', '', 'pci bank', and(U, '(msDS-PSOApplied=*)'), 'name sam msDS-PSOApplied ou');

/* ---------- privileged ---------- */
const v = add('priv');
v('priv-all', 'Todas las cuentas privilegiadas', 'All privileged accounts', 'Miembros directos y anidados de los grupos de administración, con la ruta por la que llegan.', 'Direct and nested members of the administration groups, with the path that gives them access.', 'sox pci iso part11 hipaa gdpr nist bank pharma edu risk', '', '', { special: 'privileged' });
v('priv-domain-admins', 'Administradores de dominio', 'Domain admins', 'Miembros directos y anidados del grupo con control total del dominio.', 'Direct and nested members of the group with full control of the domain.', 'sox pci iso part11 hipaa nist bank pharma risk', '', '', { special: 'group:512' });
v('priv-enterprise', 'Administradores de empresa y esquema', 'Enterprise and schema admins', 'Deberían estar vacíos salvo durante un cambio.', 'They should be empty except during a change.', 'sox pci iso nist bank risk', '', '', { special: 'group:519,518' });
v('priv-admins', 'Administradores integrados', 'Built-in administrators', '', '', 'sox pci iso nist bank risk', '', '', { special: 'group:b544' });
v('priv-operators', 'Operadores de cuentas, copia, servidores e impresión', 'Account, backup, server and print operators', 'Grupos con más poder del que parece.', 'Groups with more power than they appear to have.', 'sox pci nist bank risk', '', '', { special: 'group:b548,b551,b549,b550' });
v('priv-dnsadmins', 'DnsAdmins y creadores de GPO', 'DnsAdmins and GPO creators', '', '', 'nist risk', '', '', { special: 'group:nDnsAdmins,520' });
v('priv-protected-users', 'Administradores fuera de Protected Users', 'Admins outside Protected Users', '', '', 'nist risk bank', '', '', { special: 'notProtected' });
v('priv-admincount', 'Huérfanas de AdminSDHolder', 'AdminSDHolder orphans', 'adminCount=1 pero ya no están en ningún grupo privilegiado.', 'adminCount=1 but no longer in any privileged group.', 'nist risk', '', '', { special: 'orphans' });
v('priv-changes', 'Cambios en grupos privilegiados', 'Changes in privileged groups', 'Quién entró o salió y cuándo, según los datos de replicación.', 'Who was added or removed and when, from replication data.', 'sox pci iso part11 hipaa nist bank pharma risk', '', '', { special: 'privChanges', p: [days(90)] });
v('priv-password-old', 'Administradores con contraseña antigua', 'Admins with an old password', '', '', 'sox pci nist bank risk', p => and(U, ON, '(adminCount=1)', '(pwdLastSet>=1)', `(pwdLastSet<=${ago(p.days)})`), PW, { p: [days(180)] });
v('priv-service', 'Administradores con SPN', 'Admins with an SPN', 'Cuentas de servicio con privilegios: el blanco favorito de Kerberoasting.', 'Privileged service accounts: the favourite target of Kerberoasting.', 'pci nist bank risk', and(U, ON, '(adminCount=1)', '(servicePrincipalName=*)', '(!(sAMAccountName=krbtgt))'), SV);
v('priv-mail', 'Administradores con buzón', 'Admins with a mailbox', 'Una cuenta de administración no debería leer correo.', 'An administration account should not read email.', 'nist risk bank', and(U, ON, '(adminCount=1)', '(mail=*)'), 'name sam mail lastLogon ou');
v('priv-delegable', 'Administradores que se pueden delegar', 'Admins that can be delegated', 'Falta la marca "la cuenta es importante y no se puede delegar".', 'Missing the "account is sensitive and cannot be delegated" flag.', 'nist risk', and(U, ON, '(adminCount=1)', `(!${bit(UAC.notDelegated)})`), 'name sam sensitive lastLogon ou');

/* ---------- groups ---------- */
const g = add('groups');
g('groups-all', 'Todos los grupos', 'All groups', '', '', 'sox iso part11 bank pharma', and(G), GR);
g('groups-members', 'Miembros de todos los grupos', 'Members of every group', 'Una fila por grupo y miembro. Es la evidencia clásica de una revisión de accesos.', 'One row per group and member. The classic evidence of an access review.', 'sox pci iso part11 hipaa gdpr bank pharma', '', '', { special: 'membership' });
g('groups-security', 'Grupos de seguridad', 'Security groups', '', '', 'sox', and(G, '(groupType:1.2.840.113556.1.4.803:=2147483648)'), GR);
g('groups-distribution', 'Grupos de distribución', 'Distribution groups', '', '', '', and(G, '(!(groupType:1.2.840.113556.1.4.803:=2147483648))'), 'cn mail groupType members managedBy created ou');
g('groups-empty', 'Grupos vacíos', 'Empty groups', '', '', 'sox iso bank edu', and(G, '(!(member=*))', '(!(isCriticalSystemObject=TRUE))'), GR);
g('groups-single', 'Con un solo miembro', 'With a single member', '', '', '', and(G, '(member=*)'), 'cn groupType memberList managedBy ou', { need: 'member', keep: o => o.raws('member').length === 1 });
g('groups-large', 'Grupos más grandes', 'Largest groups', '', '', 'bank', and(G, '(member=*)'), GR, { p: [{ key: 'min', es: 'Mínimo de miembros', en: 'Minimum members', value: 500 }], keep: (o, _e, p) => o.raws('member').length >= (p.min ?? 500) });
g('groups-no-owner', 'Sin responsable', 'With no owner', 'Nadie responde por quién entra al grupo.', 'Nobody answers for who joins the group.', 'sox iso part11 bank pharma', and(G, '(!(managedBy=*))', '(!(isCriticalSystemObject=TRUE))'), GR);
g('groups-owner-disabled', 'Con responsable deshabilitado', 'Whose owner is disabled', '', '', 'sox iso bank', and(G, '(managedBy=*)'), 'cn managedBy members desc ou', { special: 'ownerOff' });
g('groups-no-desc', 'Sin descripción', 'With no description', '', '', 'iso', and(G, '(!(description=*))'), GR);
g('groups-nested', 'Grupos dentro de otros grupos', 'Groups inside other groups', '', '', 'bank', and(G, '(memberOf=*)'), 'cn groupType memberOf members ou');
g('groups-circular', 'Anidamiento circular', 'Circular nesting', 'Grupos que terminan conteniéndose a sí mismos.', 'Groups that end up containing themselves.', 'nist risk', '', '', { special: 'circular' });
g('groups-disabled-members', 'Con miembros deshabilitados', 'With disabled members', '', '', 'sox pci iso part11 bank pharma', '', '', { special: 'disabledMembers' });
g('groups-domain-local', 'Locales de dominio', 'Domain local groups', '', '', '', and(G, '(groupType:1.2.840.113556.1.4.803:=4)'), GR);
g('groups-universal', 'Universales', 'Universal groups', '', '', '', and(G, '(groupType:1.2.840.113556.1.4.803:=8)'), GR);
g('groups-foreign', 'Miembros de otros dominios', 'Members from other domains', '', '', 'sox bank risk', '(objectClass=foreignSecurityPrincipal)', 'cn memberOf created');
g('groups-sod', 'Conflictos de separación de funciones', 'Segregation of duties conflicts', 'Usuarios que están a la vez en grupos de pares sensibles: pagar y aprobar, desarrollo y producción, compras y tesorería. Se detecta por el nombre del grupo.', 'Users in both groups of a sensitive pair: pay and approve, development and production, purchasing and treasury. Detected by group name.', 'sox bank pharma', '', '', { special: 'sod' });

/* ---------- computers ---------- */
const k = add('computers');
k('computers-all', 'Todos los equipos', 'All computers', '', '', 'iso nist bank edu', and(C), PC);
k('computers-servers', 'Servidores', 'Servers', '', '', 'sox pci iso part11 nist bank pharma', and(C, SERVER), PC);
k('computers-workstations', 'Estaciones de trabajo', 'Workstations', '', '', 'iso nist edu', and(C, `(!${SERVER})`), PC);
k('computers-os', 'Por sistema operativo', 'By operating system', 'Agrupa por la columna Sistema operativo para ver el resumen.', 'Group by the Operating system column to see the summary.', 'sox pci iso nist bank edu', and(C, ON), 'os osVer cn enabled lastLogon ou');
k('computers-unsupported', 'Con Windows sin soporte', 'With unsupported Windows', 'Versiones cuyo soporte general ya terminó. Las que tengan soporte extendido de pago también aparecen.', 'Versions past their general end of support. Those with paid extended support also appear.', 'pci iso part11 hipaa nist bank pharma edu risk', and(C, ON, `(|${['Windows 2000*', 'Windows XP*', 'Windows Vista*', 'Windows 7*', 'Windows 8*', 'Windows 10*', 'Windows Server*2003*', 'Windows Server*2008*', 'Windows Server*2012*'].map(x => `(operatingSystem=${x})`).join('')})`), PC, { keep: o => !/ltsc|iot/i.test(o.str('operatingSystem')) });
k('computers-disabled', 'Deshabilitados', 'Disabled', '', '', 'iso', and(C, OFF), PC);
k('computers-never', 'Nunca se conectaron', 'Never connected', 'Cuentas creadas por adelantado y sin usar.', 'Accounts created in advance and never used.', 'nist risk', and(C, ON, '(!(lastLogonTimestamp=*))'), 'cn created managedBy desc ou');
k('computers-new', 'Equipos nuevos', 'New computers', '', '', 'iso nist', p => and(C, `(whenCreated>=${gen(p.days)})`), 'cn created os ms-DS-CreatorSID ou', { p: [days(30)] });
k('computers-pwd-old', 'Con contraseña de equipo antigua', 'With an old machine password', 'Suele cambiar sola cada 30 días.', 'It normally changes by itself every 30 days.', 'nist risk', p => and(C, ON, '(pwdLastSet>=1)', `(pwdLastSet<=${ago(p.days)})`), 'cn os pwdSet pwdAge lastLogon ou', { p: [days(60)] });
k('computers-default', 'En el contenedor predeterminado', 'In the default container', '', '', 'nist', and(C), 'cn os created lastLogon', { special: 'defaultComputers' });
k('computers-bitlocker', 'Con clave de BitLocker guardada', 'With a stored BitLocker key', '', '', 'iso hipaa gdpr bank', '(objectClass=msFVE-RecoveryInformation)', 'cn created dn');
k('computers-non-windows', 'Linux, macOS y otros', 'Linux, macOS and others', '', '', 'iso', and(C, '(operatingSystem=*)', '(!(operatingSystem=Windows*))'), PC);
k('computers-joined-by-users', 'Unidos por usuarios normales', 'Joined by regular users', 'Tienen creador registrado: no los dio de alta un administrador.', 'They have a recorded creator: not added by an administrator.', 'nist risk', and(C, '(ms-DS-CreatorSID=*)'), 'cn creator created os ou', { special: 'creators' });
k('dcs', 'Controladores de dominio', 'Domain controllers', '', '', 'sox pci iso nist bank risk', and(C, DC), 'cn host os osVer lastLogon created serverReferenceBL');

/* ---------- service accounts ---------- */
const s = add('service');
s('svc-all', 'Cuentas de servicio', 'Service accounts', 'Usuarios con SPN o con nombre de servicio.', 'Users with an SPN or a service-like name.', 'sox pci iso part11 nist bank pharma', and(U, '(!(sAMAccountName=krbtgt))', '(|(servicePrincipalName=*)(sAMAccountName=svc*)(sAMAccountName=*_svc)(sAMAccountName=srv*)(sAMAccountName=sa-*)(sAMAccountName=sql*)(sAMAccountName=app-*)(description=*service account*)(description=*cuenta de servicio*))'), SV);
s('svc-gmsa', 'Cuentas administradas (gMSA y sMSA)', 'Managed accounts (gMSA and sMSA)', '', '', 'pci nist bank', SVC, 'cn sam enabled spn pwdSet msDS-ManagedPasswordInterval created ou');
s('svc-old', 'De servicio con contraseña antigua', 'Service accounts with an old password', '', '', 'sox pci iso part11 nist bank pharma risk', p => and(U, ON, '(servicePrincipalName=*)', '(!(sAMAccountName=krbtgt))', `(pwdLastSet<=${ago(p.days)})`), SV, { p: [days(365)] });
s('svc-unused', 'De servicio sin uso', 'Unused service accounts', '', '', 'pci nist bank', p => and(U, ON, '(servicePrincipalName=*)', '(!(sAMAccountName=krbtgt))', inactive(p)), SV, { p: [days(90)] });
s('svc-spn', 'Todos los SPN', 'All SPNs', '', '', '', '(servicePrincipalName=*)', 'sam kind spn enabled ou');
s('svc-spn-dup', 'SPN duplicados', 'Duplicate SPNs', 'Rompen la autenticación Kerberos.', 'They break Kerberos authentication.', 'nist risk', '(servicePrincipalName=*)', 'spnValue sam kind ou', { special: 'dup:servicePrincipalName' });
s('svc-interactive', 'De servicio que nunca vencen', 'Service accounts that never expire', '', '', 'pci bank', and(U, ON, '(servicePrincipalName=*)', bit(UAC.neverExpires), '(!(sAMAccountName=krbtgt))'), SV);

/* ---------- risks ---------- */
const r = add('security');
r('sec-kerberoast', 'Expuestas a Kerberoasting', 'Exposed to Kerberoasting', 'Usuarios con SPN: cualquiera del dominio puede pedir un ticket e intentar descifrar su contraseña.', 'Users with an SPN: anyone in the domain can ask for a ticket and try to crack the password.', 'pci nist bank risk', and(U, ON, '(servicePrincipalName=*)', '(!(sAMAccountName=krbtgt))'), SV);
r('sec-asrep', 'Sin preautenticación Kerberos', 'Without Kerberos preauthentication', 'AS-REP roasting: se puede atacar la contraseña sin tener cuenta.', 'AS-REP roasting: the password can be attacked without an account.', 'pci nist bank risk', and(U, ON, bit(UAC.noPreauth)), PW);
r('sec-unconstrained', 'Delegación sin restricciones', 'Unconstrained delegation', 'Quien controle ese equipo o cuenta puede suplantar a quien se conecte.', 'Whoever controls it can impersonate anyone who connects.', 'nist bank risk', and(bit(UAC.trustedForDelegation), `(!${DC})`), 'cn sam kind enabled os lastLogon ou');
r('sec-constrained', 'Delegación restringida', 'Constrained delegation', '', '', 'nist risk', '(msDS-AllowedToDelegateTo=*)', 'cn sam kind delegateTo enabled ou');
r('sec-transition', 'Delegación con transición de protocolo', 'Delegation with protocol transition', '', '', 'nist risk', bit(UAC.trustedToAuth), 'cn sam kind delegateTo enabled ou');
r('sec-rbcd', 'Delegación basada en recursos', 'Resource-based delegation', 'Quién puede suplantar usuarios ante cada equipo.', 'Who can impersonate users on each computer.', 'nist risk', '(msDS-AllowedToActOnBehalfOfOtherIdentity=*)', 'cn', { special: 'rbcd' });
r('sec-des', 'Solo cifrado DES', 'DES encryption only', '', '', 'pci nist risk', bit(UAC.desOnly), SV);
r('sec-rc4', 'Cuentas de servicio sin AES', 'Service accounts without AES', 'No declaran AES en su cifrado admitido.', 'They do not declare AES among their encryption types.', 'pci nist risk bank', and(U, ON, '(servicePrincipalName=*)', '(!(sAMAccountName=krbtgt))', '(!(msDS-SupportedEncryptionTypes:1.2.840.113556.1.4.804:=24))'), SV);
r('sec-sidhistory', 'Con historial de SID', 'With SID history', 'Restos de una migración que conceden accesos invisibles.', 'Migration leftovers that grant invisible access.', 'sox nist bank risk', '(sIDHistory=*)', 'cn sam kind sidHistory enabled ou');
r('sec-keycred', 'Con credenciales de llave (Shadow Credentials)', 'With key credentials (Shadow Credentials)', 'Normales con Windows Hello. Sospechosas en administradores y servidores.', 'Normal with Windows Hello. Suspicious on administrators and servers.', 'nist risk', '(msDS-KeyCredentialLink=*)', 'cn sam kind adminCount enabled changed ou');
r('sec-altsecid', 'Con certificados asignados', 'With mapped certificates', '', '', 'nist risk', '(altSecurityIdentities=*)', 'cn sam altSecurityIdentities enabled ou');
r('sec-primary-group', 'Grupo primario inusual', 'Unusual primary group', 'Una forma de esconder la pertenencia a un grupo.', 'A way to hide group membership.', 'nist risk', and(U, '(!(primaryGroupID=513))', '(!(primaryGroupID=514))'), 'name sam primaryGroupID enabled ou');
r('sec-krbtgt', 'Antigüedad de krbtgt', 'krbtgt password age', 'Conviene cambiarla dos veces, al menos cada 180 días.', 'It should be changed twice, at least every 180 days.', 'nist bank risk', '(sAMAccountName=krbtgt*)', 'sam pwdSet pwdAge created');
r('sec-guest', 'Invitado y Administrador integrados', 'Built-in Guest and Administrator', '', '', 'sox pci iso nist bank risk', '(|(sAMAccountName=Guest)(sAMAccountName=Invitado)(sAMAccountName=Administrator)(sAMAccountName=Administrador))', 'sam enabled lastLogon pwdSet badPwd');
r('sec-pre2000', 'Acceso anónimo y compatible con Windows 2000', 'Anonymous and pre-Windows 2000 access', '', '', 'nist risk', '', '', { special: 'group:b554' });
r('sec-password-text', 'Posibles contraseñas en la descripción', 'Possible passwords in the description', 'Busca palabras como pass, pwd o clave en descripción y notas.', 'Looks for words such as pass or pwd in the description and notes.', 'pci iso hipaa nist bank risk', '(&(|(objectCategory=person)(objectCategory=computer)(objectCategory=group))(!(isCriticalSystemObject=TRUE))(|(description=*pass*)(description=*pwd*)(description=*contrase*)(description=*clave*)(info=*pass*)(info=*pwd*)(info=*contrase*)(info=*clave*)))', 'cn sam kind enabled desc info ou');
r('sec-adcs', 'Plantillas de certificado peligrosas', 'Dangerous certificate templates', 'Permiten pedir un certificado a nombre de otra persona (ESC1) o sirven para cualquier uso (ESC2 y ESC3).', 'They let someone ask for a certificate in the name of another person (ESC1) or work for any purpose (ESC2 and ESC3).', 'nist bank risk', '(objectClass=pKICertificateTemplate)', '', { base: 'config', special: 'templates' });
r('sec-quota', 'Configuración de seguridad del dominio', 'Domain security settings', 'Cuota de alta de equipos, niveles funcionales, papelera y más.', 'Computer join quota, functional levels, recycle bin and more.', 'nist risk', '', '', { special: 'settings' });

/* ---------- permissions ---------- */
const m = add('perms');
m('perm-dcsync', 'Quién puede replicar contraseñas (DCSync)', 'Who can replicate passwords (DCSync)', 'Permisos de replicación en la raíz del dominio.', 'Replication rights on the root of the domain.', 'sox pci nist bank risk', '', '', { special: 'dcsync' });
m('perm-ou', 'Delegaciones en unidades organizativas', 'Delegations on organizational units', 'Permisos explícitos que no vienen de fábrica.', 'Explicit permissions that are not the default.', 'sox pci iso part11 nist bank pharma risk', '(|(objectClass=organizationalUnit)(objectClass=domainDNS))', '', { special: 'acl' });
m('perm-admins', 'Permisos sobre cuentas privilegiadas', 'Permissions over privileged accounts', '', '', 'sox pci nist bank risk', '(&(adminCount=1)(|(objectCategory=person)(objectCategory=group)))', '', { special: 'acl' });
m('perm-gpo', 'Permisos sobre directivas de grupo', 'Permissions over group policies', '', '', 'sox nist bank risk', '(objectClass=groupPolicyContainer)', '', { special: 'acl' });
m('perm-servers', 'Permisos sobre servidores', 'Permissions over servers', '', '', 'pci nist risk', and(C, SERVER), '', { special: 'acl' });
m('perm-adminsdholder', 'Permisos de AdminSDHolder', 'AdminSDHolder permissions', 'La plantilla que se copia a todas las cuentas protegidas.', 'The template copied onto every protected account.', 'nist bank risk', '(&(objectClass=container)(cn=AdminSDHolder))', '', { special: 'acl' });
m('perm-blocked', 'OU con herencia bloqueada', 'OUs with blocked inheritance', '', '', 'nist risk', '(objectClass=organizationalUnit)', '', { special: 'inherit' });
m('perm-owners', 'Equipos con propietario no administrador', 'Computers owned by non-administrators', '', '', 'nist risk', and(C), '', { special: 'owners' });
m('perm-unprotected', 'OU sin protección contra borrado', 'OUs without deletion protection', '', '', 'iso nist', '(objectClass=organizationalUnit)', '', { special: 'unprotected' });

/* ---------- changes ---------- */
const h = add('changes');
const since = (field: string) => (p: P) => `(${field}>=${gen(p.days)})`;
h('chg-users-new', 'Usuarios nuevos', 'New users', 'Altas del periodo.', 'Joiners of the period.', 'sox pci iso part11 hipaa gdpr nist bank pharma edu', p => and(U, since('whenCreated')(p)), 'name sam created enabled manager dept title ou', { p: [days(30)] });
h('chg-users', 'Usuarios modificados', 'Modified users', '', '', 'sox part11 hipaa bank pharma', p => and(U, since('whenChanged')(p)), 'name sam changed created enabled ou', { p: [days(7)] });
h('chg-disabled', 'Deshabilitados recientemente', 'Recently disabled', 'Fecha exacta según los datos de replicación.', 'Exact date from replication data.', 'sox pci iso part11 hipaa nist bank pharma edu', p => and(U, OFF, since('whenChanged')(p)), 'name sam disabledAt lastLogon manager ou', { p: [days(30)], special: 'disabledAt' });
h('chg-groups-new', 'Grupos nuevos', 'New groups', '', '', 'sox iso part11 bank pharma', p => and(G, since('whenCreated')(p)), GR, { p: [days(30)] });
h('chg-groups', 'Grupos modificados', 'Modified groups', '', '', 'sox pci part11 bank pharma', p => and(G, since('whenChanged')(p)), GR, { p: [days(7)] });
h('chg-membership', 'Altas y bajas en grupos', 'Group joins and removals', 'Una fila por movimiento, con fecha. Quién lo hizo está en Quién cambió grupos, si la app corre en Windows.', 'One row per movement, with its date. Who did it is in Who changed groups, when the app runs on Windows.', 'sox pci iso part11 hipaa bank pharma', p => and(G, since('whenChanged')(p)), '', { p: [days(30)], special: 'memberChanges' });
h('chg-deleted', 'Objetos borrados', 'Deleted objects', 'Lo que todavía se puede ver en la papelera o como lápida.', 'What can still be seen in the recycle bin or as tombstones.', 'sox iso part11 hipaa gdpr bank pharma', '(&(isDeleted=TRUE)(!(isCriticalSystemObject=TRUE)))', 'cn kind sam changed lastParent', { deleted: true });
h('chg-ou', 'Unidades organizativas nuevas o modificadas', 'New or modified organizational units', '', '', 'sox nist', p => `(&(objectClass=organizationalUnit)${since('whenChanged')(p)})`, 'cn created changed managedBy dn', { p: [days(30)] });
h('chg-gpo', 'Directivas modificadas', 'Modified group policies', '', '', 'sox pci nist bank risk', p => `(&(objectClass=groupPolicyContainer)${since('whenChanged')(p)})`, 'displayName created changed versionNumber dn', { p: [days(30)] });
h('chg-schema', 'Cambios en el esquema', 'Schema changes', '', '', 'nist risk', p => since('whenChanged')(p), 'cn kind created changed', { base: 'schema', p: [days(365)] });
const who = (id: string, topic: string, es: string, en: string, des: string, den: string, tags: string, n = 7) => h(id, es, en, des, den, tags, '', '', { p: [days(n)], special: `who:${topic}`, win: true });
who('who-all', 'all', 'Quién cambió qué', 'Who changed what', 'Todo lo que se hizo en el dominio con cualquier herramienta, según el registro de seguridad de cada controlador.', 'Everything done in the domain with any tool, from the security log of every controller.', 'sox pci iso part11 hipaa nist bank pharma edu');
who('who-accounts', 'accounts', 'Quién cambió cuentas', 'Who changed accounts', 'Altas, bajas, bloqueos administrativos y cambios de usuarios y equipos, con su autor.', 'Users and computers created, deleted, enabled, disabled and changed, with who did it.', 'sox pci iso part11 hipaa nist bank pharma edu');
who('who-groups', 'groups', 'Quién cambió grupos', 'Who changed groups', 'Quién agregó o quitó a cada miembro, y quién creó o borró cada grupo.', 'Who added or removed each member, and who created or deleted each group.', 'sox pci iso part11 hipaa nist bank pharma edu');
who('who-passwords', 'passwords', 'Quién restableció contraseñas', 'Who reset passwords', 'Contraseñas puestas por otra persona y cambios propios.', 'Passwords set by someone else and own changes.', 'sox pci iso hipaa nist bank risk');
who('who-lockouts', 'lockouts', 'Origen de los bloqueos', 'Where lockouts come from', 'Desde qué equipo se bloqueó cada cuenta y quién la desbloqueó.', 'Which computer locked each account and who unlocked it.', 'pci nist bank', 3);
who('who-objects', 'objects', 'Quién cambió cada atributo', 'Who changed each attribute', 'Valor anterior y nuevo de cada atributo, objetos movidos y borrados. Necesita la auditoría de cambios del directorio.', 'Old and new value of each attribute, moved and deleted objects. It needs the auditing of directory changes.', 'sox iso part11 nist bank pharma', 3);
who('who-policy', 'policy', 'Quién cambió directivas', 'Who changed policies', 'Directivas de grupo, del dominio y de auditoría, y si alguien vació el registro.', 'Group, domain and audit policies, and whether someone cleared the log.', 'sox pci iso nist bank risk', 30);
who('who-failed', 'failed', 'Inicios de sesión fallidos', 'Failed sign-ins', 'Quién falló, desde dónde y por qué, según los controladores.', 'Who failed, from where and why, according to the controllers.', 'pci hipaa nist bank risk', 1);

/* ---------- data quality ---------- */
const q = add('quality');
for (const [id, a, es, en] of [['mail', 'mail', 'correo', 'email'], ['dept', 'department', 'departamento', 'department'], ['title', 'title', 'puesto', 'job title'], ['phone', 'telephoneNumber', 'teléfono', 'phone'], ['empid', 'employeeID', 'número de empleado', 'employee ID'], ['company', 'company', 'empresa', 'company'], ['upn', 'userPrincipalName', 'UPN', 'UPN']] as const)
  q(`q-no-${id}`, `Usuarios sin ${es}`, `Users with no ${en}`, '', '', id === 'empid' ? 'sox bank edu' : id === 'dept' ? 'sox' : '', and(U, ON, `(!(${a}=*))`), 'name sam mail dept title company ou');
q('q-dup-mail', 'Correos repetidos', 'Duplicate emails', '', '', 'part11 edu', '(mail=*)', 'mailValue sam kind enabled ou', { special: 'dup:mail' });
q('q-dup-proxy', 'Direcciones de correo repetidas', 'Duplicate email addresses', '', '', '', '(proxyAddresses=*)', 'proxyValue sam kind enabled ou', { special: 'dup:proxyAddresses' });
q('q-dup-upn', 'UPN repetidos', 'Duplicate UPNs', '', '', 'part11 nist', '(userPrincipalName=*)', 'upnValue sam enabled ou', { special: 'dup:userPrincipalName' });
q('q-dup-name', 'Personas con el mismo nombre', 'People with the same name', '', '', 'part11 pharma', and(U, '(displayName=*)'), 'nameValue sam enabled dept ou', { special: 'dup:displayName' });
q('q-dup-empid', 'Números de empleado repetidos', 'Duplicate employee IDs', 'Una persona con varias cuentas.', 'One person with several accounts.', 'sox part11 bank pharma edu', '(employeeID=*)', 'idValue name sam enabled ou', { special: 'dup:employeeID' });
q('q-dept', 'Usuarios por departamento', 'Users by department', '', '', 'sox bank edu', and(U, ON), 'dept name sam title manager ou');
q('q-title', 'Usuarios por puesto', 'Users by job title', '', '', 'sox bank', and(U, ON), 'title dept name sam manager ou');
q('q-conflict', 'Objetos en conflicto', 'Conflict objects', 'Restos de una replicación con choque (CNF).', 'Leftovers of colliding replication (CNF).', 'nist', '(cn=*\\0ACNF:*)', 'cn kind created changed dn');
q('q-spaces', 'Nombres con espacios al inicio o al final', 'Names with leading or trailing spaces', '', '', '', and(U), 'name sam givenName sn ou', { need: 'givenName sn displayName', keep: o => ['givenName', 'sn', 'displayName'].some(a => o.str(a) !== o.str(a).trim()) });
q('q-empty-ou', 'OU vacías', 'Empty OUs', '', '', 'iso', '(objectClass=organizationalUnit)', 'cn created managedBy desc dn', { special: 'emptyOu' });
q('q-ous', 'Todas las unidades organizativas', 'All organizational units', '', '', 'iso', '(objectClass=organizationalUnit)', 'cn managedBy desc created changed gPLink dn');

/* ---------- group policy ---------- */
const o = add('gpo');
o('gpo-all', 'Todas las directivas', 'All group policies', 'Con las OU donde están vinculadas.', 'With the OUs they are linked to.', 'sox pci iso nist bank', '', '', { special: 'gpos' });
o('gpo-unlinked', 'Sin vincular', 'Unlinked', '', '', 'iso', '', '', { special: 'gpos:unlinked' });
o('gpo-disabled', 'Con partes deshabilitadas', 'With disabled parts', '', '', '', '', '', { special: 'gpos:disabled' });
o('gpo-links', 'Vínculos por OU', 'Links by OU', 'Orden, si está exigida y si está habilitada.', 'Order, whether enforced and whether enabled.', 'nist', '', '', { special: 'gpoLinks' });
o('gpo-wmi', 'Filtros WMI', 'WMI filters', '', '', '', '(objectClass=msWMI-Som)', 'msWMI-Name msWMI-Parm1 msWMI-Author msWMI-Parm2 changed');

/* ---------- infrastructure ---------- */
const i = add('infra');
i('inf-trusts', 'Relaciones de confianza', 'Trusts', 'Dirección, tipo, transitividad y filtrado de SID.', 'Direction, type, transitivity and SID filtering.', 'sox pci iso nist bank risk', '(objectClass=trustedDomain)', '', { special: 'trusts' });
i('inf-fsmo', 'Roles FSMO', 'FSMO roles', '', '', 'nist', '', '', { special: 'fsmo' });
i('inf-sites', 'Sitios', 'Sites', '', '', '', '(objectClass=site)', 'cn desc created dn', { base: 'config' });
i('inf-subnets', 'Subredes', 'Subnets', '', '', 'pci', '(objectClass=subnet)', 'cn siteObject desc created', { base: 'config' });
i('inf-links', 'Vínculos entre sitios', 'Site links', '', '', '', '(objectClass=siteLink)', 'cn cost replInterval siteList', { base: 'config' });
i('inf-replication', 'Estado de la replicación', 'Replication status', 'Por socio y partición, según el controlador consultado.', 'By partner and partition, from the server asked.', 'nist risk', '', '', { special: 'replication' });
i('inf-schema', 'Versión del esquema y niveles', 'Schema version and levels', '', '', '', '', '', { special: 'levels' });
i('inf-exchange', 'Servidores de Exchange', 'Exchange servers', '', '', '', '(objectClass=msExchExchangeServer)', 'cn serialNumber created dn', { base: 'config' });
i('inf-ca', 'Autoridades de certificación', 'Certificate authorities', '', '', 'nist risk', '(objectClass=pKIEnrollmentService)', 'cn dNSHostName certificateTemplates created', { base: 'config' });
i('inf-dhcp', 'Servidores DHCP autorizados', 'Authorized DHCP servers', '', '', 'nist', '(&(objectClass=dHCPClass)(!(cn=DhcpRoot)))', 'cn created changed', { base: 'config' });
i('inf-dns', 'Zonas DNS', 'DNS zones', 'Integradas en el directorio.', 'Integrated in the directory.', '', '(objectClass=dnsZone)', 'cn created changed dn', { special: 'dnsZones' });
i('inf-printers', 'Impresoras publicadas', 'Published printers', '', '', '', '(objectClass=printQueue)', 'printerName serverName location driverName portName created');
i('inf-shares', 'Carpetas publicadas', 'Published folders', '', '', '', '(objectClass=volume)', 'cn uNCName managedBy created ou');

/* ---------- mail ---------- */
const x = add('mail');
x('mail-users', 'Usuarios con buzón', 'Users with a mailbox', '', '', '', and(U, '(homeMDB=*)'), 'name mail mailNick homeMDB enabled ou');
x('mail-remote', 'Buzones en Microsoft 365', 'Mailboxes in Microsoft 365', '', '', '', and(U, '(targetAddress=*)'), 'name mail targetAddress enabled ou');
x('mail-disabled', 'Buzones de cuentas deshabilitadas', 'Mailboxes of disabled accounts', '', '', 'gdpr sox', and(U, OFF, '(|(homeMDB=*)(targetAddress=*))'), 'name mail changed manager ou');
x('mail-forward', 'Con reenvío', 'With forwarding', 'El correo sale hacia otra dirección.', 'Email is sent to another address.', 'gdpr hipaa bank', and(U, '(|(altRecipient=*)(msExchGenericForwardingAddress=*))'), 'name mail altRecipient msExchGenericForwardingAddress enabled');
x('mail-hidden', 'Ocultos de la libreta', 'Hidden from the address book', '', '', '', '(msExchHideFromAddressLists=TRUE)', 'name mail kind enabled ou');
x('mail-proxies', 'Todas las direcciones', 'All addresses', '', '', '', '(proxyAddresses=*)', 'name kind mail proxies');
x('mail-dl-external', 'Grupos que reciben correo externo', 'Groups that receive outside email', '', '', '', and(G, '(mail=*)', '(!(msExchRequireAuthToSendTo=TRUE))'), 'cn mail members managedBy ou');

/* ---------- any LDAP server ---------- */
const y = add('ldap');
const PERSON = '(|(objectClass=inetOrgPerson)(objectClass=posixAccount)(objectClass=user))', LG = '(|(objectClass=groupOfNames)(objectClass=groupOfUniqueNames)(objectClass=posixGroup)(objectClass=group))', L = { any: true };
y('ldap-people', 'Personas', 'People', 'Funciona en OpenLDAP, 389 Directory, FreeIPA y Active Directory.', 'Works on OpenLDAP, 389 Directory, FreeIPA and Active Directory.', 'sox iso gdpr', PERSON, 'name sam mail title phone created changed dn', L);
y('ldap-groups', 'Grupos', 'Groups', '', '', 'sox iso', LG, 'cn members desc created changed dn', L);
y('ldap-posix', 'Cuentas POSIX', 'POSIX accounts', '', '', '', '(uidNumber=*)', 'cn sam uidNumber gidNumber loginShell homeDirectory dn', L);
y('ldap-dup-uid', 'uidNumber repetidos', 'Duplicate uidNumbers', '', '', 'iso nist', '(uidNumber=*)', 'uidValue cn sam dn', { any: true, special: 'dup:uidNumber' });
y('ldap-no-mail', 'Personas sin correo', 'People with no email', '', '', '', `(&${PERSON}(!(mail=*)))`, 'name sam created dn', L);
y('ldap-empty-groups', 'Grupos vacíos', 'Empty groups', '', '', 'iso', LG, 'cn desc dn', { any: true, need: 'member uniqueMember memberUid', keep: e => !e.raws('member').some(b => b.length) && !e.raws('uniqueMember').length && !e.raws('memberUid').length });
y('ldap-recent', 'Entradas modificadas', 'Modified entries', '', '', 'sox iso', p => `(|(modifyTimestamp>=${gen(p.days).replace('.0Z', 'Z')})(whenChanged>=${gen(p.days)}))`, 'cn kind created changed dn', { any: true, p: [days(7)] });
y('ldap-ous', 'Unidades organizativas', 'Organizational units', '', '', '', '(objectClass=organizationalUnit)', 'cn desc created dn', L);
y('ldap-old-pwd', 'Contraseñas sin cambio', 'Passwords not changed', 'En servidores con política de contraseñas.', 'On servers with a password policy.', 'iso nist', p => `(&${PERSON}(pwdChangedTime<=${gen(p.days).replace('.0Z', 'Z')}))`, 'name sam pwdSet dn', { any: true, p: [days(90)] });
y('ldap-locked', 'Cuentas bloqueadas', 'Locked accounts', '', '', 'iso nist', '(pwdAccountLockedTime=*)', 'name sam pwdAccountLockedTime dn', L);

export const DEFS: Def[] = D;
export const byId = new Map(D.map(d => [d.id, d]));
export { fileTime, bit, U, ON, OFF, G, C, DC };
