# Runbook de OneRing Directory

Todos los comandos son para **PowerShell 7 (`pwsh`)** y funcionan en Windows, macOS y Linux salvo que se indique. Ejecuta las fases en orden. Cada paso que cambia, publica o borra algo va solo y después de una verificación.

| Fase | Para qué | ¿Cambia algo fuera de tu equipo? |
|---|---|---|
| [1](#fase-1-descargar-verificar-e-instalar) | Descargar, verificar e instalar | No |
| [2](#fase-2-credencial-y-conexión-de-solo-lectura) | Credencial y conexión de solo lectura | No |
| [3](#fase-3-ensayo-sin-cambios) | Ensayo sin cambios (*dry run*) | No |
| [4](#fase-4-aplicar-por-etapas) | Aplicar por etapas | **Sí, el directorio** |
| [5](#fase-5-verificar-y-deshacer) | Verificar y deshacer | **Sí, si deshaces** |
| [6](#fase-6-evidencia-para-auditoría) | Reportes y evidencia para auditoría | No |
| [7](#fase-7-consola-de-powershell) | Consola de PowerShell | **Sí, si quitas la simulación** |
| [8](#fase-8-respaldar-y-restaurar-la-bóveda) | Respaldar y restaurar la bóveda | No |
| [9](#fase-9-delegar-control) | Delegar control de una carpeta | **Sí, permisos del directorio** |
| [10](#fase-10-aprobaciones) | Aprobaciones entre dos personas | **Sí, al aprobar** |
| [11](#fase-11-microsoft-365-y-entra-id) | Microsoft 365 y Entra ID | **Sí, tu organización** |
| [12](#fase-12-funciones-de-windows) | Sesión de Windows, LAPS cifrado y auditoría | **Sí, si enciendes la auditoría** |
| [13](#fase-13-reportes-por-correo) | Reportes por correo | **Sí, envía correos** |
| [14](#fase-14-preparar-y-comprobar-el-código) | Preparar y comprobar el código | No |
| [15](#fase-15-publicar-una-versión) | Publicar una versión | **Sí** |
| [16](#fase-16-retirar-una-versión) | Retirar una versión | **Sí, borra** |

Para usar la aplicación bastan las fases 1 a 8, y las 9 a 13 si usas esas funciones. El motor se prueba contra Windows Server 2022 y 2025, Samba AD y OpenLDAP; aun así, haz las fases 2 a 5 primero en un dominio de pruebas. Microsoft 365 se ha probado solo contra un servicio simulado.

## Fase 1. Descargar, verificar e instalar

Necesitas [GitHub CLI](https://cli.github.com) con sesión iniciada. También puedes bajar los archivos desde la página de Releases y seguir en 1.3.

**1.1 Sesión en GitHub**

```powershell
gh auth status
```

Resultado esperado: `✓ Logged in to github.com account <tu usuario>`. Si no aparece, ejecuta `gh auth login`.

**1.2 Descargar**

```powershell
$Repo   = 'isramorante-balrog/OneRing-Directory'
$Tag    = 'v1.2.0'
$Folder = Join-Path $HOME 'Downloads' "onering-directory-$Tag"
New-Item -ItemType Directory -Path $Folder -Force | Out-Null
gh release download $Tag --repo $Repo --pattern '*win-x64.exe' --pattern 'SHA256SUMS.txt' --dir $Folder
Get-ChildItem $Folder
```

| Parámetro | Significado |
|---|---|
| `$Tag` | Versión que quieres instalar |
| `--repo` | Repositorio de origen |
| `--pattern` | Archivos a bajar. En macOS usa `'*mac-arm64.dmg'` o `'*mac-x64.dmg'`; en Linux `'*.deb'` o `'*.AppImage'` |
| `--dir` | Carpeta de destino |

Resultado esperado: el instalador y `SHA256SUMS.txt`.

**1.3 Verificar**

```powershell
$File     = Get-ChildItem $Folder -File | Where-Object Name -ne 'SHA256SUMS.txt' | Select-Object -First 1
$Expected = (Select-String -Path "$Folder/SHA256SUMS.txt" -SimpleMatch $File.Name).Line.Split(' ')[0]
$Actual   = (Get-FileHash $File.FullName -Algorithm SHA256).Hash
$Actual -eq $Expected
```

Resultado esperado: `True`.

> **STOP & VERIFY:** confirma que la salida es `True` antes de ejecutar el instalador. Si es `False`, borra el archivo y descárgalo otra vez.

**1.4 Instalar**

| Sistema | Comando | Aviso esperado |
|---|---|---|
| Windows | `Start-Process $File.FullName` | SmartScreen: *Más información*, *Ejecutar de todas formas* |
| macOS | `open $File.FullName` y arrastra la app a Aplicaciones | Gatekeeper: *Ajustes del Sistema*, *Privacidad y seguridad*, *Abrir de todos modos* |
| Ubuntu y Debian | `sudo apt install $File.FullName` | Ninguno |
| Otro Linux | `chmod +x $File.FullName`, y luego `& $File.FullName` | Requiere FUSE 2 (`libfuse2`) |

Los avisos aparecen porque los instaladores no están firmados. Éxito: la aplicación abre en la pantalla para crear la bóveda.

## Fase 2. Credencial y conexión de solo lectura

**2.1 Comprobar que alcanzas el controlador**

```powershell
$Domain = 'empresa.local'
$DC     = 'dc01.empresa.local'
[Net.Dns]::GetHostAddresses($Domain)
foreach ($Port in 636, 389) {
    $Client = [Net.Sockets.TcpClient]::new()
    $Open   = $Client.ConnectAsync($DC, $Port).Wait(3000)
    [pscustomobject]@{ Server = $DC; Port = $Port; Open = $Open }
    $Client.Dispose()
}
```

| Variable | Significado |
|---|---|
| `$Domain` | Dominio DNS |
| `$DC` | Un controlador de ese dominio |
| `$Port` | 636 es LDAPS; 389 es StartTLS o sellado |

Resultado esperado: al menos una IP y `Open = True` en el puerto que usarás.

```text
Server             Port Open
------             ---- ----
dc01.empresa.local  636 True
dc01.empresa.local  389 True
```

**2.2 Leer la huella del certificado**

```powershell
$Tcp = [Net.Sockets.TcpClient]::new($DC, 636)
$Ssl = [Net.Security.SslStream]::new($Tcp.GetStream(), $false, { $true })
$Ssl.AuthenticateAsClient($DC)
$Hash = [Security.Cryptography.SHA256]::HashData($Ssl.RemoteCertificate.GetRawCertData())
$Fingerprint = ($Hash | ForEach-Object { $_.ToString('X2') }) -join ':'
$Fingerprint
$Ssl.Dispose(); $Tcp.Dispose()
```

`{ $true }` acepta cualquier certificado solo para leer su huella; aquí no se envía ninguna contraseña. Para que la comparación valga algo, ejecútalo en el propio controlador o desde una red de confianza.

Resultado esperado: 32 pares hexadecimales, como `5A:0F:...:C2`.

**2.3 Crear la bóveda**

Abre la app y elige cómo protegerla. *Contraseña maestra* sirve para llevarla a otro equipo; *llavero del sistema* abre sin preguntar en este equipo.

> **STOP & VERIFY:** confirma que guardaste la contraseña maestra en un lugar seguro antes de agregar conexiones. No existe forma de recuperarla.

**2.4 Agregar el dominio**

En *Conexiones*, *Agregar*:

| Campo | Qué poner |
|---|---|
| Dominio DNS | `$Domain`. *Buscar controladores* los encuentra en el DNS |
| Servidores | Opcional. Varios separados por coma; si uno falla, sigue el otro |
| Entorno | *Producción* avisa en cada operación |
| Seguridad | LDAPS (636) o StartTLS (389). *NTLM sellado* si no hay certificados |
| Entrar con | Usuario y contraseña, o en Windows tu sesión (fase 12) |
| Usuario | `admin@empresa.local`, `EMPRESA\admin` o un DN |
| Solo lectura | **Actívalo la primera vez** |

Pulsa *Probar conexión*. Si el certificado es desconocido, la app muestra su huella.

> **STOP & VERIFY:** confirma que la huella coincide con `$Fingerprint` antes de pulsar *Confiar siempre*.

Resultado esperado: *Conexión correcta*, con el servidor, la base (`DC=empresa,DC=local`) y la cuenta. Guarda y revisa en *Inicio* que los conteos tengan sentido.

## Fase 3. Ensayo sin cambios

Todo cambio pasa por una revisión que lee el directorio y no escribe nada hasta que pulsas *Aplicar*. Estos son los controles de una operación y su equivalente en un script:

| En la app | Como parámetro | Predeterminado | Significado |
|---|---|---|---|
| *Importar CSV* | `-MappingFile` | | Archivo con un objeto por fila |
| *Qué hacer* | `-ExecutionStage` | | Crear usuarios, grupos, equipos, OU o contactos, o actualizar existentes |
| *Revisar* | `-DryRun` | Siempre | Calcula y muestra cada valor antes y después |
| *Aplicar N cambios* | `-Execute` | | Escribe en el directorio |
| *Objetos por lote* | `-BatchSize` | 100 | Cuántos objetos entre cada pausa |
| *Pausa entre lotes (s)* | `-DelaySeconds` | 0 | Descanso para la replicación |
| *A la vez* | | 4 | Cambios simultáneos |
| *Detener tras errores seguidos* | | 10 | 0 no detiene |

**3.1 Preparar el archivo**

```powershell
$Csv = Join-Path $HOME 'altas.csv'
@'
givenName,sn,department,title,mail
Ana,Ruiz,Finanzas,Analista,ana.ruiz@example.com
Luis,Vega,Legal,Abogado,luis.vega@example.com
'@ | Set-Content -Path $Csv -Encoding utf8BOM
Import-Csv $Csv | Group-Object mail | Where-Object Count -gt 1
(Import-Csv $Csv).Count
```

`utf8BOM` conserva los acentos si después lo abres en Excel. Resultado esperado: ninguna fila repetida y el número de personas, aquí `2`.

**3.2 Revisar**

En *Explorador*, abre la unidad organizativa de destino, pulsa *Importar CSV*, elige *Crear usuarios* y pulsa *Revisar*. La conexión de solo lectura permite revisar, no aplicar.

Resultado esperado: *Por aplicar* con el número de 3.1. *Sin cambios* explica por qué se omite cada objeto. Un usuario inventado por el patrón de nombres que ya exista toma el siguiente número libre.

**3.3 Guardar el ensayo**

*Exportar*, *Manifiesto JSON*. También puedes exportar el mismo cambio como *Script de PowerShell*, que sale con `$WhatIfPreference = $true`.

**3.4 Comprobar el ensayo**

Pega esta función una vez por sesión de `pwsh`:

<!-- manifest -->
```powershell
function Test-OneRingManifest {
    param([Parameter(Mandatory)][string]$Path)
    $Text  = [IO.File]::ReadAllText((Resolve-Path $Path)) -replace "`r", ''
    $Mark  = '"manifest": '
    $Start = $Text.IndexOf($Mark) + $Mark.Length
    $Body  = $Text.Substring($Start, $Text.LastIndexOf("`n}") - $Start) -replace "`n ", "`n"
    $Hash  = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($Body))).ToLower()
    $Data  = $Text | ConvertFrom-Json -Depth 20
    [pscustomobject]@{
        Intact  = $Hash -eq $Data.sha256
        Stage   = $Data.manifest.stage
        DryRun  = $Data.manifest.dryRun
        State   = $Data.manifest.state
        Server  = $Data.manifest.directories.server -join ', '
        Pending = $Data.manifest.totals.pending
        Done    = $Data.manifest.totals.done
        Errors  = $Data.manifest.totals.error
        Skipped = $Data.manifest.totals.skipped
    }
}
```

```powershell
$DryRun = Test-OneRingManifest -Path './onering_manifest.json'
$DryRun
```

`-Path` es el archivo que guardaste en 3.3. Resultado esperado:

```text
Intact  : True
Stage   : create
DryRun  : True
State   : ready
Server  : dc01.empresa.local
Pending : 2
Done    : 0
Errors  : 0
Skipped : 0
```

> **STOP & VERIFY:** confirma `Intact = True`, `DryRun = True`, `Errors = 0`, que `Server` sea el dominio correcto y que `Pending` sea el número de 3.1 antes de seguir a la fase 4.

## Fase 4. Aplicar por etapas

**4.1 Permitir cambios**

En *Conexiones*, *Editar*, quita *Solo lectura* y guarda.

**4.2 Primera etapa, con un solo objeto**

Repite 3.2 con un CSV de una fila, o selecciona un solo objeto. Escribe el ticket en *Motivo* y pulsa *Aplicar*.

Resultado esperado: *Terminada*, 1 en *Hechos* y 0 en *Con error*.

> **STOP & VERIFY:** abre la ficha del objeto y confirma sus valores, su ubicación y sus grupos antes de aplicar el resto.

**4.3 Resto de los objetos**

En *Ritmo de ejecución*, para una operación grande en producción empieza con 100 objetos por lote, 5 segundos de pausa, 4 a la vez y 10 errores seguidos. Desde 100 objetos, o al borrar, la app pide escribir el número exacto para confirmar.

> **STOP & VERIFY:** confirma que el número que pide la app es el que esperas antes de pulsar *Aplicar*. Es el último punto antes de escribir en el directorio.

*Pausar* termina lo que está en vuelo y espera; *Detener* deja sin tocar lo pendiente.

**4.4 Contraseñas generadas**

Si la operación creó contraseñas al azar, *Guardar contraseñas* las escribe en un archivo **sin cifrar**. Entrégalas y borra el archivo. Al cerrar la app ya no se pueden recuperar.

## Fase 5. Verificar y deshacer

**5.1 Localizar el manifiesto**

```powershell
$Folder = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'OneRing Directory' 'manifests'
$Last   = Get-ChildItem $Folder -Filter 'onering_manifest_*.json' | Sort-Object LastWriteTime | Select-Object -Last 1
$Last.Name
Test-OneRingManifest -Path $Last.FullName
```

Cada operación aplicada deja `onering_manifest_<etapa>_<fecha>_<id>.json`. Resultado esperado: `DryRun = False`, `State = done`, `Pending = 0`, `Errors = 0`.

```json
{
 "sha256": "6f77bd2d33d5cb88…",
 "manifest": {
  "tool": "OneRing Directory",
  "stage": "set",
  "title": "Cambiar atributos",
  "dryRun": false,
  "state": "done",
  "reason": "CHG-1042",
  "directories": [{ "name": "Empresa", "server": "dc01.empresa.local", "base": "DC=empresa,DC=local", "account": "admin@empresa.local" }],
  "options": { "batchSize": 100, "delaySeconds": 5, "parallel": 4, "stopAfterErrors": 10 },
  "totals": { "total": 2, "done": 2, "error": 0, "skipped": 0, "pending": 0, "undone": 0 },
  "steps": [
   { "n": 1, "op": "modify", "dn": "CN=Ana Ruiz,OU=Personas,DC=empresa,DC=local", "state": "done", "ms": 12,
     "changes": [{ "attr": "title", "before": ["Analista"], "after": ["Gerente"] }] }
  ]
 }
}
```

**5.2 Revisar los errores**

```powershell
(Get-Content $Last.FullName -Raw | ConvertFrom-Json -Depth 20).manifest.steps | Where-Object state -eq 'error' | Format-List n, dn, error
```

Resultado esperado: nada. Si hay errores, corrige la causa y usa *Reintentar* en la operación.

**5.3 Deshacer**

En *Operaciones*, abre la operación y pulsa *Deshacer*. Crea otra revisión con los valores anteriores; no aplica nada todavía. Deshacer un alta borra el objeto. No se deshacen los cambios de contraseña, y un objeto borrado se recupera desde *Papelera*.

> **STOP & VERIFY:** confirma en la revisión que cada valor final es el original antes de pulsar *Aplicar*. Si alguien cambió el objeto después, ese cambio también se perdería.

## Fase 6. Evidencia para auditoría

1. En *Reportes*, elige la norma o industria y pulsa *Generar paquete de evidencia*. Elige dominios y formatos.
2. Comprueba el ZIP:

<!-- evidence -->
```powershell
$Zip    = './evidencia.zip'
$Target = Join-Path ([IO.Path]::GetTempPath()) "evidencia-$(Get-Date -Format yyyyMMddHHmmss)"
Expand-Archive -Path $Zip -DestinationPath $Target
$Manifest = Get-Content (Join-Path $Target 'manifest.json') -Raw | ConvertFrom-Json -Depth 20
$Bad = $Manifest.files | Where-Object { (Get-FileHash -LiteralPath (Join-Path $Target $_.name) -Algorithm SHA256).Hash -ne $_.sha256 }
[pscustomobject]@{ Files = $Manifest.files.Count; Altered = @($Bad).Count; Errors = @($Manifest.errors).Count }
```

`-DestinationPath` es una carpeta nueva para no mezclar evidencias. Resultado esperado: `Altered = 0` y `Errors = 0`.

> **STOP & VERIFY:** confirma `Altered = 0` y `Errors = 0` antes de entregar el paquete. `Errors` cuenta reportes que no se pudieron leer, por ejemplo por permisos.

3. En *Bitácora*, pulsa *Verificar integridad* y luego *Exportar*. Guarda esa copia en un lugar que tú no administres; la bitácora vive en tu equipo.
4. Para repetirlo solo, usa *Programar*. Puede mandarlo por correo (fase 13). Corre con la app abierta o en segundo plano y la bóveda abierta. Si el equipo estaba apagado, corre al volver a abrir.

## Fase 7. Consola de PowerShell

Necesitas PowerShell 7. Para los comandos `*-AD*` hace falta el módulo de Microsoft, solo en Windows:

```powershell
Add-WindowsCapability -Online -Name 'Rsat.ActiveDirectory.DS-LDS.Tools~~~~0.0.1.0'
Get-Module -ListAvailable ActiveDirectory | Select-Object Name, Version
```

Requiere una consola de administrador. Resultado esperado: `Online : True` y luego `ActiveDirectory` con su versión.

En *Consola*, *PowerShell*, elige el dominio. `$OneRing` trae `Server`, `BaseDN`, `Domain` y `Credential`. *Simular (-WhatIf)* está activado.

```powershell
Get-ADUser -Filter 'Enabled -eq $false' -SearchBase $OneRing.BaseDN | Disable-ADAccount
```

Resultado esperado con simulación: una línea `What if:` por cuenta.

> **STOP & VERIFY:** confirma que las líneas `What if:` nombran solo los objetos correctos antes de quitar *Simular*. Lo que se ejecuta aquí no tiene deshacer ni queda en la bitácora, y los comandos que no aceptan `-WhatIf` se ejecutan aun en simulación.

## Fase 8. Respaldar y restaurar la bóveda

1. En *Ajustes*, *Copia de seguridad*, *Crear copia*. Ponle una contraseña.
2. Comprueba que el archivo existe y no se puede leer:

```powershell
$Backup = './onering-backup.json'
Get-Item $Backup | Select-Object Name, Length
Select-String -Path $Backup -Pattern 'empresa.local' -Quiet
```

`-Quiet` responde solo sí o no. Resultado esperado: un tamaño mayor que 0 y ninguna coincidencia (`False` o vacío).

> **STOP & VERIFY:** confirma que restauras el archivo correcto antes de pulsar *Restaurar*.

## Fase 9. Delegar control

Delegar escribe permisos en la carpeta (OU). Los hace cumplir Active Directory, no esta app, y siguen vigentes hasta que los quites.

**9.1 Preparar un grupo**

Delega a un grupo, no a una persona: después solo cambias quién está en él. Créalo en *Explorador*, *Crear*, por ejemplo `Mesa de ayuda`.

**9.2 Revisar**

En *Explorador*, clic derecho en la carpeta, *Delegar control*:

| Campo | Qué poner |
|---|---|
| Operación | *Dar permiso* o *Quitar permiso* |
| Grupo o persona | `Mesa de ayuda` |
| Qué podrá hacer | Uno o varios de los 10 permisos. *Restablecer contraseñas y desbloquear* es lo habitual para soporte |

Pulsa *Revisar cambios*. Resultado esperado: 1 en *Por aplicar*, con los permisos que se agregan. Si el grupo ya los tenía, sale en *Sin cambios*.

> **STOP & VERIFY:** confirma la carpeta y el grupo en la revisión antes de pulsar *Aplicar*. El permiso alcanza a todo lo que hay dentro, incluidas las subcarpetas.

**9.3 Comprobar**

En Windows, con el módulo de la fase 7:

```powershell
$OU = 'OU=Personas,DC=empresa,DC=local'
(Get-Acl "AD:$OU").Access | Where-Object IdentityReference -like '*Mesa de ayuda' |
    Select-Object ActiveDirectoryRights, AccessControlType, ObjectType, InheritedObjectType
```

`$OU` es la carpeta delegada. Resultado esperado: `Allow` en cada renglón. `ExtendedRight` corresponde al restablecimiento de contraseña y `ReadProperty, WriteProperty` a los atributos.

> **STOP & VERIFY:** entra con una cuenta del grupo y confirma que puede restablecer la contraseña de una cuenta de prueba y que no puede borrar nada, antes de avisar al equipo.

Las cuentas de grupos protegidos, como Domain Admins, no heredan estos permisos: así lo decide Active Directory. Para revertir, usa *Deshacer* o *Quitar permiso*.

## Fase 10. Aprobaciones

Una persona pide y otra aprueba. Se comunican por una carpeta compartida.

**10.1 Crear la carpeta**

```powershell
$Share  = '\\servidor\aprobaciones'
$Marker = Join-Path $Share "prueba-$env:USERNAME.txt"
Set-Content -Path $Marker -Value 'ok'
Get-Content $Marker
Remove-Item $Marker
```

`$Share` es una carpeta que ambas personas puedan leer y escribir, y nadie más. Ejecútalo con las dos cuentas. Resultado esperado: `ok`. Las solicitudes van firmadas, no cifradas: muestran nombres y valores a quien abra la carpeta.

**10.2 Configurar los dos equipos**

En *Ajustes*, *Aprobaciones*, elige la misma carpeta y escribe el nombre de cada persona. Anota la huella que aparece ahí.

**10.3 Exigir aprobación**

En *Conexiones*, *Editar*, activa *Los cambios necesitan aprobación*. Resultado esperado: en las revisiones desaparece *Aplicar* y queda *Pedir aprobación*.

Esto lo aplica la app de ese equipo. Para que nadie lo evite con otra herramienta, dale a quien pide una cuenta sin permiso de escritura.

**10.4 Pedir y aprobar**

1. Quien pide prepara el cambio, escribe el ticket y pulsa *Pedir aprobación*. Las solicitudes no pueden llevar contraseñas.
2. Quien aprueba abre *Aprobaciones* y pulsa *Revisar*. La vista previa se calcula otra vez con los datos del momento.

> **STOP & VERIFY:** la primera vez, confirma por teléfono o en persona que la huella mostrada es la de 10.2. Después confirma cada valor final antes de pulsar *Aprobar y aplicar*: se escribe en el directorio con tu cuenta.

Resultado esperado: *Aplicada* en los dos equipos, en menos de un minuto. *Rechazar* pide un motivo que verá la otra persona.

**10.5 Comprobar el registro**

```powershell
Get-ChildItem (Join-Path $Share 'onering-approvals') -Directory | Sort-Object Name | Select-Object -Last 1 | Get-ChildItem | Select-Object Name, Length
```

Resultado esperado: `request.json`, `decision.json` y `result.json`. No los edites: una solicitud alterada se marca y no se puede aplicar.

## Fase 11. Microsoft 365 y Entra ID

La app usa un registro de aplicación de tu propia organización. Este script lo crea; también puedes hacerlo a mano con los pasos que muestra *Microsoft 365*, *Agregar*. Necesitas poder registrar aplicaciones y dar consentimiento de administrador.

**11.1 Instalar el módulo y entrar**

```powershell
Install-PSResource Microsoft.Graph.Authentication -Scope CurrentUser
$Tenant = 'empresa.onmicrosoft.com'
Connect-MgGraph -TenantId $Tenant -Scopes 'Application.ReadWrite.All', 'DelegatedPermissionGrant.ReadWrite.All' -NoWelcome
Get-MgContext | Select-Object Account, TenantId, Scopes
```

| Parámetro | Significado |
|---|---|
| `-TenantId` | Organización, por dominio o identificador |
| `-Scopes` | Permisos solo para esta preparación. Para el modo *Como aplicación* agrega `'AppRoleAssignment.ReadWrite.All'` |

Resultado esperado: tu cuenta, el identificador de la organización y esos permisos.

> **STOP & VERIFY:** confirma que `Account` y `TenantId` son de la organización correcta antes de seguir.

**11.2 Ensayo: resolver los permisos**

No cambia nada; solo busca cada permiso en Microsoft Graph.

```powershell
function Get-OneRingAccess {
    param([ValidateSet('Read', 'Write')][string]$Level = 'Read', [ValidateSet('User', 'Application')][string]$Mode = 'User')
    $Names = 'User.Read.All', 'Group.Read.All', 'Device.Read.All', 'Application.Read.All', 'AuditLog.Read.All', 'Reports.Read.All',
             'Policy.Read.All', 'RoleManagement.Read.Directory', 'Organization.Read.All', 'LicenseAssignment.Read.All'
    if ($Level -eq 'Write') {
        $Names += 'User.ReadWrite.All', 'User.DeleteRestore.All', 'User.EnableDisableAccount.All', 'User.RevokeSessions.All',
                  'User-PasswordProfile.ReadWrite.All', 'Group.ReadWrite.All', 'LicenseAssignment.ReadWrite.All'
    }
    $Url   = "/v1.0/servicePrincipals(appId='00000003-0000-0000-c000-000000000000')?`$select=id,appRoles,oauth2PermissionScopes"
    $Graph = Invoke-MgGraphRequest -Method GET -Uri $Url -OutputType PSObject
    $List  = $Mode -eq 'User' ? $Graph.oauth2PermissionScopes : $Graph.appRoles
    foreach ($Name in $Names) {
        $Found = $List | Where-Object value -eq $Name
        [pscustomobject]@{ Permission = $Name; Found = [bool]$Found; Type = $Mode -eq 'User' ? 'Scope' : 'Role'; Id = $Found.id; GraphId = $Graph.id }
    }
}
$Access = Get-OneRingAccess -Level Read -Mode User
$Access | Format-Table Permission, Found, Type
```

| Parámetro | Significado |
|---|---|
| `-Level` | `Read` solo consulta. `Write` agrega los permisos para cambiar usuarios, grupos y licencias |
| `-Mode` | `User`: cada quien entra con su cuenta (recomendado). `Application`: la app entra con un secreto propio |

```text
Permission         Found Type
----------         ----- ----
User.Read.All       True Scope
Group.Read.All      True Scope
```

> **STOP & VERIFY:** confirma que `($Access | Where-Object Found -eq $false).Count` es `0` antes de crear el registro.

**11.3 Crear el registro de aplicación**

```powershell
$Body = @{
    displayName            = 'OneRing Directory'
    signInAudience         = 'AzureADMyOrg'
    publicClient           = @{ redirectUris = @('http://localhost') }
    requiredResourceAccess = @(@{
        resourceAppId  = '00000003-0000-0000-c000-000000000000'
        resourceAccess = @($Access | ForEach-Object { @{ id = $_.Id; type = $_.Type } })
    })
} | ConvertTo-Json -Depth 6
$App = Invoke-MgGraphRequest -Method POST -Uri '/v1.0/applications' -Body $Body -ContentType 'application/json' -OutputType PSObject
$App | Select-Object displayName, appId, id
```

Resultado esperado: el nombre, `appId` (es el *Identificador de aplicación* que pide la app) e `id`. Todavía no tiene acceso a nada.

**11.4 Dar consentimiento**

> **STOP & VERIFY:** revisa la lista de `$Access` antes de ejecutar. Con `User` nadie obtiene más de lo que ya permiten sus roles. Con `Application` el secreto da por sí solo todos esos permisos sobre la organización completa.

Modo `User`:

```powershell
$Sp = Invoke-MgGraphRequest -Method POST -Uri '/v1.0/servicePrincipals' -Body (@{ appId = $App.appId } | ConvertTo-Json) -ContentType 'application/json' -OutputType PSObject
$Grant = @{ clientId = $Sp.id; consentType = 'AllPrincipals'; resourceId = $Access[0].GraphId; scope = $Access.Permission -join ' ' } | ConvertTo-Json
Invoke-MgGraphRequest -Method POST -Uri '/v1.0/oauth2PermissionGrants' -Body $Grant -ContentType 'application/json' -OutputType PSObject | Select-Object consentType, scope
```

Resultado esperado: `AllPrincipals` y la lista de permisos.

Modo `Application`, en lugar del anterior:

```powershell
$Sp = Invoke-MgGraphRequest -Method POST -Uri '/v1.0/servicePrincipals' -Body (@{ appId = $App.appId } | ConvertTo-Json) -ContentType 'application/json' -OutputType PSObject
foreach ($Item in $Access) {
    $Role = @{ principalId = $Sp.id; resourceId = $Item.GraphId; appRoleId = $Item.Id } | ConvertTo-Json
    Invoke-MgGraphRequest -Method POST -Uri "/v1.0/servicePrincipals/$($Item.GraphId)/appRoleAssignedTo" -Body $Role -ContentType 'application/json' | Out-Null
}
$Limit  = (Get-Date).AddDays(180).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
$Secret = Invoke-MgGraphRequest -Method POST -Uri "/v1.0/applications/$($App.id)/addPassword" -Body (@{ passwordCredential = @{ displayName = 'OneRing Directory'; endDateTime = $Limit } } | ConvertTo-Json) -ContentType 'application/json' -OutputType PSObject
$Secret | Select-Object displayName, endDateTime, secretText
```

Resultado esperado: `secretText`, que Microsoft muestra una sola vez y vence en 180 días. Pégalo en la app y no lo guardes en otro archivo. Si el primer comando responde que la aplicación no existe, espera unos segundos y repítelo.

**11.5 Conectar la app**

```powershell
[pscustomobject]@{ Organizacion = $Tenant; Aplicacion = $App.appId } | Format-List
Disconnect-MgGraph | Out-Null
```

En *Microsoft 365*, *Agregar organización*, copia esos dos valores, deja *Solo lectura* activado y pulsa *Guardar y entrar*. Resultado esperado: el navegador muestra que ya puedes cerrar la pestaña, y la app, la lista de usuarios.

> **STOP & VERIFY:** confirma que el número de usuarios y el dominio coinciden con el centro de administración antes de quitar *Solo lectura*. Para cambiar datos se necesitan los permisos `Write` y un rol, como *Administrador de usuarios*.

**11.6 Primer cambio**

Igual que en las fases 3 a 5: una cuenta de prueba, revisar, aplicar, comprobar y deshacer. No se deshacen los cambios de contraseña ni el cierre de sesiones. Lo sincronizado desde Active Directory aparece en *Sin cambios*, porque se cambia en el dominio local.

**11.7 Retirar el acceso**

> **STOP & VERIFY:** confirma que `$App.displayName` y `$App.appId` son los del registro que quieres quitar antes de ejecutar. Todas las personas que lo usan perderán el acceso.

```powershell
Connect-MgGraph -TenantId $Tenant -Scopes 'Application.ReadWrite.All' -NoWelcome
Invoke-MgGraphRequest -Method DELETE -Uri "/v1.0/applications/$($App.id)"
```

Resultado esperado: sin salida. Microsoft lo conserva 30 días entre las aplicaciones borradas.

Referencias: [permisos de Microsoft Graph](https://learn.microsoft.com/en-us/graph/permissions-reference), [crear una aplicación](https://learn.microsoft.com/en-us/graph/api/application-post-applications), [consentimiento delegado](https://learn.microsoft.com/en-us/graph/api/oauth2permissiongrant-post) y [permisos de aplicación](https://learn.microsoft.com/en-us/graph/api/serviceprincipal-post-approleassignedto).

## Fase 12. Funciones de Windows

Solo cuando la app corre en Windows. Los pasos con `Invoke-Command` o `Get-ADDomainController` necesitan permisos de administrador del dominio y el módulo ActiveDirectory.

**12.1 Entrar con tu sesión de Windows**

```powershell
$DC = 'dc01.empresa.local'
whoami /upn
klist get "ldap/$DC"
```

| Parámetro | Significado |
|---|---|
| `/upn` | Muestra la cuenta del dominio que abrió Windows |
| `get "ldap/$DC"` | Pide un boleto de Kerberos para ese controlador, por su nombre completo |

Resultado esperado: tu cuenta y un boleto cuyo `Server` empieza con `ldap/dc01.empresa.local`.

> **STOP & VERIFY:** confirma que `whoami /upn` es la cuenta con la que quieres administrar y que `klist` muestra el boleto antes de cambiar la conexión. Si `klist` falla, el dominio no reconoce ese nombre o esa cuenta.

En *Conexiones*, abre el dominio, elige *Entrar con*, *Mi sesión de Windows*, y pulsa *Probar conexión*. Resultado esperado: *Conexión correcta* con esa misma cuenta. Los servidores van por nombre completo, no por IP. Para usar otra cuenta, extrae el `.zip` de Windows en una carpeta que esa cuenta pueda leer y abre la app con ella:

```powershell
runas /user:EMPRESA\admin '"C:\Herramientas\OneRing Directory\OneRing Directory.exe"'
```

`/user` es la cuenta. Resultado esperado: pide su contraseña y abre la app con una bóveda propia de esa cuenta. Solo puede haber una copia abierta por cuenta.

**12.2 Leer una contraseña de Windows LAPS cifrada**

Abre el equipo y pulsa *Ver contraseña LAPS*. Resultado esperado: la contraseña actual, su fecha y las anteriores si el dominio las guarda. Cada consulta queda en la bitácora. Si dice que tu cuenta no puede descifrarla, no estás en el grupo que definió la directiva de LAPS (por defecto, *Administradores del dominio*).

**12.3 Ensayo: ver qué audita hoy cada controlador**

Los reportes *Quién cambió qué* leen el registro de seguridad de cada controlador, que solo contiene lo que la auditoría le pide guardar. Este paso no cambia nada. Los identificadores sirven en cualquier idioma.

```powershell
$Audit = [ordered]@{
    'Cuentas de usuario'      = '{0CCE9235-69AE-11D9-BED3-505054503030}'
    'Cuentas de equipo'       = '{0CCE9236-69AE-11D9-BED3-505054503030}'
    'Grupos de seguridad'     = '{0CCE9237-69AE-11D9-BED3-505054503030}'
    'Cambios del directorio'  = '{0CCE923C-69AE-11D9-BED3-505054503030}'
    'Autenticación Kerberos'  = '{0CCE9242-69AE-11D9-BED3-505054503030}'
    'Inicio de sesión'        = '{0CCE9215-69AE-11D9-BED3-505054503030}'
}
$Controllers = (Get-ADDomainController -Filter *).HostName
$Before = foreach ($Server in $Controllers) {
    Invoke-Command -ComputerName $Server -ArgumentList $Audit -ScriptBlock {
        param($Audit)
        $Log = Get-WinEvent -ListLog Security
        foreach ($Name in $Audit.Keys) {
            $Row = auditpol /get "/subcategory:$($Audit[$Name])" /r | Where-Object { $_ } | ConvertFrom-Csv
            [pscustomobject]@{ Controlador = $env:COMPUTERNAME; Auditoria = $Name; Estado = @($Row.PSObject.Properties)[4].Value; RegistroMB = [int]($Log.MaximumSizeInBytes / 1MB) }
        }
    }
}
$Before | Format-Table Controlador, Auditoria, Estado, RegistroMB
```

| Parámetro | Significado |
|---|---|
| `-ComputerName` | Controlador donde se consulta |
| `-ArgumentList` | Envía la lista de auditorías al controlador |
| `/subcategory` | Subcategoría de auditoría, por identificador |
| `/r` | Responde en CSV |

```text
Controlador Auditoria              Estado               RegistroMB
----------- ---------              ------               ----------
DC01        Cuentas de usuario     Success                     128
DC01        Cambios del directorio No Auditing                 128
```

> **STOP & VERIFY:** confirma que aparecen todos tus controladores y guarda `$Before | Export-Csv ./auditoria-antes.csv` antes de seguir: es lo que necesitas para volver atrás.

**12.4 Encender la auditoría en un controlador**

Empieza por uno. En producción, lo correcto es ponerlo después en la directiva de grupo de los controladores (*Configuración de directiva de auditoría avanzada*), porque una directiva puede sobrescribir este cambio.

```powershell
$Server = $Controllers[0]
Invoke-Command -ComputerName $Server -ArgumentList $Audit -ScriptBlock {
    param($Audit)
    foreach ($Id in $Audit.Values) { auditpol /set "/subcategory:$Id" /success:enable /failure:enable }
}
```

`/success:enable` guarda lo que se logró y `/failure:enable` lo que falló. Resultado esperado: seis veces *The command was successfully executed*.

> **STOP & VERIFY:** repite 12.3 y confirma que `$Server` muestra *Success and Failure* en las seis y que `RegistroMB` alcanza para tu volumen antes de repetirlo en los demás. Un registro lleno borra primero lo más antiguo; la app avisa hasta qué fecha llega.

**12.5 Pedir que se guarden los cambios de cada atributo**

Sin esto verás quién cambió cuentas y grupos, pero no el valor anterior y el nuevo de cada atributo. Primero solo se prepara y se muestra:

```powershell
if (-not (Test-Path AD:)) { New-PSDrive -Name AD -PSProvider ActiveDirectory -Root '' -Server $Controllers[0] | Out-Null }
$Root = "AD:\$((Get-ADDomain).DistinguishedName)"
$Acl  = Get-Acl -Path $Root -Audit
$Rule = [DirectoryServices.ActiveDirectoryAuditRule]::new(
    [Security.Principal.SecurityIdentifier]'S-1-1-0',
    'CreateChild, DeleteChild, Delete, DeleteTree, WriteProperty, WriteDacl, WriteOwner',
    'Success', [DirectoryServices.ActiveDirectorySecurityInheritance]::All)
$Acl.AddAuditRule($Rule)
$Acl.Sddl.Length; $Rule | Format-List IdentityReference, ActiveDirectoryRights, AuditFlags
```

| Parámetro | Significado |
|---|---|
| `-Audit` | Trae también las reglas de auditoría |
| `'S-1-1-0'` | *Todos*: se registra a cualquiera que haga el cambio |
| `'Success'` | Solo lo que sí se aplicó |

> **STOP & VERIFY:** confirma que `$Root` es tu dominio y que la regla dice `Success` antes de aplicarla. No da ni quita permisos: solo registra.

```powershell
Set-Acl -Path $Root -AclObject $Acl
```

Resultado esperado: sin salida.

**12.6 Comprobar**

Cambia el puesto de una cuenta de prueba con cualquier herramienta, espera un minuto y ejecuta *Quién cambió cada atributo* con 1 día. La espera hace falta porque el directorio anota los cambios de atributos unos segundos después de hacerlos. Resultado esperado: una fila con tu cuenta y `title: Anterior → Nuevo`. Quien lee necesita estar en *Lectores del registro de eventos* (`S-1-5-32-573`) o ser administrador, y el firewall de los controladores debe permitir la administración remota del registro de eventos.

**12.7 Volver atrás**

> **STOP & VERIFY:** confirma que `auditoria-antes.csv` tiene el estado anterior de `$Server` antes de apagar algo. Quizá otra herramienta, como un SIEM, usa esas auditorías.

```powershell
$Acl = Get-Acl -Path $Root -Audit
$Acl.RemoveAuditRuleSpecific($Rule)
Set-Acl -Path $Root -AclObject $Acl
```

Para cada subcategoría que antes estaba apagada, en `$Server`: `auditpol /set "/subcategory:<identificador>" /success:disable /failure:disable`.

Referencias: [qué auditar en los controladores](https://learn.microsoft.com/en-us/defender-for-identity/deploy/configure-windows-event-collection).

## Fase 13. Reportes por correo

**13.1 Comprobar el servidor SMTP**

```powershell
$Smtp = 'smtp.empresa.com'; $Port = 587
$Tcp  = [Net.Sockets.TcpClient]::new($Smtp, $Port)
$Read = [IO.StreamReader]::new($Tcp.GetStream()); $Write = [IO.StreamWriter]::new($Tcp.GetStream()); $Write.AutoFlush = $true; $Write.NewLine = "`r`n"
$Read.ReadLine(); $Write.WriteLine('EHLO onering')
do { $Line = $Read.ReadLine(); $Line } while ($Line -like '250-*')
$Write.WriteLine('QUIT'); $Tcp.Dispose()
```

| Variable | Significado |
|---|---|
| `$Smtp` | Servidor de salida |
| `$Port` | 587 para STARTTLS. En el 465 este comando no responde, porque cifra desde el inicio |

```text
220 smtp.empresa.com ESMTP
250-smtp.empresa.com
250-STARTTLS
250 SIZE 36700160
```

> **STOP & VERIFY:** confirma que aparece `STARTTLS` antes de escribir una contraseña en la app. `SIZE` es el mayor mensaje que acepta, en bytes.

**13.2 O enviar con Microsoft 365**

Microsoft está retirando el usuario y contraseña de SMTP en Exchange Online ([calendario](https://techcommunity.microsoft.com/blog/Exchange/updated-exchange-online-smtp-auth-basic-authentication-deprecation-timeline/4489835)), así que con Microsoft 365 conviene esta opción. Usa la organización de la fase 11 con un permiso más. Con las sesiones de 11.1 y la función de 11.2:

```powershell
$AppId = '<Identificador de aplicación>'
$Sp    = Invoke-MgGraphRequest -Method GET -Uri "/v1.0/servicePrincipals(appId='$AppId')?`$select=id,displayName" -OutputType PSObject
$Graph = Invoke-MgGraphRequest -Method GET -Uri "/v1.0/servicePrincipals(appId='00000003-0000-0000-c000-000000000000')?`$select=id" -OutputType PSObject
$Grant = (Invoke-MgGraphRequest -Method GET -Uri "/v1.0/servicePrincipals/$($Sp.id)/oauth2PermissionGrants" -OutputType PSObject).value | Where-Object resourceId -eq $Graph.id
[pscustomobject]@{ App = $Sp.displayName; Grant = $Grant.id; Scope = $Grant.scope } | Format-List
```

> **STOP & VERIFY:** confirma que `App` es *OneRing Directory* y que `Scope` es la lista que ya tenías antes de agregarle el permiso.

```powershell
$Body = @{ scope = "$($Grant.scope) Mail.Send".Trim() } | ConvertTo-Json
Invoke-MgGraphRequest -Method PATCH -Uri "/v1.0/oauth2PermissionGrants/$($Grant.id)" -Body $Body -ContentType 'application/json'
```

Resultado esperado: sin salida. En la app, vuelve a entrar en la organización para que tome el permiso. Una organización conectada *Como aplicación* necesita `Mail.Send` como permiso de aplicación, que permite enviar desde **cualquier** buzón: limítalo a uno con [RBAC para aplicaciones de Exchange](https://learn.microsoft.com/Exchange/permissions-exo/application-rbac).

**13.3 Configurar y probar**

En *Ajustes*, *Correo*, elige *Servidor SMTP* o *Microsoft 365*, guarda y pulsa *Enviar prueba* a tu propia dirección. Resultado esperado: *Prueba enviada* y un mensaje titulado *Prueba de OneRing Directory*.

> **STOP & VERIFY:** confirma que la prueba llegó, y no a correo no deseado, antes de programar envíos a otras personas.

**13.4 Programar el envío**

En *Programados*, escribe los destinatarios. Con carpeta, puedes mandar solo el resumen y dejar ahí los archivos; sin carpeta, van adjuntos. Los reportes llevan datos personales: envíalos solo a quien deba verlos. Pulsa *Ejecutar ahora* y revisa el correo. El `manifest.json` adjunto trae las huellas de la fase 6:

```json
{
  "tool": "OneRing Directory",
  "title": "Revisión mensual",
  "reports": [{ "id": "who-groups", "title": "Quién cambió grupos (30 días)", "rows": 12, "note": null }],
  "errors": [],
  "files": [{ "name": "Revision_mensual.xlsx", "bytes": 18230, "sha256": "9f2c…" }]
}
```

Si el correo falla, los archivos de la carpeta se conservan y la programación muestra el motivo.

## Fase 14. Preparar y comprobar el código

**14.1 Preparar**

```powershell
git clone https://github.com/isramorante-balrog/OneRing-Directory.git
Set-Location OneRing-Directory
node --version
npm ci
```

Resultado esperado: `v24` o superior, y `added ... packages` sin `npm error`. Para abrirla sin tocar tu bóveda real:

```powershell
$env:ORD_DATA_DIR = Join-Path ([IO.Path]::GetTempPath()) 'ord-dev'
npm start
```

**14.2 Comprobar**

```powershell
npm run check
$LASTEXITCODE
npm run build
npm run test:browser # necesita Google Chrome; en Linux sin pantalla: xvfb-run -a npm run test:browser
$LASTEXITCODE
npm run test:cloud   # Microsoft 365 y aprobaciones, contra un servicio simulado
$LASTEXITCODE
```

Resultado esperado: `Test Files 9 passed`, 46 pruebas aprobadas y una omitida, líneas `ok` en cada prueba de la interfaz, ninguna `FAIL`, y `0` las tres veces. El laboratorio con dominios reales está en [CONTRIBUTING.md](../CONTRIBUTING.md).

> **STOP & VERIFY:** confirma que los tres `$LASTEXITCODE` son `0` antes de empaquetar.

**14.3 Empaquetar en tu equipo**

```powershell
npm run dist
$Exe = Get-Item 'release/win-unpacked/OneRing Directory.exe'
npm run test:packaged -- $Exe.FullName
```

`npm run dist` usa `--publish never`, así que nunca sube nada. En Linux el ejecutable es `release/linux-unpacked/onering-directory`. Resultado esperado: cuatro líneas `ok`.

**14.4 Ensayo en los tres sistemas**

```powershell
$Repo = 'isramorante-balrog/OneRing-Directory'
gh workflow run release.yml --repo $Repo --ref main
Start-Sleep -Seconds 10
$RunId = gh run list --repo $Repo --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId'
gh run watch $RunId --repo $Repo --exit-status
```

| Parámetro | Significado |
|---|---|
| `--ref` | Rama que se construye. Desde una rama se construye y prueba, pero no se publica |
| `--workflow`, `--limit` | Localizan la ejecución que acabas de lanzar |
| `--exit-status` | Devuelve error si la ejecución falla |

Resultado esperado: `windows`, `linux` y `macos` en verde, y los dos `publish` omitidos.

## Fase 15. Publicar una versión

**15.1 Notas y número de versión**

Agrega a `CHANGELOG.md` una sección `## 1.2.1`; de ahí salen las notas de la versión. Sin ella, la publicación se detiene. Compruébalo con `node scripts/release-notes.mjs 1.2.1`, que debe mostrar ese texto.

```powershell
$Version = '1.2.1'
npm version $Version --no-git-tag-version
git add package.json package-lock.json CHANGELOG.md
git commit -m "Version $Version"
git push origin main
```

`--no-git-tag-version` cambia los archivos sin crear la etiqueta, para que publicar siga siendo un paso aparte.

> **STOP & VERIFY:** confirma que el flujo *CI* de ese commit está en verde (`gh run list --repo $Repo --limit 3`) y que `$Version` coincide con `package.json` antes de crear la etiqueta.

**15.2 Publicar**

```powershell
git tag "v$Version"
git push origin "v$Version"
```

También puedes hacerlo desde la web: *Releases*, *Draft a new release*, escribe la etiqueta y pulsa *Publish release*. En ambos casos GitHub tarda unos 10 minutos en construir, probar y adjuntar los instaladores; si falla una prueba de Windows o Linux no adjunta ninguno.

Windows y Linux se publican sin esperar a macOS. Si GitHub no tiene una máquina macOS libre, cancela esa parte. Puedes relanzarla con `gh run rerun $RunId --failed --repo $Repo`, o adjuntar los instaladores de un ensayo (14.4) que haya pasado en ese mismo commit:

```powershell
gh workflow run attach.yml --repo $Repo -f tag="v$Version" -f run=$RunId
```

`tag` es la versión ya publicada y `run` el número del ensayo. Si el commit no coincide, el flujo se detiene sin subir nada.

**15.3 Verificar**

```powershell
gh release view "v$Version" --repo $Repo --json tagName,isDraft,assets --jq '{tag:.tagName, draft:.isDraft, files:[.assets[].name]}'
```

Resultado esperado, con siete instaladores y la lista de huellas:

```json
{
  "tag": "v1.2.1",
  "draft": false,
  "files": [
    "OneRing-Directory-1.2.1-linux-amd64.deb",
    "OneRing-Directory-1.2.1-linux-x86_64.AppImage",
    "OneRing-Directory-1.2.1-mac-arm64.dmg",
    "OneRing-Directory-1.2.1-mac-x64.dmg",
    "OneRing-Directory-1.2.1-win-arm64.exe",
    "OneRing-Directory-1.2.1-win-x64.exe",
    "OneRing-Directory-1.2.1-win-x64.zip",
    "SHA256SUMS.txt"
  ]
}
```

## Fase 16. Retirar una versión

Primero ocúltala, que se puede deshacer:

```powershell
gh release edit "v$Version" --repo $Repo --draft=true
```

`--draft=true` la quita de la vista pública sin borrar nada; `--draft=false` la devuelve.

> **STOP & VERIFY:** confirma con `gh release view "v$Version" --repo $Repo` que es la versión correcta y que tienes copia de sus archivos antes de borrarla. Este paso no se puede deshacer.

```powershell
gh release delete "v$Version" --repo $Repo --cleanup-tag
```

`--cleanup-tag` borra también la etiqueta. El comando pide confirmación; no agregues `--yes`.

## Mapa de módulos

| Módulo | Función | Cómo comprobarlo |
|---|---|---|
| `src/main/vault.ts` | Cifrado y bloqueo de la bóveda | `npx vitest run test/unit/vault.test.ts` |
| `src/main/ldap/` | Protocolo LDAP, filtros y NTLM | `npx vitest run test/unit/ldap.test.ts test/unit/wire.test.ts` |
| `src/main/sql.ts`, `ldif.ts`, `export.ts` | Consola y archivos | `npx vitest run test/unit/tools.test.ts` |
| `src/main/plans.ts`, `audit.ts` | Revisión, aplicación, deshacer y bitácora | `npm run test:lab`; volumen: `npx tsx test/lab/speed.ts 50000` |
| `src/main/reports/`, `health.ts` | Reportes y revisión de seguridad | `npm run test:lab` |
| `src/main/ad/sd.ts` | Permisos y delegación | `npm run test:lab` |
| `src/main/approvals.ts`, `src/main/cloud/` | Aprobaciones y Microsoft 365 | `npx vitest run test/unit/cloud.test.ts` y `npm run test:cloud` |
| `src/main/win/`, `logs.ts`, `laps.ts` | Sesión de Windows, registro de seguridad y LAPS | En Windows: `npx vitest run test/unit/win.test.ts`; contra un dominio: flujo *Windows Server* |
| `src/main/mail.ts` | Correo | `npx vitest run test/unit/mail.test.ts` |
| `src/main/pwsh.ts` | PowerShell | `npm run test:e2e` |
| `src/main/web.ts`, `src/renderer/browser.ts` | Acceso desde el navegador | `npm run test:browser` |
| `src/main/updates.ts` | Buscar e instalar versiones nuevas | `npx vitest run test/unit/updates.test.ts` y `npm run test:update` |
| `electron-builder.yml` | Instaladores | `npm run test:packaged` |
