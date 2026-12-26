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
| [9](#fase-9-preparar-y-comprobar-el-código) | Preparar y comprobar el código | No |
| [10](#fase-10-publicar-una-versión) | Publicar una versión | **Sí** |
| [11](#fase-11-retirar-una-versión) | Retirar una versión | **Sí, borra** |

Para usar la aplicación bastan las fases 1 a 8. La versión 1.0.0 se probó contra Samba AD y OpenLDAP, no contra Windows Server: haz las fases 2 a 5 primero en un dominio de pruebas.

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
$Tag    = 'v1.0.0'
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
| `$Port` | 636 es LDAPS; 389 es StartTLS o NTLM sellado |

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
4. Para repetirlo solo, usa *Programar*. Corre con la app abierta o en segundo plano y la bóveda abierta. Si el equipo estaba apagado, corre al volver a abrir.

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

## Fase 9. Preparar y comprobar el código

**9.1 Preparar**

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

**9.2 Comprobar**

```powershell
npm run check
$LASTEXITCODE
npm run build
npm run test:browser # necesita Google Chrome; en Linux sin pantalla: xvfb-run -a npm run test:browser
$LASTEXITCODE
```

Resultado esperado: `Test Files 5 passed`, `Tests 31 passed`, diez líneas `ok`, ninguna `FAIL`, y `0` las dos veces. El laboratorio con dominios reales está en [CONTRIBUTING.md](../CONTRIBUTING.md).

> **STOP & VERIFY:** confirma que los dos `$LASTEXITCODE` son `0` antes de empaquetar.

**9.3 Empaquetar en tu equipo**

```powershell
npm run dist
$Exe = Get-Item 'release/win-unpacked/OneRing Directory.exe'
npm run test:packaged -- $Exe.FullName
```

`npm run dist` usa `--publish never`, así que nunca sube nada. En Linux el ejecutable es `release/linux-unpacked/onering-directory`. Resultado esperado: cuatro líneas `ok`.

**9.4 Ensayo en los tres sistemas**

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

## Fase 10. Publicar una versión

**10.1 Notas y número de versión**

Agrega a `CHANGELOG.md` una sección `## 1.0.1`; de ahí salen las notas de la versión. Sin ella, la publicación se detiene. Compruébalo con `node scripts/release-notes.mjs 1.0.1`, que debe mostrar ese texto.

```powershell
$Version = '1.0.1'
npm version $Version --no-git-tag-version
git add package.json package-lock.json CHANGELOG.md
git commit -m "Version $Version"
git push origin main
```

`--no-git-tag-version` cambia los archivos sin crear la etiqueta, para que publicar siga siendo un paso aparte.

> **STOP & VERIFY:** confirma que el flujo *CI* de ese commit está en verde (`gh run list --repo $Repo --limit 3`) y que `$Version` coincide con `package.json` antes de crear la etiqueta.

**10.2 Publicar**

```powershell
git tag "v$Version"
git push origin "v$Version"
```

También puedes hacerlo desde la web: *Releases*, *Draft a new release*, escribe la etiqueta y pulsa *Publish release*. En ambos casos GitHub tarda unos 10 minutos en construir, probar y adjuntar los instaladores; si falla una prueba de Windows o Linux no adjunta ninguno.

Windows y Linux se publican sin esperar a macOS. Si GitHub no tiene una máquina macOS libre, cancela esa parte. Puedes relanzarla con `gh run rerun $RunId --failed --repo $Repo`, o adjuntar los instaladores de un ensayo (9.4) que haya pasado en ese mismo commit:

```powershell
gh workflow run attach.yml --repo $Repo -f tag="v$Version" -f run=$RunId
```

`tag` es la versión ya publicada y `run` el número del ensayo. Si el commit no coincide, el flujo se detiene sin subir nada.

**10.3 Verificar**

```powershell
gh release view "v$Version" --repo $Repo --json tagName,isDraft,assets --jq '{tag:.tagName, draft:.isDraft, files:[.assets[].name]}'
```

Resultado esperado, con siete instaladores y la lista de huellas:

```json
{
  "tag": "v1.0.1",
  "draft": false,
  "files": [
    "OneRing-Directory-1.0.1-linux-amd64.deb",
    "OneRing-Directory-1.0.1-linux-x86_64.AppImage",
    "OneRing-Directory-1.0.1-mac-arm64.dmg",
    "OneRing-Directory-1.0.1-mac-x64.dmg",
    "OneRing-Directory-1.0.1-win-arm64.exe",
    "OneRing-Directory-1.0.1-win-x64.exe",
    "OneRing-Directory-1.0.1-win-x64.zip",
    "SHA256SUMS.txt"
  ]
}
```

## Fase 11. Retirar una versión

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
| `src/main/pwsh.ts` | PowerShell | `npm run test:e2e` |
| `src/main/web.ts`, `src/renderer/browser.ts` | Acceso desde el navegador | `npm run test:browser` |
| `src/main/updates.ts` | Buscar e instalar versiones nuevas | `npx vitest run test/unit/updates.test.ts` y `npm run test:update` |
| `electron-builder.yml` | Instaladores | `npm run test:packaged` |
