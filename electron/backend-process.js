// Pure (Electron-free) helpers for managing the PyInstaller backend subprocess.
// Kept separate from main.js so this logic is unit-testable without an Electron
// runtime or a display — the GUI-bound wiring lives in main.js.

const net = require('node:net')
const http = require('node:http')
const path = require('node:path')
const crypto = require('node:crypto')
const { backendSpawnFailureMessage } = require('./fatal-error')

// Single source for the on-disk DB filename: buildSpawnEnv points the backend
// at it, and key-manager's first-run sniff (an internal audit/M2) inspects it —
// the two MUST agree or the sniff silently looks at the wrong file.
const DB_FILE_NAME = 'mixedmeasures.db'

/** Ask the OS for a free loopback TCP port (bind :0, read it back, release). */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

/** Can we bind this specific loopback port right now? */
function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(false))
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)))
  })
}

/**
 * Resolve the app's port, STABLE across launches (an internal audit).
 *
 * Web origins include the port, and the renderer's localStorage (theme,
 * collapse states, workbench prefs across ~10 modules) is origin-keyed — a
 * fresh random port every launch silently reset all of it. So: pick a random
 * port once, persist it under userData, and reuse it. If the saved port is
 * taken at launch (rare — another app grabbed it), mint a new one and persist
 * THAT, so preferences reset once and are stable again afterwards.
 *
 * Companion change: with a stable origin the HTTP cache also becomes stable,
 * so index.html is served Cache-Control: no-cache backend-side (else an
 * auto-update could briefly serve the stale app shell).
 */
async function resolveAppPort({ portFilePath, fs }) {
  let saved = null
  try {
    const n = Number(fs.readFileSync(portFilePath, 'utf8').toString().trim())
    if (Number.isInteger(n) && n >= 1024 && n <= 65535) saved = n
  } catch {
    // missing/unreadable port file → first launch (or treat as such)
  }
  if (saved !== null && await portFree(saved)) return saved
  const port = await freePort()
  try {
    fs.writeFileSync(portFilePath, String(port))
  } catch {
    // Persisting failed (read-only dir?) — run on the fresh port; next launch
    // just repeats the random pick, which is the pre-M8 behavior.
  }
  return port
}

/**
 * Resolve the path to the frozen backend executable.
 * - packaged: lives under Electron's resources/ (electron-builder extraResources)
 * - dev:      the PyInstaller onedir built by `pyinstaller mixedmeasures.spec`
 * - override: MM_BACKEND_EXE wins IN DEV ONLY (handy for pointing at an alternate
 *   build). Ignored when packaged: honoring it there would let any same-user
 *   process relaunch the signed app with a substitute "backend" and receive the
 *   decrypted MM_ENCRYPTION_KEY in its env — on macOS that bypasses the
 *   app-scoped Keychain ACL (an internal audit; same gating as MM_FORCE_ENCRYPTION).
 */
function resolveBackendExe({ isPackaged, platform, resourcesPath, projectRoot, override }) {
  if (override && !isPackaged) return override
  const exeName = platform === 'win32' ? 'mm-backend.exe' : 'mm-backend'
  if (isPackaged) return path.join(resourcesPath, 'mm-backend', exeName)
  return path.join(projectRoot, 'backend', 'dist', 'mm-backend', exeName)
}

/**
 * Build the spawn env for the backend. Absolute writable paths are rooted at
 * the per-user data dir (never CWD — see packaging plan §2.1); the MM_-prefixed
 * names rely on the config.py AliasChoices added in P2 (do not rename).
 *
 * `encryptionKeyHex` (P4 Phase 3): when present, turn on at-rest encryption and
 * hand the SQLCipher key to the backend's EnvKeyProvider. Absent ⇒ neither var
 * is set (plaintext, unchanged) — the key only travels via env (not argv, which
 * is world-visible in `ps`), consistent with Model A's threat model.
 *
 * `loopbackToken` (an internal audit): a per-launch secret the backend requires on
 * every /api request (LoopbackTokenMiddleware). main.js injects the same value as
 * a request header from the renderer, so a different local process/OS account that
 * finds the port can't read the decrypted data. Travels via env (not argv), like
 * the key. Absent ⇒ var unset and the backend's check stays inert.
 */
function buildSpawnEnv({ port, userData, baseEnv = {}, encryptionKeyHex = null, loopbackToken = null }) {
  const env = {
    ...baseEnv,
    MM_PORT: String(port),
    MM_DATABASE_PATH: path.join(userData, DB_FILE_NAME),
    MM_DATA_DIR: path.join(userData, 'data'),
    MM_BACKUP_DIR: path.join(userData, 'backups'),
    MM_ENABLE_API_DOCS: 'false',
    MM_CORS_ORIGINS: '',
    MM_PACKAGED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    // #723: ask for UTF-8 stdio so the two processes agree on an encoding.
    //
    // ⚠️ #762 — THIS DOES NOT TAKE EFFECT IN THE PACKAGED APP, and nothing here can
    // make it. Measured against the shipped v1.3.1 `mm-backend.exe`, and reproduced
    // in a minimal PyInstaller build: the variable ARRIVES (the child's own
    // `os.environ` reports `'utf-8'`) and `sys.stderr.encoding` is `'cp1252'`
    // regardless. `PYTHONUTF8=1` and `PYTHONLEGACYWINDOWSSTDIO=1` are ignored the
    // same way — PyInstaller configures the frozen interpreter's stdio itself. The
    // unit test below proves this dict is BUILT; it never proved the frozen runtime
    // honors it, which is the whole lesson.
    //
    // Kept, not deleted: it is still correct for an UNFROZEN backend, and it costs
    // nothing. But the guarantee now lives where we control both ends —
    // `backend/app/startup_errors.py::_write_marker_line` encodes the marker line to
    // UTF-8 itself and writes bytes to `sys.stderr.buffer`. Do not re-describe this
    // variable as the fix. ⚠️ Deliberately NOT `PYTHONUTF8` either way: it flips
    // UTF-8 mode globally including the FILESYSTEM encoding on Windows, a far larger
    // blast radius than this needs — and it is inert here anyway.
    PYTHONIOENCODING: 'utf-8',
  }
  if (encryptionKeyHex) {
    env.MM_ENCRYPTION_ENABLED = '1'
    env.MM_ENCRYPTION_KEY = encryptionKeyHex
  }
  if (loopbackToken) {
    env.MM_LOOPBACK_TOKEN = loopbackToken
  }
  return env
}

/**
 * Poll http://127.0.0.1:<port>/health until OUR engine answers 200 with its proof of the
 * launch token (#1743, `waitForHealth` below), bailing early if the backend process has
 * already exited (so a crash-on-startup surfaces as a fast, clear failure instead of
 * hanging until the timeout). A 200 without the proof ends the wait at once.
 *
 * The lifespan runs Alembic migrations before uvicorn serves /health. Outside an
 * update the budget is `timeoutMs` (a cold first launch on a slow disk takes several
 * seconds); during one it is the update's own (#1362) — pass `deadline` from
 * `createStartupDeadline`, which the backend's MM-PHASE lines move. A rejection
 * carries `phase`, so the caller knows which deadline it was.
 */
/** How long the startup waits outside an update, and how long an update gets (#1362). */
const STARTUP_TIMEOUT_MS = 60_000
const MIGRATION_TIMEOUT_MS = 30 * 60_000

/**
 * #1362 — the startup deadline, which an UPDATE of the database replaces with its own.
 *
 * The lifespan migrates before `/health` can answer. A 1.0 project of 400k turns took
 * 69 s to update on SQLCipher (measured, fast desktop), so a fixed 60 s killed a healthy
 * update — and on Windows the kill undid it, so every launch repeated it. The backend
 * now says `MM-PHASE: migrating` before it starts and `migrated` when it has committed
 * (`backend/app/startup_errors.py`); in between the deadline is `migrationMs` from the
 * announcement, then `startupMs` again for the rest of startup. A hung update still
 * ends: the ceiling is finite, and `phase()` says which deadline expired.
 *
 * The clock is MONOTONIC (the review's D1): a wall-clock change can never fire or stretch
 * the deadline, and where the OS's monotonic clock pauses in sleep, a laptop closed during
 * an update does not spend its 30 minutes asleep. Whether each OS's clock pauses is not
 * measured here; with the wall clock every OS counted the sleep.
 */
function createStartupDeadline({
  now = () => performance.now(),
  startupMs = STARTUP_TIMEOUT_MS,
  migrationMs = MIGRATION_TIMEOUT_MS,
} = {}) {
  let phase = 'starting'
  let until = now() + startupMs
  return {
    onPhase(next) {
      if (next === 'migrating' && phase !== 'migrating') {
        phase = 'migrating'
        until = now() + migrationMs
      } else if (next === 'migrated' && phase === 'migrating') {
        phase = 'starting'
        until = now() + startupMs
      }
    },
    expired: () => now() > until,
    phase: () => phase,
    limitMs: () => (phase === 'migrating' ? migrationMs : startupMs),
  }
}

/**
 * #1743 — the engine PROVES it holds this launch's token before the window opens.
 *
 * `resolveAppPort` checks the saved port is free and lets it go; the engine binds it only
 * after its whole startup (seconds; up to 30 minutes in an update). Another program that
 * listened there in that gap used to pass this probe — any 200 — and was then shown in the
 * app window, with the per-launch token on every request to it. Now each probe sends a fresh
 * random challenge, and only an answer carrying HMAC-SHA256(token, HEALTH_PROOF_PREFIX +
 * challenge) counts: a program without the token cannot compute it, and the token itself is
 * never sent. Hand-mirrored in `backend/app/main.py`; both halves are pinned to one fixed
 * vector computed by `openssl` (`backend-process.test.js`, `test_health_proof_1743.py`).
 */
const HEALTH_PROOF_PREFIX = 'mm-health-proof:'

function healthProof(token, challenge) {
  return crypto.createHmac('sha256', token).update(HEALTH_PROOF_PREFIX + challenge).digest('hex')
}

function proofMatches(expected, supplied) {
  if (typeof supplied !== 'string') return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(supplied, 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** The crash dialog's words when something other than our engine answered (#1743). */
function foreignPortMessage(port) {
  return `Another program on this computer answered at the address Mixed Measures uses `
    + `(port ${port}), so Mixed Measures did not open its window there and sent it no data. `
    + 'Quit, then start Mixed Measures again: it will choose a different port.'
}

/** A health answer is read only this far: ours is a few hundred bytes. */
const MAX_HEALTH_BODY_BYTES = 64 * 1024
/**
 * One probe's whole budget (#1743, the review). `req.setTimeout` is an IDLE timer, so a
 * server dripping a byte at a time held one attempt open past every deadline, which is
 * checked only between attempts. Our engine answers /health in one write, in milliseconds.
 */
const HEALTH_ATTEMPT_MS = 5_000

function waitForHealth(port, { token, timeoutMs = 60_000, intervalMs = 300, attemptMs = HEALTH_ATTEMPT_MS, isExited = () => false, deadline = null } = {}) {
  // #1743: no token, no way to tell our engine from anything else on the port — refuse.
  if (typeof token !== 'string' || token.length === 0) {
    return Promise.reject(new TypeError('waitForHealth needs this launch\'s loopback token (#1743)'))
  }
  const clock = deadline || createStartupDeadline({ startupMs: timeoutMs })
  return new Promise((resolve, reject) => {
    const attempt = () => {
      // #1742: `exited` lets the caller leave the report to the engine's own 'close' (or
      // its fallback timer), which has the fatal line — and its kind — in hand.
      if (isExited()) {
        return reject(Object.assign(new Error('Backend process exited before it became healthy'), { exited: true }))
      }
      if (clock.expired()) {
        // `phase` rides the error, so the caller can tell an update that ran out of time
        // (stop it hard, then say it was undone) from an engine that never answered.
        return reject(Object.assign(
          new Error('Backend did not become healthy within ' + clock.limitMs() + 'ms'),
          { phase: clock.phase() },
        ))
      }
      // One outcome per attempt: a destroyed request can report through both `req` and
      // `res`, and two retries would start two polling loops.
      let finished = false
      let answered200 = false
      let budget = null
      const settle = () => {
        if (finished) return false
        finished = true
        clearTimeout(budget)
        return true
      }
      const retry = () => {
        if (settle()) setTimeout(attempt, intervalMs)
      }
      // A 200 without the proof is something else holding our port. Our engine cannot bind
      // it while that program does, so waiting longer cannot help: say so now.
      const foreign = () => {
        if (settle()) reject(Object.assign(new Error(foreignPortMessage(port)), { code: 'MM_FOREIGN_PORT' }))
      }
      const challenge = crypto.randomBytes(16).toString('hex')
      const req = http.get(`http://127.0.0.1:${port}/health?challenge=${challenge}`, (res) => {
        res.on('error', retry)
        answered200 = res.statusCode === 200
        if (res.statusCode !== 200) {
          res.resume() // drain; not ready yet (503 while degraded)
          retry()
          return
        }
        const chunks = []
        let size = 0
        res.on('data', (chunk) => {
          size += chunk.length
          if (size <= MAX_HEALTH_BODY_BYTES) return chunks.push(chunk)
          foreign()
          req.destroy()
        })
        res.on('end', () => {
          let proof = null
          try {
            proof = JSON.parse(Buffer.concat(chunks).toString('utf8')).proof
          } catch {
            // not JSON: not our engine
          }
          if (!proofMatches(healthProof(token, challenge), proof)) return foreign()
          if (settle()) resolve()
        })
      })
      // Past its budget, an attempt that got a 200 and no complete body is not our engine;
      // one that got no answer yet is retried (and the deadline is checked again).
      budget = setTimeout(() => {
        if (answered200) foreign()
        else retry()
        req.destroy()
      }, attemptMs)
      req.on('error', retry)
      req.setTimeout(2_000, () => req.destroy())
    }
    attempt()
  })
}

/**
 * Terminate the backend subprocess.
 * - POSIX: SIGTERM first so the FastAPI lifespan shutdown runs (it writes the
 *   shutdown .mmbackup — confirmed in P2), then a hard SIGKILL after a grace
 *   period if it hasn't exited. EXCEPT during an update of the database (`hard`,
 *   #1362): SIGKILL at once, because a lifespan blocked in a migration does not act on
 *   SIGTERM until the migration ends.
 * - Windows: no SIGTERM; taskkill the whole process tree (/T) forcefully (/F).
 *   NOTE: this is a hard kill, so the graceful shutdown backup does NOT run on
 *   Windows (packaging plan gotcha — the automatic backup is the mitigation; since
 *   #1186 it is taken ~2 min after launch whenever the last is an interval old). A PyInstaller onedir on Windows is a bootloader + child python
 *   process, so a plain child.kill() would orphan python; the tree-kill avoids that.
 *
 * #554a — THE WINDOWS KILL MUST BLOCK. It used to `spawn` taskkill and return
 * immediately, which raced the auto-updater: `quitAndInstall()` launches the NSIS
 * installer FIRST and only then calls `app.quit()` (verified in
 * electron-updater/out/BaseUpdater.js — `install(...)` runs, then
 * `setImmediate(() => app.quit())`). The installer then polls for the *app* exe to
 * exit before overwriting files. So `before-quit` is our last synchronous moment:
 * if taskkill is still in flight when the app exe goes away, the installer can start
 * overwriting the install dir while `mm-backend.exe` still holds file locks in it.
 * `spawnSync` closes that window — when it returns, the tree is gone.
 *
 * `before-quit` is a SYNCHRONOUS Electron handler, which is why this is spawnSync
 * and not an awaited `exit` event: making the quit path async would mean
 * preventDefault + re-quit, i.e. risking an app that never quits at all.
 *
 * `deps` is injectable for testing (spawnSync + setTimeout).
 */
function stopBackend(
  child,
  { platform, graceMs = 5_000, spawnSync, setTimeoutFn = setTimeout, log = () => {}, hard = false } = {},
) {
  if (!child || child.exitCode !== null || child.killed) return
  // #1362: during an UPDATE, stop at once on every platform. A lifespan blocked in a
  // migration does not act on SIGTERM until the migration ends (measured: 53 s more,
  // then a shutdown backup), and Electron does not wait for it (#1142) — so the engine
  // would finish unseen while a relaunch found the database locked. The update is one
  // transaction (#1312), so a hard stop undoes it (measured: SIGKILL part-way through
  // left the database at its old revision, `quick_check` ok, schema unchanged).
  if (hard && platform !== 'win32') {
    child.kill('SIGKILL')
    return
  }
  if (platform === 'win32') {
    try {
      // `timeout` bounds a wedged taskkill so quit can never hang forever;
      // windowsHide keeps a console window from flashing on the way out.
      const result = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        timeout: graceMs,
        windowsHide: true,
      })
      if (result && result.error) {
        log(`backend: taskkill failed (${result.error.message}) — the installer may race a live backend`)
      }
    } catch (err) {
      // Never let the quit path throw: a crash in before-quit strands the app.
      log(`backend: taskkill threw (${(err && err.message) || err})`)
    }
    return
  }
  child.kill('SIGTERM')
  setTimeoutFn(() => {
    if (child.exitCode === null && !child.killed) child.kill('SIGKILL')
  }, graceMs)
}

/**
 * #1236 — start the engine, and give a start failure Node THROWS the same guidance as
 * one it REPORTS.
 *
 * `spawn()` emits 'error' for five codes only (EACCES, EAGAIN, EMFILE, ENFILE, ENOENT —
 * read from Node 24's own `ChildProcess.prototype.spawn`) and throws every other one
 * synchronously, before a listener can be attached. On Windows that is where an engine
 * blocked by security software lands: libuv 1.52.1 maps ERROR_ACCESS_DENIED to EPERM
 * and every code it does not list to UNKNOWN (`src/win/error.c`). Thrown, the failure
 * reached `startup()`'s catch as "spawn EPERM". Re-thrown here as the guidance, it
 * reaches the same catch and the crash dialog's "failed to start" arm, verbatim.
 *
 * `spawn` is injected so the throw can be tested without Electron.
 */
function spawnEngine(spawn, exe, options) {
  try {
    return spawn(exe, [], options)
  } catch (err) {
    throw new Error(backendSpawnFailureMessage(err, exe))
  }
}

/**
 * #1742 — the line the engine's key check prints. Must match `KEY_CHECK_PREFIX` and
 * `KEY_CHECK_RESULTS` in backend/app/startup_errors.py, hand-mirrored like the fatal and
 * phase prefixes; `backend/tests/test_key_check_1742.py` reads this file and fails on drift.
 */
const KEY_CHECK_PREFIX = 'MM-KEY-CHECK: '
const KEY_CHECK_RESULTS = ['opens', 'absent', 'not_a_database', 'unreadable']

/** A frozen engine starting under a slow antivirus scan can take a while; the check is one read. */
const KEY_CHECK_TIMEOUT_MS = 120_000

/** Stdout we keep while waiting for the line: far more than it is, so only noise is dropped. */
const KEY_CHECK_MAX_OUTPUT_CHARS = 64 * 1024

/** The result word on the check's line, or null when the output holds none (matched anywhere in a line, as the fatal marker is). */
function parseKeyCheckOutput(text) {
  for (const line of String(text).split(/\r?\n/)) {
    const at = line.indexOf(KEY_CHECK_PREFIX)
    if (at === -1) continue
    const word = line.slice(at + KEY_CHECK_PREFIX.length).trim()
    if (KEY_CHECK_RESULTS.includes(word)) return word
  }
  return null
}

/**
 * #1742 — does `keyHex` open the database? Asked of a RECOVERY KEY before it is stored.
 *
 * The engine answers in a short process of its own (`MM_KEY_CHECK=1`: run_server.py opens
 * the database with the key, prints one line and exits — no server, no lifespan), so a
 * wrong key is refused with nothing written (measured: `test_key_check_1742.py`) and no
 * startup's repairs or sweeps run on it. `env` is `buildSpawnEnv`'s, with the candidate as
 * its key.
 *
 * Resolves `{ result }` — one of KEY_CHECK_RESULTS — or `{ result: 'failed', reason }` when
 * the engine gave no answer (it could not start, exited without the line, or took longer
 * than `timeoutMs`). Never rejects: the caller shows the reason and offers the import again.
 * `spawn` and the timers are injected so every path is tested without a real engine.
 */
function checkKeyOpensDatabase({
  spawn,
  exe,
  env,
  timeoutMs = KEY_CHECK_TIMEOUT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  log = () => {},
}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawnEngine(spawn, exe, { env: { ...env, MM_KEY_CHECK: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      resolve({ result: 'failed', reason: (err && err.message) || String(err) })
      return
    }
    let settled = false
    let out = ''
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimer(timer)
      resolve(value)
    }
    const timer = setTimer(() => {
      try { child.kill() } catch { /* already gone */ }
      finish({ result: 'failed', reason: 'the check did not finish in time' })
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d) => {
      out += d
      if (out.length > KEY_CHECK_MAX_OUTPUT_CHARS) out = out.slice(-KEY_CHECK_MAX_OUTPUT_CHARS / 8)
    })
    // The engine's own diagnostics, for the developer's terminal; never a dialog's text.
    child.stderr.on('data', (d) => log(`key check: ${String(d).trimEnd()}`))
    child.on('error', (err) => {
      // A child that ran has a pid, and its 'close' still comes; only a failed start ends here.
      if (child.pid !== undefined) return
      finish({ result: 'failed', reason: backendSpawnFailureMessage(err, exe) })
    })
    child.on('close', (code, signal) => {
      const word = parseKeyCheckOutput(out)
      if (word) finish({ result: word })
      else {
        const how = signal ? `signal ${signal}` : `exit code ${code}`
        finish({ result: 'failed', reason: `the engine gave no answer (${how})` })
      }
    })
  })
}

/**
 * #1742 (its second half) — the line the engine's startup restore prints. Must match
 * `STARTUP_RESTORE_PREFIX` and `STARTUP_RESTORE_RESULTS` in backend/app/startup_errors.py,
 * hand-mirrored like the key check's, pinned by `test_startup_restore_1742.py`.
 */
const STARTUP_RESTORE_PREFIX = 'MM-RESTORE: '
const STARTUP_RESTORE_RESULTS = ['found', 'none', 'restored', 'not_started', 'partway', 'failed']

/**
 * How long `find` may take: it previews each candidate (an integrity check of its whole
 * database, ~20 s for a 546 MB encrypted one) until one passes. `run` has NO timeout — a
 * restore stopped partway is worse than a slow one, and the splash says to wait.
 */
const STARTUP_RESTORE_FIND_TIMEOUT_MS = 30 * 60_000

/** The engine's answer in its stdout, or null: the LAST well-formed line wins. */
function parseStartupRestoreOutput(text) {
  let answer = null
  for (const line of String(text).split(/\r?\n/)) {
    const at = line.indexOf(STARTUP_RESTORE_PREFIX)
    if (at === -1) continue
    try {
      const value = JSON.parse(line.slice(at + STARTUP_RESTORE_PREFIX.length))
      if (value && typeof value === 'object' && STARTUP_RESTORE_RESULTS.includes(value.result)) {
        answer = value
      }
    } catch {
      // Not our line after all; keep looking.
    }
  }
  return answer
}

/**
 * Run one step of the crash dialog's restore (#1742) in the engine, in a process of its
 * own: `find` (the newest backup it may restore) or `run` (restore `backup`). Resolves the
 * engine's answer — `{ result, … }`, `result` one of `STARTUP_RESTORE_RESULTS` — or, when
 * the engine gave none, `{ result: 'failed', reason }`, where `reason` is the shell's own
 * clause (a start failure, a timeout, an exit without the line). Never rejects.
 */
function runStartupRestoreStep({
  spawn,
  exe,
  env,
  step,
  backup = '',
  unusable = {},
  timeoutMs = step === 'find' ? STARTUP_RESTORE_FIND_TIMEOUT_MS : null,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  log = () => {},
}) {
  return new Promise((resolve) => {
    let child
    const stepEnv = { ...env, MM_STARTUP_RESTORE: step }
    if (step === 'run') stepEnv.MM_STARTUP_RESTORE_BACKUP = backup
    // #1958: `find` skips the backups a `run` in this dialog refused as unrestorable
    // (`{ filename: reason }`), so it never names the same one again.
    if (step === 'find' && Object.keys(unusable).length > 0) {
      stepEnv.MM_STARTUP_RESTORE_SKIP = JSON.stringify(unusable)
    }
    try {
      child = spawnEngine(spawn, exe, { env: stepEnv, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      resolve({ result: 'failed', reason: (err && err.message) || String(err) })
      return
    }
    let settled = false
    let out = ''
    let timer = null
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimer(timer)
      resolve(value)
    }
    if (timeoutMs) {
      timer = setTimer(() => {
        try { child.kill() } catch { /* already gone */ }
        finish({ result: 'failed', reason: 'it did not finish in time' })
      }, timeoutMs)
    }
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d) => {
      out += d
      if (out.length > KEY_CHECK_MAX_OUTPUT_CHARS * 16) out = out.slice(-KEY_CHECK_MAX_OUTPUT_CHARS * 8)
    })
    // The engine's own log, for the developer's terminal; never a dialog's text.
    child.stderr.on('data', (d) => log(`restore (${step}): ${String(d).trimEnd()}`))
    child.on('error', (err) => {
      if (child.pid !== undefined) return
      finish({ result: 'failed', reason: backendSpawnFailureMessage(err, exe) })
    })
    child.on('close', (code, signal) => {
      const answer = parseStartupRestoreOutput(out)
      if (answer) finish(answer)
      else {
        const how = signal ? `signal ${signal}` : `exit code ${code}`
        finish({ result: 'failed', reason: `the engine gave no answer (${how})` })
      }
    })
  })
}

/** The splash's line while the backend updates the database (#1362). */
const SPLASH_UPDATING_TEXT = 'Updating your data for this version. A large project can take '
  + 'several minutes. Keep Mixed Measures open until it finishes.'

/** #1742: the splash's line while the crash dialog's restore looks for a backup… */
const SPLASH_FINDING_TEXT = 'Looking for a backup that can be restored. This can take a '
  + 'minute for a large project.'
/** …and while it restores the one the researcher confirmed. */
const SPLASH_RESTORING_TEXT = 'Restoring your data from the backup. A large project can take '
  + 'several minutes. Keep Mixed Measures open until it finishes.'

const SPLASH_TEXTS = {
  migrating: SPLASH_UPDATING_TEXT,
  finding: SPLASH_FINDING_TEXT,
  restoring: SPLASH_RESTORING_TEXT,
}

/**
 * The splash page for a startup phase. Pure, so it is tested without Electron: the page
 * has no script (its CSP is `default-src 'none'`), so main.js reloads it with this text.
 * Only the one `class="sub"` line changes; a page without it is returned unchanged, and
 * so is any phase without its own text ('starting').
 */
function splashHtmlFor(html, phase) {
  const text = Object.prototype.hasOwnProperty.call(SPLASH_TEXTS, phase) ? SPLASH_TEXTS[phase] : null
  if (text === null) return html
  return html.replace(/(<div class="sub">)[^<]*(<\/div>)/, `$1${text}$2`)
}

module.exports = {
  DB_FILE_NAME,
  HEALTH_PROOF_PREFIX,
  healthProof,
  foreignPortMessage,
  STARTUP_TIMEOUT_MS,
  MIGRATION_TIMEOUT_MS,
  SPLASH_UPDATING_TEXT,
  createStartupDeadline,
  splashHtmlFor,
  freePort,
  portFree,
  resolveAppPort,
  resolveBackendExe,
  buildSpawnEnv,
  spawnEngine,
  waitForHealth,
  stopBackend,
  KEY_CHECK_PREFIX,
  KEY_CHECK_RESULTS,
  KEY_CHECK_TIMEOUT_MS,
  parseKeyCheckOutput,
  checkKeyOpensDatabase,
  STARTUP_RESTORE_PREFIX,
  STARTUP_RESTORE_RESULTS,
  STARTUP_RESTORE_FIND_TIMEOUT_MS,
  parseStartupRestoreOutput,
  runStartupRestoreStep,
  SPLASH_FINDING_TEXT,
  SPLASH_RESTORING_TEXT,
}
