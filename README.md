<p align="center"><img src="build/icon.png" width="96" alt=""></p>
<h1 align="center">OneRing Directory</h1>
<p align="center">Administra todos tus dominios de Active Directory y directorios LDAP desde una sola ventana. Gratis y de código abierto.<br><a href="README.en.md">English</a> · <a href="https://github.com/isramorante-balrog/OneRing-Directory/releases/latest">Descargar</a> · <a href="docs/RUNBOOK.md">Runbook</a> · <a href="SECURITY.md">Seguridad</a></p>

![Inicio con tres dominios conectados a la vez](docs/img/inicio.png)

## Qué hace

| | |
|---|---|
| **Varios dominios** | Conexiones sin límite, abiertas al mismo tiempo. Búsquedas, reportes y consultas sobre todas a la vez. Encuentra los controladores por DNS y pasa al siguiente si uno falla |
| **Trabajo diario** | Desbloquear, restablecer contraseñas, crear, mover, renombrar, dar de baja, grupos, vencimientos, plantillas, papelera, LAPS y claves de BitLocker |
| **Operaciones grandes** | Selecciona miles de objetos o importa un CSV. Ves cada valor antes y después, eliges el ritmo, pausas, detienes, reintentas y deshaces |
| **Reportes** | 190 predeterminados, los tuyos a partir de una consulta, resumen por columna, programación y salida en Excel, CSV, JSON, HTML y PDF |
| **Auditoría** | Paquetes por norma o industria en un ZIP, con la huella SHA-256 de cada archivo |
| **Seguridad** | Revisión de debilidades conocidas de Active Directory, con calificación, explicación y objetos afectados |
| **Consola** | Filtros LDAP con ayuda para armarlos, SQL, LDIF y PowerShell con simulación `-WhatIf` activada |
| **Bitácora** | Cada cambio hecho con la app queda encadenado al anterior, y cada operación deja un manifiesto JSON |
| **Navegador** | La misma interfaz en tu navegador, en una dirección local fija, con un botón para pasar de un lado al otro |
| **Bóveda** | AES-256-GCM con contraseña maestra o el llavero del sistema, bloqueo automático y respaldo cifrado |

Funciona en Windows, macOS y Linux, en español e inglés. No hay cuenta, telemetría, publicidad ni versión de pago. Lo único que consulta por su cuenta es si hay una versión nueva en GitHub, y se puede desactivar.

![Vista previa de 103 cambios, con el valor anterior y el nuevo](docs/img/cambios.png)

## Reportes por norma e industria

![Reportes del paquete de banca](docs/img/normas.png)

| Paquete | Reportes | Paquete | Reportes |
|---|---|---|---|
| SOX | 76 | RGPD y protección de datos | 16 |
| PCI DSS 4.0 | 66 | NIST 800-53 y CIS | 95 |
| ISO/IEC 27001:2022 | 69 | Banca y servicios financieros | 96 |
| FDA 21 CFR Parte 11 (GxP) | 43 | Farmacéutica | 40 |
| HIPAA | 26 | Educación | 28 |

Un mismo reporte puede estar en varios paquetes. La selección parte de las normas y de los reportes que publican los productos del mercado, no de información interna de ninguna empresa. **Son evidencia de apoyo para una auditoría, no una certificación de cumplimiento.**

Fuentes: [reportes SOX de ADManager Plus](https://www.manageengine.com/products/ad-manager/windows-active-directory-sox-compliance-reports-list.html), [los 10 reportes de auditoría de Lepide](https://www.lepide.com/whitepaper/top-10-ad-audit-reports.pdf), [indicadores de Purple Knight](https://semperis.com/purple-knight/security-indicators/), [PCI DSS 8](https://learn.microsoft.com/en-us/entra/standards/pci-requirement-8), [21 CFR Parte 11](https://www.ecfr.gov/current/title-21/chapter-I/subchapter-A/part-11/) y [Anexo 72 de la CNBV](https://tenable.com/sc-dashboards/cnbv-user-and-access-management).

## Consola

![Consulta SQL traducida a un filtro LDAP](docs/img/consola.png)

Los resultados de una consulta se pueden seleccionar para cambiarlos en masa, exportar o convertir en un reporte propio. PowerShell recibe el dominio elegido en `$OneRing` y lo pone como servidor predeterminado del módulo ActiveDirectory.

## Desde el navegador

1. Pulsa **Usar en el navegador** en la barra superior y confirma.
2. Guarda `http://127.0.0.1:7346/` en favoritos para entrar directo.
3. Marca *Iniciar con el equipo, en segundo plano* si quieres que la dirección responda siempre.

Solo responde a este equipo y a los navegadores que apruebes.

## Instalación

Descarga el archivo de tu sistema en [Releases](https://github.com/isramorante-balrog/OneRing-Directory/releases/latest).

| Sistema | Archivo |
|---|---|
| Windows | `...-win-x64.exe` o `...-win-arm64.exe`. El `.zip` funciona sin instalar |
| macOS | `...-mac-arm64.dmg` (Apple Silicon) o `...-mac-x64.dmg` (Intel) |
| Ubuntu y Debian | `.deb` (recomendado) |
| Otras distribuciones | `.AppImage` |

La aplicación busca versiones nuevas y las instala cuando tú lo apruebas. Los instaladores **no están firmados** con un certificado comercial, así que el sistema avisará la primera vez. Antes de continuar, compara el archivo con `SHA256SUMS.txt`; el [runbook](docs/RUNBOOK.md) explica cómo. Los cambios de cada versión están en [CHANGELOG.md](CHANGELOG.md).

## Frente al mercado

Funciones publicadas por cada fabricante, consultadas en diciembre de 2026.

| Producto | Lo que inspiró | Lo que ellos tienen y aquí no |
|---|---|---|
| [ADManager Plus](https://www.manageengine.com/products/ad-manager/features.html) | Cambios masivos, CSV, plantillas, reportes por norma y programados | Delegación a técnicos, flujos de aprobación, Microsoft 365 |
| [Adaxes](https://www.adaxes.com/info/features) | Patrones de nombres, baja en un paso, uso desde el navegador | Portal para varios usuarios, autoservicio, reglas automáticas |
| [LDAP Administrator](https://ldapadministrator.com/features.htm) | SQL sobre LDAP, LDIF, esquema, varios servidores | Catálogo más amplio de directorios probados |

## Volumen probado

En un contenedor Linux, contra un servidor LDAP en memoria con 100,000 personas en el mismo equipo. Una red y un controlador reales serán más lentos.

| Operación | Tiempo |
|---|---|
| Traer las 100,000 a la tabla | 6.7 s |
| Filtrar | 0.3 s |
| Ordenar | 0.1 s |
| Exportar a Excel | 0.4 s |
| Preparar 50,000 cambios | 2.3 s |
| Aplicar 50,000 cambios | 1.0 s |

Contra un controlador Samba AD, crear 2,260 usuarios con contraseña tomó unos 56 segundos.

## Lo que todavía no hace

- **No se ha probado contra Windows Server.** Las pruebas usan Samba AD y OpenLDAP. Empieza con una conexión de *solo lectura* o un dominio de pruebas y [reporta lo que falle](https://github.com/isramorante-balrog/OneRing-Directory/issues).
- Es una aplicación para una persona por equipo: no hay delegación, aprobaciones ni portal de autoservicio.
- No administra Entra ID ni Microsoft 365.
- Pide usuario y contraseña. No usa Kerberos ni la sesión actual de Windows. El modo sellado en el puerto 389 usa NTLMv2; si tu dominio lo bloquea, usa LDAPS o StartTLS.
- Muestra qué cambió y cuándo, no quién lo hizo fuera de la app: eso está en el registro de seguridad de los controladores.
- No envía reportes por correo; los guarda en la carpeta que elijas.
- No descifra contraseñas de Windows LAPS cifradas.
- Lo que ejecutas en PowerShell no pasa por la vista previa, no se puede deshacer y no queda en la bitácora.

## Desarrollo

```powershell
npm ci                # dependencias
npm start             # compilar y abrir
npm run check         # tipos, estilo y pruebas unitarias
npm run test:browser  # la interfaz dentro de Chrome, contra un directorio de prueba
npm run dist          # instaladores en release/
```

Electron, TypeScript y React, con un cliente LDAP propio y sin dependencias en el motor. Consulta [CONTRIBUTING.md](CONTRIBUTING.md) para el laboratorio con dos dominios Samba y OpenLDAP.

Licencia [MIT](LICENSE). Componentes de terceros en [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Proyecto independiente, sin relación con Microsoft ni con los productos mencionados.
