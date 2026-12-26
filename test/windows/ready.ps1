# Runs at every start. When the directory answers, it adds what the tests need and leaves a mark for the host.
Start-Transcript C:\OEM\ready.log
for ($i = 0; $i -lt 120; $i++) { try { $Domain = Get-ADDomain -ErrorAction Stop; break } catch { Start-Sleep 5 } }
$Name = "$env:COMPUTERNAME.rivendell.test"
if (-not (Get-ChildItem Cert:\LocalMachine\My | Where-Object Subject -eq "CN=$Name")) {
    $Cert = New-SelfSignedCertificate -Subject "CN=$Name" -DnsName $Name -CertStoreLocation Cert:\LocalMachine\My -KeySpec KeyExchange -Provider 'Microsoft RSA SChannel Cryptographic Provider'
    Export-Certificate -Cert $Cert -FilePath C:\OEM\dc.cer | Out-Null
    Import-Certificate -FilePath C:\OEM\dc.cer -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
}
Enable-ADOptionalFeature 'Recycle Bin Feature' -Scope ForestOrConfigurationSet -Target rivendell.test -Confirm:$false
Set-ADDefaultDomainPasswordPolicy -Identity rivendell.test -LockoutThreshold 0
# Every sign-in over TLS has to prove which certificate it saw.
Set-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Services\NTDS\Parameters LdapEnforceChannelBinding 2 -Type DWord
Set-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Services\NTDS\Parameters LDAPServerIntegrity 2 -Type DWord
Restart-Service NTDS -Force
Start-Sleep 20
"$Name $((Get-CimInstance Win32_OperatingSystem).Caption) $((Get-CimInstance Win32_OperatingSystem).Version)"
Stop-Transcript
for ($i = 0; $i -lt 30; $i++) { try { Copy-Item C:\OEM\ready.log \\host.lan\Data\ -ErrorAction Stop; Set-Content \\host.lan\Data\name.txt $Name -Encoding ascii; break } catch { Start-Sleep 5 } }

# Second part: what only Windows can do, tried from inside as the administrator of the domain.
Start-Transcript C:\OEM\inside-setup.log
Set-ItemProperty HKLM:\SYSTEM\CurrentControlSet\Control\Lsa SCENoApplyLegacyAuditPolicy 1 -Type DWord
# User accounts, security groups, computer accounts, directory changes, sign-in and Kerberos, by identifier because names are translated.
foreach ($Id in '0CCE9235', '0CCE9237', '0CCE9236', '0CCE923C', '0CCE9215', '0CCE9242') { auditpol /set "/subcategory:{$Id-69AE-11D9-BED3-505054503030}" /success:enable /failure:enable }
Import-Module ActiveDirectory
# The drive is not there when the module loaded before the directory answered.
if (-not (Test-Path AD:)) { New-PSDrive -Name AD -PSProvider ActiveDirectory -Root '' -Server localhost | Out-Null }
$Acl = Get-Acl 'AD:\DC=rivendell,DC=test' -Audit
$Everyone = [Security.Principal.SecurityIdentifier]'S-1-1-0'
$Acl.AddAuditRule([DirectoryServices.ActiveDirectoryAuditRule]::new($Everyone, 'CreateChild, DeleteChild, Delete, DeleteTree, WriteProperty, WriteDacl, WriteOwner', 'Success', [DirectoryServices.ActiveDirectorySecurityInheritance]::All))
Set-Acl 'AD:\DC=rivendell,DC=test' $Acl
# The directory carries the rule down on its own time.
for ($i = 0; $i -lt 60 -and -not ((Get-Acl 'AD:\CN=Users,DC=rivendell,DC=test' -Audit).Audit | Where-Object { $_.IsInherited -and $_.ActiveDirectoryRights -match 'WriteProperty' }); $i++) { Start-Sleep 3 }
"Waited $($i * 3) seconds for the audit rule"
Add-KdsRootKey -EffectiveTime (Get-Date).AddHours(-10)
$Work = {
    Start-Transcript C:\OEM\laps.log
    if (Get-Command Update-LapsADSchema -ErrorAction SilentlyContinue) {
        Update-LapsADSchema -Confirm:$false
        Set-LapsADComputerSelfPermission -Identity 'OU=Domain Controllers,DC=rivendell,DC=test'
        $Key = 'HKLM:\SOFTWARE\Microsoft\Policies\LAPS'
        New-Item $Key -Force | Out-Null
        foreach ($Name in 'ADPasswordEncryptionEnabled', 'ADBackupDSRMPassword') { Set-ItemProperty $Key $Name 1 -Type DWord }
        Set-ItemProperty $Key BackupDirectory 2 -Type DWord
        Invoke-LapsPolicyProcessing -Verbose
        Get-WinEvent -LogName Microsoft-Windows-LAPS/Operational -MaxEvents 12 | Format-List Id, Message
    }
    Stop-Transcript
    & C:\OEM\node.exe C:\OEM\inside.cjs *> C:\OEM\inside.log
}
Set-Content C:\OEM\inside.ps1 $Work.ToString()
for ($i = 0; $i -lt 60; $i++) { try { Copy-Item \\host.lan\Data\node.exe, \\host.lan\Data\inside.cjs C:\OEM\ -ErrorAction Stop; break } catch { Start-Sleep 5 } }
$Action = New-ScheduledTaskAction -Execute powershell.exe -Argument '-NoProfile -ExecutionPolicy Bypass -File C:\OEM\inside.ps1'
Register-ScheduledTask -TaskName OneRingInside -Action $Action -User RIVENDELL\Administrator -Password 'Anillo-Unico-1' -RunLevel Highest | Out-Null
Start-ScheduledTask OneRingInside
Start-Sleep 5
for ($i = 0; $i -lt 120 -and (Get-ScheduledTask OneRingInside).State -eq 'Running'; $i++) { Start-Sleep 5 }
Get-ScheduledTaskInfo OneRingInside | Format-List LastTaskResult
Stop-Transcript
# Windows PowerShell writes UTF-16, and the last file is the mark for the host.
Copy-Item C:\OEM\inside-setup.log, C:\OEM\laps.log \\host.lan\Data\ -ErrorAction SilentlyContinue
Get-Content C:\OEM\inside.log | Set-Content \\host.lan\Data\inside.log -Encoding UTF8
