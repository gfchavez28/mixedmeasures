// #1742 — the recovery-key import's flow, through fakes: every dialog, file and engine
// answer is scripted, so each path is driven without Electron. main.js's wiring is held by
// `key-manager.test.js`'s source scan; the real dialogs are driven in the shell kit.

const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  MAX_RECOVERY_FILE_BYTES,
  KEY_ERROR_BUTTONS,
  KEY_ERROR_TITLE,
  IMPORT_CHOICE,
  COPY_CHOICE,
  QUIT_CHOICE,
  COPIED_NOTE,
  parseRecoveryKeyFile,
  recoveryKeyOpenOptions,
  refusalText,
  runRecoveryKeyImport,
  readRecoveryKeyFile,
} = require('./key-import')
const { recoveryKeyFileContents, IMPORT_BUTTON_NAME } = require('./key-manager')

const KEY = 'ab'.repeat(32)
const OTHER = 'cd'.repeat(32)
const ERROR = Object.assign(new Error('The stored encryption key could not be decrypted … choose Import recovery key and pick that file.'), {
  code: 'KEY_DECRYPT_FAILED',
  recoveryKeyImport: true,
})

// --- parseRecoveryKeyFile ---------------------------------------------------------

test('the recovery file this version writes is read', () => {
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(recoveryKeyFileContents(KEY))), { keyHex: KEY })
})

test('a recovery file an OLDER version wrote is read too (its words differ; its key line does not)', () => {
  // v1.0–1.5.6's text (the SQLCipher plan's), whose "import this key when prompted" #1120 retired.
  const old = [
    'Mixed Measures — at-rest encryption recovery key', '',
    'Keep this file private. It is the ONLY way to recover your encrypted',
    'database if this computer\'s system keychain is lost or you move to a new machine.', '',
    'To recover: reinstall Mixed Measures and import this key when prompted.', '',
    `Recovery key: ${KEY}`, '',
  ].join('\r\n')
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(old)), { keyHex: KEY })
})

test('a file holding only the key — pasted from a password manager — is read, in any case, with a BOM or spaces', () => {
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(`${KEY.toUpperCase()}\n`)), { keyHex: KEY })
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(`﻿  ${KEY}  `)), { keyHex: KEY })
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(`my key: ${KEY} (saved 2026)`)), { keyHex: KEY })
})

test('the labelled line wins over any other 64-hex value in the file', () => {
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(`note ${OTHER}\nRecovery key: ${KEY}\n`)), { keyHex: KEY })
})

test('no key, a near-miss, or two different keys is refused, never guessed', () => {
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from('hello')), { problem: 'no-key' })
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(KEY.slice(1))), { problem: 'no-key' }, '63 hex')
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(`${KEY}a`)), { problem: 'no-key' }, '65 hex is not a key')
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(`Recovery key: ${KEY}0`)), { problem: 'no-key' }, 'a labelled 65 is not a key either')
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(`${KEY}\n${OTHER}\n`)), { problem: 'several-keys' })
  assert.deepEqual(parseRecoveryKeyFile(Buffer.from(`${KEY}\n${KEY.toUpperCase()}\n`)), { keyHex: KEY }, 'the same key twice is one key')
})

// --- readRecoveryKeyFile ----------------------------------------------------------

test('a large file is refused by its SIZE, without being read', () => {
  let read = false
  const fs = { statSync: () => ({ size: MAX_RECOVERY_FILE_BYTES + 1 }), readFileSync: () => { read = true } }
  assert.deepEqual(readRecoveryKeyFile('/videos/interview.mp4', fs), { problem: 'too-large' })
  assert.equal(read, false)
})

test('a file that cannot be read says why, by its code', () => {
  const fs = { statSync: () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }) } }
  assert.deepEqual(readRecoveryKeyFile('/x', fs), { problem: 'unreadable-file', detail: 'EACCES' })
})

// --- the picker -------------------------------------------------------------------

test('the picker opens where the Save dialog put the file, takes one file, and stays out of recent files', () => {
  const opts = recoveryKeyOpenOptions('/home/me/Downloads')
  assert.equal(opts.defaultPath, '/home/me/Downloads')
  assert.deepEqual([...opts.properties].sort(), ['dontAddToRecent', 'openFile'])
  assert.deepEqual(opts.filters[0], { name: 'Text', extensions: ['txt'] })
  assert.equal(recoveryKeyOpenOptions(undefined).defaultPath, undefined)
})

// --- runRecoveryKeyImport -----------------------------------------------------------

/**
 * A scripted run. `answers` are consumed in order by `showMessageBox` (a number: the
 * response) and `showOpenDialog` (an object: its result). Everything shown is recorded.
 */
function harness({ answers, file = Buffer.from(recoveryKeyFileContents(KEY)), check = { result: 'opens' }, store, copyFails = false } = {}) {
  const queue = [...answers]
  const shown = []
  const calls = { checked: [], stored: [], order: [], copied: [] }
  const next = (kind) => {
    assert.ok(queue.length, `the flow asked for another ${kind} than the script has`)
    return queue.shift()
  }
  const dialog = {
    showMessageBox: async (opts) => { shown.push(opts); return { response: next('message box') } },
    showOpenDialog: async (opts) => { shown.push({ open: opts }); return next('open dialog') },
  }
  const clipboard = {
    writeText: async (text) => {
      if (copyFails) throw new Error('no clipboard')
      calls.copied.push(text)
    },
  }
  const run = runRecoveryKeyImport({
    error: ERROR,
    dialog,
    clipboard,
    readKeyFile: (p) => (typeof file === 'function' ? file(p) : { bytes: file }),
    checkKey: async (keyHex) => { calls.order.push('check'); calls.checked.push(keyHex); return typeof check === 'function' ? check(keyHex) : check },
    storeKey: store || ((keyHex) => { calls.stored.push(keyHex); return { keyHex, setAside: '/u/mm-encryption.key.replaced-X' } }),
    defaultDir: '/home/me/Downloads',
    onChecking: () => calls.order.push('splash up'),
    onChecked: () => calls.order.push('splash down'),
  })
  return { run, shown, calls, queue }
}

const PICK = { canceled: false, filePaths: ['/home/me/Downloads/mixed-measures-recovery-key.txt'] }
const USE = 0
const CANCEL = 1
const OK = 0

test('the key error dialog: the error\'s own words, the import first, Escape is Quit', async () => {
  const { run, shown } = harness({ answers: [QUIT_CHOICE] })
  assert.deepEqual(await run, { quit: true })
  const [first] = shown
  assert.equal(first.title, KEY_ERROR_TITLE)
  assert.equal(first.message, ERROR.message)
  assert.deepEqual(first.buttons, KEY_ERROR_BUTTONS)
  assert.equal(first.buttons[IMPORT_CHOICE], `${IMPORT_BUTTON_NAME}…`, 'the words the message tells them to choose')
  assert.equal(first.defaultId, IMPORT_CHOICE)
  assert.equal(first.cancelId, QUIT_CHOICE)
  assert.equal(shown.length, 1, 'Quit asks nothing more')
})

test('the whole import: pick, check (splash up meanwhile), confirm, store — then the key is returned', async () => {
  const { run, shown, calls } = harness({ answers: [IMPORT_CHOICE, PICK, USE] })
  assert.deepEqual(await run, { keyHex: KEY, setAside: '/u/mm-encryption.key.replaced-X' })
  assert.deepEqual(calls.order, ['splash up', 'check', 'splash down'])
  assert.deepEqual(calls.checked, [KEY])
  assert.deepEqual(calls.stored, [KEY])
  const confirm = shown[2]
  assert.match(confirm.message, /This recovery key opens your data/)
  assert.match(confirm.detail, /kept beside it under a new name, not deleted/)
  assert.equal(confirm.cancelId, CANCEL)
})

test('a WRONG key is refused after the check, nothing is stored, and the researcher is back where they started', async () => {
  const { run, shown, calls } = harness({ answers: [IMPORT_CHOICE, PICK, OK, QUIT_CHOICE], check: { result: 'not_a_database' } })
  assert.deepEqual(await run, { quit: true })
  assert.deepEqual(calls.stored, [])
  assert.match(shown[2].message, /This recovery key does not open your data/)
  assert.match(shown[2].message, /Nothing was changed\./)
  assert.equal(shown[3].title, KEY_ERROR_TITLE, 'back to the key error, to try another file or quit')
})

test('every answer but "opens" stores nothing, and says why', async () => {
  const answers = [
    [{ result: 'absent' }, /no database here/],
    [{ result: 'unreadable' }, /could not read your data with this recovery key/],
    [{ result: 'failed', reason: 'the check did not finish in time' }, /could not check this recovery key: the check did not finish in time\./],
    [null, /could not check this recovery key/],
  ]
  for (const [check, says] of answers) {
    const { run, shown, calls } = harness({ answers: [IMPORT_CHOICE, PICK, OK, QUIT_CHOICE], check })
    assert.deepEqual(await run, { quit: true })
    assert.deepEqual(calls.stored, [], JSON.stringify(check))
    assert.match(shown[2].message, says)
  }
})

test('the splash comes down even when the check throws', async () => {
  const { run, calls } = harness({ answers: [IMPORT_CHOICE, PICK], check: () => { throw new Error('boom') } })
  await assert.rejects(run, /boom/)
  assert.deepEqual(calls.order, ['splash up', 'check', 'splash down'])
})

test('Cancel at the confirmation stores nothing and goes back', async () => {
  const { run, shown, calls } = harness({ answers: [IMPORT_CHOICE, PICK, CANCEL, QUIT_CHOICE] })
  assert.deepEqual(await run, { quit: true })
  assert.deepEqual(calls.stored, [])
  assert.equal(shown[3].title, KEY_ERROR_TITLE)
})

test('a cancelled picker goes back without reading anything', async () => {
  let read = 0
  const { run, calls } = harness({ answers: [IMPORT_CHOICE, { canceled: true, filePaths: [] }, QUIT_CHOICE], file: () => { read += 1; return { bytes: Buffer.from('') } } })
  assert.deepEqual(await run, { quit: true })
  assert.equal(read, 0)
  assert.deepEqual(calls.checked, [])
})

test('a file with no key, or two, or too large, is refused BEFORE any check', async () => {
  const cases = [
    [() => ({ bytes: Buffer.from('a shopping list') }), /does not hold a recovery key/],
    [() => ({ bytes: Buffer.from(`${KEY}\n${OTHER}`) }), /more than one value that looks like a recovery key/],
    [() => ({ problem: 'too-large' }), /too large to be a recovery key file/],
    [() => ({ problem: 'unreadable-file', detail: 'EACCES' }), /could not be read \(EACCES\)/],
  ]
  for (const [file, says] of cases) {
    const { run, shown, calls } = harness({ answers: [IMPORT_CHOICE, PICK, OK, QUIT_CHOICE], file })
    assert.deepEqual(await run, { quit: true })
    assert.deepEqual(calls.checked, [], String(says))
    assert.match(shown[2].message, says)
  }
})

test('a store that fails says so in the store\'s own words, and goes back', async () => {
  const store = () => { throw new Error('It could not be written (ENOSPC). Nothing was changed.') }
  const { run, shown } = harness({ answers: [IMPORT_CHOICE, PICK, USE, OK, QUIT_CHOICE], store })
  assert.deepEqual(await run, { quit: true })
  assert.equal(shown[3].message, 'This recovery key opens your data, but it was not stored. It could not be written (ENOSPC). Nothing was changed.')
})

test('a second try after a refusal can succeed', async () => {
  let n = 0
  const check = () => ({ result: (n += 1) === 1 ? 'not_a_database' : 'opens' })
  const { run, calls } = harness({ answers: [IMPORT_CHOICE, PICK, OK, IMPORT_CHOICE, PICK, USE], check })
  assert.deepEqual(await run, { keyHex: KEY, setAside: '/u/mm-encryption.key.replaced-X' })
  assert.equal(calls.checked.length, 2)
})

test('Copy details copies the error, says so on the same dialog, and keeps it up', async () => {
  const { run, shown, calls } = harness({ answers: [COPY_CHOICE, QUIT_CHOICE] })
  assert.deepEqual(await run, { quit: true })
  assert.deepEqual(calls.copied, [`${KEY_ERROR_TITLE}\n\n${ERROR.message}`])
  assert.ok(shown[1].detail.startsWith(COPIED_NOTE), shown[1].detail)
  assert.equal(shown[1].message, ERROR.message)
})

test('a copy that fails says so, and the dialog still comes back', async () => {
  const { run, shown } = harness({ answers: [COPY_CHOICE, QUIT_CHOICE], copyFails: true })
  assert.deepEqual(await run, { quit: true })
  assert.match(shown[1].detail, /could not be copied/)
})

test('every refusal but the store\'s says nothing was changed (the store\'s carries its own sentence)', () => {
  const kinds = ['too-large', 'unreadable-file', 'no-key', 'several-keys', 'not_a_database', 'absent', 'unreadable', 'failed', 'anything-else']
  for (const kind of kinds) assert.match(refusalText(kind, 'x'), /Nothing was changed\.$/, kind)
  assert.doesNotMatch(refusalText('store-failed', 'the store said this.'), /Nothing was changed/)
})
