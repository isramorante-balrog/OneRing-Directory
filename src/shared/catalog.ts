import type { Delegation } from './types.ts';
/** Categories of the report library: id, Spanish and English. */
export const CATS: [string, string, string][] = [
  ['users', 'Usuarios', 'Users'], ['logon', 'Actividad e inicio de sesión', 'Activity and logon'], ['password', 'Contraseñas', 'Passwords'], ['priv', 'Acceso privilegiado', 'Privileged access'], ['groups', 'Grupos', 'Groups'],
  ['computers', 'Equipos y servidores', 'Computers and servers'], ['service', 'Cuentas de servicio', 'Service accounts'], ['security', 'Riesgos de seguridad', 'Security risks'], ['perms', 'Permisos y delegación', 'Permissions and delegation'], ['changes', 'Cambios', 'Changes'],
  ['quality', 'Calidad de los datos', 'Data quality'], ['gpo', 'Directivas de grupo', 'Group Policy'], ['infra', 'Dominio e infraestructura', 'Domain and infrastructure'], ['mail', 'Correo y Exchange', 'Email and Exchange'], ['ldap', 'LDAP general', 'General LDAP'], ['cloud', 'Microsoft 365 y Entra ID', 'Microsoft 365 and Entra ID'],
];
/**
 * Evidence packs. Each one gathers the reports that usually answer the access questions of that standard.
 * They support an audit; they do not certify compliance.
 */
export const PACKS: { id: string; es: string; en: string; des: string; den: string }[] = [
  { id: 'sox', es: 'SOX (controles generales de TI)', en: 'SOX (IT general controls)', des: 'Altas, bajas y cambios, revisión de accesos y cuentas privilegiadas.', den: 'Joiners, movers and leavers, access review and privileged accounts.' },
  { id: 'pci', es: 'PCI DSS 4.0', en: 'PCI DSS 4.0', des: 'Requisitos 7 y 8: inactivas de 90 días (8.2.6), bajas (8.2.5), compartidas (8.2.2), contraseñas (8.3) y cuentas de sistema (8.6).', den: 'Requirements 7 and 8: 90-day inactive (8.2.6), leavers (8.2.5), shared (8.2.2), passwords (8.3) and system accounts (8.6).' },
  { id: 'iso', es: 'ISO/IEC 27001:2022', en: 'ISO/IEC 27001:2022', des: 'Anexo A: control de acceso, identidades y derechos de acceso (5.15 a 5.18) y acceso privilegiado (8.2).', den: 'Annex A: access control, identities and access rights (5.15 to 5.18) and privileged access (8.2).' },
  { id: 'part11', es: 'FDA 21 CFR Parte 11 (GxP)', en: 'FDA 21 CFR Part 11 (GxP)', des: 'Acceso limitado a personas autorizadas (11.10) y control de contraseñas (11.300). Farmacéutica y dispositivos médicos.', den: 'Access limited to authorized individuals (11.10) and password controls (11.300). Pharma and medical devices.' },
  { id: 'hipaa', es: 'HIPAA', en: 'HIPAA', des: 'Identificación única, terminación de accesos y revisión de actividad.', den: 'Unique identification, access termination and activity review.' },
  { id: 'gdpr', es: 'RGPD y protección de datos', en: 'GDPR and data protection', des: 'Quién tiene acceso, datos personales en el directorio y cuentas que ya no deberían existir.', den: 'Who has access, personal data in the directory and accounts that should no longer exist.' },
  { id: 'nist', es: 'NIST 800-53 y CIS', en: 'NIST 800-53 and CIS', des: 'Gestión de cuentas (AC-2), mínimo privilegio (AC-6) y autenticadores (IA-5).', den: 'Account management (AC-2), least privilege (AC-6) and authenticators (IA-5).' },
  { id: 'bank', es: 'Banca y servicios financieros', en: 'Banking and financial services', des: 'SOX y PCI DSS más separación de funciones, cuentas técnicas y delegaciones.', den: 'SOX and PCI DSS plus segregation of duties, technical accounts and delegations.' },
  { id: 'pharma', es: 'Farmacéutica y dispositivos médicos', en: 'Pharma and medical devices', des: '21 CFR Parte 11 y SOX: cuentas únicas, contratistas y cambios en grupos.', den: '21 CFR Part 11 and SOX: unique accounts, contractors and group changes.' },
  { id: 'edu', es: 'Educación', en: 'Education', des: 'Altas y bajas masivas, cuentas vencidas, inactivas y datos personales.', den: 'Mass joiners and leavers, expired and inactive accounts and personal data.' },
  { id: 'risk', es: 'Revisión de seguridad de AD', en: 'AD security review', des: 'Kerberos, delegación, permisos peligrosos y configuración del dominio.', den: 'Kerberos, delegation, dangerous permissions and domain settings.' },
];
/** What can be delegated over a folder: name and explanation. */
export const DELEGATIONS: [Delegation, string, string, string, string][] = [
  ['passwords', 'Restablecer contraseñas y desbloquear', 'Reset passwords and unlock', 'Lo habitual para la mesa de ayuda.', 'The usual choice for a help desk.'],
  ['unlock', 'Solo desbloquear cuentas', 'Only unlock accounts', 'Sin poder cambiar contraseñas.', 'Without being able to change passwords.'],
  ['enable', 'Habilitar y deshabilitar cuentas', 'Enable and disable accounts', 'Incluye las demás opciones de la cuenta, como que la contraseña no venza.', 'Includes the other account options, such as a password that never expires.'],
  ['profile', 'Editar datos de contacto y puesto', 'Edit contact and job details', 'Nombre, puesto, departamento, jefe, teléfonos, correo y dirección.', 'Name, job title, department, manager, phones, email and address.'],
  ['users', 'Crear, administrar y borrar usuarios', 'Create, manage and delete users', 'Control total sobre los usuarios de la carpeta.', 'Full control over the users in the folder.'],
  ['members', 'Cambiar los miembros de los grupos', 'Change group members', 'Sin crear ni borrar grupos.', 'Without creating or deleting groups.'],
  ['groups', 'Crear, administrar y borrar grupos', 'Create, manage and delete groups', 'Control total sobre los grupos de la carpeta.', 'Full control over the groups in the folder.'],
  ['computers', 'Crear, administrar y borrar equipos', 'Create, manage and delete computers', 'Para quien une equipos al dominio.', 'For whoever joins computers to the domain.'],
  ['laps', 'Leer contraseñas de LAPS', 'Read LAPS passwords', 'La contraseña del administrador local de cada equipo.', 'The password of the local administrator of each computer.'],
  ['gpo', 'Vincular directivas de grupo', 'Link group policies', 'Vincular y quitar directivas de la carpeta, sin editarlas.', 'Link and unlink policies on the folder, without editing them.'],
];
export const delegationNames = (es: boolean): Record<Delegation, string> => Object.fromEntries(DELEGATIONS.map(d => [d[0], d[es ? 1 : 2]])) as Record<Delegation, string>;
