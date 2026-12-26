# Runs once inside a fresh Windows Server used only for tests: turns it into the domain controller of rivendell.test.
$ErrorActionPreference = 'Stop'
Start-Transcript C:\OEM\setup.log
$Password = 'Anillo-Unico-1'
Set-NetFirewallProfile -All -Enabled False
net user Administrator $Password /active:yes
Install-WindowsFeature AD-Domain-Services, RSAT-AD-PowerShell | Out-String
$Run = New-ScheduledTaskAction -Execute powershell.exe -Argument '-NoProfile -ExecutionPolicy Bypass -File C:\OEM\ready.ps1'
Register-ScheduledTask -TaskName OneRingLab -Action $Run -Trigger (New-ScheduledTaskTrigger -AtStartup) -User SYSTEM -RunLevel Highest | Out-Null
Stop-Transcript
Copy-Item C:\OEM\setup.log \\host.lan\Data\ -ErrorAction SilentlyContinue
Install-ADDSForest -DomainName rivendell.test -DomainNetbiosName RIVENDELL -InstallDns -Force -SafeModeAdministratorPassword (ConvertTo-SecureString $Password -AsPlainText -Force)
