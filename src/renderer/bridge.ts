import type { Events, Lang, Rpc } from '../shared/types.ts';

interface Bridge {
  platform: string;
  /** True in a normal browser, missing in the app window. */
  browser?: boolean;
  call(ch: string, ...a: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
  on(ch: string, f: (...a: never[]) => void): () => void;
}
declare global { interface Window { bridge: Bridge } }

export const platform = window.bridge.platform;
export const isMac = platform === 'darwin';
export const inBrowser = !!window.bridge.browser;

export async function call<K extends keyof Rpc>(ch: K, ...a: Parameters<Rpc[K]>): Promise<ReturnType<Rpc[K]>> {
  const r = await window.bridge.call(ch, ...a);
  if (!r.ok) throw new Error(r.error);
  return r.value as ReturnType<Rpc[K]>;
}
export const on = <K extends keyof Events>(ch: K, f: (...a: Events[K]) => void): (() => void) => window.bridge.on(ch, f as (...a: never[]) => void);

let lang: Lang = navigator.language.startsWith('es') ? 'es' : 'en';
export const setLang = (l: Lang): void => { lang = l; document.documentElement.lang = l; };
export const getLang = (): Lang => lang;
export const L = (es: string, en: string): string => lang === 'es' ? es : en;

/** What Windows says inside an LDAP error, which is the part that helps. */
const WIN: Record<string, [string, string]> = {
  '525': ['Ese usuario no existe en el dominio.', 'That user does not exist in the domain.'], '52e': ['El usuario o la contraseña no son correctos.', 'The user name or password is not correct.'],
  '530': ['La cuenta no puede iniciar sesión a esta hora.', 'The account cannot sign in at this time.'], '531': ['La cuenta no puede iniciar sesión desde este equipo.', 'The account cannot sign in from this computer.'],
  '532': ['La contraseña de la cuenta venció.', 'The password of the account has expired.'], '533': ['La cuenta está deshabilitada.', 'The account is disabled.'], '701': ['La cuenta venció.', 'The account has expired.'],
  '773': ['La cuenta debe cambiar su contraseña antes de entrar.', 'The account must change its password before signing in.'], '775': ['La cuenta está bloqueada.', 'The account is locked.'],
  '0000052d': ['La contraseña no cumple la directiva del dominio: longitud, complejidad o historial.', 'The password does not meet the domain policy: length, complexity or history.'],
  '00000524': ['Ya existe una cuenta con ese nombre.', 'An account with that name already exists.'], '00002071': ['Ya existe un objeto con ese nombre.', 'An object with that name already exists.'],
  '00000562': ['Ya es miembro del grupo.', 'It is already a member of the group.'], '00000561': ['No es miembro del grupo.', 'It is not a member of the group.'],
};
const CODES: Record<number, [string, string]> = {
  3: ['El servidor agotó su tiempo para responder. Acota la búsqueda.', 'The server ran out of time to answer. Narrow the search.'], 4: ['El servidor limitó la cantidad de resultados.', 'The server limited the number of results.'],
  8: ['El servidor exige una conexión cifrada o firmada. Usa LDAPS, StartTLS o NTLM sellado.', 'The server requires an encrypted or signed connection. Use LDAPS, StartTLS or sealed NTLM.'], 13: ['El servidor exige una conexión cifrada para esto.', 'The server requires an encrypted connection for this.'],
  16: ['Alguien cambió este dato mientras tanto, así que no se sobrescribió.', 'Someone changed this value in the meantime, so it was not overwritten.'], 17: ['Ese atributo no existe en el esquema.', 'That attribute does not exist in the schema.'], 19: ['El valor no cumple una regla del directorio.', 'The value breaks a rule of the directory.'],
  20: ['Ese valor ya estaba.', 'That value was already there.'], 21: ['El valor no tiene el formato que pide el atributo.', 'The value does not have the format the attribute needs.'], 32: ['El objeto no existe.', 'The object does not exist.'], 34: ['El DN no está bien escrito.', 'The DN is not valid.'],
  49: ['El usuario o la contraseña no son correctos.', 'The user name or password is not correct.'], 50: ['Tu cuenta no tiene permiso para hacer esto.', 'Your account does not have permission to do this.'], 51: ['El servidor está ocupado.', 'The server is busy.'], 52: ['El servidor no está disponible.', 'The server is not available.'],
  53: ['El servidor se negó a hacerlo.', 'The server refused to do it.'], 64: ['Ese nombre o ubicación no está permitido.', 'That name or location is not allowed.'], 65: ['Faltan atributos obligatorios o sobra alguno para este tipo de objeto.', 'Mandatory attributes are missing, or one does not belong to this type of object.'],
  66: ['El contenedor no está vacío.', 'The container is not empty.'], 68: ['Ya existe un objeto con ese nombre.', 'An object with that name already exists.'],
};
const ES: [RegExp, string][] = [
  [/^WRONG_PASSWORD$/, 'La contraseña no es correcta.'], [/^CERT_REJECTED$/, 'No se aceptó el certificado del servidor.'],
  [/ECONNREFUSED/, 'El servidor rechazó la conexión. Revisa el puerto y que el servicio esté encendido.'], [/ENOTFOUND|EAI_AGAIN/, 'No se encontró ese servidor. Revisa el nombre o tu DNS.'], [/EHOSTUNREACH|ENETUNREACH/, 'No hay ruta hasta el servidor. Revisa tu red o VPN.'],
  [/ECONNRESET|server closed the connection/i, 'El servidor cerró la conexión.'], [/^Timed out connecting to (.*)$/, 'Se agotó el tiempo al conectar con $1.'], [/^(.*) did not answer in time$/, '$1 no respondió a tiempo.'], [/EPROTO|wrong version number|SSL routines/i, 'El servidor no habla TLS en ese puerto. Prueba StartTLS o NTLM sellado en el 389.'],
  [/did not answer with NTLM|strong NTLM/, 'El servidor no acepta NTLM con cifrado fuerte. Usa LDAPS.'], [/altered on the way|Broken encrypted/, 'Un mensaje llegó alterado, así que se cerró la conexión.'], [/did not describe itself/, 'El servidor respondió, pero no como un directorio LDAP.'],
  [/^This connection has no server$/, 'Esta conexión no tiene servidor. Escribe uno o el nombre del dominio.'], [/read-only\. Turn on simulation/, 'Esta conexión es de solo lectura. Activa la simulación para ejecutar el script.'], [/connection is read-only/, 'Esta conexión es de solo lectura.'], [/connection no longer exists/, 'Esta conexión ya no existe.'],
  [/at least one domain/, 'Elige al menos un dominio.'], [/at least one group/, 'Elige al menos un grupo.'], [/at least one report/, 'Elige al menos un reporte y un formato.'], [/None of the chosen domains/, 'Ninguno de los dominios elegidos contiene esa base.'],
  [/^There is nothing stored here/, 'No hay nada guardado aquí, o tu cuenta no puede leerlo.'], [/LAPS password is encrypted/, 'Esta contraseña de LAPS está cifrada. Léela con Get-LapsADPassword en Windows.'], [/Only Active Directory shows permissions/, 'Los permisos solo se muestran en Active Directory.'], [/permission to read the permissions/, 'Tu cuenta no puede leer los permisos de este objeto.'],
  [/PowerShell is not installed/, 'PowerShell no está instalado en este equipo. Instala PowerShell 7 y vuelve a intentarlo.'], [/script is already running/, 'Ya hay un script en marcha en esta consola.'],
  [/quote that is never closed$/, 'El CSV tiene una comilla que nunca se cierra.'], [/needs a header row/, 'El CSV necesita una fila de encabezados y al menos una fila más.'], [/column that identifies/, 'El CSV necesita una columna que identifique a cada objeto: sAMAccountName, userPrincipalName, mail, employeeID o distinguishedName.'], [/repeats the column "(.*)"/, 'El CSV repite la columna "$1".'],
  [/^The group "(.*)" matches/, 'El grupo "$1" coincide con más de uno.'], [/^The group "(.*)" does not/, 'El grupo "$1" no existe.'], [/^The group does not exist: (.*)/, 'El grupo no existe: $1'], [/^LDIF line (\d+): (.*)/, 'LDIF, línea $1: $2'], [/LDIF text has no changes/, 'El LDIF no contiene cambios.'], [/larger than 200 MB/, 'El archivo pesa más de 200 MB.'],
  [/destination does not exist/, 'La ubicación de destino no existe.'], [/^The name is empty/, 'El nombre está vacío.'], [/^The password is empty/, 'La contraseña está vacía.'], [/Use the reset password action/, 'Para cambiar contraseñas usa Restablecer contraseña.'], [/not ready to run/, 'La operación no está lista para ejecutarse.'], [/operation is still running/, 'La operación sigue en marcha.'],
  [/nothing that can be undone/, 'No hay nada que se pueda deshacer en esta operación.'], [/reason or ticket/, 'Escribe el motivo o ticket de este cambio.'], [/operation is no longer in memory/, 'Esta operación ya no está en memoria. Su manifiesto sigue en el disco.'], [/result is no longer in memory/, 'Este resultado ya no está en memoria. Vuelve a ejecutarlo.'], [/object no longer exists/, 'Este objeto ya no existe.'], [/report no longer exists/, 'Este reporte ya no existe.'], [/already running$/, 'Ya está en marcha.'],
  [/^SIGN_IN$/, 'Tu sesión de Microsoft venció o aún no entras. Entra de nuevo desde Conexiones.'], [/sign-in was not completed/, 'No se terminó de entrar en el navegador. Inténtalo otra vez.'], [/AADSTS7000215/, 'El secreto de cliente no es correcto. Copia su valor, no su identificador.'], [/AADSTS7000222/, 'El secreto de cliente venció. Crea otro en Entra.'], [/AADSTS700016/, 'Microsoft no encuentra esa aplicación en tu organización. Revisa el identificador.'], [/AADSTS90002|AADSTS900023/, 'Microsoft no encuentra esa organización.'], [/AADSTS65001|AADSTS65004/, 'Falta el consentimiento de administrador para la aplicación.'], [/AADSTS50011/, 'Falta la dirección http://localhost en la aplicación registrada, en Aplicaciones móviles y de escritorio.'], [/AADSTS7000218/, 'La aplicación registrada no permite clientes públicos: usa la plataforma Aplicaciones móviles y de escritorio.'], [/^Microsoft: (.*)/, 'Microsoft respondió: $1'],
  [/^Graph 403 Authentication_RequestFromNonPremium/, 'Microsoft pide una licencia Entra ID P1 o P2 para dar estos datos.'], [/^Graph 403 .*/, 'Tu cuenta o la aplicación registrada no tiene permiso para esto en Microsoft 365. Revisa sus permisos de Graph y tu rol.'], [/^Graph 401 /, 'Microsoft no aceptó la sesión. Entra de nuevo.'], [/^Graph 404 /, 'Ya no existe en Microsoft 365.'], [/^Graph 429 /, 'Microsoft está limitando las peticiones. Espera unos minutos y reintenta.'], [/^Graph \d+ [^:]*: (.*)/, 'Microsoft respondió: $1'],
  [/has no client secret/, 'Esta organización no tiene un secreto de cliente guardado.'], [/Microsoft Graph does not let you change (.*) here/, 'Microsoft 365 no permite cambiar $1 aquí.'], [/action does not exist in Microsoft 365/, 'Esta acción no existe en Microsoft 365.'], [/only creates users and groups/, 'En Microsoft 365 solo se crean usuarios y grupos.'], [/^The group (.*) is dynamic/, 'El grupo $1 es dinámico: su regla decide quién está.'], [/^The group (.*) is managed from the local domain/, 'El grupo $1 se administra desde el dominio local.'], [/^The group (.*) is managed from Exchange/, 'El grupo $1 se administra desde Exchange.'], [/organization of Microsoft 365 first/, 'Agrega primero una organización de Microsoft 365.'], [/identifies each person/, 'El CSV necesita la columna userPrincipalName, mail o id.'], [/^(.*) cannot be empty$/, '$1 no puede quedar vacío.'],
  [/approved by another person/, 'Aquí los cambios necesitan la aprobación de otra persona.'], [/shared folder for approvals/, 'Elige la carpeta compartida en Ajustes, Aprobaciones.'], [/Someone already decided/, 'Alguien ya decidió sobre esta solicitud.'], [/cannot carry typed passwords/, 'Una solicitud no puede llevar contraseñas escritas. Usa las generadas al azar: las recibe quien aprueba.'], [/altered or used before/, 'Esta solicitud fue alterada o ya se usó, así que no es confiable.'], [/Another person has to approve/, 'Otra persona tiene que aprobar tu solicitud.'], [/Another account has to approve/, 'Tiene que aprobarla otra cuenta: la tuya es la que lo pidió.'], [/Write why it is rejected/, 'Escribe por qué la rechazas.'], [/^You do not have a connection to (.*)\. Add/, 'No tienes una conexión a $1. Agrégala para revisar esta solicitud.'], [/cannot be sent for approval/, 'Esta operación no se puede enviar a aprobación.'],
  [/Only Active Directory can delegate/, 'Solo Active Directory permite delegar control.'], [/at least one permission/, 'Elige al menos un permiso.'], [/who receives the permission/, 'Elige el grupo o la persona que recibe el permiso.'], [/^The schema has no attribute called (.*)/, 'El esquema no tiene el atributo $1.'], [/does not have LAPS/, 'Este dominio no tiene LAPS.'],
  [/only for Active Directory/, 'La revisión de seguridad es solo para Active Directory.'], [/schema could not be read/, 'No se pudo leer el esquema.'], [/needs at least 8 characters/, 'La contraseña necesita al menos 8 caracteres.'], [/system keystore/, 'El almacén de claves del sistema no está disponible.'],
  [/^Filter error at (\d+): (.*)/, 'Filtro, posición $1: $2'],
  [/a closing parenthesis is missing/, 'falta cerrar un paréntesis'], [/an opening parenthesis is missing/, 'falta abrir un paréntesis'], [/an equals sign is missing/, 'falta el signo igual'], [/text after the end/, 'sobra texto al final'], [/"(.*)" was not expected/, 'no se esperaba "$1"'], [/"(.*)" was expected/, 'se esperaba "$1"'], [/"(.*)" is not a valid attribute name/, '"$1" no es un nombre de atributo válido'], [/"(.*)" needs at least one condition/, '"$1" necesita al menos una condición'], [/the filter is empty/, 'el filtro está vacío'], [/a value was expected/, 'se esperaba un valor'], [/an attribute was expected/, 'se esperaba un atributo'], [/a comparison was expected.*/, 'se esperaba una comparación: =, <>, LIKE, IN o IS NULL'], [/quote is never closed/, 'una comilla nunca se cierra'], [/use users, groups.*/, 'usa users, groups, computers, ous, contacts, objects o un DN entre comillas'], [/text between quotes was expected/, 'se esperaba un texto entre comillas'], [/a backslash needs two.*/, 'la barra invertida necesita dos dígitos hexadecimales, como \\2a'], [/write a parenthesis inside.*/, 'escribe los paréntesis dentro de un valor como \\28 o \\29'],
  [/Do this in the app window/, 'Haz esto desde la ventana de la aplicación.'], [/ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION/, 'No hay conexión con GitHub para buscar la versión nueva.'], [/^GitHub answered (\d+)/, 'GitHub respondió con el error $1. Inténtalo más tarde.'], [/does not match its fingerprint/, 'El archivo descargado no coincide con su huella, así que no se instaló.'], [/list of fingerprints/, 'No se pudo leer la lista de huellas de la versión nueva.'], [/^The download failed \((\d+)\)/, 'La descarga falló (error $1).'], [/pkexec|Not authorized|Request dismissed/, 'La instalación necesita la contraseña de administrador.'], [/^The app is not running$/, 'OneRing Directory no está abierto.'],
  [/EACCES|EPERM/, 'No hay permiso para usar esa carpeta o archivo.'], [/ENOENT/, 'El archivo o la carpeta no existe.'], [/ENOSPC/, 'No queda espacio en el disco.'],
];
/** Turns an error of the server or of the app into something a person can act on. */
export function explain(e: unknown): string {
  const m = (e instanceof Error ? e.message : String(e)).replace(/^PACK_PARTIAL: /, L('El paquete se guardó, pero algunos reportes fallaron:\n', 'The package was saved, but some reports failed:\n')), es = lang === 'es';
  if (m === 'CANCELLED') return L('Cancelado.', 'Cancelled.');
  if (m.includes('\n')) return m.split('\n').map(explain).join('\n');
  const named = /^([^:]{1,80}): (LDAP \d.*|.*(?:ECONN|ENOTFOUND|CANCELLED).*)$/.exec(m); if (named) return `${named[1]}: ${explain(named[2]!)}`;
  const l = /^LDAP (\d+) (\w+)(?:: ([\s\S]*))?$/.exec(m);
  if (l) {
    const d = l[3] ?? '', win = WIN[/\bdata ([0-9a-f]+)/i.exec(d)?.[1]?.toLowerCase() ?? ''] ?? WIN[/^([0-9a-f]{8}):/i.exec(d)?.[1]?.toLowerCase() ?? ''], t = win ?? CODES[Number(l[1])];
    // The original text stays next to the explanation: it is what one searches for.
    return t ? `${t[es ? 0 : 1]} (LDAP ${l[1]}${d && !win ? `: ${d.slice(0, 160)}` : ''})` : m;
  }
  if (m === 'WRONG_PASSWORD') return L('La contraseña no es correcta.', 'The password is not correct.');
  if (!es) return m === 'CERT_REJECTED' ? 'The certificate of the server was not accepted.' : m;
  for (const [r, t] of ES) { const x = r.exec(m); if (x) return t.replace(/\$(\d)/g, (_s, n: string) => /^(Filtro|LDIF)/.test(t) && n === '2' ? explain(x[2]!) : x[Number(n)] ?? ''); }
  return m;
}

export const when = (t: number): string => t ? new Date(t).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' }) : '';
export const num = (n: number): string => n.toLocaleString(lang === 'es' ? 'es-MX' : 'en-US');
export function ago(t: number): string {
  const s = (Date.now() - t) / 1000, f = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  return Math.abs(s) < 60 ? L('ahora', 'now') : Math.abs(s) < 3600 ? f.format(-Math.round(s / 60), 'minute') : Math.abs(s) < 86400 ? f.format(-Math.round(s / 3600), 'hour') : f.format(-Math.round(s / 86400), 'day');
}
/** The name inside a DN: "CN=Ana Ruiz,OU=..." gives "Ana Ruiz". */
export function leaf(dn: string): string { const m = /^[^=]+=((?:\\.|[^,\\])*)/.exec(dn); return (m?.[1] ?? dn).replace(/\\([0-9a-f]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1').replace(/\nDEL:.*$/s, ''); }
/** Splits a DN into the DN of each level, from the top down. */
export function levels(dn: string): string[] { const p: string[] = []; let cur = ''; for (let i = 0; i < dn.length; i++) { if (dn[i] === '\\') { cur += dn[i]! + (dn[++i] ?? ''); continue; } if (dn[i] === ',') { p.push(cur); cur = ''; } else cur += dn[i]; } p.push(cur); return p.map((_x, i) => p.slice(i).join(',')).reverse(); }
export const parentOf = (dn: string): string => levels(dn).at(-2) ?? '';
