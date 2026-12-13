// #1742 — the shell's half of the key check: run the engine in its own short process with
// a candidate recovery key, and read its one line. The engine's half (what it prints, and
// that a wrong key writes nothing) is `backend/tests/test_key_check_1742.py`, which also
// pins the two constants here against the backend's.

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const childProcess = require('node:child_process')
const {
  KEY_CHECK_PREFIX,
  KEY_CHECK_RESULTS,
  parseKeyCheckOutput,
  checkKeyOpensDatabase,
} = require('./backend-process')

const EXE = '/opt/Mixed Measures/resources/mm-backend/mm-backend'
const ENV = { MM_DATABASE_PATH: '/u/mixedmeasures.db', MM_ENCRYPTION_ENABLED: '1', MM_ENCRYPTION_KEY: 'ab'.repeat(32) }

/** A fake engine process: emits what `script` says on the next ticks. */
function fakeSpawn(script, seen = {}) {
  return (exe, args, options) => {
    seen.exe = exe
    seen.args = args
    seen.options = options
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stdout.setEncoding = () => {}
    child.stderr = new EventEmitter()
    child.pid = seen.noPid ? undefined : 4242
    child.kill = () => { seen.killed = true }
    setImmediate(() => script(child))
    return child
  }
}

test('parseKeyCheckOutput reads the word after the prefix, anywhere in a line, and nothing else', () => {
  assert.equal(parseKeyCheckOutput(`${KEY_CHECK_PREFIX}opens\n`), 'opens')
  assert.equal(parseKeyCheckOutput(`INFO: noise\r\n${KEY_CHECK_PREFIX}not_a_database\r\n`), 'not_a_database')
  assert.equal(parseKeyCheckOutput(`partial-progress${KEY_CHECK_PREFIX}absent`), 'absent')
  assert.equal(parseKeyCheckOutput(`${KEY_CHECK_PREFIX}maybe\n`), null, 'an unknown word is no answer')
  assert.equal(parseKeyCheckOutput('MM-KEY-CHECK opens\n'), null)
  assert.equal(parseKeyCheckOutput(''), null)
  for (const word of KEY_CHECK_RESULTS) assert.equal(parseKeyCheckOutput(`${KEY_CHECK_PREFIX}${word}`), word)
})

test('the check runs the ENGINE, with MM_KEY_CHECK and the candidate key, and returns its answer', async () => {
  const seen = {}
  const spawn = fakeSpawn((child) => {
    child.stdout.emit('data', `${KEY_CHECK_PREFIX}op`)
    child.stdout.emit('data', 'ens\n') // a line split across chunks
    child.emit('close', 0, null)
  }, seen)
  const res = await checkKeyOpensDatabase({ spawn, exe: EXE, env: ENV })
  assert.deepEqual(res, { result: 'opens' })
  assert.equal(seen.exe, EXE)
  assert.deepEqual(seen.args, [])
  assert.equal(seen.options.env.MM_KEY_CHECK, '1')
  assert.equal(seen.options.env.MM_ENCRYPTION_KEY, ENV.MM_ENCRYPTION_KEY)
  assert.equal(seen.options.env.MM_DATABASE_PATH, ENV.MM_DATABASE_PATH)
  assert.deepEqual(seen.options.stdio, ['ignore', 'pipe', 'pipe'], 'the key travels in env, never argv')
})

test('a wrong key is the engine\'s answer, passed through — not a failure', async () => {
  const spawn = fakeSpawn((child) => {
    child.stdout.emit('data', `${KEY_CHECK_PREFIX}not_a_database\n`)
    child.emit('close', 0, null)
  })
  assert.deepEqual(await checkKeyOpensDatabase({ spawn, exe: EXE, env: ENV }), { result: 'not_a_database' })
})

test('an engine that exits without the line is a failed CHECK, never a wrong key', async () => {
  const spawn = fakeSpawn((child) => {
    child.stderr.emit('data', 'Traceback (most recent call last): …')
    child.emit('close', 1, null)
  })
  const logged = []
  const res = await checkKeyOpensDatabase({ spawn, exe: EXE, env: ENV, log: (m) => logged.push(m) })
  assert.deepEqual(res, { result: 'failed', reason: 'the engine gave no answer (exit code 1)' })
  assert.match(logged.join('\n'), /Traceback/, 'the engine\'s stderr reaches the log, not the dialog')
})

test('an engine that exits CLEANLY without the line is still no answer — never "opens"', async () => {
  // Only the line can let a key be stored. Exit 0 alone says nothing about the key (a
  // mutant reading it as "opens" survived the first draft of this file).
  const spawn = fakeSpawn((child) => {
    child.stdout.emit('data', 'some other output\n')
    child.emit('close', 0, null)
  })
  assert.deepEqual(await checkKeyOpensDatabase({ spawn, exe: EXE, env: ENV }),
    { result: 'failed', reason: 'the engine gave no answer (exit code 0)' })
})

test('an engine that hangs is stopped, and the check says it did not finish', async () => {
  const seen = {}
  const spawn = fakeSpawn(() => {}, seen) // never answers
  let fire = null
  const res = checkKeyOpensDatabase({
    spawn, exe: EXE, env: ENV, timeoutMs: 1234,
    setTimer: (fn, ms) => { assert.equal(ms, 1234); fire = fn; return 1 },
    clearTimer: () => {},
  })
  await new Promise((r) => setImmediate(r))
  fire()
  assert.deepEqual(await res, { result: 'failed', reason: 'the check did not finish in time' })
  assert.equal(seen.killed, true)
})

test('an engine that cannot START (ENOENT, emitted) says why, in the startup\'s own words', async () => {
  const spawn = fakeSpawn((child) => {
    child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))
    child.emit('close', -2, null) // 'close' follows 'error' (measured, #1236): ignored once settled
  }, { noPid: true })
  const res = await checkKeyOpensDatabase({ spawn, exe: EXE, env: ENV })
  assert.equal(res.result, 'failed')
  assert.match(res.reason, /could not find its engine \(“mm-backend”\)/)
})

test('an engine whose start is THROWN (EPERM) says why too, and never rejects', async () => {
  const spawn = () => { throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }) }
  const res = await checkKeyOpensDatabase({ spawn, exe: EXE, env: ENV })
  assert.equal(res.result, 'failed')
  assert.match(res.reason, /was not allowed to start its engine/)
})

test('with a REAL child process: the line is read from a real pipe, and the exit settles it', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-key-check-'))
  const exe = path.join(dir, 'fake-engine.sh')
  // Writes its answer in two pieces, the way a pipe may deliver it, after a line of noise.
  fs.writeFileSync(exe, `#!/bin/sh\necho "starting"\nprintf '${KEY_CHECK_PREFIX}no'\nsleep 0.1\nprintf 't_a_database\\n'\n[ "$MM_KEY_CHECK" = 1 ] || exit 9\n`, { mode: 0o755 })
  const res = await checkKeyOpensDatabase({ spawn: childProcess.spawn, exe, env: { ...process.env, ...ENV } })
  assert.deepEqual(res, { result: 'not_a_database' })
})
