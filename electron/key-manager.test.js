// Headless tests for the at-rest key manager (P4 Phase 3). No Electron / display:
// safeStorage and fs are stubbed. Run: `node --test`.

const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  encryptionBackendUsable,
  inspectDatabaseFile,
  resolveKey,
  exportRecoveryKey,
  importRecoveryKey,
  saveRecoveryKeyToFile,
  recoveryKeySaveOptions,
  recoveryKeyFileContents,
  startFreshAdvice,
  RECOVERY_KEY_FILE_NAME,
} = require('./key-manager')
const { MAX_FATAL_CHARS } = require('./fatal-error')
const path = require('node:path')

const KEY_FILE = '/userData/mm-encryption.key'
const DB_FILE = '/userData/mixedmeasures.db'
const FIXED_KEY = 'ab'.repeat(32) // 64 hex chars
const PLAINTEXT_DB = Buffer.concat([Buffer.from('SQLite format 3\x00'), Buffer.alloc(100, 1)])
const ENCRYPTED_DB = Buffer.alloc(116, 0x7f) // non-empty, no SQLite header (SQLCipher salt page)

// Reversible safeStorage stub. `backend === undefined` simulates mac/win (no
// getSelectedStorageBackend); a string value simulates Linux.
function makeSafeStorage({ available = true, backend, failDecrypt = false } = {}) {
  const s = {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from('ENC:' + plain),
    decryptString: (buf) => {
      if (failDecrypt) throw new Error('decrypt failed')
      const str = buf.toString()
      return str.startsWith('ENC:') ? str.slice(4) : str
    },
  }
  if (backend !== undefined) s.getSelectedStorageBackend = () => backend
  return s
}

function makeFs(seed = {}) {
  const store = new Map(Object.entries(seed))
  const chmods = []
  return {
    existsSync: (p) => store.has(p),
    readFileSync: (p) => store.get(p),
    writeFileSync: (p, data) => store.set(p, Buffer.isBuffer(data) ? data : Buffer.from(data)),
    openSync: (p) => {
      if (!store.has(p)) { const e = new Error(`ENOENT: ${p}`); e.code = 'ENOENT'; throw e }
      return p // path doubles as the fd
    },
    readSync: (fd, buf, offset, length, position) => {
      const data = store.get(fd)
      const n = Math.max(0, Math.min(length, data.length - position))
      if (n > 0) data.copy(buf, offset, position, position + n)
      return n
    },
    closeSync: () => {},
    chmodSync: (p, mode) => { chmods.push([p, mode]) },
    _store: store,
    _chmods: chmods,
  }
}

const fixedRandom = (n) => Buffer.alloc(n, 0xab) // → 'abab...' (64 hex)

// --- encryptionBackendUsable -----------------------------------------------

test('encryptionBackendUsable: true on mac/win (no backend fn) when available', () => {
  assert.equal(encryptionBackendUsable(makeSafeStorage({ available: true })), true)
})

test('encryptionBackendUsable: false when safeStorage reports unavailable', () => {
  assert.equal(encryptionBackendUsable(makeSafeStorage({ available: false })), false)
})

test('encryptionBackendUsable: false on Linux basic_text fallback', () => {
  assert.equal(encryptionBackendUsable(makeSafeStorage({ backend: 'basic_text' })), false)
})

test('encryptionBackendUsable: true on Linux gnome_libsecret', () => {
  assert.equal(encryptionBackendUsable(makeSafeStorage({ backend: 'gnome_libsecret' })), true)
})

// --- resolveKey: first run -------------------------------------------------

test('resolveKey: first run + usable keyring → generates + stores a key', () => {
  const fs = makeFs()
  const r = resolveKey({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom })
  assert.equal(r.mode, 'encrypted')
  assert.equal(r.keyHex, FIXED_KEY)
  assert.ok(fs.existsSync(KEY_FILE), 'key file written')
  assert.equal(fs._store.get(KEY_FILE).toString(), 'ENC:' + FIXED_KEY)
})

test('resolveKey: first run + NO usable keyring → plaintext, no key written', () => {
  const fs = makeFs()
  const r = resolveKey({ safeStorage: makeSafeStorage({ backend: 'basic_text' }), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom })
  assert.equal(r.mode, 'plaintext')
  assert.equal(r.reason, 'keyring_unavailable')
  assert.equal(fs.existsSync(KEY_FILE), false, 'must NOT write a key via the insecure backend')
})

// --- resolveKey: subsequent runs -------------------------------------------

test('resolveKey: existing key + usable keyring → decrypts the same key', () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  const r = resolveKey({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom })
  assert.equal(r.mode, 'encrypted')
  assert.equal(r.keyHex, FIXED_KEY)
})

test('resolveKey: existing key + keyring unavailable → HARD error (no plaintext fallback)', () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  assert.throws(
    () => resolveKey({ safeStorage: makeSafeStorage({ available: false }), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom }),
    (e) => e.code === 'KEYRING_UNAVAILABLE_WITH_EXISTING_KEY',
  )
})

test('resolveKey: existing key + decrypt fails → KEY_DECRYPT_FAILED', () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  assert.throws(
    () => resolveKey({ safeStorage: makeSafeStorage({ failDecrypt: true }), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom }),
    (e) => e.code === 'KEY_DECRYPT_FAILED',
  )
})

test('resolveKey: existing key decrypts to garbage → KEY_MALFORMED', () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:not-a-valid-key') })
  assert.throws(
    () => resolveKey({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom }),
    (e) => e.code === 'KEY_MALFORMED',
  )
})

// --- recovery key ----------------------------------------------------------

test('exportRecoveryKey returns the stored key hex', () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  assert.equal(exportRecoveryKey({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs }), FIXED_KEY)
})

test('exportRecoveryKey throws when keyring unavailable', () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  assert.throws(() => exportRecoveryKey({ safeStorage: makeSafeStorage({ available: false }), keyFilePath: KEY_FILE, fs }))
})

test('importRecoveryKey validates hex and re-wraps the key', () => {
  const fs = makeFs()
  const stored = importRecoveryKey('CD'.repeat(32), { safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs })
  assert.equal(stored, 'cd'.repeat(32)) // normalized lower
  assert.equal(fs._store.get(KEY_FILE).toString(), 'ENC:' + 'cd'.repeat(32))
})

test('importRecoveryKey rejects a malformed recovery key', () => {
  const fs = makeFs()
  assert.throws(() => importRecoveryKey('too-short', { safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs }))
  assert.equal(fs.existsSync(KEY_FILE), false)
})

// --- saveRecoveryKeyToFile (Phase 5, decision C: trigger-only export) -------

const SAVE_PATH = '/home/me/mixed-measures-recovery-key.txt'

test('saveRecoveryKeyToFile: writes the key file and returns ok+path', async () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  const showSaveDialog = async () => ({ canceled: false, filePath: SAVE_PATH })
  const res = await saveRecoveryKeyToFile({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, showSaveDialog })
  assert.deepEqual(res, { ok: true, path: SAVE_PATH })
  assert.match(fs._store.get(SAVE_PATH).toString(), new RegExp(FIXED_KEY))
})

test('saveRecoveryKeyToFile: canceled dialog → ok:false, no file written', async () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  const showSaveDialog = async () => ({ canceled: true, filePath: undefined })
  const res = await saveRecoveryKeyToFile({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, showSaveDialog })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'canceled')
  assert.equal(fs.existsSync(SAVE_PATH), false)
})

test('saveRecoveryKeyToFile: no usable keyring → ok:false unavailable, dialog not shown', async () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  let dialogShown = false
  const showSaveDialog = async () => { dialogShown = true; return { canceled: false, filePath: SAVE_PATH } }
  const res = await saveRecoveryKeyToFile({ safeStorage: makeSafeStorage({ available: false }), keyFilePath: KEY_FILE, fs, showSaveDialog })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'unavailable')
  assert.equal(dialogShown, false)
})

test('saveRecoveryKeyToFile: no stored key yet → ok:false unavailable', async () => {
  const fs = makeFs()
  const showSaveDialog = async () => ({ canceled: false, filePath: SAVE_PATH })
  const res = await saveRecoveryKeyToFile({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, showSaveDialog })
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'unavailable')
})

// Electron 43+ opens a folder-less dialog in Downloads and no longer restores the last one,
// so the folder is chosen here (#1100) — and the options carry the file's sensitivity.
test('saveRecoveryKeyToFile: the dialog opens in the folder main.js passes, with the private-file options', async () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  let shown = null
  const showSaveDialog = async (opts) => { shown = opts; return { canceled: false, filePath: SAVE_PATH } }
  await saveRecoveryKeyToFile({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, showSaveDialog, defaultDir: '/home/me/Downloads' })
  assert.equal(shown.defaultPath, path.join('/home/me/Downloads', RECOVERY_KEY_FILE_NAME))
  assert.deepEqual([...shown.properties].sort(), ['createDirectory', 'dontAddToRecent', 'showOverwriteConfirmation'])
  assert.match(shown.message, /private/)
  assert.deepEqual(shown.filters, [{ name: 'Text', extensions: ['txt'] }])
})

test('main.js hands the save the Downloads folder', () => {
  const main = require('node:fs').readFileSync(path.join(__dirname, 'main.js'), 'utf8')
  assert.match(main, /saveRecoveryKeyToFile\(\{[\s\S]*?defaultDir: downloadsDir\(\),[\s\S]*?\}\)/)
  assert.match(main, /function downloadsDir\(\) \{[\s\S]*?app\.getPath\('downloads'\)/)
})

test('recoveryKeySaveOptions: no folder known → the bare name, so the dialog still opens', () => {
  assert.equal(recoveryKeySaveOptions(undefined).defaultPath, RECOVERY_KEY_FILE_NAME)
})

test('saveRecoveryKeyToFile: re-applies 0600 after writing — `mode` only applies when the file is created', async () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY), [SAVE_PATH]: Buffer.from('an older recovery file') })
  const showSaveDialog = async () => ({ canceled: false, filePath: SAVE_PATH })
  const res = await saveRecoveryKeyToFile({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, showSaveDialog })
  assert.equal(res.ok, true)
  assert.deepEqual(fs._chmods, [[SAVE_PATH, 0o600]])
})

test('saveRecoveryKeyToFile: a filesystem that refuses chmod still saves the file', async () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) })
  fs.chmodSync = () => { throw new Error('EPERM: operation not permitted') }
  const showSaveDialog = async () => ({ canceled: false, filePath: SAVE_PATH })
  const res = await saveRecoveryKeyToFile({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, showSaveDialog })
  assert.deepEqual(res, { ok: true, path: SAVE_PATH })
  assert.match(fs._store.get(SAVE_PATH).toString(), new RegExp(FIXED_KEY))
})

// --- inspectDatabaseFile + first-run DB sniff (an internal audit/M2) ------------

test('inspectDatabaseFile: absent / plaintext / encrypted / empty / tiny-garbage', () => {
  const fs = makeFs({
    '/db/plain.db': PLAINTEXT_DB,
    '/db/enc.db': ENCRYPTED_DB,
    '/db/empty.db': Buffer.alloc(0),
    '/db/tiny.db': Buffer.from('junk'),
  })
  assert.equal(inspectDatabaseFile('/db/missing.db', fs), 'absent')
  assert.equal(inspectDatabaseFile('/db/plain.db', fs), 'plaintext')
  assert.equal(inspectDatabaseFile('/db/enc.db', fs), 'encrypted')
  // zero-byte file = SQLite hasn't written its header yet → fresh
  assert.equal(inspectDatabaseFile('/db/empty.db', fs), 'absent')
  // non-empty unrecognized file → fail-safe: refuse to treat as fresh
  assert.equal(inspectDatabaseFile('/db/tiny.db', fs), 'encrypted')
})

test('resolveKey: no key file + existing PLAINTEXT DB → stays plaintext, no key minted (M1)', () => {
  const fs = makeFs({ [DB_FILE]: PLAINTEXT_DB })
  const r = resolveKey({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom })
  assert.equal(r.mode, 'plaintext')
  assert.equal(r.reason, 'existing_plaintext_db')
  assert.equal(fs.existsSync(KEY_FILE), false, 'minting a key would lock out the existing data')
})

test('resolveKey: no key file + existing ENCRYPTED DB → hard error, no key minted (M2)', () => {
  const fs = makeFs({ [DB_FILE]: ENCRYPTED_DB })
  assert.throws(
    () => resolveKey({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom }),
    (e) => e.code === 'KEY_FILE_MISSING_FOR_ENCRYPTED_DB',
  )
  assert.equal(fs.existsSync(KEY_FILE), false, 'a fresh key can never open the existing data')
})

test('resolveKey: zero-byte DB file still counts as first run → mints a key', () => {
  const fs = makeFs({ [DB_FILE]: Buffer.alloc(0) })
  const r = resolveKey({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom })
  assert.equal(r.mode, 'encrypted')
  assert.ok(fs.existsSync(KEY_FILE))
})

test('resolveKey: plaintext DB beats keyring-unavailable in reason specificity', () => {
  // Both conditions hold; the DB-state answer is the accurate one (no keyring
  // change would alter the outcome while the plaintext DB exists).
  const fs = makeFs({ [DB_FILE]: PLAINTEXT_DB })
  const r = resolveKey({ safeStorage: makeSafeStorage({ backend: 'basic_text' }), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom })
  assert.equal(r.reason, 'existing_plaintext_db')
})

// --- What the key errors and the recovery file tell a researcher (#1120, #1185) --
//
// These sentences reach the crash dialog verbatim (fatal-error.js::crashDialogText's
// startupError arm), and nothing else pinned them: the tests above assert `e.code`.

/** The message `resolveKey` throws for one stored state. */
function keyErrorMessage({ seed, safeStorage, dbFilePath = DB_FILE }) {
  try {
    resolveKey({ safeStorage, keyFilePath: KEY_FILE, dbFilePath, fs: makeFs(seed), randomBytes: fixedRandom })
  } catch (e) {
    return e.message
  }
  assert.fail('resolveKey did not throw')
}

const DATA_FOLDER = path.dirname(DB_FILE)
const KEYRING_DOWN = { seed: { [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) }, safeStorage: makeSafeStorage({ available: false }) }
const KEY_DAMAGED = { seed: { [KEY_FILE]: Buffer.from('ENC:not-a-valid-key') }, safeStorage: makeSafeStorage() }
const KEY_MISSING = { seed: { [DB_FILE]: ENCRYPTED_DB }, safeStorage: makeSafeStorage() }

test('#1120: the keyring-unavailable error offers no recovery key — one cannot be stored without the keyring', () => {
  const msg = keyErrorMessage(KEYRING_DOWN)
  assert.doesNotMatch(msg, /recovery key/i)
  assert.match(msg, /Start the system keyring/)
  assert.match(msg, /still on this computer, unchanged/)
})

test('#1185: a missing key file says to set the whole FOLDER aside, by its path — never "the database file"', () => {
  const msg = keyErrorMessage(KEY_MISSING)
  assert.doesNotMatch(msg, /database file aside/)
  assert.match(msg, /choose Quit, rename the folder below/)
  assert.ok(msg.endsWith(`The folder is:\n${DATA_FOLDER}`), msg)
})

test('#1120: a damaged key file gets a next step, and names the folder', () => {
  const msg = keyErrorMessage(KEY_DAMAGED)
  assert.match(msg, /^The stored encryption key file is damaged/)
  assert.match(msg, /If you saved a recovery key, keep that file\./)
  assert.ok(msg.endsWith(`The folder is:\n${DATA_FOLDER}`), msg)
})

test('#1185: the start-fresh advice names the folder that HOLDS the database, not the database', () => {
  const advice = startFreshAdvice(path.join('/home/me/.config/Mixed Measures', 'mixedmeasures.db'))
  assert.ok(advice.endsWith('The folder is:\n/home/me/.config/Mixed Measures'), advice)
  assert.doesNotMatch(advice, /mixedmeasures\.db/)
})

test('#1185: with a long folder path every key error still fits the crash dialog whole', () => {
  // truncateForDialog cuts a message at its END, which is where the folder is — so
  // a cut message would name a folder that does not exist.
  const folder = '/' + 'a-deeply-nested-folder/'.repeat(12) + 'Mixed Measures'
  const db = path.join(folder, 'mixedmeasures.db')
  const states = [
    KEYRING_DOWN,
    KEY_DAMAGED,
    { seed: { [db]: ENCRYPTED_DB }, safeStorage: makeSafeStorage() },
  ]
  for (const state of states) {
    const msg = keyErrorMessage({ ...state, dbFilePath: db })
    assert.ok(msg.length <= MAX_FATAL_CHARS, `${msg.length} chars: ${msg}`)
  }
  assert.ok(keyErrorMessage({ seed: { [db]: ENCRYPTED_DB }, safeStorage: makeSafeStorage(), dbFilePath: db }).endsWith(folder))
})

test('#1120: the recovery file does not send a researcher to a new machine with it — a project file is the way', () => {
  const text = recoveryKeyFileContents(FIXED_KEY)
  assert.doesNotMatch(text, /new machine/i)
  assert.match(text, /keychain is lost or reset\./)
  assert.match(text, /Export Project \(\.mmproject\) for each project, then Import Project/)
  assert.match(text, new RegExp(`Recovery key: ${FIXED_KEY}`))
})

test('resolveKey: missing dbFilePath is a wiring error, not a silent skip', () => {
  const fs = makeFs()
  assert.throws(
    () => resolveKey({ safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, randomBytes: fixedRandom }),
    /requires dbFilePath/,
  )
})

// --- No text promises a recovery-key import the app cannot make (#1120, 2026-11-21) --
//
// The import was decided for 1.5.8 (2026-10-12) and no release carried it, while two
// startup errors, the recovery file and SECURITY.md promised it. This is the guard the
// 10-12 review described (its F12): while `importRecoveryKey` has no caller in
// main.js, no researcher-facing text may tell them to import or restore their key.

const realFs = require('node:fs')
const MAIN_JS = realFs.readFileSync(path.join(__dirname, 'main.js'), 'utf8')
const SECURITY_MD = realFs.readFileSync(path.join(__dirname, '..', 'SECURITY.md'), 'utf8')
const KEY_DECRYPT_BROKEN = { seed: { [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) }, safeStorage: makeSafeStorage({ failDecrypt: true }) }

/** The clauses that tell a researcher to import or restore their key without saying
 * the app cannot. Split on every clause mark, because the old wording hid its
 * promise after a dash ("cannot open the existing data — restore using …"). */
function importPromises(text) {
  return text
    .replace(/\s+/g, ' ')
    .split(/[.;:—]\s*/)
    .filter((clause) => /recovery[- ]key|this key/i.test(clause))
    .filter((clause) => /\b(import|restore)\b/i.test(clause) || /covers keychain loss/i.test(clause))
    .filter((clause) => !/\bcannot\b/i.test(clause))
}

test('#1120: the guard reads the real main.js, and the import still has no caller there', () => {
  assert.match(MAIN_JS, /registerPrimaryInstance/, 'not the shell entry point')
  assert.match(MAIN_JS, /saveRecoveryKeyToFile/, 'the EXPORT is wired, so the scan can see a call')
  assert.doesNotMatch(
    MAIN_JS, /\bimportRecoveryKey\s*\(/,
    'An import is wired now: the "cannot import it yet" sentences below are false. Reword them '
      + '(key-manager.js, SECURITY.md) and retire this guard in the same change.',
  )
})

test('#1120: no key error, the recovery file or SECURITY.md promises an import', () => {
  const texts = {
    KEY_DECRYPT_FAILED: keyErrorMessage(KEY_DECRYPT_BROKEN),
    KEY_FILE_MISSING_FOR_ENCRYPTED_DB: keyErrorMessage(KEY_MISSING),
    KEY_MALFORMED: keyErrorMessage(KEY_DAMAGED),
    KEYRING_UNAVAILABLE_WITH_EXISTING_KEY: keyErrorMessage(KEYRING_DOWN),
    'the recovery file': recoveryKeyFileContents(FIXED_KEY),
    'SECURITY.md': SECURITY_MD,
  }
  for (const [where, text] of Object.entries(texts)) {
    assert.deepEqual(importPromises(text), [], where)
  }
  // Each surface that names the key says what is true instead.
  assert.match(texts.KEY_DECRYPT_FAILED, /cannot import it yet\. For help, email contact@mixedmeasures\.com/)
  assert.match(texts.KEY_FILE_MISSING_FOR_ENCRYPTED_DB, /cannot import it yet\. For help, email/)
  assert.match(texts['the recovery file'], /cannot import this key yet/)
  assert.match(texts['SECURITY.md'].replace(/\s+/g, ' '), /cannot import it yet/)
})

test('#1120: the guard fires on every sentence it replaced (falsifier)', () => {
  const replaced = [
    'The stored encryption key could not be decrypted (the system keyring may have changed). Restore from your recovery key to open your data.',
    'A newly generated key cannot open the existing data — restore using your recovery key. To start fresh instead…',
    'To recover: reinstall Mixed Measures and import this key when prompted.',
    'full-archive encryption is planned for a future release. A one-time recovery-key export covers keychain loss.',
  ]
  for (const sentence of replaced) {
    assert.notDeepEqual(importPromises(sentence), [], sentence)
  }
})

test('#1120: the decrypt-failed error now says the data is unchanged', () => {
  const msg = keyErrorMessage(KEY_DECRYPT_BROKEN)
  assert.match(msg, /^The stored encryption key could not be decrypted/)
  assert.match(msg, /still on this computer, unchanged/)
  assert.ok(msg.length <= MAX_FATAL_CHARS, `${msg.length} chars`)
})
