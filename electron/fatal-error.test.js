const test = require('node:test')
const assert = require('node:assert')
const {
  MM_FATAL_PREFIX,
  MAX_FATAL_LINES,
  MAX_FATAL_CHARS,
  MAX_PENDING_CHARS,
  createFatalLineCollector,
  crashDialogText,
  crashDialogClipboardText,
  showCrashDialog,
  CRASH_BUTTONS,
  COPIED_NOTE,
  COPY_FAILED_NOTE,
  describeExit,
  truncateForDialog,
  backendSpawnFailureMessage,
} = require('./fatal-error')
const fs = require('node:fs')
const path = require('node:path')

/** A high surrogate with no low after it, or a low with no high before it. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

// The real thing #692 raises, which is the whole reason #716 exists.
const DISK_FULL =
  'Could not create the pre-migration backup at /home/r/.mm/backups/mm_2026.db: ' +
  '[Errno 28] No space left on device. No migration was applied and your data is ' +
  'untouched. Free up disk space (or fix permissions on /home/r/.mm/backups) and relaunch.'

// ⚠️ Feed the PRODUCTION type. `child.stderr.on('data')` emits Buffers; every test
// here fed STRINGS until #723, and a string slice cannot split a multi-byte
// character — which is precisely how a decoding bug hid from a suite that had
// already been mutation-verified for split MARKERS. The fixture type is part of
// what a test proves.
const feed = (collector, ...chunks) => {
  for (const c of chunks) collector.push(typeof c === 'string' ? Buffer.from(c, 'utf8') : c)
  return collector.lines()
}

test('a whole line in one chunk is collected', () => {
  const c = createFatalLineCollector()
  assert.deepStrictEqual(feed(c, `${MM_FATAL_PREFIX}${DISK_FULL}\n`), [DISK_FULL])
})

test('the marker split across two chunks is still collected', () => {
  // The defect a per-chunk `includes()` would have: the pipe delivers what it has.
  const c = createFatalLineCollector()
  const whole = `${MM_FATAL_PREFIX}${DISK_FULL}\n`
  const cut = 6 // mid-marker: "MM-FAT" | "AL: ..."
  assert.deepStrictEqual(feed(c, whole.slice(0, cut), whole.slice(cut)), [DISK_FULL])
})

test('a message split mid-sentence across many chunks is reassembled', () => {
  const c = createFatalLineCollector()
  const whole = `${MM_FATAL_PREFIX}${DISK_FULL}\n`
  const chunks = []
  for (let i = 0; i < whole.length; i += 7) chunks.push(whole.slice(i, i + 7))
  assert.deepStrictEqual(feed(c, ...chunks), [DISK_FULL])
})

test('a fatal line with no trailing newline is still reported', () => {
  // A crashing process routinely dies without flushing a final newline.
  const c = createFatalLineCollector()
  assert.deepStrictEqual(feed(c, `${MM_FATAL_PREFIX}${DISK_FULL}`), [DISK_FULL])
})

test('lines() does not consume — calling twice gives the same answer', () => {
  const c = createFatalLineCollector()
  c.push(`${MM_FATAL_PREFIX}${DISK_FULL}`)
  assert.deepStrictEqual(c.lines(), c.lines())
})

// #723 — the decode half of "chunk boundaries do not respect lines".
//
// Splitting at EVERY byte offset is the point: the defect only appears when the cut
// lands inside a multi-byte sequence, and hand-picking one offset is how you write a
// test that passes against the broken code.
const splitAtEveryByte = (message) => {
  const whole = Buffer.from(`${MM_FATAL_PREFIX}${message}\n`, 'utf8')
  for (let cut = 1; cut < whole.length; cut++) {
    const c = createFatalLineCollector()
    assert.deepStrictEqual(
      feed(c, whole.subarray(0, cut), whole.subarray(cut)),
      [message],
      `corrupted when split at byte ${cut} of ${whole.length}`,
    )
  }
}

test('a 2- and 3-byte character split across chunks is not corrupted', () => {
  // The real shape: a Windows profile path plus the backend's own truncation ellipsis.
  splitAtEveryByte('Could not create the pre-migration backup at C:\\Users\\José\\backups… relaunch.')
})

test('an astral (4-byte) character split across chunks is not corrupted', () => {
  // A project name can carry an emoji, and an astral character is 4 bytes / 2 UTF-16
  // units — the case that breaks naive decoding AND naive truncation.
  splitAtEveryByte('Backup failed for 📊 Ferncrest — free up disk space and relaunch.')
})

test('a caller that already decoded still works — strings pass through', () => {
  // StringDecoder.write() returns a string unchanged, so the module stays usable by
  // any future caller that set an encoding on the stream itself.
  const c = createFatalLineCollector()
  c.push(`${MM_FATAL_PREFIX}${DISK_FULL}\n`)
  assert.deepStrictEqual(c.lines(), [DISK_FULL])
})

test('a newline-less stream cannot grow the buffer without bound', () => {
  // `push` splits on \n only, so a bare-\r progress stream would otherwise accumulate
  // for the life of the app. The cap must not cost us a later fatal line.
  const c = createFatalLineCollector()
  const noise = Buffer.from(`\r${'x'.repeat(4096)}`, 'utf8')
  for (let i = 0; i < Math.ceil((MAX_PENDING_CHARS * 2) / 4096); i++) c.push(noise)
  assert.deepStrictEqual(feed(c, `\n${MM_FATAL_PREFIX}${DISK_FULL}\n`), [DISK_FULL])
})

test('the dialog cap never leaves a lone surrogate', () => {
  // Cutting between the halves of an astral character renders as the very artifact
  // #723 removes, arriving by a different route.
  const text = `${'x'.repeat(MAX_FATAL_CHARS - 2)}📊yyy`
  const out = truncateForDialog(text, MAX_FATAL_CHARS)
  assert.ok(out.length <= MAX_FATAL_CHARS, `overlong: ${out.length}`)
  assert.ok(!LONE_SURROGATE.test(out), 'lone surrogate left in the dialog text')
  assert.match(out, /…$/)
})

test('developer noise is not collected', () => {
  // uvicorn's banner and its multi-line traceback with absolute source paths: this
  // is precisely what must never reach a user-facing dialog.
  const c = createFatalLineCollector()
  const noise = [
    'INFO:     Started server process [45189]\n',
    'INFO:     Waiting for application startup.\n',
    'ERROR:    Traceback (most recent call last):\n',
    '  File "/opt/app/starlette/routing.py", line 694, in lifespan\n',
    '    async with self.lifespan_context(app) as maybe_state:\n',
    'ERROR:    Application startup failed. Exiting.\n',
  ]
  assert.deepStrictEqual(feed(c, ...noise), [])
})

test('a marker glued to the end of a partial line is still found', () => {
  // Something wrote without a trailing newline, so our line begins mid-string.
  const c = createFatalLineCollector()
  assert.deepStrictEqual(feed(c, `Waiting...${MM_FATAL_PREFIX}${DISK_FULL}\n`), [DISK_FULL])
})

test('CRLF line endings are handled', () => {
  const c = createFatalLineCollector()
  assert.deepStrictEqual(feed(c, `${MM_FATAL_PREFIX}${DISK_FULL}\r\n`), [DISK_FULL])
})

test('collection is capped so a loop cannot fill the dialog', () => {
  const c = createFatalLineCollector({ maxLines: 2 })
  const lines = feed(c, ...[1, 2, 3, 4, 5].map((n) => `${MM_FATAL_PREFIX}fatal ${n}\n`))
  assert.deepStrictEqual(lines, ['fatal 1', 'fatal 2'])
})

test('an empty marker line is ignored', () => {
  const c = createFatalLineCollector()
  assert.deepStrictEqual(feed(c, `${MM_FATAL_PREFIX}   \n`), [])
})

test('with no fatal line the dialog is the pre-#716 text, unchanged', () => {
  const { title, message, detail } = crashDialogText({ code: 3, signal: null, fatalLines: [] })
  assert.strictEqual(title, 'Mixed Measures engine stopped')
  assert.match(message, /exited unexpectedly \(exit code 3\)/)
  assert.match(detail, /The app will close\./)
})

test('with a fatal line the guidance leads and the exit code follows', () => {
  const { title, message, detail } = crashDialogText({ code: 3, signal: null, fatalLines: [DISK_FULL] })
  assert.strictEqual(title, 'Mixed Measures could not start')
  // The recovery step is the point of the whole issue, and `message` is what a dialog
  // presents first — by weight to a sighted reader, by order to a screen reader.
  assert.strictEqual(message, DISK_FULL)
  assert.match(detail, /engine exit code 3/)
})

test('the dialog body is capped', () => {
  const { message } = crashDialogText({ code: 1, signal: null, fatalLines: ['x'.repeat(5000)] })
  assert.ok(message.length <= MAX_FATAL_CHARS, `runaway dialog: ${message.length}`)
  assert.match(message, /…/)
})

// #724 — the startup path used to show its own dialog and, by quitting, suppress this
// module's. Both now route here, so the ranking is a property of the text, not of who
// happened to arrive first.

test('a startup error is reported when the backend said nothing', () => {
  const { title, message, detail } = crashDialogText({
    code: null,
    signal: null,
    startupError: new Error('Backend did not become healthy within 60000ms'),
  })
  assert.strictEqual(title, 'Mixed Measures failed to start')
  assert.match(message, /did not become healthy/)
  assert.match(detail, /The app will close\./)
})

test('a fatal line OUTRANKS the startup error — the cause beats the symptom', () => {
  // This is the #724 race, settled by ranking: waitForHealth can only ever report
  // "exited before it became healthy", while the backend already told us it was a
  // full disk. Showing the symptom instead of the cause is the bug.
  const { title, message } = crashDialogText({
    code: 3,
    signal: null,
    fatalLines: [DISK_FULL],
    startupError: new Error('Backend process exited before it became healthy'),
  })
  assert.strictEqual(title, 'Mixed Measures could not start')
  assert.strictEqual(message, DISK_FULL)
  assert.doesNotMatch(message, /became healthy/)
})

test('a startup error with no message still yields a sentence', () => {
  const { message } = crashDialogText({ code: null, signal: null, startupError: new Error('') })
  assert.ok(message.trim().length > 0, 'a nameless failure must not produce an empty dialog')
})

test('Copy details carries the whole dialog, not just the headline', () => {
  const text = crashDialogText({ code: 3, signal: null, fatalLines: [DISK_FULL] })
  const copied = crashDialogClipboardText(text)
  for (const part of [text.title, text.message, text.detail]) assert.ok(copied.includes(part))
})

test('describeExit reports whichever of code/signal the OS gave', () => {
  assert.strictEqual(describeExit(3, null), 'exit code 3')
  assert.strictEqual(describeExit(null, 'SIGKILL'), 'signal SIGKILL')
  assert.strictEqual(describeExit(0, 'SIGTERM'), 'exit code 0, signal SIGTERM')
  assert.strictEqual(describeExit(null, null), 'no exit code')
})

test('the default line cap is a real number', () => {
  assert.ok(MAX_FATAL_LINES > 0 && MAX_FATAL_LINES <= 10)
})

// --- showCrashDialog: the dialog stays until Quit (Electron 44's async clipboard) --------

/** A dialog that answers with the given button indexes in turn, recording what it showed. */
function scriptedDialog(answers) {
  const shown = []
  return {
    shown,
    showMessageBoxSync(options) {
      shown.push(options)
      if (answers.length === 0) throw new Error('the dialog was shown more often than the test scripted')
      return answers.shift()
    },
  }
}

const COPY = CRASH_BUTTONS.indexOf('Copy details')
const QUIT = CRASH_BUTTONS.indexOf('Quit')
const DISK_FULL_TEXT = crashDialogText({ code: 3, signal: null, fatalLines: [DISK_FULL] })

test('Quit at once: one dialog, nothing copied', async () => {
  const dialog = scriptedDialog([QUIT])
  const writes = []
  await showCrashDialog({ dialog, clipboard: { writeText: async (t) => { writes.push(t) } }, text: DISK_FULL_TEXT })
  assert.strictEqual(dialog.shown.length, 1)
  assert.deepStrictEqual(writes, [])
  const [first] = dialog.shown
  assert.strictEqual(first.message, DISK_FULL_TEXT.message) // the guidance leads (#716)
  assert.strictEqual(first.detail, DISK_FULL_TEXT.detail)
  assert.strictEqual(first.defaultId, QUIT)
  assert.strictEqual(first.cancelId, QUIT) // Escape quits; it never copies
})

test('Copy details copies the whole dialog, waits for it, and the dialog comes back saying so', async () => {
  const dialog = scriptedDialog([COPY, QUIT])
  const writes = []
  let resolved = false
  const clipboard = {
    // Electron 44: writeText returns a Promise. The dialog must not come back before it settles.
    writeText: (t) => new Promise((resolve) => setTimeout(() => { writes.push(t); resolved = true; resolve() }, 5)),
  }
  const showSync = dialog.showMessageBoxSync
  dialog.showMessageBoxSync = (options) => {
    if (dialog.shown.length === 1) assert.ok(resolved, 'the dialog came back before the copy finished')
    return showSync(options)
  }
  await showCrashDialog({ dialog, clipboard, text: DISK_FULL_TEXT })
  assert.strictEqual(dialog.shown.length, 2)
  assert.deepStrictEqual(writes, [crashDialogClipboardText(DISK_FULL_TEXT)])
  const second = dialog.shown[1]
  assert.strictEqual(second.message, DISK_FULL_TEXT.message, 'the guidance must stay on screen')
  assert.ok(second.detail.startsWith(`${COPIED_NOTE}\n\n`), second.detail)
  assert.ok(second.detail.endsWith(DISK_FULL_TEXT.detail), 'the exit code must survive the note')
  assert.deepStrictEqual(second.buttons, CRASH_BUTTONS)
})

test('a failed copy is said, not swallowed, and the dialog still waits for Quit', async () => {
  const dialog = scriptedDialog([COPY, COPY, QUIT])
  const logged = []
  let calls = 0
  const clipboard = {
    writeText: async () => {
      calls++
      if (calls === 1) throw new Error('no clipboard owner')
    },
  }
  await showCrashDialog({ dialog, clipboard, text: DISK_FULL_TEXT, log: (m) => logged.push(m) })
  assert.strictEqual(dialog.shown.length, 3)
  assert.ok(dialog.shown[1].detail.startsWith(`${COPY_FAILED_NOTE}\n\n`))
  assert.ok(dialog.shown[2].detail.startsWith(`${COPIED_NOTE}\n\n`), 'a retry that works says so')
  assert.ok(logged.some((m) => m.includes('no clipboard owner')))
})

test('main.js reaches the clipboard only through showCrashDialog, and holds the quit while it shows', () => {
  // The two halves of the 44 change that live in main.js, which nothing else tests: a bare
  // clipboard.writeText there would race app.quit(), and 'window-all-closed' — fired when
  // the splash closes for a startup crash — would quit during the dialog's await.
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/\/\/.*$/gm, '')
  assert.doesNotMatch(main, /clipboard\.\w+\(/)
  assert.match(main, /showCrashDialog\(\{\s*dialog,\s*clipboard,/)
  assert.match(main, /app\.on\('window-all-closed',\s*\(\)\s*=>\s*\{\s*if \(!crashDialogShowing\) app\.quit\(\)/)
})

// ── #1143 — an engine that cannot be started ──────────────────────────────────

const WIN_EXE = 'C:\\Program Files\\Mixed Measures\\resources\\mm-backend\\mm-backend.exe'

test('a MISSING engine names its file, the likely quarantine, and where it should be', () => {
  const err = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
  const text = backendSpawnFailureMessage(err, WIN_EXE)
  assert.match(text, /could not find its engine \(“mm-backend\.exe”\)/)
  assert.match(text, /quarantined/)
  assert.match(text, /Check your antivirus for “mm-backend\.exe”/)
  assert.ok(text.endsWith(`The engine should be at:\n${WIN_EXE}`), 'the path is the last line, on its own')
})

for (const code of ['EACCES', 'EPERM']) {
  test(`an engine NOT PERMITTED to run (${code}) says security software may be blocking it`, () => {
    const err = Object.assign(new Error(`spawn ${code}`), { code })
    const text = backendSpawnFailureMessage(err, '/opt/mm/resources/mm-backend/mm-backend')
    assert.match(text, /was not allowed to start its engine \(“mm-backend”\)/)
    assert.match(text, /Allow “mm-backend” in your antivirus or security settings/)
  })
}

test('any other failure says what the OS said, and never claims a cause it was not given', () => {
  const err = Object.assign(new Error('spawn ENOTDIR'), { code: 'ENOTDIR' })
  const text = backendSpawnFailureMessage(err, WIN_EXE)
  assert.match(text, /could not start its engine \(“mm-backend\.exe”\): ENOTDIR\. Reinstalling/)
  assert.doesNotMatch(text, /quarantin|security|antivirus/)
  // With no code at all, the message stands in; with no path, the file is named generically.
  assert.match(backendSpawnFailureMessage(new Error('boom'), null), /\(“mm-backend”\): boom\./)
  assert.doesNotMatch(backendSpawnFailureMessage(new Error('boom'), null), /should be at/)
})

test('UNKNOWN — where Windows puts an antivirus or policy block — names the check as a condition (#1236, D19)', () => {
  // libuv maps every Windows error it does not list to UNKNOWN; reinstalling alone would be
  // blocked again by the same software. The cause is NOT known, so it is never asserted.
  const err = Object.assign(new Error('spawn UNKNOWN'), { code: 'UNKNOWN' })
  const text = backendSpawnFailureMessage(err, WIN_EXE)
  assert.match(text, /could not start its engine \(“mm-backend\.exe”\): UNKNOWN\. If your antivirus or security settings list “mm-backend\.exe”, allow it; otherwise reinstalling Mixed Measures may fix this\./)
  assert.doesNotMatch(text, /quarantin|may be blocking|security software/)
  assert.ok(text.endsWith(`The engine should be at:\n${WIN_EXE}`), 'the path is the last line, on its own')
})

test('the crash dialog shows that sentence verbatim under "failed to start"', () => {
  const err = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
  const text = crashDialogText({
    code: null, signal: null, startupError: new Error(backendSpawnFailureMessage(err, WIN_EXE)),
  })
  assert.strictEqual(text.title, 'Mixed Measures failed to start')
  assert.match(text.message, /could not find its engine/)
  assert.match(text.message, /mm-backend\.exe$/)
})

test('main.js handles a failed START: one dialog at once, nothing left to kill', () => {
  // A source scan: whether main.js listens for the spawn's 'error' at all is the one
  // link a headless suite cannot drive (renderer-recovery.test.js's precedent).
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const at = main.indexOf("child.on('error'")
  assert.ok(at > 0, "main.js no longer listens for the backend's 'error' event (#1143)")
  const handler = main.slice(at, main.indexOf('return child', at))
  // Only a child that never ran is a failed start; a later failed kill must not
  // show a startup dialog.
  assert.match(handler, /if \(child\.pid !== undefined\)/)
  assert.match(handler, /backendExited = true/, 'waitForHealth would wait out its full 60 s')
  assert.match(handler, /if \(backend === child\) backend = null/, "stopBackend would run `taskkill /pid undefined`")
  assert.match(handler, /reportCrash\(\{ error: new Error\(backendSpawnFailureMessage\(err, exe\)\) \}\)/)
})

// ── #1236 — a start failure Node THROWS rather than reports ───────────────────

const { spawnEngine } = require('./backend-process')

test('Node itself THROWS an engine start it does not report — the mechanism, measured', {
  skip: process.platform === 'win32' && 'ENOTDIR under a regular file is a POSIX shape',
}, () => {
  // A path THROUGH a regular file: Node throws ENOTDIR synchronously (it emits 'error'
  // for five codes only). The real `spawn`, so this fails if Node ever changes the rule.
  const throughAFile = path.join(__filename, 'mm-backend')
  const { spawn } = require('node:child_process')
  assert.throws(() => spawn(throughAFile, [], { stdio: 'ignore' }), { code: 'ENOTDIR' })
  // …and spawnEngine turns that throw into the guidance, naming the engine and its path.
  assert.throws(
    () => spawnEngine(spawn, throughAFile, { stdio: 'ignore' }),
    (err) => /could not start its engine \(“mm-backend”\): ENOTDIR\./.test(err.message)
      && err.message.endsWith(`The engine should be at:\n${throughAFile}`),
  )
})

test('a THROWN EPERM — Windows\' ERROR_ACCESS_DENIED — reaches the not-allowed sentence', () => {
  const throws = () => { throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM', errno: -4048 }) }
  assert.throws(
    () => spawnEngine(throws, WIN_EXE, {}),
    (err) => /was not allowed to start its engine \(“mm-backend\.exe”\)/.test(err.message),
  )
})

test('a start Node REPORTS is not intercepted: the child comes back, listeners still attach', () => {
  const child = { pid: undefined }
  const calls = []
  const spawn = (...args) => { calls.push(args); return child }
  assert.strictEqual(spawnEngine(spawn, WIN_EXE, { env: { A: '1' } }), child)
  assert.deepStrictEqual(calls, [[WIN_EXE, [], { env: { A: '1' } }]])
})

test('main.js starts the engine ONLY through spawnEngine, and its throw reaches reportCrash', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const body = main.slice(main.indexOf('function startBackend('), main.indexOf('function reportCrash('))
  assert.match(body, /const child = spawnEngine\(spawn, exe, \{/)
  assert.doesNotMatch(body, /(^|[^A-Za-z])spawn\(exe/m, 'a bare spawn(exe…) bypasses #1236')
  // The throw leaves startBackend before `backend` is assigned, so nothing is left to kill,
  // and the start's catch routes it to the one reporter. Since #1742 the start is
  // `startEngine()` (the first start and the one after the crash dialog's restore).
  const start = main.slice(main.indexOf('async function startEngine()'))
  assert.ok(start.length > 0 && main.includes('async function startEngine()'))
  assert.match(start, /backend = startBackend\(/)
  assert.match(start, /\} catch \(err\) \{[\s\S]*?reportCrash\(\{ error: err \}\)/)
  // A thrown start failure carries no `exited`, so the catch's hand-over to the engine's
  // own 'close' (#1742) cannot swallow it: only waitForHealth's exit rejection is marked.
  assert.match(start, /if \(err && err\.exited\) return/)
})
