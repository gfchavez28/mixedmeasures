// #1742 (its second half) — the crash dialog's *Restore the newest backup*: the flow and
// its words (`startup-restore.js`), the engine steps it runs (`backend-process.js::
// runStartupRestoreStep`), the kind line that turns it on (`fatal-error.js`), the
// recovery-key import it reuses (`key-import.js::importKeyFromFile`), and main.js's wiring.
// The engine's half — which backup, the restore itself, the line — is
// `backend/tests/test_startup_restore_1742.py`, which also pins the constants mirrored here.

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')

const {
  RESTORE_BUTTON,
  IMPORT_BUTTON,
  BACKUP_LABELS,
  KEPT_LINE,
  confirmDialogOptions,
  noneDialogOptions,
  runStartupRestore,
} = require('./startup-restore')
const {
  STARTUP_RESTORE_PREFIX,
  STARTUP_RESTORE_RESULTS,
  STARTUP_RESTORE_FIND_TIMEOUT_MS,
  parseStartupRestoreOutput,
  runStartupRestoreStep,
  splashHtmlFor,
  SPLASH_FINDING_TEXT,
  SPLASH_RESTORING_TEXT,
  waitForHealth,
} = require('./backend-process')
const {
  MM_FATAL_PREFIX,
  MM_FATAL_KIND_PREFIX,
  FATAL_KINDS,
  COPIED_NOTE,
  createFatalLineCollector,
} = require('./fatal-error')
const { importKeyFromFile, confirmOptions, confirmOtherInstallationOptions } = require('./key-import')

const TEXT = {
  title: 'Mixed Measures could not start',
  message: 'The Mixed Measures database is damaged and could not be read. Nothing has been changed or deleted…',
  detail: 'The app will close. (engine exit code 3)',
}
const ISO = (s) => `2026-12-${s}+00:00`
const fmt = (iso) => `<${iso}>`
const FOUND = {
  result: 'found',
  backup: { filename: 'auto_20261210_120000.mmbackup', backup_type: 'auto', taken_at: ISO('10T12:00:00') },
  projects: ['Interviews', 'Survey'],
  projects_unavailable: false,
  recording_count: 0,
  warnings: [],
  withdrawal_after: null,
  skipped: [],
}

/** A scripted dialog: answers `showMessageBox` from `answers` (a button LABEL or index). */
function scriptedDialog(answers) {
  const shown = []
  return {
    shown,
    async showMessageBox(options) {
      shown.push(options)
      const answer = answers.shift()
      if (answer === undefined) throw new Error(`no scripted answer for "${options.title}"`)
      const response = typeof answer === 'number' ? answer : options.buttons.indexOf(answer)
      assert.ok(response >= 0, `"${answer}" is not a button of "${options.title}": ${options.buttons}`)
      return { response }
    },
  }
}

function run(overrides) {
  const working = []
  return {
    working,
    promise: runStartupRestore({
      text: TEXT,
      kind: 'database_damaged',
      clipboard: { writeText: async () => {} },
      findCandidate: async () => FOUND,
      restoreBackup: async () => ({ result: 'restored', pre_restore_backup: 'pre_restore_x.mmbackup' }),
      onWorking: (phase) => working.push(phase),
      onDone: () => working.push('done'),
      formatTakenAt: fmt,
      ...overrides,
    }),
  }
}

// ── the flow ─────────────────────────────────────────────────────────────────────

test('damaged: the offer → the newest backup named → Restore → restored', async () => {
  const dialog = scriptedDialog([RESTORE_BUTTON, 'Restore'])
  const restored = []
  const { promise, working } = run({ dialog, restoreBackup: async (f) => { restored.push(f); return { result: 'restored' } } })
  assert.deepEqual(await promise, { restored: { result: 'restored' } })
  const [offer, confirm] = dialog.shown
  assert.equal(offer.title, TEXT.title)
  assert.equal(offer.message, TEXT.message, "the engine's guidance is the message, verbatim")
  assert.deepEqual(offer.buttons, [RESTORE_BUTTON, 'Copy details', 'Quit'])
  assert.equal(offer.cancelId, 2, 'Escape is Quit')
  assert.match(offer.detail, /Your current data is kept/)
  assert.match(offer.detail, /Quit closes Mixed Measures and changes nothing\./)
  assert.equal(confirm.message, `Restore the Automatic backup from <${ISO('10T12:00:00')}>?`)
  assert.match(confirm.detail, /It holds 2 projects: Interviews, Survey\./)
  assert.ok(confirm.detail.endsWith(KEPT_LINE))
  assert.deepEqual(restored, ['auto_20261210_120000.mmbackup'], 'the backup FIND named, by its file name')
  assert.deepEqual(working, ['finding', 'done', 'restoring', 'done'], 'the splash says each step')
})

test('Quit (or Escape) quits, and nothing runs', async () => {
  for (const answer of ['Quit', 2]) {
    let asked = false
    const dialog = scriptedDialog([answer])
    const { promise } = run({ dialog, findCandidate: async () => { asked = true } })
    assert.deepEqual(await promise, { quit: true })
    assert.equal(asked, false)
  }
})

test('Cancel at the confirmation goes back to the offer, and restores nothing', async () => {
  let restored = 0
  const dialog = scriptedDialog([RESTORE_BUTTON, 'Cancel', 'Quit'])
  const { promise } = run({ dialog, restoreBackup: async () => { restored += 1 } })
  assert.deepEqual(await promise, { quit: true })
  assert.equal(restored, 0)
  assert.equal(dialog.shown[2].buttons[0], RESTORE_BUTTON)
})

test('Copy details copies the whole dialog and says so in the next one', async () => {
  const copied = []
  const dialog = scriptedDialog(['Copy details', 'Quit'])
  const { promise } = run({ dialog, clipboard: { writeText: async (t) => { copied.push(t) } } })
  await promise
  assert.equal(copied.length, 1)
  assert.ok(copied[0].includes(TEXT.message) && copied[0].includes('engine exit code 3'), 'the support detail rides the copy')
  assert.ok(dialog.shown[1].detail.startsWith(`${COPIED_NOTE}\n\n`))
})

test('no backup at all: said, nothing changed, back to the offer', async () => {
  const dialog = scriptedDialog([RESTORE_BUTTON, 'OK', 'Quit'])
  const { promise } = run({ dialog, findCandidate: async () => ({ result: 'none', reason: 'no_backups', skipped: [] }) })
  assert.deepEqual(await promise, { quit: true })
  assert.match(dialog.shown[1].message, /no Automatic, On quit or Downloaded backup\. Nothing was changed\./)
})

test('none usable: each backup named with why', () => {
  const options = noneDialogOptions({
    result: 'none', reason: 'none_usable',
    skipped: [{ filename: 'auto_1', backup_type: 'auto', taken_at: 'T1', reason: 'its database could not be opened' }],
  }, fmt)
  assert.match(options.message, /None of the backups .* can be restored\. Nothing was changed\./)
  assert.equal(options.detail, 'The Automatic backup from <T1>: its database could not be opened.')
})

test('the confirmation says a newer backup that could not be used, and a withdrawal made after', () => {
  const options = confirmDialogOptions({
    ...FOUND,
    skipped: [
      { filename: 'shutdown_x', backup_type: 'shutdown', taken_at: 'T9', reason: 'its database failed its integrity check' },
      { filename: 'auto_y', backup_type: 'auto', taken_at: 'T8', reason: 'x' },
    ],
    withdrawal_after: 'TW',
    warnings: ['This backup was made by an earlier version of Mixed Measures (1.7.0).'],
  }, fmt)
  assert.match(options.detail, /A newer backup could not be used: the On quit backup from <T9> \(its database failed its integrity check\)\. 1 more backup could not be used either\./)
  assert.match(options.detail, /withdrawn after this backup was taken \(a “Before a withdrawal” backup is from <TW>\)\. Restoring brings that data back: withdraw it again/)
  assert.match(options.detail, /made by an earlier version/, "the preview's own warnings ride along")
  assert.deepEqual(options.buttons, ['Restore', 'Cancel'])
})

test('the confirmation lists at most five names, and says when the list could not be read', () => {
  const many = confirmDialogOptions({ ...FOUND, projects: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, fmt)
  assert.match(many.detail, /It holds 7 projects: a, b, c, d, e, and 2 more\./)
  const one = confirmDialogOptions({ ...FOUND, projects: ['only'] }, fmt)
  assert.match(one.detail, /It holds 1 project: only\./)
  const unknown = confirmDialogOptions({ ...FOUND, projects: [], projects_unavailable: true }, fmt)
  assert.match(unknown.detail, /could not be read when it was made/)
  assert.doesNotMatch(unknown.detail, /no projects/, 'an unreadable list is never "no projects"')
})

for (const result of ['not_started', 'partway', 'failed']) {
  test(`a restore that ends ${result} says the engine's sentence and goes back to the offer`, async () => {
    const message = `The restore … (${result}). Nothing was changed.`
    const dialog = scriptedDialog([RESTORE_BUTTON, 'Restore', 'OK', 'Quit'])
    const { promise } = run({ dialog, restoreBackup: async () => ({ result, message }) })
    assert.deepEqual(await promise, { quit: true })
    assert.equal(dialog.shown[2].message, message)
    assert.equal(dialog.shown[2].title, result === 'partway' ? 'The restore did not finish' : 'The backup was not restored')
  })
}

test('#1958: a backup the restore refused as unrestorable is passed back, and find skips it — a SECOND round reaches the older one', async () => {
  // The loop the audit found: a damaged member passes the preview, the restore refuses
  // it, and find — asked again with no memory — named the same file every time.
  const OLDER = { ...FOUND, backup: { filename: 'auto_20261209_120000.mmbackup', backup_type: 'auto', taken_at: ISO('09T12:00:00') } }
  const asked = []
  const restored = []
  const dialog = scriptedDialog([RESTORE_BUTTON, 'Restore', 'OK', RESTORE_BUTTON, 'Restore'])
  const { promise } = run({
    dialog,
    findCandidate: async (unusable) => {
      asked.push(unusable)
      return FOUND.backup.filename in unusable ? OLDER : FOUND
    },
    restoreBackup: async (f) => {
      restored.push(f)
      return f === FOUND.backup.filename
        ? { result: 'not_started', backup_unusable: true, unusable_reason: 'part of it is damaged', message: 'This backup could not be restored…' }
        : { result: 'restored' }
    },
  })
  assert.deepEqual(await promise, { restored: { result: 'restored' } })
  assert.deepEqual(asked, [{}, { [FOUND.backup.filename]: 'part of it is damaged' }])
  assert.deepEqual(restored, [FOUND.backup.filename, OLDER.backup.filename], 'never the refused one twice')
})

test('#1958: a stop that was NOT the backup\'s (a full disk, another program) is tried again — the newest is still the one to restore', async () => {
  const asked = []
  const dialog = scriptedDialog([RESTORE_BUTTON, 'Restore', 'OK', RESTORE_BUTTON, 'Restore', 'OK', 'Quit'])
  const { promise } = run({
    dialog,
    findCandidate: async (unusable) => { asked.push(unusable); return FOUND },
    restoreBackup: async () => ({ result: 'not_started', message: 'Free some disk space, then try again.' }),
  })
  assert.deepEqual(await promise, { quit: true })
  assert.deepEqual(asked, [{}, {}])
})

test("a step the ENGINE could not answer is said in the shell's words, never as a restore", async () => {
  const dialog = scriptedDialog([RESTORE_BUTTON, 'OK', RESTORE_BUTTON, 'Restore', 'OK', 'Quit'])
  let finds = 0
  const { promise } = run({
    dialog,
    findCandidate: async () => (++finds === 1 ? { result: 'failed', reason: 'the engine gave no answer (exit code 1)' } : FOUND),
    restoreBackup: async () => ({ result: 'failed', reason: 'the engine gave no answer (signal SIGKILL)' }),
  })
  assert.deepEqual(await promise, { quit: true })
  assert.equal(dialog.shown[1].message, 'Mixed Measures could not look for a backup: the engine gave no answer (exit code 1). Nothing was changed.')
  assert.match(dialog.shown[4].message, /could not finish the restore: the engine gave no answer \(signal SIGKILL\)\. If it had begun replacing your data/)
})

// ── the import, for a database another installation made ─────────────────────────

test('not opened + import offered: four buttons, and the sentence says which fits', async () => {
  const dialog = scriptedDialog([IMPORT_BUTTON])
  const { promise } = run({
    dialog, kind: 'database_not_opened', importOffered: true,
    importKey: async () => ({ keyHex: 'ab'.repeat(32), setAside: '/u/mm-encryption.key.replaced-x' }),
  })
  assert.deepEqual(await promise, { imported: { keyHex: 'ab'.repeat(32), setAside: '/u/mm-encryption.key.replaced-x' } })
  const offer = dialog.shown[0]
  assert.deepEqual(offer.buttons, [RESTORE_BUTTON, IMPORT_BUTTON, 'Copy details', 'Quit'])
  assert.equal(offer.cancelId, 3)
  assert.match(offer.detail, /^If you copied this data from another computer or installation, choose Import recovery key/)
})

test('the import is offered ONLY for a database that would not open, and only when asked for', async () => {
  for (const [kind, importOffered] of [['database_damaged', true], ['database_not_opened', false]]) {
    const dialog = scriptedDialog(['Quit'])
    await run({ dialog, kind, importOffered }).promise
    assert.ok(!dialog.shown[0].buttons.includes(IMPORT_BUTTON), `${kind}, offered=${importOffered}`)
    assert.doesNotMatch(dialog.shown[0].detail, /Import recovery key/)
  }
})

test('an import that goes back (cancelled, refused) returns to the offer', async () => {
  const dialog = scriptedDialog([IMPORT_BUTTON, 'Quit'])
  const { promise } = run({ dialog, kind: 'database_not_opened', importOffered: true, importKey: async () => ({ back: true }) })
  assert.deepEqual(await promise, { quit: true })
  assert.equal(dialog.shown.length, 2)
})

test("importKeyFromFile stores only after the check opens AND the given confirmation says yes", async () => {
  const shown = []
  const answers = [{ response: 0 }]
  const dialog = {
    showOpenDialog: async () => ({ canceled: false, filePaths: ['/k.txt'] }),
    showMessageBox: async (o) => { shown.push(o); return answers.shift() },
  }
  const stored = []
  const out = await importKeyFromFile({
    dialog,
    readKeyFile: () => ({ bytes: Buffer.from(`Recovery key: ${'cd'.repeat(32)}\n`) }),
    checkKey: async () => ({ result: 'opens' }),
    storeKey: (k) => { stored.push(k); return { keyHex: k, setAside: null } },
    confirm: confirmOtherInstallationOptions(),
  })
  assert.deepEqual(out, { keyHex: 'cd'.repeat(32), setAside: null })
  assert.deepEqual(stored, ['cd'.repeat(32)])
  assert.match(shown[0].detail, /backups this installation made .* will not open with this one/)
})

test('the other-installation confirmation defaults to Cancel; the key-error one to the key', () => {
  const other = confirmOtherInstallationOptions()
  assert.equal(other.buttons[other.defaultId], 'Cancel', 'replacing a WORKING key is never the default')
  assert.equal(confirmOptions().buttons[confirmOptions().defaultId], 'Use this key')
})

test('importKeyFromFile goes back, storing nothing, on a wrong key or a cancelled confirmation', async () => {
  for (const [check, confirmAnswer] of [[{ result: 'not_a_database' }, null], [{ result: 'opens' }, { response: 1 }]]) {
    const stored = []
    const dialog = {
      showOpenDialog: async () => ({ canceled: false, filePaths: ['/k.txt'] }),
      showMessageBox: async () => confirmAnswer || { response: 0 },
    }
    const out = await importKeyFromFile({
      dialog,
      readKeyFile: () => ({ bytes: Buffer.from('ab'.repeat(32)) }),
      checkKey: async () => check,
      storeKey: (k) => { stored.push(k); return { keyHex: k } },
    })
    assert.deepEqual(out, { back: true })
    assert.deepEqual(stored, [])
  }
})

// ── the engine steps ─────────────────────────────────────────────────────────────

function fakeSpawn(script, seen = {}) {
  return (exe, args, options) => {
    seen.exe = exe
    seen.options = options
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stdout.setEncoding = () => {}
    child.stderr = new EventEmitter()
    child.pid = 4242
    child.kill = () => { seen.killed = true }
    setImmediate(() => script(child))
    return child
  }
}

test('parseStartupRestoreOutput: the last well-formed line, with a known result', () => {
  const line = (o) => `${STARTUP_RESTORE_PREFIX}${JSON.stringify(o)}`
  assert.deepEqual(parseStartupRestoreOutput(`noise\n${line({ result: 'found', a: 1 })}\n`), { result: 'found', a: 1 })
  assert.equal(parseStartupRestoreOutput(line({ result: 'maybe' })), null, 'an unknown result is no answer')
  assert.equal(parseStartupRestoreOutput(`${STARTUP_RESTORE_PREFIX}{not json`), null)
  assert.equal(parseStartupRestoreOutput(''), null)
  for (const result of STARTUP_RESTORE_RESULTS) assert.equal(parseStartupRestoreOutput(line({ result })).result, result)
})

test('run: the ENGINE restores the named backup — MM_STARTUP_RESTORE=run, no timeout', async () => {
  const seen = {}
  const timers = []
  const answer = { result: 'restored', pre_restore_backup: 'p' }
  const res = await runStartupRestoreStep({
    spawn: fakeSpawn((child) => {
      const text = `${STARTUP_RESTORE_PREFIX}${JSON.stringify(answer)}\n`
      child.stdout.emit('data', text.slice(0, 9))
      child.stdout.emit('data', text.slice(9)) // split across chunks
      child.emit('close', 0, null)
    }, seen),
    exe: '/x/mm-backend', env: { MM_DATABASE_PATH: '/u/db' }, step: 'run', backup: 'auto_1.mmbackup',
    setTimer: (...a) => { timers.push(a); return 1 },
  })
  assert.deepEqual(res, answer)
  assert.equal(seen.options.env.MM_STARTUP_RESTORE, 'run')
  assert.equal(seen.options.env.MM_STARTUP_RESTORE_BACKUP, 'auto_1.mmbackup')
  assert.equal(seen.options.env.MM_DATABASE_PATH, '/u/db')
  assert.deepEqual(timers, [], 'a restore is never cut short')
})

test('find: MM_STARTUP_RESTORE=find, no backup named, under its own timeout', async () => {
  const seen = {}
  let timeout = null
  await runStartupRestoreStep({
    spawn: fakeSpawn((child) => {
      child.stdout.emit('data', `${STARTUP_RESTORE_PREFIX}{"result": "none", "reason": "no_backups", "skipped": []}\n`)
      child.emit('close', 0, null)
    }, seen),
    exe: '/x', env: {}, step: 'find',
    setTimer: (_fn, ms) => { timeout = ms; return 1 }, clearTimer: () => {},
  })
  assert.equal(seen.options.env.MM_STARTUP_RESTORE, 'find')
  assert.equal('MM_STARTUP_RESTORE_BACKUP' in seen.options.env, false)
  assert.equal('MM_STARTUP_RESTORE_SKIP' in seen.options.env, false, 'nothing to skip, nothing set')
  assert.equal(timeout, STARTUP_RESTORE_FIND_TIMEOUT_MS)
})

test('#1958: find carries the backups to skip as JSON, { filename: reason }; run never does', async () => {
  for (const step of ['find', 'run']) {
    const seen = {}
    await runStartupRestoreStep({
      spawn: fakeSpawn((child) => {
        child.stdout.emit('data', `${STARTUP_RESTORE_PREFIX}{"result": "none", "reason": "none_usable", "skipped": []}\n`)
        child.emit('close', 0, null)
      }, seen),
      exe: '/x', env: {}, step, backup: 'b', unusable: { 'shutdown_1.mmbackup': 'part of it is damaged' },
      setTimer: () => 1, clearTimer: () => {},
    })
    if (step === 'find') {
      assert.deepEqual(JSON.parse(seen.options.env.MM_STARTUP_RESTORE_SKIP), { 'shutdown_1.mmbackup': 'part of it is damaged' })
    } else {
      assert.equal('MM_STARTUP_RESTORE_SKIP' in seen.options.env, false)
    }
  }
})

test('an engine that exits without the line is "failed", with the shell\'s reason — never a restore', async () => {
  const res = await runStartupRestoreStep({
    spawn: fakeSpawn((child) => { child.stdout.emit('data', 'Traceback…\n'); child.emit('close', 1, null) }),
    exe: '/x', env: {}, step: 'run', backup: 'b',
  })
  assert.deepEqual(res, { result: 'failed', reason: 'the engine gave no answer (exit code 1)' })
})

test('a find that outruns its timeout is killed and "failed"', async () => {
  const seen = {}
  let fire
  const pending = runStartupRestoreStep({
    spawn: fakeSpawn(() => {}, seen), exe: '/x', env: {}, step: 'find',
    setTimer: (fn) => { fire = fn; return 1 }, clearTimer: () => {},
  })
  await new Promise((r) => setImmediate(r))
  fire()
  assert.deepEqual(await pending, { result: 'failed', reason: 'it did not finish in time' })
  assert.equal(seen.killed, true)
})

test('the splash says which restore step runs; other phases are unchanged', () => {
  const html = '<div class="main">Mixed Measures</div><div class="sub">Starting the local engine…</div>'
  assert.ok(splashHtmlFor(html, 'finding').includes(SPLASH_FINDING_TEXT))
  assert.ok(splashHtmlFor(html, 'restoring').includes(SPLASH_RESTORING_TEXT))
  assert.equal(splashHtmlFor(html, 'starting'), html)
  assert.equal(splashHtmlFor(html, 'toString'), html, 'an inherited name is not a phase')
})

test("waitForHealth marks an engine that EXITED, so the start's catch can leave the report to it", async () => {
  await assert.rejects(
    waitForHealth(1, { token: 't', isExited: () => true }),
    (err) => err.exited === true && /exited before it became healthy/.test(err.message),
  )
})

// ── the kind line ────────────────────────────────────────────────────────────────

test('the collector reads the KIND from its own complete line, and never as a message', () => {
  const c = createFatalLineCollector()
  const out = Buffer.from(`INFO noise\n${MM_FATAL_PREFIX}The database is damaged.\n${MM_FATAL_KIND_PREFIX}database_damaged\n`)
  for (let i = 0; i < out.length; i += 7) c.push(out.subarray(i, i + 7)) // split everywhere
  assert.deepEqual(c.lines(), ['The database is damaged.'])
  assert.equal(c.kind(), 'database_damaged')
})

test('no kind line, an unknown word, or an unfinished line: no kind', () => {
  const none = createFatalLineCollector()
  none.push(`${MM_FATAL_PREFIX}Disk full.\n`)
  assert.equal(none.kind(), null)
  const unknown = createFatalLineCollector()
  unknown.push(`${MM_FATAL_KIND_PREFIX}database_on_fire\n`)
  assert.equal(unknown.kind(), null)
  const unfinished = createFatalLineCollector()
  unfinished.push(`${MM_FATAL_KIND_PREFIX}database_damaged`)
  assert.equal(unfinished.kind(), null, 'the backend ends its kind line; a partial one is not trusted')
  for (const kind of FATAL_KINDS) {
    const c = createFatalLineCollector()
    c.push(`${MM_FATAL_KIND_PREFIX}${kind}\n`)
    assert.equal(c.kind(), kind)
  }
})

// ── words shared with the app, and the wiring ─────────────────────────────────────

test("the confirmation names a backup as Backup history does (frontend's BACKUP_TYPE_LABELS)", () => {
  const ts = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'src', 'lib', 'backup-history.ts'), 'utf8')
  const found = Object.keys(BACKUP_LABELS)
  assert.deepEqual(found.sort(), ['auto', 'manual', 'shutdown'])
  for (const [type, label] of Object.entries(BACKUP_LABELS)) {
    assert.match(ts, new RegExp(`\\b${type}: \\{ label: '${label}'`), `${type} is "${label}" in Backup history`)
  }
})

test('main.js: the offer only for a named kind while starting; the restart from `launch`; the generation guard', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  const report = main.slice(main.indexOf('function reportCrash('), main.indexOf('function offerStartupRestore('))
  assert.match(report, /const kind = fatalCollector \? fatalCollector\.kind\(\) : null\s*if \(kind && launch && !mainWindow\) \{\s*offerStartupRestore\(text, kind\)\s*return/)
  // The offer comes AFTER the latch, so nothing else reports this failure meanwhile.
  assert.ok(report.indexOf('crashReported = true') < report.indexOf('offerStartupRestore('))
  const offer = main.slice(main.indexOf('function offerStartupRestore('), main.indexOf('function showWorkingSplash('))
  assert.match(offer, /runStartupRestoreStep\(\{\s*spawn, exe: engineExePath\(\), env, step: name, backup, log, unusable,/)
  // #1958: what a restore refused reaches find — the one line that closes the loop.
  assert.match(offer, /findCandidate: \(unusable\) => step\('find', undefined, unusable\)/)
  assert.match(offer, /encryptionKeyHex: launch\.encryptionKeyHex/)
  assert.match(offer, /importOffered: launch\.encryptionKeyHex !== null && safeStorage\.isEncryptionAvailable\(\)/)
  assert.match(offer, /confirm: confirmOtherInstallationOptions\(\)/)
  assert.match(offer, /crashDialogShowing = true/)
  assert.match(offer, /if \(outcome\.imported\) \{\s*launch\.encryptionKeyHex = outcome\.imported\.keyHex/)
  assert.match(offer, /restartEngine\(\)\s*return\s*\}\s*app\.quit\(\)/)
  const restart = main.slice(main.indexOf('function restartEngine('), main.indexOf('function createSplash('))
  for (const reset of ['crashReported = false', 'fatalCollector = null', 'backend = null', 'backendExited = false']) {
    assert.ok(restart.includes(reset), `restartEngine resets ${reset}`)
  }
  assert.match(restart, /startEngine\(\)/)
  const start = main.slice(main.indexOf('async function startEngine('))
  assert.match(start, /const generation = \+\+engineGeneration/)
  assert.match(start, /backend = startBackend\(port, encryptionKeyHex, loopbackToken, generation\)/)
  assert.match(start, /\} catch \(err\) \{\s*if \(generation !== engineGeneration\) return/)
  const backend = main.slice(main.indexOf('function startBackend('), main.indexOf('function reportCrash('))
  assert.match(backend, /const live = \(\) => generation === engineGeneration/)
  assert.match(backend, /const report = \(code, signal\) => \{ if \(live\(\)\) reportCrash\(\{ code, signal \}\) \}/)
  assert.match(backend, /child\.on\('exit', \(code, signal\) => \{\s*if \(!live\(\)\) return/)
})

test('the restore module ships in the packaged app', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'))
  assert.ok(pkg.build.files.includes('startup-restore.js'))
})
