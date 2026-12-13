// The recovery-key import (#1742): what the shell does at startup when its stored key is
// lost or damaged and the researcher saved a recovery key.
//
// Pure (Electron-free), like fatal-error.js and renderer-recovery.js: the dialogs, the file
// read, the engine's check and the key store are injected, so every path is tested
// headlessly (`key-import.test.js`). main.js does the wiring.
//
// The decisions it carries — #1120's review of 2026-10-12 (F6–F9, the developer's
// decision that day), scheduled for 1.9.0's start on 2026-12-06:
// - AT STARTUP, where the need arises, on the key errors `resolveKey` marks
//   `recoveryKeyImport`. No restart: the imported key is simply the key the engine
//   starts with (F6).
// - FILE-ONLY: a native dialog takes no typed text, and a paste box would put the key in a
//   web page, against Phase 5's decision C (the key never enters the renderer). A key kept
//   only in a password manager goes into a new text file; the picker says so (F9).
// - CHECKED BEFORE IT IS STORED: the engine opens the database with it in a short process
//   of its own (`backend-process.js::checkKeyOpensDatabase`), so a wrong key is refused
//   with nothing written (F7, measured in `test_key_check_1742.py`).
// - CONFIRMED, then stored with the old key file SET ASIDE, never overwritten (F8,
//   `key-manager.js::importRecoveryKey`).
//
// ⚠️ Not served here: a FRESH install with a recovery key and old backups (F10). It has no
// database, so nothing fails and nothing prompts; that path is a separate decision.

const { IMPORT_BUTTON_NAME, KEY_HEX_RE } = require('./key-manager')

/** The recovery file is ~800 bytes; anything this large is not one, and is not read whole. */
const MAX_RECOVERY_FILE_BYTES = 64 * 1024

const IMPORT_CHOICE = 0
const COPY_CHOICE = 1
const QUIT_CHOICE = 2
const KEY_ERROR_BUTTONS = [`${IMPORT_BUTTON_NAME}…`, 'Copy details', 'Quit']

const KEY_ERROR_TITLE = 'Mixed Measures cannot open your data'
const KEY_ERROR_DETAIL = 'Quit closes Mixed Measures and changes nothing.'
const COPIED_NOTE = 'The details are copied. Paste them somewhere before you choose Quit.'
const COPY_FAILED_NOTE = 'The details could not be copied. A screenshot of this message works too.'

/**
 * The recovery key in a file's bytes, or the reason there is none.
 *
 * Every recovery file Mixed Measures has written carries a `Recovery key: <64 hex>` line,
 * and that line wins. Otherwise the file must hold exactly ONE 64-hex value — so a file
 * the researcher made by pasting the key from a password manager works, and a file with
 * two candidates is refused rather than guessed at.
 */
function parseRecoveryKeyFile(bytes) {
  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes)
  const labelled = text.match(/Recovery key:\s*([0-9a-f]{64})(?![0-9a-f])/i)
  if (labelled) return { keyHex: labelled[1].toLowerCase() }
  const found = new Set(
    (text.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gi) || []).map((k) => k.toLowerCase()),
  )
  if (found.size === 1) return { keyHex: [...found][0] }
  return { problem: found.size === 0 ? 'no-key' : 'several-keys' }
}

/** What the picker offers. `defaultDir` is where the Save dialog put the file (Downloads). */
function recoveryKeyOpenOptions(defaultDir) {
  return {
    title: 'Choose your recovery key file',
    ...(defaultDir ? { defaultPath: defaultDir } : {}),
    // macOS only: shown in the panel itself.
    message: 'Choose the recovery key file you saved (mixed-measures-recovery-key.txt).',
    buttonLabel: 'Use this file',
    filters: [
      { name: 'Text', extensions: ['txt'] },
      { name: 'All files', extensions: ['*'] },
    ],
    properties: ['openFile', 'dontAddToRecent'],
  }
}

/** The key error's dialog: the error's own guidance, with the import offered. */
function keyErrorDialogOptions(message, note) {
  return {
    type: 'error',
    title: KEY_ERROR_TITLE,
    message,
    detail: note ? `${note}\n\n${KEY_ERROR_DETAIL}` : KEY_ERROR_DETAIL,
    buttons: KEY_ERROR_BUTTONS,
    defaultId: IMPORT_CHOICE,
    cancelId: QUIT_CHOICE,
    noLink: true,
  }
}

/**
 * Why a chosen file or key was not used, in words for the researcher. Every one says that
 * nothing was changed, which is true: nothing is stored before the confirmation, and a
 * wrong key's check writes nothing.
 */
function refusalText(kind, detail) {
  switch (kind) {
    case 'too-large':
      return 'That file is too large to be a recovery key file. Choose the file you saved from Settings (mixed-measures-recovery-key.txt). Nothing was changed.'
    case 'unreadable-file':
      return `That file could not be read (${detail}). Nothing was changed.`
    case 'no-key':
      return 'That file does not hold a recovery key: a recovery key is 64 letters and digits (0–9, a–f). If you kept only the key itself, paste it into a new text file and choose that. Nothing was changed.'
    case 'several-keys':
      return 'That file holds more than one value that looks like a recovery key, so Mixed Measures cannot tell which one to use. Put only your recovery key in a text file and choose that. Nothing was changed.'
    case 'not_a_database':
      return 'This recovery key does not open your data: it may belong to another installation, or be a different file. Nothing was changed.'
    case 'absent':
      return 'There is no database here for a recovery key to open. Nothing was changed.'
    case 'unreadable':
      return 'Mixed Measures could not read your data with this recovery key: the database may be damaged, or another program may have it open. Nothing was changed.'
    case 'failed':
      return `Mixed Measures could not check this recovery key: ${detail}. Nothing was changed.`
    case 'store-failed':
      // `detail` is `importRecoveryKey`'s own sentence, which says what changed, if anything.
      return `This recovery key opens your data, but it was not stored. ${detail}`
    default:
      return 'The recovery key was not used. Nothing was changed.'
  }
}

/** The confirmation, once the key is known to open the data (#1120: "a hard confirmation"). */
function confirmOptions() {
  return {
    type: 'question',
    title: 'Use this recovery key?',
    message: 'This recovery key opens your data. Use it on this computer from now on?',
    detail:
      'Mixed Measures will store it in this computer\'s keychain and open your data. The key ' +
      'file it used before, if there was one, is kept beside it under a new name, not deleted.',
    buttons: ['Use this key', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  }
}

/**
 * #1742 (its second half) — the confirmation when the import is offered for a database
 * that will not OPEN with this installation's key (SQLite's "file is not a database"):
 * the researcher says it came from another installation. Unlike the key error's case,
 * the key it replaces WORKS — it opens every backup this installation made — so the
 * confirmation says what changes for them.
 */
function confirmOtherInstallationOptions() {
  return {
    type: 'question',
    title: 'Use this recovery key?',
    message: 'This recovery key opens your data. Use it on this computer from now on?',
    detail:
      'It replaces the key Mixed Measures uses on this computer now. The backups this ' +
      'installation made were made with that key, so they will not open with this one. ' +
      'The key file used until now is kept beside it under a new name, not deleted.',
    buttons: ['Use this key', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }
}

/**
 * One go at the import, from the file picker to a stored key — shared by the key error's
 * dialog (below) and the crash dialog's offer for a database another installation made
 * (`startup-restore.js`, #1742). Resolves `{ keyHex, setAside }` once the key is stored,
 * or `{ back: true }` — the picker was cancelled, or a refusal was shown (it says nothing
 * was changed). `confirm` is the confirmation's options (`confirmOptions()` by default).
 */
async function importKeyFromFile({
  dialog,
  readKeyFile,
  checkKey,
  storeKey,
  defaultDir,
  confirm = confirmOptions(),
  onChecking = () => {},
  onChecked = () => {},
  log = () => {},
}) {
  const refuse = async (kind, detail) => {
    await dialog.showMessageBox({
      type: 'warning',
      title: 'Recovery key not used',
      message: refusalText(kind, detail),
      buttons: ['OK'],
      defaultId: 0,
      noLink: true,
    })
    return { back: true }
  }
  const picked = await dialog.showOpenDialog(recoveryKeyOpenOptions(defaultDir))
  if (!picked || picked.canceled || !picked.filePaths || picked.filePaths.length === 0) return { back: true }
  const read = readKeyFile(picked.filePaths[0])
  if (read.problem) return refuse(read.problem, read.detail)
  const parsed = parseRecoveryKeyFile(read.bytes)
  if (parsed.problem) return refuse(parsed.problem)
  // Belt and braces: `parseRecoveryKeyFile` only returns 64 hex, and the store refuses less.
  if (!KEY_HEX_RE.test(parsed.keyHex)) return refuse('no-key')

  onChecking()
  let check
  try {
    check = await checkKey(parsed.keyHex)
  } finally {
    onChecked()
  }
  if (!check || check.result !== 'opens') {
    const kind = check && check.result ? check.result : 'failed'
    log(`key import: the key was not used (${kind}${check && check.reason ? `: ${check.reason}` : ''})`)
    return refuse(kind, check && check.reason)
  }

  const confirmed = await dialog.showMessageBox(confirm)
  if (confirmed.response !== 0) return { back: true }

  try {
    const stored = storeKey(parsed.keyHex)
    return { keyHex: stored.keyHex, setAside: stored.setAside }
  } catch (err) {
    return refuse('store-failed', (err && err.message) || String(err))
  }
}

/**
 * The import, from the key error's dialog to a stored key. Resolves:
 *  - `{ keyHex, setAside }` — the key is stored; the caller starts the engine with it;
 *  - `{ quit: true }`       — the researcher chose Quit (or closed the dialog).
 *
 * Every refusal goes back to the key error's dialog, so the researcher can try another
 * file or quit. Injected:
 *  - `dialog`: Electron's (`showMessageBox`, `showOpenDialog`, both promise-returning);
 *  - `clipboard`: for Copy details (Electron 44's `writeText` returns a Promise);
 *  - `readKeyFile(path)`: `{ bytes }` or `{ problem: 'too-large' | 'unreadable-file', detail }`;
 *  - `checkKey(keyHex)`: `checkKeyOpensDatabase`'s `{ result, reason }`;
 *  - `storeKey(keyHex)`: `importRecoveryKey`'s `{ keyHex, setAside }`, or a throw;
 *  - `onChecking` / `onChecked`: around the check (main.js shows the splash meanwhile).
 */
async function runRecoveryKeyImport({
  error,
  dialog,
  clipboard,
  readKeyFile,
  checkKey,
  storeKey,
  defaultDir,
  onChecking = () => {},
  onChecked = () => {},
  log = () => {},
}) {
  const message = String((error && error.message) || error)
  let note = null
  for (;;) {
    const { response } = await dialog.showMessageBox(keyErrorDialogOptions(message, note))
    note = null
    if (response === COPY_CHOICE) {
      try {
        await clipboard.writeText([KEY_ERROR_TITLE, '', message].join('\n'))
        note = COPIED_NOTE
      } catch (err) {
        log(`key import: copy failed (${(err && err.message) || err})`)
        note = COPY_FAILED_NOTE
      }
      continue
    }
    if (response !== IMPORT_CHOICE) return { quit: true }

    const outcome = await importKeyFromFile({
      dialog, readKeyFile, checkKey, storeKey, defaultDir, onChecking, onChecked, log,
    })
    if (outcome.keyHex) return outcome
  }
}

/**
 * Read a chosen file for the import, size first: a recovery file is tiny, and a large
 * file chosen by mistake is refused without reading it. `fs` is injected for the tests.
 */
function readRecoveryKeyFile(filePath, fs) {
  try {
    const size = fs.statSync(filePath).size
    if (size > MAX_RECOVERY_FILE_BYTES) return { problem: 'too-large' }
    return { bytes: fs.readFileSync(filePath) }
  } catch (err) {
    return { problem: 'unreadable-file', detail: (err && err.code) || (err && err.message) || String(err) }
  }
}

module.exports = {
  MAX_RECOVERY_FILE_BYTES,
  KEY_ERROR_BUTTONS,
  KEY_ERROR_TITLE,
  IMPORT_CHOICE,
  COPY_CHOICE,
  QUIT_CHOICE,
  COPIED_NOTE,
  parseRecoveryKeyFile,
  recoveryKeyOpenOptions,
  keyErrorDialogOptions,
  confirmOptions,
  confirmOtherInstallationOptions,
  refusalText,
  importKeyFromFile,
  runRecoveryKeyImport,
  readRecoveryKeyFile,
}
