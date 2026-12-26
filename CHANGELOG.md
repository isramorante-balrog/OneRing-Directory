# Cambios / Changelog

## 1.2.0

**Español**
- **Entra con tu sesión de Windows.** Kerberos con la cuenta que ya abriste, por LDAPS, StartTLS o el puerto 389 sellado, sin guardar contraseñas. Los reportes programados también la usan.
- **Quién cambió qué**, aunque no se haya hecho con esta app: 8 reportes que leen el registro de seguridad de todos los controladores. Cuentas, grupos, contraseñas, bloqueos y su origen, atributos con valor anterior y nuevo, directivas e inicios fallidos. En total son 244 reportes.
- **Historial con autor** en la ficha de cada objeto.
- **Windows LAPS cifrado**: contraseña actual, anteriores y la de recuperación de los controladores.
- **Reportes programados por correo**, con un servidor SMTP o con Microsoft 365. Adjuntos o solo el resumen, y puedes pedir que no lleguen si no hay nada que reportar.
- Probado en Windows Server 2022 y 2025 reales, en máquinas virtuales. El correo se probó contra servidores simulados.
- La sesión de Windows, LAPS cifrado y quién cambió qué solo funcionan en Windows. Quién cambió qué necesita la auditoría encendida; la fase 12 del runbook explica cómo.

**English**
- **Sign in with your Windows session.** Kerberos with the account you already opened, over LDAPS, StartTLS or sealed port 389, storing no passwords. Scheduled reports use it too.
- **Who changed what**, even when it was not done with this app: 8 reports that read the security log of every controller. Accounts, groups, passwords, lockouts and where they come from, attributes with old and new value, policies and failed sign-ins. There are now 244 reports.
- **History with its author** in the record of each object.
- **Encrypted Windows LAPS**: current password, previous ones and the recovery one of the controllers.
- **Scheduled reports by email**, with an SMTP server or with Microsoft 365. Attached or just the summary, and you can ask for silence when there is nothing to report.
- Tested on real Windows Server 2022 and 2025, in virtual machines. Email was tested against simulated servers.
- The Windows session, encrypted LAPS and who changed what only work on Windows. Who changed what needs auditing to be on; phase 12 of the runbook explains how.

## 1.1.0

**Español**
- **Microsoft 365 y Entra ID.** Usuarios, grupos, licencias, dispositivos, administradores, auditoría y papelera de una o varias organizaciones. Entras con tu cuenta y segundo factor, o como aplicación.
- **Cambios en la nube con vista previa y deshacer**: crear, editar, habilitar, restablecer contraseñas, cerrar sesiones, licencias, grupos, dar de baja, borrar, restaurar y CSV.
- **46 reportes nuevos** de Microsoft 365: usuarios sin segundo factor, invitados, inactivos, licencias sin usar, administradores, aplicaciones con claves por vencer y más. En total son 236.
- **Delegar control** de una carpeta de Active Directory: 10 permisos listos, para dar o quitar.
- **Aprobaciones entre dos personas** por una carpeta compartida, con solicitudes firmadas. Puedes exigirlas por dominio u organización.
- La vista previa muestra en cada renglón el valor anterior y el nuevo, sin tener que abrirlo.
- **Probada contra Windows Server 2022 y 2025** reales, en máquinas virtuales, con las pruebas automáticas del motor.
- Microsoft 365 se probó contra un servicio simulado, todavía no contra una organización real: empieza en solo lectura.

**English**
- **Microsoft 365 and Entra ID.** Users, groups, licenses, devices, administrators, audit log and recycle bin of one or many organizations. Sign in with your account and second factor, or as an application.
- **Cloud changes with preview and undo**: create, edit, enable, reset passwords, sign out, licenses, groups, offboard, delete, restore and CSV.
- **46 new reports** for Microsoft 365: users without a second factor, guests, inactive users, unused licenses, administrators, applications with expiring keys and more. There are now 236.
- **Delegate control** of an Active Directory folder: 10 ready-made permissions, to give or remove.
- **Approvals between two people** through a shared folder, with signed requests. You can require them per domain or organization.
- The preview shows the old and new value on every line, without opening it.
- **Tested against real Windows Server 2022 and 2025**, in virtual machines, with the automatic engine tests.
- Microsoft 365 was tested against a simulated service, not yet against a real organization: start read-only.

## 1.0.0

**Español**
- **Varios dominios a la vez.** Active Directory y LDAP, con LDAPS, StartTLS o NTLM sellado, búsqueda de controladores por DNS y cambio automático si uno falla.
- **Trabajo diario.** Desbloquear, restablecer contraseñas, crear, mover, renombrar, dar de baja, grupos, plantillas, papelera, LAPS y BitLocker.
- **Operaciones grandes.** Cambios masivos y CSV con vista previa de cada valor, ritmo configurable, pausa, reintento, deshacer y manifiesto JSON.
- **190 reportes** predeterminados, reportes propios, programación y salida en Excel, CSV, JSON, HTML y PDF.
- **Paquetes de evidencia** para SOX, PCI DSS, ISO 27001, 21 CFR Parte 11, HIPAA, RGPD, NIST y CIS, banca, farmacéutica y educación.
- **Revisión de seguridad** de Active Directory con calificación y objetos afectados.
- **Consola** para filtros LDAP, SQL, LDIF y PowerShell, con simulación activada.
- **Bitácora encadenada** de todos los cambios hechos con la app.
- **Uso desde el navegador** en `http://127.0.0.1:7346/`, solo en este equipo y con navegadores que apruebes.
- **Actualizaciones automáticas** que se instalan cuando tú lo apruebas.
- Aún no se ha probado contra Windows Server: empieza con una conexión de solo lectura o un dominio de pruebas.

**English**
- **Many domains at once.** Active Directory and LDAP, over LDAPS, StartTLS or sealed NTLM, with controller discovery through DNS and automatic failover.
- **Daily work.** Unlock, reset passwords, create, move, rename, offboard, groups, templates, recycle bin, LAPS and BitLocker.
- **Large operations.** Bulk changes and CSV with a preview of every value, adjustable pace, pause, retry, undo and a JSON manifest.
- **190 built-in reports**, your own reports, scheduling, and Excel, CSV, JSON, HTML and PDF output.
- **Evidence packs** for SOX, PCI DSS, ISO 27001, 21 CFR Part 11, HIPAA, GDPR, NIST and CIS, banking, pharma and education.
- **Security check** for Active Directory with a score and the affected objects.
- **Console** for LDAP filters, SQL, LDIF and PowerShell, with simulation on by default.
- **Chained change log** of everything done with the app.
- **Use it from the browser** at `http://127.0.0.1:7346/`, only on this computer and in browsers you approve.
- **Automatic updates** that install when you approve them.
- Not yet tested against Windows Server: start with a read-only connection or a test domain.
