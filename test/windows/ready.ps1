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
Restart-Service NTDS -Force
Start-Sleep 20
"$Name $((Get-CimInstance Win32_OperatingSystem).Caption) $((Get-CimInstance Win32_OperatingSystem).Version)"
Stop-Transcript
for ($i = 0; $i -lt 30; $i++) { try { Copy-Item C:\OEM\ready.log \\host.lan\Data\ -ErrorAction Stop; Set-Content \\host.lan\Data\name.txt $Name -Encoding ascii; break } catch { Start-Sleep 5 } }
