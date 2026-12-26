<p align="center"><img src="build/icon.png" width="96" alt=""></p>
<h1 align="center">OneRing Directory</h1>
<p align="center">Manage all your Active Directory domains, LDAP directories and Microsoft 365 organizations from one window. Free and open source.<br><a href="README.md">Español</a> · <a href="https://github.com/isramorante-balrog/OneRing-Directory/releases/latest">Download</a> · <a href="docs/RUNBOOK.md">Runbook (Spanish)</a> · <a href="SECURITY.md">Security</a></p>

![Home with three domains connected at once](docs/img/inicio.png)

## What it does

| | |
|---|---|
| **Many domains** | Unlimited connections, open at the same time. Searches, reports and queries across all of them. Finds controllers through DNS and moves to the next one if one fails |
| **Daily work** | Unlock, reset passwords, create, move, rename, offboard, groups, expiry dates, templates, recycle bin, LAPS and BitLocker keys |
| **Microsoft 365** | Entra ID users, groups, licenses, devices, administrators and audit log, with the same preview and undo |
| **Delegation** | Give or remove permissions per folder, such as resetting passwords. Active Directory itself enforces them |
| **Approvals** | One person prepares the change and another reviews it and applies it with their own account, through a shared folder and without a server |
| **Large operations** | Select thousands of objects or import a CSV. See each value before and after, set the pace, pause, stop, retry and undo |
| **Reports** | 236 built in, 46 of them for Microsoft 365, your own from any query, summary by column, scheduling, and Excel, CSV, JSON, HTML and PDF output |
| **Audit** | Packs by standard or industry in one ZIP, with the SHA-256 of every file |
| **Security** | Check for known Active Directory weaknesses, with a score, an explanation and the affected objects |
| **Console** | LDAP filters with a builder, SQL, LDIF, and PowerShell with `-WhatIf` simulation on by default |
| **Change log** | Every change made with the app is chained to the previous one, and every operation leaves a JSON manifest |
| **Browser** | The same interface in your browser, at a fixed local address, with a button to go back and forth |
| **Vault** | AES-256-GCM with a master password or the system keychain, automatic lock and encrypted backup |

Runs on Windows, macOS and Linux, in Spanish and English. No account, telemetry, ads or paid tier. Apart from the servers you add, the only thing it checks by itself is whether GitHub has a new version, and you can turn that off.

![Preview of 103 changes with the old and new value](docs/img/cambios.png)

## Microsoft 365 and Entra ID

![Users of a Microsoft 365 organization and one person's record](docs/img/nube.png)

You sign in with your account and second factor on the Microsoft page, and can only do what your roles allow. It uses an app registration in **your** organization; the [runbook](docs/RUNBOOK.md#fase-11-microsoft-365-y-entra-id) has the script that creates it. You can start read-only.

## Approvals

![A request waiting for review, with the old and new value](docs/img/aprobaciones.png)

Every request is signed and an altered one is refused. The approver sees the preview worked out again with current data. The approval requirement is applied by this app: so that nobody goes around it with another tool, give requesters an account without write permission.

## Reports by standard and industry

SOX 95, PCI DSS 4.0 83, ISO/IEC 27001:2022 95, FDA 21 CFR Part 11 54, HIPAA 40, GDPR 20, NIST 800-53 and CIS 121, banking 118, pharma 51, education 32. These include the ones for Microsoft 365, which appear once you add an organization. One report can be in several packs. The selection comes from the standards and from the reports that commercial products publish, not from inside knowledge of any company. **They support an audit; they do not certify compliance.**

Sources: [ADManager Plus SOX reports](https://www.manageengine.com/products/ad-manager/windows-active-directory-sox-compliance-reports-list.html), [Lepide top 10 AD audit reports](https://www.lepide.com/whitepaper/top-10-ad-audit-reports.pdf), [Purple Knight indicators](https://semperis.com/purple-knight/security-indicators/), [PCI DSS 8](https://learn.microsoft.com/en-us/entra/standards/pci-requirement-8), [21 CFR Part 11](https://www.ecfr.gov/current/title-21/chapter-I/subchapter-A/part-11/) and [CNBV Annex 72](https://tenable.com/sc-dashboards/cnbv-user-and-access-management).

![An SQL query translated to an LDAP filter](docs/img/consola.png)

## From the browser

Press **Use in the browser** in the top bar and confirm. Bookmark `http://127.0.0.1:7346/` to go straight in. It only answers this computer and the browsers you approve, while the app is open or in the background.

## Install

Download your system's file from [Releases](https://github.com/isramorante-balrog/OneRing-Directory/releases/latest): `.exe` or portable `.zip` for Windows, `.dmg` for macOS, `.deb` or `.AppImage` for Linux. The installers are **not signed**, so the system will warn you the first time. Compare the file with `SHA256SUMS.txt` before you continue. The app looks for new versions and installs them when you approve. See [CHANGELOG.md](CHANGELOG.md).

## Against the market

Features published by each vendor, checked in December 2026.

| Product | What it inspired | What they have and this does not |
|---|---|---|
| [ADManager Plus](https://www.manageengine.com/products/ad-manager/features.html) | Bulk changes, CSV, templates, compliance and scheduled reports | Full Exchange, Teams and SharePoint management, multi-level approval workflows, a web portal for technicians |
| [Adaxes](https://www.adaxes.com/info/features) | Naming patterns, one-step offboarding, browser use | Multi-user portal, self-service, automatic rules |
| [LDAP Administrator](https://ldapadministrator.com/features.htm) | SQL over LDAP, LDIF, schema, several servers | A wider range of tested directories |

## Tested volume

In a Linux container, against an in-memory LDAP server with 100,000 people on the same machine: listing all of them took 6.7 s, filtering 0.3 s, exporting to Excel 0.4 s, preparing 50,000 changes 2.3 s and applying them 1.0 s. A real network and controller will be slower. Creating 2,260 users with passwords on a Samba AD controller took about 56 seconds.

## What it does not do yet

- **It has not been tested in a real company domain.** The automatic engine tests pass against Windows Server 2022 and 2025, Samba AD and OpenLDAP, with one controller per domain. Start with a *read-only* connection and [report what fails](https://github.com/isramorante-balrog/OneRing-Directory/issues).
- **Microsoft 365 has only been tested against a simulated service** built from the Microsoft Graph documentation, not against a real organization. Start read-only.
- In Microsoft 365 it manages users, groups and licenses. Devices, applications and policies are view only. It does not manage mailboxes, Teams or SharePoint.
- There is no self-service portal. Approvals take one approver and do not accept changes that carry passwords.
- It asks for a user name and password. It does not use Kerberos or the current Windows session. The sealed mode on port 389 uses NTLMv2; if your domain blocks it, use LDAPS or StartTLS.
- It shows what changed and when, not who did it outside the app: that is in the controllers' security log.
- It does not send reports by email; it saves them to the folder you choose.
- It does not decrypt encrypted Windows LAPS passwords.
- What you run in PowerShell has no preview or undo and is not in the change log.

## Development

`npm ci`, `npm start`, `npm run check`, `npm run test:browser`, `npm run test:cloud`, `npm run dist`. See [CONTRIBUTING.md](CONTRIBUTING.md) for the lab with two Samba domains and OpenLDAP.

[MIT](LICENSE) license. Third-party components in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Independent project, not related to Microsoft or the products mentioned.
