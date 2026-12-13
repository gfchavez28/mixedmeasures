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
    renameSync: (from, to) => {
      if (!store.has(from)) { const e = new Error(`ENOENT: ${from}`); e.code = 'ENOENT'; throw e }
      store.set(to, store.get(from))
      store.delete(from)
    },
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
  assert.deepEqual(stored, { keyHex: 'cd'.repeat(32), setAside: null }) // normalized lower; nothing to set aside
  assert.equal(fs._store.get(KEY_FILE).toString(), 'ENC:' + 'cd'.repeat(32))
  assert.deepEqual([...fs._store.keys()], [KEY_FILE], 'no staged file left behind')
})

// --- #1742: the import SETS ASIDE the key file it replaces (#1120 review F8) ---------

const NOW = () => new Date('2026-12-09T23:00:00.123Z')
const SET_ASIDE = `${KEY_FILE}.replaced-20261209T230000Z`
const OLD_WRAPPED = Buffer.from('a key file the keyring can no longer open')

test('#1742: importRecoveryKey keeps the old key file under a stamped name, never overwriting it', () => {
  const fs = makeFs({ [KEY_FILE]: OLD_WRAPPED })
  const stored = importRecoveryKey('cd'.repeat(32), { safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, now: NOW })
  assert.deepEqual(stored, { keyHex: 'cd'.repeat(32), setAside: SET_ASIDE })
  assert.equal(fs._store.get(SET_ASIDE), OLD_WRAPPED, 'the old file, byte for byte')
  assert.equal(fs._store.get(KEY_FILE).toString(), 'ENC:' + 'cd'.repeat(32))
  assert.deepEqual([...fs._store.keys()].sort(), [KEY_FILE, SET_ASIDE].sort())
})

test('#1742: a second import the same second does not overwrite the first set-aside file', () => {
  const fs = makeFs({ [KEY_FILE]: OLD_WRAPPED, [SET_ASIDE]: Buffer.from('the first one') })
  const stored = importRecoveryKey('cd'.repeat(32), { safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, now: NOW })
  assert.equal(stored.setAside, `${SET_ASIDE}-2`)
  assert.equal(fs._store.get(SET_ASIDE).toString(), 'the first one')
  assert.equal(fs._store.get(`${SET_ASIDE}-2`), OLD_WRAPPED)
})

test('#1742: a keyring that does not give the key back stores nothing', () => {
  const fs = makeFs({ [KEY_FILE]: OLD_WRAPPED })
  const safeStorage = { ...makeSafeStorage(), decryptString: () => 'ef'.repeat(32) }
  assert.throws(
    () => importRecoveryKey('cd'.repeat(32), { safeStorage, keyFilePath: KEY_FILE, fs, now: NOW }),
    /did not give the key back unchanged\. Nothing was changed\./,
  )
  assert.deepEqual([...fs._store.entries()], [[KEY_FILE, OLD_WRAPPED]])
})

test('#1742: a write that fails leaves the old key file where the app reads it', () => {
  const fs = makeFs({ [KEY_FILE]: OLD_WRAPPED })
  fs.writeFileSync = () => { const e = new Error('ENOSPC: no space left on device'); e.code = 'ENOSPC'; throw e }
  assert.throws(
    () => importRecoveryKey('cd'.repeat(32), { safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, now: NOW }),
    /could not be written \(ENOSPC: no space left on device\)\. Nothing was changed\./,
  )
  assert.deepEqual([...fs._store.entries()], [[KEY_FILE, OLD_WRAPPED]])
})

test('#1742: when the new file cannot be moved into place, the old one is put back', () => {
  const fs = makeFs({ [KEY_FILE]: OLD_WRAPPED })
  const rename = fs.renameSync
  fs.renameSync = (from, to) => {
    if (from.endsWith('.importing')) { const e = new Error('EPERM: operation not permitted'); e.code = 'EPERM'; throw e }
    rename(from, to)
  }
  assert.throws(
    () => importRecoveryKey('cd'.repeat(32), { safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, now: NOW }),
    /could not be written \(EPERM: operation not permitted\)\. Nothing was changed\./,
  )
  assert.equal(fs._store.get(KEY_FILE), OLD_WRAPPED)
  assert.equal(fs.existsSync(SET_ASIDE), false)
})

test('#1742: when the old file cannot be put back either, the error says where it is', () => {
  const fs = makeFs({ [KEY_FILE]: OLD_WRAPPED })
  const rename = fs.renameSync
  let calls = 0
  fs.renameSync = (from, to) => {
    calls += 1
    if (calls > 1) { const e = new Error('EPERM: operation not permitted'); e.code = 'EPERM'; throw e }
    rename(from, to)
  }
  assert.throws(
    () => importRecoveryKey('cd'.repeat(32), { safeStorage: makeSafeStorage(), keyFilePath: KEY_FILE, fs, now: NOW }),
    (e) => e.message.endsWith(`That file is kept, at: ${SET_ASIDE}`) && !/Nothing was changed/.test(e.message),
  )
  assert.equal(fs._store.get(SET_ASIDE), OLD_WRAPPED, 'kept, not lost')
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

// --- What a key error offers, and what it SAYS it offers, agree (#1742) ------------
//
// #1120 (2026-11-21) held every surface to "this version cannot import it yet", with a
// guard that failed the day main.js called `importRecoveryKey` — today. Its successor
// holds the two halves of the import together: a key error tells the researcher to
// choose the import EXACTLY when `recoveryKeyImport` is true, which is what makes
// `key-import.js` draw the button (main.js wires it only on that flag). And no surface
// says "cannot import" any more.

const realFs = require('node:fs')
const MAIN_JS = realFs.readFileSync(path.join(__dirname, 'main.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
const SECURITY_MD = realFs.readFileSync(path.join(__dirname, '..', 'SECURITY.md'), 'utf8')
const { IMPORT_BUTTON_NAME } = require('./key-manager')

/** The error `resolveKey` throws for one stored state. */
function keyErrorFor({ seed, safeStorage, dbFilePath = DB_FILE }) {
  try {
    resolveKey({ safeStorage, keyFilePath: KEY_FILE, dbFilePath, fs: makeFs(seed), randomBytes: fixedRandom })
  } catch (e) {
    return e
  }
  assert.fail('resolveKey did not throw')
}

const WITH_DB = { [DB_FILE]: ENCRYPTED_DB }
const KEY_DECRYPT_BROKEN = { seed: { [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY), ...WITH_DB }, safeStorage: makeSafeStorage({ failDecrypt: true }) }

/** Every key error state, with whether the import can work there. */
const KEY_ERROR_STATES = {
  'KEY_DECRYPT_FAILED, encrypted database': [KEY_DECRYPT_BROKEN, true],
  'KEY_DECRYPT_FAILED, no database': [{ ...KEY_DECRYPT_BROKEN, seed: { [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY) } }, false],
  'KEY_DECRYPT_FAILED, a plaintext database': [{ ...KEY_DECRYPT_BROKEN, seed: { [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY), [DB_FILE]: PLAINTEXT_DB } }, false],
  'KEY_MALFORMED, encrypted database': [{ ...KEY_DAMAGED, seed: { ...KEY_DAMAGED.seed, ...WITH_DB } }, true],
  'KEY_MALFORMED, no database': [KEY_DAMAGED, false],
  'KEY_FILE_MISSING_FOR_ENCRYPTED_DB, keyring usable': [KEY_MISSING, true],
  'KEY_FILE_MISSING_FOR_ENCRYPTED_DB, Linux basic_text': [{ ...KEY_MISSING, safeStorage: makeSafeStorage({ backend: 'basic_text' }) }, false],
  'KEY_FILE_MISSING_FOR_ENCRYPTED_DB, keyring unavailable': [{ ...KEY_MISSING, safeStorage: makeSafeStorage({ available: false }) }, false],
  'KEYRING_UNAVAILABLE_WITH_EXISTING_KEY': [{ ...KEYRING_DOWN, seed: { ...KEYRING_DOWN.seed, ...WITH_DB } }, false],
}

test('#1742: a key error offers the import exactly where it can work — a keyring and an encrypted database', () => {
  for (const [where, [state, offered]] of Object.entries(KEY_ERROR_STATES)) {
    assert.equal(keyErrorFor(state).recoveryKeyImport, offered, where)
  }
})

test('#1742: a key error tells the researcher to choose the import EXACTLY when it is offered', () => {
  const tells = new RegExp(`choose ${IMPORT_BUTTON_NAME}\\b`)
  for (const [where, [state]] of Object.entries(KEY_ERROR_STATES)) {
    const err = keyErrorFor(state)
    assert.equal(tells.test(err.message), err.recoveryKeyImport, `${where}: ${err.message}`)
    assert.ok(err.message.length <= MAX_FATAL_CHARS, `${where}: ${err.message.length} chars`)
  }
})

test('#1742: a database header that cannot be read still gives the KEY error, offering nothing', () => {
  const fs = makeFs({ [KEY_FILE]: Buffer.from('ENC:' + FIXED_KEY), [DB_FILE]: ENCRYPTED_DB })
  fs.readSync = () => { const e = new Error('EIO: i/o error, read'); e.code = 'EIO'; throw e }
  assert.throws(
    () => resolveKey({ safeStorage: makeSafeStorage({ failDecrypt: true }), keyFilePath: KEY_FILE, dbFilePath: DB_FILE, fs, randomBytes: fixedRandom }),
    (e) => e.code === 'KEY_DECRYPT_FAILED' && e.recoveryKeyImport === false && !/choose Import/.test(e.message),
  )
})

test('#1742: without a keyring the missing-key error says how to reach the import, never to choose it', () => {
  const msg = keyErrorFor({ ...KEY_MISSING, safeStorage: makeSafeStorage({ available: false }) }).message
  assert.match(msg, /keep that file: start the system keyring \(on Linux, a Secret Service such as GNOME Keyring\) and open Mixed Measures again to import it\./)
})

test('#1742: no surface still says the import does not exist', () => {
  const texts = {
    ...Object.fromEntries(Object.entries(KEY_ERROR_STATES).map(([where, [state]]) => [where, keyErrorFor(state).message])),
    'the recovery file': recoveryKeyFileContents(FIXED_KEY),
    'SECURITY.md': SECURITY_MD,
  }
  for (const [where, text] of Object.entries(texts)) {
    assert.doesNotMatch(text.replace(/\s+/g, ' '), /cannot (yet )?(import|be recovered)|cannot import (it|this key) yet/i, where)
  }
  // The recovery file names the button by the words the dialog shows.
  assert.match(texts['the recovery file'].replace(/\s+/g, ' '), new RegExp(`choose ${IMPORT_BUTTON_NAME} and pick this file`))
})

test('#1742: the "no surface" scan fires on every sentence it replaced (falsifier)', () => {
  const replaced = [
    'If you saved a recovery key, keep that file: this version of Mixed Measures cannot import it yet.',
    'This version of Mixed Measures cannot import this key yet. Keep the file anyway',
    'saves the key, but this version cannot import it yet, so a lost keychain cannot yet be recovered from inside the app.',
  ]
  for (const sentence of replaced) {
    assert.match(sentence, /cannot (yet )?(import|be recovered)|cannot import (it|this key) yet/i, sentence)
  }
})

test('#1742: main.js offers the import ONLY on the flag, before the engine starts, and wires every half', () => {
  assert.match(MAIN_JS, /registerPrimaryInstance/, 'not the shell entry point')
  assert.match(MAIN_JS, /if \(!err \|\| err\.recoveryKeyImport !== true\) throw err/)
  // The flow's dependencies are ONE builder, shared with the crash dialog's import for a
  // database another installation made (#1742's second half), so the two cannot differ.
  assert.match(MAIN_JS, /runRecoveryKeyImport\(\{ error: err, dialog, clipboard, \.\.\.keyImportDeps\(port\) \}\)/)
  assert.match(MAIN_JS, /function keyImportDeps\(port\) \{[\s\S]*?checkKey: \(keyHex\) => checkKeyOpensDatabase\(\{[\s\S]*?encryptionKeyHex: keyHex[\s\S]*?storeKey: \(keyHex\) => importRecoveryKey\(keyHex,/)
  // The awaited key is the one the engine then starts with — no restart (#1120 review F6):
  // it becomes `launch`'s, and `startEngine` starts the engine from `launch`.
  assert.match(MAIN_JS, /const encryptionKeyHex = await resolveEncryptionKeyOrImport\(port\)[\s\S]*?launch = \{ port, encryptionKeyHex, loopbackToken \}[\s\S]*?await startEngine\(\)/)
  assert.match(MAIN_JS, /const \{ port, encryptionKeyHex, loopbackToken \} = launch[\s\S]*?backend = startBackend\(port, encryptionKeyHex, loopbackToken, generation\)/)
  // A Quit in the import is that failure's one report (#724): latched, then the app quits.
  assert.match(MAIN_JS, /encryptionKeyHex === QUIT_FROM_IMPORT\) \{\s*crashReported = true\s*app\.quit\(\)\s*return/)
  // The quit is held while its dialogs are up (the splash closes after the check).
  assert.match(MAIN_JS, /crashDialogShowing = true\s*try \{\s*return await runRecoveryKeyImport\(/)
})

test('#1120: the decrypt-failed error says the data is unchanged', () => {
  const msg = keyErrorFor(KEY_DECRYPT_BROKEN).message
  assert.match(msg, /^The stored encryption key could not be decrypted/)
  assert.match(msg, /still on this computer, unchanged/)
  assert.match(msg, /For help, email contact@mixedmeasures\.com/)
  assert.ok(msg.length <= MAX_FATAL_CHARS, `${msg.length} chars`)
})
