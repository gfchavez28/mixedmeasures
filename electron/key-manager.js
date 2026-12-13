// At-rest encryption key management (packaging P4, Phase 3 — Model A).
//
// The SQLCipher database key lives here, in the Electron main process: a random
// 256-bit key wrapped by the OS keychain via Electron's safeStorage (macOS
// Keychain / Windows DPAPI / Linux libsecret), stored under userData. The plain
// hex is handed to the backend as MM_ENCRYPTION_KEY (the backend's EnvKeyProvider
// consumes it). Pure/injectable (safeStorage + fs + randomBytes are parameters)
// so it is unit-testable headlessly — the GUI/dialog wiring lives in main.js.

const path = require('node:path')

const KEY_HEX_RE = /^[0-9a-f]{64}$/i  // 256-bit key as 64 hex chars

const RECOVERY_KEY_FILE_NAME = 'mixed-measures-recovery-key.txt'

const SQLITE_PLAINTEXT_HEADER = Buffer.from('SQLite format 3\x00')

/**
 * Where a key error sends the researcher for help (#1120, 2026-11-21) — the crash
 * dialog's own sentence (`fatal-error.js::migrationTimeoutMessage`, and the backend's
 * `database.py` guidance), word for word, so the dialog never says it two ways.
 */
const HELP_SENTENCE =
  'For help, email contact@mixedmeasures.com with this message (Copy details copies ' +
  'it), but never your recovery key or your database.'

/**
 * The button the startup offers on a key error it can recover from (#1742) — and the
 * words the error's own message uses for it, so the text and the button never disagree
 * (`key-manager.test.js` holds the two together, and `key-import.js` draws the button).
 */
const IMPORT_BUTTON_NAME = 'Import recovery key'

/**
 * #1742: what a key error says when the startup OFFERS the import (`err.recoveryKeyImport`).
 * Until 1.9.0 it said "this version of Mixed Measures cannot import it yet" (#1120).
 */
const IMPORT_OFFERED =
  `If you saved a recovery key, choose ${IMPORT_BUTTON_NAME} and pick that file: Mixed ` +
  'Measures checks that it opens your data before it uses it.'

/**
 * The import is offered only where it can work (#1742): a keyring to store the key in
 * (`importRecoveryKey` refuses without one — #1120's rule for `KEYRING_UNAVAILABLE`) and
 * an encrypted database for the key to open. Otherwise the message offers nothing.
 */
function canOfferImport(usable, dbFilePath, fs) {
  if (!usable) return false
  try {
    return inspectDatabaseFile(dbFilePath, fs) === 'encrypted'
  } catch {
    // A header that cannot be read must not replace the key error with a raw file error:
    // the error is still thrown, with nothing offered.
    return false
  }
}

/** A key error, marked with whether the startup can offer the import for it (#1742). */
function keyError(code, message, recoveryKeyImport) {
  const err = new Error(message)
  err.code = code
  err.recoveryKeyImport = recoveryKeyImport
  return err
}

/**
 * Classify the database file at dbFilePath: 'absent' | 'plaintext' | 'encrypted'.
 *
 * A plaintext SQLite file starts with the 16-byte "SQLite format 3\0" header; an
 * SQLCipher-encrypted file starts with its random salt. A zero-byte file counts
 * as absent (SQLite writes the header on first real write). Any other non-empty
 * unrecognized file is reported 'encrypted' — the fail-safe direction (refuse to
 * mint a key over data we can't identify), mirroring the backend's Phase 0.5
 * present-but-unreadable-is-not-fresh rule.
 */
function inspectDatabaseFile(dbFilePath, fs) {
  let fd
  try {
    fd = fs.openSync(dbFilePath, 'r')
  } catch {
    return 'absent'
  }
  try {
    const buf = Buffer.alloc(16)
    const n = fs.readSync(fd, buf, 0, 16, 0)
    if (n === 0) return 'absent'
    if (n === 16 && buf.equals(SQLITE_PLAINTEXT_HEADER)) return 'plaintext'
    return 'encrypted'
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Is the OS keychain backend usable for real (not the insecure plaintext fallback)?
 * On Linux without a Secret Service, safeStorage silently falls back to the
 * 'basic_text' backend, which is NOT encryption — we must refuse to store a key
 * through it. getSelectedStorageBackend() is Linux-only; absent ⇒ mac/win, fine.
 */
function encryptionBackendUsable(safeStorage) {
  if (!safeStorage.isEncryptionAvailable()) return false
  const getBackend = safeStorage.getSelectedStorageBackend
  if (typeof getBackend === 'function') {
    const backend = getBackend.call(safeStorage)
    if (backend === 'basic_text' || backend === 'unknown') return false
  }
  return true
}

/**
 * How to start over without losing anything, for a startup error whose data cannot be
 * opened (#1185). The WHOLE app-data folder, never the database file alone: the folder
 * also holds the documents and recordings (`data/`, filed under each project's number)
 * and the backups, and a fresh database numbers its projects from 1 again — so the new
 * project 1 would sit on the old project 1's files (deleting it removes that folder,
 * `routers/projects.py::delete_project`), and the new backups would rotate the old ones
 * away. Renamed, everything stays together. Quit comes first: the running app may hold
 * files in the folder open, and Windows refuses to rename a folder while one is.
 *
 * The folder is the database's own (`main.js` puts the database in userData), and it
 * goes LAST, after a blank line: the crash dialog cuts a long message at its end
 * (`fatal-error.js::truncateForDialog`), and *Copy details* is how the path is copied.
 */
function startFreshAdvice(dbFilePath) {
  return (
    'To start fresh instead, choose Quit, rename the folder below (for example to ' +
    '"Mixed Measures (old)"), and open Mixed Measures again. Keep the renamed folder: ' +
    `it holds your data.\n\nThe folder is:\n${path.dirname(dbFilePath)}`
  )
}

/**
 * Resolve the database key. Outcomes:
 *  - { mode: 'encrypted', keyHex }  → run the backend with this key
 *  - { mode: 'plaintext', reason }  → first run with no usable keyring; the
 *    caller MUST surface this loudly (we deliberately do NOT write a key through
 *    the insecure basic_text backend — honoring "never silently store plaintext")
 *  - throws (with .code) → a stored key exists but is inaccessible; the encrypted
 *    DB cannot be opened, so refuse to fall back to plaintext over real data.
 */
function resolveKey({ safeStorage, keyFilePath, dbFilePath, fs, randomBytes }) {
  if (!dbFilePath) {
    // Required so the first-run minting branch can look at the existing DB —
    // minting without looking is exactly the M1/M2 lockout class.
    throw new Error('resolveKey requires dbFilePath')
  }
  const usable = encryptionBackendUsable(safeStorage)

  if (fs.existsSync(keyFilePath)) {
    // A key file means an encrypted DB almost certainly exists — the key MUST
    // be recoverable, or we'd risk migrating/serving over unreadable data.
    if (!usable) {
      // No recovery-key clause here (#1120): the key must be stored through the
      // keyring, so a recovery key cannot help until the keyring is back — and then
      // the stored key itself may open again.
      throw keyError(
        'KEYRING_UNAVAILABLE_WITH_EXISTING_KEY',
        'A stored encryption key exists but the system keyring is unavailable, ' +
        'so your encrypted data cannot be opened. Your data is still on this ' +
        'computer, unchanged. Start the system keyring (on Linux, a Secret Service ' +
        'such as GNOME Keyring) and relaunch Mixed Measures.',
        false,
      )
    }
    let keyHex
    try {
      keyHex = safeStorage.decryptString(fs.readFileSync(keyFilePath))
    } catch (e) {
      // #1120 (2026-11-21) made this say the key "cannot be imported yet"; #1742 (1.9.0)
      // offers the import here. The help sentence is `migrationTimeoutMessage`'s.
      const offer = canOfferImport(usable, dbFilePath, fs)
      throw keyError(
        'KEY_DECRYPT_FAILED',
        'The stored encryption key could not be decrypted (the system keyring may ' +
        'have changed), so your encrypted data cannot be opened. Your data is still on ' +
        'this computer, unchanged. ' +
        (offer ? IMPORT_OFFERED : 'If you saved a recovery key, keep that file.') +
        ' ' + HELP_SENTENCE,
        offer,
      )
    }
    if (!KEY_HEX_RE.test(keyHex)) {
      // #1120: this used to end at "malformed", the one key error with no next step.
      const offer = canOfferImport(usable, dbFilePath, fs)
      throw keyError(
        'KEY_MALFORMED',
        'The stored encryption key file is damaged, so your encrypted data cannot ' +
        'be opened. Your data is still on this computer, unchanged. ' +
        (offer ? IMPORT_OFFERED : 'If you saved a recovery key, keep that file.') +
        ' ' + startFreshAdvice(dbFilePath),
        offer,
      )
    }
    return { mode: 'encrypted', keyHex: keyHex.toLowerCase() }
  }

  // No key file. Before treating this as a true first run, look at the DB that
  // may already live at the target path — minting unconditionally would either
  // (an internal audit) lock out an existing PLAINTEXT DB (Linux: a keyring that
  // appears after months of plaintext use → the keyed backend dies on every
  // later launch with a misleading "backend exited" error, sticky because the
  // key file persists), or (M2) mask a deleted/lost key file over an ENCRYPTED
  // DB — a fresh key can never open it; the user needs their recovery key.
  const dbState = inspectDatabaseFile(dbFilePath, fs)
  if (dbState === 'plaintext') {
    // Stay plaintext: no encrypt-in-place migration exists yet, and a key would
    // make the existing data unreadable. Caller surfaces this distinctly.
    return { mode: 'plaintext', reason: 'existing_plaintext_db' }
  }
  if (dbState === 'encrypted') {
    // #1742: without a keyring nothing can store an imported key, so the message says how
    // to get to the import instead of offering it.
    const offer = usable
    throw keyError(
      'KEY_FILE_MISSING_FOR_ENCRYPTED_DB',
      'This device has an encrypted Mixed Measures database, but its stored ' +
      'encryption key file is missing (it may have been deleted, or the app data ' +
      'was partially restored from another machine). A newly generated key cannot ' +
      'open the existing data. ' +
      (offer
        ? IMPORT_OFFERED
        : 'If you saved a recovery key, keep that file: start the system keyring (on ' +
          'Linux, a Secret Service such as GNOME Keyring) and open Mixed Measures again ' +
          'to import it.') +
      ' ' + HELP_SENTENCE + ' ' +
      // #1185: it said to move "the database file" aside, which leaves the old
      // projects' documents, recordings and backups where a fresh start reuses them.
      startFreshAdvice(dbFilePath),
      offer,
    )
  }

  // DB absent → genuine first run; nothing is encrypted yet.
  if (!usable) {
    return { mode: 'plaintext', reason: 'keyring_unavailable' }
  }

  // Generate and store a fresh key (wrapped by the OS keychain).
  const keyHex = randomBytes(32).toString('hex')
  fs.writeFileSync(keyFilePath, safeStorage.encryptString(keyHex), { mode: 0o600 })
  return { mode: 'encrypted', keyHex }
}

/**
 * Return the current key hex for the user to save as a recovery key. Requires a
 * usable keyring and an existing stored key.
 */
function exportRecoveryKey({ safeStorage, keyFilePath, fs }) {
  if (!encryptionBackendUsable(safeStorage)) {
    throw new Error('The system keyring is unavailable, so the recovery key cannot be read.')
  }
  if (!fs.existsSync(keyFilePath)) {
    throw new Error('No encryption key is stored yet.')
  }
  const keyHex = safeStorage.decryptString(fs.readFileSync(keyFilePath))
  if (!KEY_HEX_RE.test(keyHex)) throw new Error('The stored encryption key is malformed.')
  return keyHex.toLowerCase()
}

/**
 * The contents written to a recovery-key file. Plain text so the user can store
 * it in a password manager; the 64-hex IS the key, so the file is as sensitive
 * as the database itself.
 *
 * #1120: moving to another computer is a project file's job, not this key's — the
 * encryption plan decided that backups stay on the machine that made them and that
 * `.mmproject` is the way between machines (SECURITY.md says the same). The file
 * used to name a new machine as a reason to keep it. It also said "reinstall Mixed
 * Measures and import this key when prompted", for an at-startup import no release
 * carried; from 2026-11-21 it said the import did not exist yet (#1120). Since #1742
 * (1.9.0) the import exists, where THIS installation cannot open its data — never on a
 * fresh install, which has nothing to open (#1120's F10, a separate decision). Files
 * saved before keep their sentence; `key-import.js::parseRecoveryKeyFile` reads them all.
 */
function recoveryKeyFileContents(keyHex) {
  return [
    'Mixed Measures — at-rest encryption recovery key',
    '',
    'Keep this file private. It is the ONLY way to recover your encrypted',
    'database if this computer\'s system keychain is lost or reset. Anyone',
    'with this key can decrypt a backup of your data.',
    '',
    'To move your projects to another computer you do not need this key: use',
    'Export Project (.mmproject) for each project, then Import Project on the',
    'other computer.',
    '',
    'If Mixed Measures says at startup that it cannot open your data because',
    `its stored key is lost or damaged, choose ${IMPORT_BUTTON_NAME} and pick`,
    'this file. For help, email contact@mixedmeasures.com, but never send this key.',
    '',
    `Recovery key: ${keyHex}`,
    '',
  ].join('\n')
}

/**
 * Trigger-only recovery-key export (Phase 5, decision C): runs ENTIRELY in the
 * Electron main process so the key never crosses into the renderer — the UI only
 * invokes this and gets back a result. Reads the key, prompts a native Save
 * dialog, writes the recovery file. Injectable (`showSaveDialog` + deps) for
 * headless tests. Returns one of:
 *  - { ok: true, path }
 *  - { ok: false, reason: 'unavailable', message }  (no usable keyring / no key)
 *  - { ok: false, reason: 'canceled' }              (user dismissed the dialog)
 *
 * Where the dialog opens is chosen, not left to the runtime (#1100): Electron 43 began
 * opening a dialog with no folder in Downloads and stopped restoring the last folder, and a
 * bare filename had opened "an unusable location" on Linux until 42.10.0. `defaultDir` is
 * the Downloads folder, passed in by main.js — the standard folder least often synced to a
 * cloud (OneDrive's folder backup and iCloud's Desktop & Documents both leave it out), which
 * matters for a file that can decrypt a backup. The options also keep the file out of
 * Windows' recent-files list, ask before overwriting on Linux (macOS and Windows always
 * ask), and tell a Mac user what the file is, in the panel itself.
 */
async function saveRecoveryKeyToFile({ safeStorage, keyFilePath, fs, showSaveDialog, defaultDir }) {
  let keyHex
  try {
    keyHex = exportRecoveryKey({ safeStorage, keyFilePath, fs })
  } catch (e) {
    return { ok: false, reason: 'unavailable', message: e.message }
  }
  const result = await showSaveDialog(recoveryKeySaveOptions(defaultDir))
  if (!result || result.canceled || !result.filePath) {
    return { ok: false, reason: 'canceled' }
  }
  fs.writeFileSync(result.filePath, recoveryKeyFileContents(keyHex), { mode: 0o600 })
  // `mode` applies only when the file is CREATED: overwriting an earlier recovery-key file
  // kept whatever permissions it had. A no-op on Windows; never fatal — the file is written.
  try {
    fs.chmodSync(result.filePath, 0o600)
  } catch {
    /* a filesystem without POSIX modes */
  }
  return { ok: true, path: result.filePath }
}

/** The Save dialog's options. `defaultDir` absent → the bare name (the runtime picks the folder). */
function recoveryKeySaveOptions(defaultDir) {
  return {
    title: 'Save recovery key',
    defaultPath: defaultDir ? path.join(defaultDir, RECOVERY_KEY_FILE_NAME) : RECOVERY_KEY_FILE_NAME,
    // macOS only: shown in the panel above the file name.
    message: 'Keep this file private: anyone with this key can decrypt a backup of your data.',
    filters: [{ name: 'Text', extensions: ['txt'] }],
    properties: ['createDirectory', 'showOverwriteConfirmation', 'dontAddToRecent'],
  }
}

/** What a set-aside key file is called: beside it, stamped, never a name in use. */
function setAsideKeyFileName(keyFilePath, now, fs) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const base = `${keyFilePath}.replaced-${stamp}`
  let candidate = base
  for (let n = 2; fs.existsSync(candidate); n += 1) candidate = `${base}-${n}`
  return candidate
}

/**
 * Store a recovery key as this installation's key (#1742) — CALLED ONLY AFTER the engine
 * has opened the database with it (`key-import.js` asks `checkKeyOpensDatabase` first, so a
 * wrong key never reaches here). Re-wraps it with the local keyring. Returns
 * `{ keyHex, setAside }`: the normalised key, and where the key file it replaced now is
 * (null when there was none — the missing-key case).
 *
 * 🔴 **The old key file is SET ASIDE, never overwritten (#1120 review F8).** Under
 * `KEY_DECRYPT_FAILED` it may decrypt again later (a Linux keyring that was only locked),
 * and when the database came from another installation it is the only key to this
 * folder's backups. So: the new key is wrapped and read back FIRST (a keyring that does
 * not round-trip stores nothing), written to a temporary file beside the key file, the
 * old file renamed aside, and the temporary one renamed into place — every step on one
 * folder, so a failure part-way never leaves a half-written key where the app reads it;
 * the old file goes back if the last rename fails.
 */
function importRecoveryKey(keyHex, { safeStorage, keyFilePath, fs, now = () => new Date() }) {
  if (typeof keyHex !== 'string' || !KEY_HEX_RE.test(keyHex.trim())) {
    throw new Error('Recovery key must be 64 hexadecimal characters (a 256-bit key).')
  }
  if (!encryptionBackendUsable(safeStorage)) {
    throw new Error('The system keyring is unavailable, so the recovery key cannot be stored.')
  }
  const normalized = keyHex.trim().toLowerCase()
  const wrapped = safeStorage.encryptString(normalized)
  let readBack = null
  try {
    readBack = safeStorage.decryptString(wrapped)
  } catch {
    /* reported below */
  }
  if (readBack !== normalized) {
    throw new Error('The system keyring did not give the key back unchanged. Nothing was changed.')
  }
  const staged = `${keyFilePath}.importing`
  let setAside = null
  try {
    fs.writeFileSync(staged, wrapped, { mode: 0o600 })
    if (fs.existsSync(keyFilePath)) {
      setAside = setAsideKeyFileName(keyFilePath, now(), fs)
      fs.renameSync(keyFilePath, setAside)
    }
  } catch (e) {
    // Nothing the app reads has changed: the key file is where it was, or never existed.
    throw new Error(`It could not be written (${e.message}). Nothing was changed.`)
  }
  try {
    fs.renameSync(staged, keyFilePath)
  } catch (e) {
    if (setAside) {
      try {
        fs.renameSync(setAside, keyFilePath)
      } catch {
        throw new Error(
          `It could not be written (${e.message}), and the key file used before could ` +
          `not be put back. That file is kept, at: ${setAside}`,
        )
      }
    }
    throw new Error(`It could not be written (${e.message}). Nothing was changed.`)
  }
  return { keyHex: normalized, setAside }
}

module.exports = {
  KEY_HEX_RE,
  RECOVERY_KEY_FILE_NAME,
  IMPORT_BUTTON_NAME,
  IMPORT_OFFERED,
  HELP_SENTENCE,
  startFreshAdvice,
  recoveryKeySaveOptions,
  encryptionBackendUsable,
  inspectDatabaseFile,
  resolveKey,
  exportRecoveryKey,
  importRecoveryKey,
  recoveryKeyFileContents,
  saveRecoveryKeyToFile,
}
