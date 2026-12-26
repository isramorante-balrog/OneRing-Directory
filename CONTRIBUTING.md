# Contribuir / Contributing

1. `npm ci` and `npm start` (Node 24 or later).
2. Add or adjust a test for what you change.
3. Run `npm run check`, `npm run test:browser` and `npm run test:cloud` before opening a pull request.
4. Every visible text goes through `L('español', 'English')`.
5. Describe the change in `CHANGELOG.md`. The release notes come from there.
6. After changing a shipped dependency, run `npm run notices`.

| Folder | Contents |
|---|---|
| `src/main/ldap` | LDAP protocol, filters, names and NTLM. No dependencies |
| `src/main/ad` | Active Directory values, permissions and replication data |
| `src/main/cloud` | Microsoft Graph: sign-in, reports and changes |
| `src/main/approvals.ts` | Signed requests in a shared folder |
| `src/main/reports` | The report catalog and what runs it |
| `src/main` | Vault, plans, change log, exports, PowerShell, browser access. The only code with access to the system |
| `src/renderer` | Interface |
| `src/shared` | Types and the list of calls allowed across the bridge |

## Lab

On Ubuntu, with `samba samba-ad-dc samba-ad-provision python3-samba slapd ldap-utils` installed, this starts two Samba domains and one OpenLDAP server on local addresses. Only for tests: the password is in the script.

```sh
sudo test/lab/lab.sh up
npm run test:lab                          # the engine; LAB_USERS sets how many accounts
npm run build && xvfb-run -a npm run test:e2e   # the whole app
npx tsx test/lab/speed.ts 50000           # a big change against an in-memory directory
sudo test/lab/lab.sh down
```

## Windows Server

The *Windows Server* workflow installs Windows Server 2022 and 2025 in virtual machines, turns them into domain controllers and runs the lab against them. Then `test/windows/inside.ts` runs inside each one, to try what only Windows can do: the Windows session, the security log and encrypted LAPS. It starts when the engine changes, on the first of each month, or by hand, and takes up to an hour. To use your own test domain, never a real one, set `LAB_AD` to the address of a controller of `rivendell.test` prepared like `test/windows` does.

## Microsoft 365

`test/graph.ts` stands in for the Microsoft sign-in and for Graph. `node --import tsx test/graph.ts 200` starts it with 200 users and prints its address; start the app with that address in `ORD_GRAPH_URL` and `ORD_LOGIN_URL`. Only addresses on this computer are accepted there.

A report from a real company domain or a Microsoft 365 test organization is the most useful contribution right now.
