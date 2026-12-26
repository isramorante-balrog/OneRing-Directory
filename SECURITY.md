# Seguridad / Security

## Reportar un problema / Report a problem
Usa **Security, Report a vulnerability** en GitHub. No abras un issue público con detalles que permitan explotarlo.
Please use GitHub private vulnerability reporting instead of a public issue.

## Diseño / Design
- The vault is one file encrypted with AES-256-GCM. Its random key is wrapped with scrypt from your master password, or with the system keychain if you choose that mode. **A lost master password cannot be recovered.** Keep an encrypted backup.
- Server certificates are checked before credentials are sent. An unknown one shows its fingerprint and asks; a changed one always stops and asks again.
- The sealed mode uses NTLMv2 with signing and encryption of every message. The plain mode is not encrypted: use it only on a trusted network.
- A read-only connection refuses every write in the main process, not only in the interface. PowerShell is separate: it runs with the account of the connection and is limited only by that account's permissions.
- Changes always go through a plan that shows the old and new values. Passwords are never written to plans, manifests or the change log. Generated passwords are saved only if you ask for the file, which is not encrypted: deliver it and delete it.
- The change log is chained with SHA-256, so an edited or removed line in the middle is noticed. It lives on your computer, so someone with access to your user account could rewrite all of it or cut its end. For audit use, export it regularly to a place you do not control.
- Browser access is off until you use it. It listens on 127.0.0.1 only, refuses other host names and origins, and does nothing for a browser that was not let in from the app. An approved browser can use every connection while the vault is open.
- An update is downloaded only when you press the button, from this repository over HTTPS, and is installed only if its SHA-256 matches the release list. Builds are not signed, so the trust is in this GitHub repository.
- Use an account with only the permissions you need. The app never raises them.

Not covered: malware running as your own user while the vault is unlocked.
