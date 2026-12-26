# Contribuir / Contributing

1. `npm ci` and `npm start` (Node 24 or later).
2. Add or adjust a test for what you change.
3. Run `npm run check` and `npm run test:browser` before opening a pull request.
4. Every visible text goes through `L('español', 'English')`.
5. Describe the change in `CHANGELOG.md`. The release notes come from there.
6. After changing a shipped dependency, run `npm run notices`.

| Folder | Contents |
|---|---|
| `src/main/ldap` | LDAP protocol, filters, names and NTLM. No dependencies |
| `src/main/ad` | Active Directory values, permissions and replication data |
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

A report from a real Windows Server domain is the most useful contribution right now.
