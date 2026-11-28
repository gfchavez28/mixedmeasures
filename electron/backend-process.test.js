// Headless tests for the Electron-free backend-process helpers.
// Run: `node --test` (no Electron / no display needed).

const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const path = require('node:path')
const net = require('node:net')
const crypto = require('node:crypto')
const fs = require('node:fs')
const {
  freePort,
  resolveAppPort,
  resolveBackendExe,
  buildSpawnEnv,
  waitForHealth,
  stopBackend,
  healthProof,
  foreignPortMessage,
  HEALTH_PROOF_PREFIX,
} = require('./backend-process')

const TOKEN = 'launch-token-' + 'x'.repeat(51)

/**
 * A stand-in on a loopback port. `answer(req, challenge)` returns `[status, body]`; every
 * request it receives is kept, so a test can say what was SENT to it.
 */
async function standIn(answer) {
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    const challenge = new URL(req.url, 'http://x').searchParams.get('challenge')
    const [status, body] = answer(req, challenge, seen.length)
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(typeof body === 'string' ? body : JSON.stringify(body))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { port: server.address().port, seen, close: () => new Promise((r) => server.close(r)) }
}

/** What our engine answers (backend/app/main.py::health_check, #1743). */
const realEngine = (req, challenge) => [200, { proof: healthProof(TOKEN, challenge), status: 'healthy', database: 'ok' }]

test('freePort returns a usable loopback port', async () => {
  const p = await freePort()
  assert.ok(Number.isInteger(p) && p > 0 && p < 65536, `got ${p}`)
})

test('resolveBackendExe — override wins in dev', () => {
  assert.equal(
    resolveBackendExe({ isPackaged: false, platform: 'linux', resourcesPath: '/r', projectRoot: '/p', override: '/custom/mm' }),
    '/custom/mm',
  )
})

test('resolveBackendExe — override is IGNORED when packaged (keychain-bypass guard)', () => {
  // Honoring MM_BACKEND_EXE in a packaged app would hand the decrypted
  // MM_ENCRYPTION_KEY to an arbitrary substitute binary (an internal audit).
  assert.equal(
    resolveBackendExe({ isPackaged: true, platform: 'linux', resourcesPath: '/r', projectRoot: '/p', override: '/custom/mm' }),
    path.join('/r', 'mm-backend', 'mm-backend'),
  )
})

test('resolveBackendExe — packaged points into resources/', () => {
  assert.equal(
    resolveBackendExe({ isPackaged: true, platform: 'darwin', resourcesPath: '/App/Contents/Resources', projectRoot: '/p' }),
    path.join('/App/Contents/Resources', 'mm-backend', 'mm-backend'),
  )
})

test('resolveBackendExe — dev points at the PyInstaller onedir; .exe on win32', () => {
  assert.equal(
    resolveBackendExe({ isPackaged: false, platform: 'linux', resourcesPath: '/r', projectRoot: '/proj' }),
    path.join('/proj', 'backend', 'dist', 'mm-backend', 'mm-backend'),
  )
  assert.equal(
    resolveBackendExe({ isPackaged: false, platform: 'win32', resourcesPath: '/r', projectRoot: '/proj' }),
    path.join('/proj', 'backend', 'dist', 'mm-backend', 'mm-backend.exe'),
  )
})

test('buildSpawnEnv injects absolute userData paths + the packaged flags', () => {
  const env = buildSpawnEnv({ port: 5123, userData: '/home/u/.config/MixedMeasures', baseEnv: { PATH: '/usr/bin' } })
  assert.equal(env.PATH, '/usr/bin') // base env preserved
  assert.equal(env.MM_PORT, '5123')
  assert.equal(env.MM_DATABASE_PATH, path.join('/home/u/.config/MixedMeasures', 'mixedmeasures.db'))
  assert.equal(env.MM_DATA_DIR, path.join('/home/u/.config/MixedMeasures', 'data'))
  assert.equal(env.MM_BACKUP_DIR, path.join('/home/u/.config/MixedMeasures', 'backups'))
  assert.equal(env.MM_ENABLE_API_DOCS, 'false')
  assert.equal(env.MM_CORS_ORIGINS, '')
  assert.equal(env.MM_PACKAGED, '1')
  assert.equal(env.PYTHONDONTWRITEBYTECODE, '1')
  // No key → encryption vars absent (plaintext, unchanged default).
  assert.equal(env.MM_ENCRYPTION_ENABLED, undefined)
  assert.equal(env.MM_ENCRYPTION_KEY, undefined)
})

test('buildSpawnEnv pins the child stdio encoding to UTF-8 (#723)', () => {
  // ⚠️ #762 — THIS TEST PROVES THE ENV DICT IS BUILT, AND NOTHING MORE. The frozen
  // interpreter IGNORES PYTHONIOENCODING: measured against the shipped v1.3.1 binary
  // and a minimal PyInstaller build, the variable arrives in the child's os.environ
  // and sys.stderr.encoding is cp1252 regardless (PYTHONUTF8 and
  // PYTHONLEGACYWINDOWSSTDIO are ignored the same way). What actually makes the fatal
  // line UTF-8 is backend/app/startup_errors.py::_write_marker_line, which encodes it
  // and writes BYTES to sys.stderr.buffer. The var is kept because it is still correct
  // for an unfrozen backend — do not let this assertion read as coverage of the fix.
  // This is the canonical instance of "a unit test proves an env dict is built, never
  // that the frozen runtime honors it".
  const env = buildSpawnEnv({ port: 1, userData: '/u' })
  assert.equal(env.PYTHONIOENCODING, 'utf-8')
  // NOT PYTHONUTF8: that flips UTF-8 mode globally, including the FILESYSTEM
  // encoding on Windows — a far larger blast radius than this needs.
  assert.equal(env.PYTHONUTF8, undefined)
})

test('buildSpawnEnv turns on encryption when a key is supplied', () => {
  const key = 'ab'.repeat(32)
  const env = buildSpawnEnv({ port: 1, userData: '/u', encryptionKeyHex: key })
  assert.equal(env.MM_ENCRYPTION_ENABLED, '1')
  assert.equal(env.MM_ENCRYPTION_KEY, key)
})

test('buildSpawnEnv injects the loopback token when supplied (an internal audit)', () => {
  const env = buildSpawnEnv({ port: 1, userData: '/u', loopbackToken: 'deadbeef'.repeat(8) })
  assert.equal(env.MM_LOOPBACK_TOKEN, 'deadbeef'.repeat(8))
})

test('buildSpawnEnv omits the loopback token when absent', () => {
  const env = buildSpawnEnv({ port: 1, userData: '/u' })
  assert.equal(env.MM_LOOPBACK_TOKEN, undefined)
})

test('waitForHealth resolves once OUR engine answers 200 with its proof (#1743)', async () => {
  const s = await standIn(realEngine)
  try {
    await waitForHealth(s.port, { token: TOKEN, timeoutMs: 5_000, intervalMs: 50 })
  } finally {
    await s.close()
  }
})

test('waitForHealth keeps waiting through a 503, then takes the proof', async () => {
  const s = await standIn((req, challenge, n) => (n < 3 ? [503, { status: 'degraded' }] : realEngine(req, challenge)))
  try {
    await waitForHealth(s.port, { token: TOKEN, timeoutMs: 5_000, intervalMs: 20 })
    assert.equal(s.seen.length, 3)
  } finally {
    await s.close()
  }
})

// #1743 — the case the report traced: another program listening on the saved port in the
// gap before the engine binds it. It used to be taken for the engine on its first 200.
test('a program on our port that answers 200 WITHOUT the proof is refused at once, and is sent no token', async () => {
  const s = await standIn(() => [200, { status: 'healthy', database: 'ok' }])
  try {
    const started = Date.now()
    await assert.rejects(
      () => waitForHealth(s.port, { token: TOKEN, timeoutMs: 5_000, intervalMs: 50 }),
      (err) => err.code === 'MM_FOREIGN_PORT' && err.message === foreignPortMessage(s.port),
    )
    assert.ok(Date.now() - started < 2_000, 'it waited for the deadline instead of saying so')
    assert.equal(s.seen.length, 1)
    for (const { url, headers } of s.seen) {
      assert.equal(headers['x-mm-loopback-token'], undefined, 'the token was sent to the stand-in')
      assert.ok(!url.includes(TOKEN) && !JSON.stringify(headers).includes(TOKEN), 'the token travelled')
      assert.match(url, /^\/health\?challenge=[0-9a-f]{32}$/)
    }
  } finally {
    await s.close()
  }
})

test('a wrong proof, a replayed proof, a proof for another token or a non-JSON 200 is refused', async () => {
  const replay = healthProof(TOKEN, '00'.repeat(16))
  const answers = [
    () => [200, { proof: 'f'.repeat(64) }],
    () => [200, { proof: replay }],                                       // not THIS challenge
    (req, challenge) => [200, { proof: healthProof('another-launch', challenge) }],
    (req, challenge) => [200, { proof: healthProof(TOKEN, challenge).toUpperCase() }],
    () => [200, 'ok'],
    () => [200, { proof: 42 }],
  ]
  for (const answer of answers) {
    const s = await standIn(answer)
    try {
      await assert.rejects(
        () => waitForHealth(s.port, { token: TOKEN, timeoutMs: 5_000, intervalMs: 50 }),
        (err) => err.code === 'MM_FOREIGN_PORT',
      )
    } finally {
      await s.close()
    }
  }
})

test('each probe sends a FRESH challenge, so an answer cannot be recorded and replayed', async () => {
  const s = await standIn((req, challenge, n) => (n < 4 ? [503, {}] : realEngine(req, challenge)))
  try {
    await waitForHealth(s.port, { token: TOKEN, timeoutMs: 5_000, intervalMs: 10 })
    const challenges = s.seen.map(({ url }) => new URL(url, 'http://x').searchParams.get('challenge'))
    assert.equal(new Set(challenges).size, challenges.length)
  } finally {
    await s.close()
  }
})

test('an oversized 200 is not our engine either, and is not read to the end', async () => {
  const s = await standIn(() => [200, JSON.stringify({ pad: 'x'.repeat(200 * 1024) })])
  try {
    await assert.rejects(
      () => waitForHealth(s.port, { token: TOKEN, timeoutMs: 5_000, intervalMs: 50 }),
      (err) => err.code === 'MM_FOREIGN_PORT',
    )
  } finally {
    await s.close()
  }
})

// The review's case: `req.setTimeout` is an idle timer, so a server dripping one byte at a
// time held an attempt open past every deadline (12 s against 4 s, measured).
test('a 200 whose body drips in is refused within one attempt\'s budget', async () => {
  const timers = []
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write('{')
    timers.push(setInterval(() => res.write(' '), 50))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const started = Date.now()
    await assert.rejects(
      () => waitForHealth(server.address().port, { token: TOKEN, timeoutMs: 10_000, intervalMs: 20, attemptMs: 300 }),
      (err) => err.code === 'MM_FOREIGN_PORT',
    )
    assert.ok(Date.now() - started < 2_000, `took ${Date.now() - started} ms`)
  } finally {
    timers.forEach(clearInterval)
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
  }
})

test('a server that never answers is retried, and the startup deadline still ends the wait', async () => {
  const server = http.createServer(() => {}) // accepts, never responds
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const started = Date.now()
    await assert.rejects(
      () => waitForHealth(server.address().port, { token: TOKEN, timeoutMs: 700, intervalMs: 20, attemptMs: 200 }),
      /did not become healthy within 700ms/,
    )
    assert.ok(Date.now() - started < 3_000, `took ${Date.now() - started} ms`)
  } finally {
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
  }
})

test('waitForHealth refuses to run without the launch token (it could not tell who answered)', async () => {
  const s = await standIn(realEngine)
  try {
    for (const token of [undefined, '', null, 42]) {
      await assert.rejects(() => waitForHealth(s.port, { token, timeoutMs: 1_000, intervalMs: 50 }), TypeError)
    }
    assert.equal(s.seen.length, 0, 'it probed without a token')
  } finally {
    await s.close()
  }
})

// The vector was computed by `openssl`, independently of both halves; the engine's test
// (backend/tests/test_health_proof_1743.py) pins the Python half to the same value.
test('the proof matches the openssl vector the engine is pinned to', () => {
  assert.equal(HEALTH_PROOF_PREFIX, 'mm-health-proof:')
  assert.equal(
    healthProof('0123456789abcdef'.repeat(4), '00112233445566778899aabbccddeeff'),
    'abc14843129e26d8a0cc954ebc14fe24778905a63f5b660ad051e407a49a7d55',
  )
})

test('main.js hands this launch\'s token to the startup probe', () => {
  const src = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8')
  assert.match(src, /const loopbackToken = randomBytes\(32\)\.toString\('hex'\)/)
  assert.match(src, /waitForHealth\(port, \{ token: loopbackToken,/)
})

test('the crash dialog says what happened and what to do, in plain words', () => {
  const text = foreignPortMessage(51234)
  assert.match(text, /^Another program on this computer answered/)
  assert.match(text, /port 51234/)
  assert.match(text, /sent it no data/)
  assert.match(text, /start Mixed Measures again/)
  assert.ok(!/\n/.test(text))
})

test('waitForHealth bails fast when the process has exited', async () => {
  const p = await freePort() // nothing listening here
  await assert.rejects(
    () => waitForHealth(p, { token: TOKEN, timeoutMs: 5_000, intervalMs: 50, isExited: () => true }),
    /exited before it became healthy/,
  )
})

test('waitForHealth times out when never healthy', async () => {
  const p = await freePort()
  await assert.rejects(
    () => waitForHealth(p, { token: TOKEN, timeoutMs: 250, intervalMs: 50 }),
    /did not become healthy/,
  )
})

test('stopBackend — POSIX sends SIGTERM then escalates to SIGKILL', () => {
  const calls = []
  let escalate = null
  const child = { exitCode: null, killed: false, pid: 999, kill: (sig) => calls.push(sig) }
  stopBackend(child, { platform: 'linux', graceMs: 10, setTimeoutFn: (fn) => { escalate = fn } })
  assert.deepEqual(calls, ['SIGTERM'])
  escalate() // grace elapsed, still alive → hard kill
  assert.deepEqual(calls, ['SIGTERM', 'SIGKILL'])
})

test('stopBackend — Windows tree-kills via taskkill /T /F', () => {
  const spawned = []
  const child = { exitCode: null, killed: false, pid: 1234, kill: () => { throw new Error('should not SIGTERM on win') } }
  stopBackend(child, { platform: 'win32', spawnSync: (cmd, args) => { spawned.push([cmd, args]); return {} } })
  assert.deepEqual(spawned, [['taskkill', ['/pid', '1234', '/T', '/F']]])
})

// #554a — the kill must BLOCK. quitAndInstall() launches the NSIS installer and
// only then calls app.quit(), so before-quit is the last synchronous moment we
// have: if taskkill is still in flight when the app exe exits, the installer can
// begin overwriting the install dir while mm-backend.exe still holds locks in it.
// A fire-and-forget spawn() is therefore a real race — the API we call is the fix.
test('stopBackend — the Windows kill is SYNCHRONOUS (spawnSync, not spawn)', () => {
  let usedSync = false
  const child = { exitCode: null, killed: false, pid: 7, kill: () => {} }
  stopBackend(child, {
    platform: 'win32',
    spawnSync: () => { usedSync = true; return {} },
    // If the implementation ever reverts to fire-and-forget, this blows up.
    spawn: () => { throw new Error('stopBackend must not fire-and-forget on win32 (#554a)') },
  })
  assert.equal(usedSync, true, 'win32 must tear the tree down synchronously')
})

test('stopBackend — the Windows kill is bounded so quit can never hang', () => {
  let opts = null
  const child = { exitCode: null, killed: false, pid: 7, kill: () => {} }
  stopBackend(child, { platform: 'win32', graceMs: 1234, spawnSync: (_c, _a, o) => { opts = o; return {} } })
  assert.equal(opts.timeout, 1234, 'a wedged taskkill must not strand the app in before-quit')
  assert.equal(opts.windowsHide, true, 'no console flash on the way out')
})

test('stopBackend — a failing taskkill is logged, never thrown (a throw in before-quit strands the app)', () => {
  const logged = []
  const child = { exitCode: null, killed: false, pid: 7, kill: () => {} }
  // spawnSync reports failure two ways: a returned `error`, or a throw.
  assert.doesNotThrow(() =>
    stopBackend(child, {
      platform: 'win32',
      spawnSync: () => ({ error: new Error('taskkill missing') }),
      log: (m) => logged.push(m),
    }),
  )
  assert.match(logged.join(' '), /taskkill failed/)

  logged.length = 0
  assert.doesNotThrow(() =>
    stopBackend(child, {
      platform: 'win32',
      spawnSync: () => { throw new Error('EPERM') },
      log: (m) => logged.push(m),
    }),
  )
  assert.match(logged.join(' '), /taskkill threw/)
})

test('stopBackend — no-op on an already-exited child', () => {
  const child = { exitCode: 0, killed: false, pid: 1, kill: () => { throw new Error('should not kill') } }
  stopBackend(child, { platform: 'linux', spawnSync: () => { throw new Error('should not spawn') } })
})

// --- resolveAppPort (an internal audit: stable per-install port) ----------------

const PORT_FILE = '/userData/mm-port'

function makePortFs(seed = {}) {
  const store = new Map(Object.entries(seed))
  return {
    readFileSync: (p) => {
      if (!store.has(p)) { const e = new Error(`ENOENT: ${p}`); e.code = 'ENOENT'; throw e }
      return store.get(p)
    },
    writeFileSync: (p, v) => store.set(p, String(v)),
    _store: store,
  }
}

test('resolveAppPort: first launch picks a port and persists it', async () => {
  const fs = makePortFs()
  const port = await resolveAppPort({ portFilePath: PORT_FILE, fs })
  assert.ok(Number.isInteger(port) && port >= 1024 && port <= 65535)
  assert.equal(fs._store.get(PORT_FILE), String(port))
})

test('resolveAppPort: reuses the saved port when it is free', async () => {
  const candidate = await freePort()
  const fs = makePortFs({ [PORT_FILE]: ` ${candidate}\n` }) // whitespace tolerated
  const port = await resolveAppPort({ portFilePath: PORT_FILE, fs })
  assert.equal(port, candidate)
})

test('resolveAppPort: saved port busy → mints a new one and persists it', async () => {
  const srv = net.createServer()
  await new Promise((res) => srv.listen(0, '127.0.0.1', res))
  const busy = srv.address().port
  try {
    const fs = makePortFs({ [PORT_FILE]: String(busy) })
    const port = await resolveAppPort({ portFilePath: PORT_FILE, fs })
    assert.notEqual(port, busy)
    assert.equal(fs._store.get(PORT_FILE), String(port), 'new port persisted so prefs reset once, not every launch')
  } finally {
    await new Promise((res) => srv.close(res))
  }
})

test('resolveAppPort: garbage or out-of-range port file → fresh port', async () => {
  for (const junk of ['not-a-number', '80', '99999', '']) {
    const fs = makePortFs({ [PORT_FILE]: junk })
    const port = await resolveAppPort({ portFilePath: PORT_FILE, fs })
    assert.ok(port >= 1024 && port <= 65535, `junk ${JSON.stringify(junk)} → ${port}`)
    assert.equal(fs._store.get(PORT_FILE), String(port))
  }
})

test('resolveAppPort: unwritable port file still returns a working port', async () => {
  const fs = {
    readFileSync: () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e },
    writeFileSync: () => { throw new Error('EACCES') },
  }
  const port = await resolveAppPort({ portFilePath: PORT_FILE, fs })
  assert.ok(Number.isInteger(port) && port >= 1024)
})
