# Security Policy

Mixed Measures is a local-first desktop research tool. It is maintained part-time by
a single author, so this policy aims to be realistic about scope and response times
while taking the security of researchers' data seriously.

## Reporting a vulnerability

**Please report security issues privately — do not open a public GitHub issue for a
suspected vulnerability.**

Two private channels:

1. **GitHub private vulnerability reporting** (preferred) — use the repository's
   **Security → Report a vulnerability** form (GitHub Security Advisories).
2. **Email** — `contact@mixedmeasures.com` with a subject line beginning
   `[SECURITY]`.

Please include, as far as you can:

- A description of the issue and the impact you believe it has.
- Steps to reproduce (a minimal proof of concept is ideal).
- The version / commit you tested, and your OS.
- Whether the issue is already public anywhere.

**What to expect** (best-effort, single part-time maintainer):

- Acknowledgement within **7 days**.
- An initial assessment (confirmed / needs-info / not-applicable) within **30 days**.
- For confirmed issues, coordinated disclosure: a fix or mitigation, then a public
  advisory crediting you (unless you prefer to remain anonymous). Please allow a
  reasonable embargo window before public disclosure.

## Supported versions

Security fixes ship in the next release of the current `1.x` line. On Windows and
macOS the desktop app updates itself unless that is switched off; each update is
checked against the app's code signature before it installs. The Linux AppImage is
not signed, so it only tells you that a new version is out: download that version
from the releases page yourself.

| Version | Supported |
|---------|-----------|
| Latest `1.x` release | ✅ |
| `main` | ✅ — synced from a private working repository |
| Older releases | ❌ — please update |

## Threat model & security posture

Understanding what the tool does and does not protect is the most important part of
this document.

**The design:** Mixed Measures runs entirely on the user's own machine. It sends no
telemetry or analytics and loads no external content. The desktop app's one outbound
connection is to github.com, to check for and download updates. Those requests carry
no project data: the check asks for the newest release's update file for your
platform, and the update library (electron-updater) adds a random identifier it
creates once per installation, used for staged roll-outs. The check can be switched
off in **Settings → Software update**. The
backend serves only to the local frontend, with a content-security
policy locked to same-origin and standard security headers
(`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
`Permissions-Policy`).

**Sessions** are local-first: the desktop app auto-provisions a single local
researcher (no login screen — your operating-system account is the boundary), with
server-side sessions in HttpOnly cookies, CSRF tokens on all state-changing
requests, and loopback-only Host validation.
Projects are not separated by coder: every coder on an installation can open every
project, so the operating-system account is the boundary between people.

**The desktop app's own program** (since 1.5.6): the installed app cannot be run as
a plain script engine, have code injected through an environment variable, or have
Node's debugger attached to its main process, and on macOS and Windows it refuses to
start if the code of its desktop shell has been altered. That check does not cover
the analysis engine and interface installed beside the shell. Someone already running
as you can still start the app with Chromium's remote-debugging switch and inspect its
window — the same-user limit below.

**At-rest encryption (v1.0) and its limits:**

- **The database is encrypted at rest.** In packaged desktop builds the SQLite
  database is encrypted with SQLCipher (AES-256). The key is a random per-install
  value held in your operating system's keychain (macOS Keychain / Windows DPAPI /
  Linux Secret Service), so another OS user cannot open the database file directly,
  and a copied or synced file is unreadable without that key. If the OS keychain is
  unavailable, the app tells you and runs unencrypted rather than storing a key
  insecurely. Development builds run from source use a plaintext database for
  inspectability.
- **Only the database is encrypted.** The documents and recordings you import are
  stored beside it as ordinary files. So are the safety copies the app saves in its
  backup folder before a merge or an overwrite: each is a full, unencrypted project
  file (`.mmproject`) holding that project's transcripts, participants, codes and
  memos, and it stays until you delete it in **Settings → Backup & Data**.
- **It does not defend against your own OS user.** At-rest encryption protects
  against *another* OS account or a copied file — not an attacker already running as
  you. Full-disk encryption (FileVault / BitLocker) is the honest answer there.
- **`.mmbackup` archives are machine-local and only partially encrypted.** The
  database inside a backup is ciphertext, but the documents and media files in the
  archive are stored unencrypted, and the archive can only be restored on the
  machine that created it (its key lives in that machine's keychain). Treat a
  `.mmbackup` as sensitive and keep it on a trusted machine; full-archive encryption
  is planned for a future release.
- **A lost keychain is recovered with the recovery key, on the same installation.**
  **Settings → Data protection → Save recovery key…** saves the key once, as a text
  file. If the app later cannot open its data because the stored key is lost or
  damaged (a reset keychain, a replaced key file), it offers **Import recovery key**
  at startup: it opens the database with the chosen key in a separate check, refuses
  a key that does not open it, and only then stores it, keeping the old key file
  beside it under a new name. If the data itself cannot be read because it was
  copied in from another installation, the startup message offers the same import,
  for that installation's key, beside **Restore the newest backup**. A fresh install
  has no data to open, so it does not ask for a key; moving projects to another
  machine is `.mmproject`'s job, below.
- **Move projects between machines with `.mmproject`, not `.mmbackup`.** The
  `.mmproject` export is a database-agnostic JSON + files bundle and is the supported
  cross-machine path. It is not encrypted, so treat an exported project file as you
  would the data inside it.

**Other known limitations — by design in v1.0 (not vulnerabilities):**
- **No multi-tenant isolation guarantees.** The tool is single-user/local. It is not
  designed or hardened to be exposed to untrusted networks or run as a shared
  multi-tenant server. Do not deploy the backend on a public interface.
- **Local trust assumption.** Anyone with file-system access to the data directory
  can read the files kept there unencrypted, and can damage or replace any of it,
  independent of application login.
- **A running app's local port is reachable by other accounts, and guarded by a
  per-launch secret.** While the app is open, its backend listens on a local
  (loopback) port — and loopback is shared by every OS account on the machine, not
  just yours. A running app serves decrypted data, so since v1.0.0 the desktop app
  gives its backend a new random secret at each launch, and the backend refuses any
  data request that does not carry it: another account connecting to that port
  cannot read or change project data. The check also runs the other way: before the
  app opens its window, its backend must prove it holds that launch's secret, without
  the secret being sent. If another program is answering on the app's port (it could
  start listening there in the seconds before the backend does), the app says so,
  sends it nothing and does not open. A backend run from source for development has
  no such secret, so do not run one on a shared machine.

## In scope

Authentication/session/CSRF bypasses, injection via imported files
(CSV/DOCX/PDF/XML/audio parsing, including formula injection in exports), path
traversal / zip-slip in import/backup/restore, and similar application-layer flaws.

The project already hardens several of these (defused XML parsing, CSV/Excel formula
defanging, escaped names and number-checked settings in the exported R script, a
content-security policy in Canvas HTML exports, zip-slip checks and integrity
verification on restore, upload size limits, pinned security floors for dependencies
with published advisories); reports of gaps in these defenses are welcome.

## Out of scope

- The same-OS-user and partial-`.mmbackup` limitations of at-rest encryption, and
  the local-trust limitations described above.
- Anything requiring an attacker to already have OS-level access to the user's files.
- Vulnerabilities in third-party dependencies that are already publicly tracked —
  unless you can show Mixed Measures uses the affected code path. (We monitor
  dependency advisories via Dependabot, `npm audit`, and `pip-audit`.)
- Findings from automated scanners without a demonstrated, exploitable impact.
- Social engineering, physical access, and denial of service against a single user's
  own local instance.

## Dependency & supply-chain practices

- Frontend installs use `npm ci` against a committed lockfile, with
  `ignore-scripts=true` to block install-time script execution.
- Backend production dependencies are pinned in `requirements.txt` (an exact
  version, or a bounded range for four of them); frontend and desktop-shell
  dependencies are locked by a committed `package-lock.json`. Transitive CVEs get an
  explicit security-floor pin documented with the CVE in `requirements.txt`.
- Direct dependencies are chosen for permissive, Apache-compatible licences; some
  libraries bundled inside them are not, and the installers do not yet carry every
  third-party licence notice.

Thank you for helping keep researchers' data safe.
