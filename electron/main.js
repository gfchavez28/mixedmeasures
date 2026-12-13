// Mixed Measures desktop shell (Electron main process).
//
// Lifecycle: pick a free loopback port → spawn the frozen PyInstaller backend
// with absolute per-user data paths injected → health-gate the window load →
// show the SPA (served same-origin by the backend at http://127.0.0.1:<port>/).
// On quit: SIGTERM the backend so its shutdown backup runs, then hard-kill — or kill at
// once during an update of the database, which is then undone (#1362).
//
// The non-GUI logic lives in ./backend-process.js (unit-tested headlessly).

const { app, BrowserWindow, Menu, clipboard, dialog, shell, safeStorage, ipcMain, session } = require('electron')
// ⚠️ `clipboard` is only ever handed to showCrashDialog: from Electron 44 its writeText
// returns a Promise, and a bare call followed by app.quit() can lose the copy.
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const {
  DB_FILE_NAME,
  resolveAppPort,
  resolveBackendExe,
  buildSpawnEnv,
  spawnEngine,
  waitForHealth,
  stopBackend,
  createStartupDeadline,
  splashHtmlFor,
  MIGRATION_TIMEOUT_MS,
  checkKeyOpensDatabase,
  runStartupRestoreStep,
} = require('./backend-process')
const { resolveKey, saveRecoveryKeyToFile, importRecoveryKey } = require('./key-manager')
const {
  runRecoveryKeyImport,
  readRecoveryKeyFile,
  importKeyFromFile,
  confirmOtherInstallationOptions,
} = require('./key-import')
const { runStartupRestore } = require('./startup-restore')
const { clampZoomFactor } = require('./zoom')
const {
  createFatalLineCollector,
  crashDialogText,
  showCrashDialog,
  backendSpawnFailureMessage,
  migrationTimeoutMessage,
} = require('./fatal-error')
const { attachRendererRecovery } = require('./renderer-recovery')
const { runAsPrimaryInstance } = require('./single-instance')
const {
  updateMode,
  readAutoCheck,
  writeAutoCheck,
  createUpdaterController,
} = require('./updater')

const KEY_FILE_NAME = 'mm-encryption.key'
const PORT_FILE_NAME = 'mm-port'
const UPDATER_CONFIG_NAME = 'mm-updater.json'

// Name the running app "Mixed Measures" so app.getPath('userData') resolves to
// %APPDATA%/Mixed Measures (macOS: ~/Library/Application Support/Mixed Measures)
// instead of the internal package name "mixedmeasures-desktop". electron-builder's
// build.productName only controls the installer/exe, NOT the runtime data folder —
// that comes from app.getName(), which falls back to package.json "name" unless set.
// MUST run before requestSingleInstanceLock() and any getPath('userData') below
// (the path is resolved on first access and reflects the name at that moment).
// Pre-1.0 only: changing this after release would strand users' existing data.
app.setName('Mixed Measures')

// Two app instances → two uvicorn writers on one SQLite file → corruption. The lock
// is claimed at the END of this file, by `runAsPrimaryInstance`, and nothing the app
// does is registered outside `registerPrimaryInstance` (#1141).

// How long 'exit' waits for stdio to drain before reporting without it (#716).
// Short enough to be invisible next to a crash dialog, long enough that the fatal
// line — already written and flushed before the process died — has arrived.
const STDIO_DRAIN_GRACE_MS = 250

let backend = null
let backendExited = false
let isQuitting = false
// #724: module scope on purpose. These used to live inside startBackend's closure, so
// the startup `catch` could not see them — it showed its own generic dialog, called
// app.quit(), and `isQuitting` then suppressed the fatal one. Whichever path arrives
// first now reports THE SAME dialog, once.
let fatalCollector = null
let crashReported = false
// True while the crash dialog is up. Closing the splash for it can leave no window, and
// 'window-all-closed' would then quit during the dialog's await on the clipboard — taking
// the dialog down after the first "Copy details", the very behaviour this replaced.
// #1742: also while the recovery-key import's dialogs are up, for the same reason — the
// splash it shows during the key check closes with no other window open.
let crashDialogShowing = false
let mainWindow = null
let splashWindow = null
let updater = null
// #1362: which deadline the startup is under ('starting' or 'migrating'), fed by the
// backend's MM-PHASE lines. Module scope for the same reason as `fatalCollector`: the
// quit path reads it, to stop an update hard.
let startupDeadline = null
let splashHtml = null
let splashPhase = 'starting'
// #1742 (its second half): what the engine is started WITH — set once the key is resolved,
// and read again when the crash dialog's restore (or its import) starts it a second time,
// with no restart of the app. `encryptionKeyHex` changes only by that import.
let launch = null
// Which start of the engine is the live one. Each start's exit handlers and its startup
// catch report only for their own generation, so nothing the replaced engine was still
// saying can reach the dialog of the one that followed it.
let engineGeneration = 0

function applyAppMenu() {
  // The app is a single-purpose tool; the default Electron menu (Reload /
  // Toggle DevTools / etc.) looks dev-flavored and out of place. Hide the
  // in-window menu bar on Windows/Linux. macOS keeps a minimal menu because
  // standard shortcuts (Cmd+C/V, Cmd+Q) are routed through the system menu bar
  // there — removing it entirely would break copy/paste/quit.
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu' },
      ]),
    )
  } else {
    Menu.setApplicationMenu(null)
  }
}

/**
 * Resolve the at-rest encryption key (Model A) before the backend spawns.
 * Returns the key hex, or null to run plaintext. Throws on a hard error (a
 * stored key exists but is inaccessible) — caught by startup() → error dialog.
 */
function resolveEncryptionKey() {
  // At-rest encryption is a packaged-build feature (plan §2.3: "ON only in
  // packaged builds"). Dev Electron stays plaintext — matching `uvicorn` dev and
  // keeping the dev DB inspectable — unless explicitly forced for testing.
  if (!app.isPackaged && process.env.MM_FORCE_ENCRYPTION !== '1') return null
  const keyFilePath = path.join(app.getPath('userData'), KEY_FILE_NAME)
  const dbFilePath = path.join(app.getPath('userData'), DB_FILE_NAME)
  const result = resolveKey({ safeStorage, keyFilePath, dbFilePath, fs, randomBytes })
  if (result.mode === 'plaintext') {
    // Loud, non-silent in both branches: we will NOT store a key via an insecure
    // backend, and we will NOT mint a key over an existing plaintext DB (it
    // would make that data unreadable — an internal audit).
    if (result.reason === 'existing_plaintext_db') {
      dialog.showMessageBoxSync({
        type: 'warning',
        title: 'Existing data is unencrypted',
        message: 'Your Mixed Measures data was created without encryption, so it will stay unencrypted on this device.',
        detail: 'Turning encryption on for existing data (encrypt-in-place) is not available yet. Your data remains protected by your operating-system account; for at-rest protection, enable full-disk encryption (FileVault / BitLocker).',
        buttons: ['Continue'],
        defaultId: 0,
      })
    } else {
      dialog.showMessageBoxSync({
        type: 'warning',
        title: 'At-rest encryption unavailable',
        message: 'Mixed Measures could not access a system keyring, so the database will be stored unencrypted on this device.',
        detail: 'Your data is still protected by your operating-system account. For at-rest protection, enable full-disk encryption (FileVault / BitLocker). On Linux, install or start a Secret Service (e.g. GNOME Keyring) and relaunch to turn on encryption.',
        buttons: ['Continue'],
        defaultId: 0,
      })
    }
    return null
  }
  return result.keyHex
}

/** What `resolveEncryptionKeyOrImport` returns when the researcher chose Quit in the import. */
const QUIT_FROM_IMPORT = Symbol('quit from the recovery-key import')

/**
 * #1742 — resolve the key, and when the stored one is lost or damaged (`resolveKey` marks
 * the error `recoveryKeyImport`), offer the recovery-key import BEFORE the engine starts:
 * the imported key is simply the key it starts with, so no restart (#1120 review F6).
 *
 * Returns the key hex, or null (plaintext), or QUIT_FROM_IMPORT. Throws what
 * `resolveEncryptionKey` throws when no import is offered — startup()'s catch reports it.
 * After a stored import it resolves AGAIN, reading the key back through the keyring as
 * every later launch will; if that still fails, the import is offered again rather than
 * a crash dialog whose text names a button it does not have.
 */
async function resolveEncryptionKeyOrImport(port) {
  for (;;) {
    try {
      return resolveEncryptionKey()
    } catch (err) {
      if (!err || err.recoveryKeyImport !== true) throw err
      const outcome = await offerRecoveryKeyImport(err, port)
      if (outcome.quit) return QUIT_FROM_IMPORT
      console.log(`key import: stored${outcome.setAside ? `; the key file before it is kept at ${outcome.setAside}` : ''}`)
    }
  }
}

/**
 * The import's dialogs, wired (`key-import.js` holds the flow and its words). The check runs
 * the engine in its own short process with the candidate key (`checkKeyOpensDatabase`), with
 * the splash up meanwhile; nothing is stored until it opens the database and the researcher
 * confirms.
 */
async function offerRecoveryKeyImport(err, port) {
  crashDialogShowing = true
  try {
    return await runRecoveryKeyImport({ error: err, dialog, clipboard, ...keyImportDeps(port) })
  } finally {
    crashDialogShowing = false
  }
}

/**
 * What the recovery-key import needs from the app — the key error's import above, and the
 * crash dialog's for a database another installation made (#1742's second half): the file
 * read, the engine's check with the candidate key, the store, and the splash meanwhile.
 */
function keyImportDeps(port) {
  const userData = app.getPath('userData')
  return {
    readKeyFile: (filePath) => readRecoveryKeyFile(filePath, fs),
    checkKey: (keyHex) => checkKeyOpensDatabase({
      spawn,
      exe: engineExePath(),
      env: buildSpawnEnv({ port, userData, baseEnv: process.env, encryptionKeyHex: keyHex }),
      log: (msg) => console.log(msg),
    }),
    storeKey: (keyHex) => importRecoveryKey(keyHex, {
      safeStorage,
      keyFilePath: path.join(userData, KEY_FILE_NAME),
      fs,
    }),
    defaultDir: downloadsDir(),
    onChecking: () => createSplash(),
    onChecked: () => closeSplash(),
    log: (msg) => console.log(msg),
  }
}

/** The engine's executable — one answer for the server and the key check. */
function engineExePath() {
  return resolveBackendExe({
    isPackaged: app.isPackaged,
    platform: process.platform,
    resourcesPath: process.resourcesPath,
    projectRoot: path.join(__dirname, '..'),
    override: process.env.MM_BACKEND_EXE,
  })
}

function startBackend(port, encryptionKeyHex, loopbackToken, generation) {
  const exe = engineExePath()
  const env = buildSpawnEnv({
    port,
    userData: app.getPath('userData'),
    baseEnv: process.env,
    encryptionKeyHex,
    loopbackToken,
  })
  // #1236: a start failure Node THROWS (EPERM, UNKNOWN…) comes out of here as the same
  // guidance as one it reports below, and `startup()`'s catch shows it.
  const child = spawnEngine(spawn, exe, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  // #716: the backend marks a fatal STARTUP failure with MM-FATAL so its recovery
  // instructions can reach the crash dialog instead of dying in a pipe. Everything
  // still passes through to our own stderr unchanged — this only observes.
  const fatal = createFatalLineCollector({
    onPhase: (phase) => {
      if (startupDeadline) startupDeadline.onPhase(phase)
      showSplashPhase(phase)
    },
  })
  fatalCollector = fatal
  // ⚠️ The prefix and the payload are written SEPARATELY, and the payload is written
  // as the raw Buffer. `${d}` would decode each chunk on its own — the #723 defect —
  // and mangle a multi-byte character split across a chunk boundary in the developer's
  // terminal too. Writing the bytes through untouched needs no decoder at all, so this
  // stays a single-mechanism fix: the collector is the ONE place stderr is decoded.
  child.stdout.on('data', (d) => { process.stdout.write('[backend] '); process.stdout.write(d) })
  child.stderr.on('data', (d) => {
    fatal.push(d)
    process.stderr.write('[backend] ')
    process.stderr.write(d)
  })

  // ⚠️ 'exit' fires when the PROCESS ends; 'close' fires once its stdio has drained
  // too. The fatal line is written immediately before the process dies, so reporting
  // on 'exit' can race the last stderr chunk and show the generic text for a failure
  // we were told the cause of. So: flag on 'exit' (waitForHealth's isExited depends
  // on that being prompt), REPORT on 'close' — with a short fallback timer, because a
  // stdio handle held open elsewhere would otherwise mean no dialog at all, which is
  // worse than an occasionally-generic one.
  // #1742: only the LIVE start reports — after the crash dialog's restore starts the
  // engine again, nothing this one still says can reach the next one's dialog.
  const live = () => generation === engineGeneration
  const report = (code, signal) => { if (live()) reportCrash({ code, signal }) }
  child.on('exit', (code, signal) => {
    if (!live()) return
    backendExited = true
    if (!isQuitting) setTimeout(() => report(code, signal), STDIO_DRAIN_GRACE_MS)
  })
  child.on('close', (code, signal) => report(code, signal))
  // #1143 — an engine that cannot be STARTED (missing — an antivirus quarantine, a
  // damaged install — or not permitted to run) emits 'error' and no exit code; 'close'
  // follows it (measured, Node 24.18 — harmless, `crashReported` latches). Only five codes
  // arrive here; the rest are thrown, and `spawnEngine` above handles those (#1236).
  // Unhandled, that was Electron's raw "A JavaScript error occurred" box,
  // then waitForHealth's full 60 s, then a dialog naming the symptom. Now one crash
  // dialog at once, naming the engine and what to check.
  child.on('error', (err) => {
    // A child that ran has a pid; its 'error' is a failed kill or message, not a
    // failed start, and the 'exit'/'close' path above already speaks for it.
    if (child.pid !== undefined) {
      console.error(`backend: ${(err && err.message) || err}`)
      return
    }
    if (!live()) return
    backendExited = true
    // It never ran, so there is nothing to stop — and `stopBackend` on a child with
    // no pid would run `taskkill /pid undefined` on the way out.
    if (backend === child) backend = null
    reportCrash({ error: new Error(backendSpawnFailureMessage(err, exe)) })
  })
  return child
}

/**
 * Show the one crash dialog and quit. Every failure path routes through here (#724).
 *
 * The dialog is deliberately an OS-native one rather than a BrowserWindow: it has to
 * appear before the app has a window (or after its window is gone), and the platform
 * dialog is what screen readers already announce without any ARIA work of ours.
 */
function reportCrash({ code = null, signal = null, error = null }) {
  if (crashReported || isQuitting) return
  crashReported = true
  closeSplash() // it is frameless and always-on-top; leaving it behind the dialog looks broken
  const text = crashDialogText({
    code,
    signal,
    fatalLines: fatalCollector ? fatalCollector.lines() : [],
    startupError: error,
  })
  // #1742: a startup refused because the database will not read offers the newest
  // backup (and, for another installation's database, the recovery-key import). Only
  // while starting — no window yet — and only when the engine named the kind.
  const kind = fatalCollector ? fatalCollector.kind() : null
  if (kind && launch && !mainWindow) {
    offerStartupRestore(text, kind)
    return
  }
  // "Copy details" exists because the guidance names a PATH the researcher is being
  // asked to act on, and a native message box is not selectable — without this the
  // only way to report it onward is to retype it from a screenshot. The dialog stays up
  // until Quit (fatal-error.js::showCrashDialog says why).
  crashDialogShowing = true
  showCrashDialog({ dialog, clipboard, text, log: (msg) => console.log(msg) })
    .catch((err) => console.error(`crash dialog: ${(err && err.message) || err}`))
    .finally(() => {
      crashDialogShowing = false
      app.quit()
    })
}

/**
 * #1742 (its second half) — the crash dialog with *Restore the newest backup* (and, for a
 * database another installation made, *Import recovery key*): `startup-restore.js` holds
 * the flow and its words. Each engine step runs in a short process of its own, with this
 * launch's key, the splash saying what it is doing. A restore — or an import — ends in the
 * engine starting again as usual; a Quit quits, as the plain crash dialog's does.
 */
function offerStartupRestore(text, kind) {
  const env = buildSpawnEnv({
    port: launch.port,
    userData: app.getPath('userData'),
    baseEnv: process.env,
    encryptionKeyHex: launch.encryptionKeyHex,
  })
  const log = (msg) => console.log(msg)
  const step = (name, backup, unusable) => runStartupRestoreStep({
    spawn, exe: engineExePath(), env, step: name, backup, log, unusable,
  })
  crashDialogShowing = true
  runStartupRestore({
    text,
    kind,
    // An import needs a key in use (an encrypted install) and a keyring to store one in.
    importOffered: launch.encryptionKeyHex !== null && safeStorage.isEncryptionAvailable(),
    dialog,
    clipboard,
    findCandidate: (unusable) => step('find', undefined, unusable), // #1958: skip what run refused
    restoreBackup: (filename) => step('run', filename),
    importKey: () => importKeyFromFile({
      dialog, ...keyImportDeps(launch.port), confirm: confirmOtherInstallationOptions(),
    }),
    onWorking: (phase) => showWorkingSplash(phase),
    onDone: () => closeSplash(),
    log,
  }).then((outcome) => {
    crashDialogShowing = false
    if (outcome.restored || outcome.imported) {
      if (outcome.imported) {
        launch.encryptionKeyHex = outcome.imported.keyHex
        console.log(`key import: stored${outcome.imported.setAside ? `; the key file before it is kept at ${outcome.imported.setAside}` : ''}`)
      } else {
        console.log(`restore: restored ${outcome.restored.backup && outcome.restored.backup.filename}; the data before it is kept as ${outcome.restored.pre_restore_backup}`)
      }
      restartEngine()
      return
    }
    app.quit()
  }, (err) => {
    console.error(`crash dialog: ${(err && err.message) || err}`)
    crashDialogShowing = false
    app.quit()
  })
}

/** The splash while a restore step runs, saying which ('finding' or 'restoring'). */
function showWorkingSplash(phase) {
  splashPhase = phase
  if (splashWindow && !splashWindow.isDestroyed()) loadSplash()
  else createSplash()
}

/**
 * Start the engine again after the crash dialog's restore or import — the same start as
 * the first (`startEngine`), with the reporting reset: the dialog that led here was that
 * failure's one report, and the next start's failure, if any, gets its own.
 */
function restartEngine() {
  crashReported = false
  fatalCollector = null
  backend = null
  backendExited = false
  splashPhase = 'starting'
  startEngine()
}

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 420,
    height: 240,
    frame: false,
    resizable: false,
    center: true,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  // #1171: handed over as a `data:` URL, never by file path. The fuse that grants file://
  // pages extra privileges is off (#1100), and with it off Electron 44 fails a file:// load
  // of a page INSIDE app.asar with ERR_FILE_NOT_FOUND — every 1.5.6 draft showed a blank
  // white box here. The main process still reads the page out of the integrity-checked
  // asar. A splash that cannot be read stays blank; it must never stop the app starting.
  try {
    splashHtml = fs.readFileSync(path.join(__dirname, 'splash.html'), 'utf8')
  } catch (err) {
    console.error(`splash: ${err.message}`)
    return
  }
  loadSplash()
}

function loadSplash() {
  if (!splashWindow || splashWindow.isDestroyed() || !splashHtml) return
  const html = splashHtmlFor(splashHtml, splashPhase)
  splashWindow
    .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    .catch((err) => console.error(`splash: ${err.message}`))
}

/** #1362: say on the splash that the data is being updated, so a long wait reads as work. */
function showSplashPhase(phase) {
  const next = phase === 'migrating' ? 'migrating' : 'starting'
  if (next === splashPhase) return
  splashPhase = next
  loadSplash()
}

function closeSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close()
  splashWindow = null
}

function createMainWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    // #706: the data surfaces carry hard pixel floors — ByTextTable pins a 300px
    // sticky column, DatasetGridComponents pins 160px sticky cells — so below a
    // certain width they OVERLAP rather than reflow. 1280×720 is the minimum the
    // 2026-07-03 UX review drove the app at, so that is the number rather than an
    // invented one.
    minWidth: 1280,
    minHeight: 720,
    show: false,
    autoHideMenuBar: true, // no menu bar reserved on Win/Linux (macOS uses the system bar)
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
    },
  })

  // Downloads no longer use window.open (migrated to blob+anchor in P3a), so we
  // can safely deny new windows. Real external links (if any) open in the OS
  // browser; same-origin app navigations should never request a new window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(`http://127.0.0.1:${port}`)) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  // setWindowOpenHandler only covers window.open/target=_blank. A plain
  // same-window navigation (an <a href> in user-authored or imported rich text,
  // or any renderer bug) would otherwise load a remote page INSIDE the app
  // window with the preload bridge still exposed. The app must never leave its
  // own loopback origin in the top frame (an internal audit). The trailing slash
  // in appOrigin is load-bearing: it stops port-prefix confusion
  // (:8000 vs :80001) from matching.
  const appOrigin = `http://127.0.0.1:${port}/`
  for (const navEvent of ['will-navigate', 'will-redirect']) {
    mainWindow.webContents.on(navEvent, (event, url) => {
      if (!url.startsWith(appOrigin)) event.preventDefault()
    })
  }

  mainWindow.once('ready-to-show', () => {
    closeSplash()
    mainWindow.show()
  })

  // #1046: a page that crashes or hangs gets a native dialog and a way back
  // (reload it, open the project list, or quit), instead of the white window
  // Electron leaves behind a dead renderer. The backend is unaffected by
  // either, which is why this never routes through reportCrash (that one is
  // for the BACKEND, and quits).
  attachRendererRecovery({
    win: mainWindow,
    dialog,
    appUrl: appOrigin,
    isQuitting: () => isQuitting,
    quit: () => app.quit(),
    log: (msg) => console.log(msg),
  })

  return mainWindow.loadURL(`http://127.0.0.1:${port}/`)
}

/**
 * Wire the auto-updater (#29 S2). Must run AFTER the window exists — the first
 * state push happens on the launch check, and a dropped push would leave the
 * renderer showing "idle" while an update downloads behind it.
 *
 * `electron-updater` is required lazily: on an unsupported install (dev run, or Linux
 * not run from an AppImage) we never load it at all, so a broken/absent module can't
 * take down startup for a user who was never going to auto-update anyway.
 */
function setupUpdater() {
  const configPath = path.join(app.getPath('userData'), UPDATER_CONFIG_NAME)
  // #1446: 'install' (macOS, Windows), 'notify' (a Linux AppImage: check, never replace),
  // or 'none' (D9's unsupported).
  const mode = updateMode({
    isPackaged: app.isPackaged,
    platform: process.platform,
    env: process.env,
  })
  const supported = mode !== 'none'

  let autoUpdater = null
  if (supported) {
    try {
      ;({ autoUpdater } = require('electron-updater'))
    } catch (err) {
      console.error(`updater: electron-updater unavailable (${(err && err.message) || err})`)
      return null
    }
  }

  const send = (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:state', state)
  }

  const controller = createUpdaterController({
    autoUpdater,
    supported,
    notifyOnly: mode === 'notify',
    autoCheck: readAutoCheck({ configPath, fs }),
    emit: send,
    log: (msg) => console.log(msg),
  })

  ipcMain.handle('update:getState', () => controller.getState())
  ipcMain.handle('update:check', () => controller.check({ manual: true }))
  ipcMain.handle('update:setAutoCheck', (_event, next) => {
    const state = controller.setAutoCheck(next)
    writeAutoCheck(state.autoCheck, { configPath, fs, log: (m) => console.log(m) })
    return state
  })
  // The renderer takes a fresh backup BEFORE invoking this (D4) — Windows quits by
  // hard-killing the backend, so no shutdown backup runs on the way into an update.
  // quitAndInstall() calls app.quit() internally, so `before-quit` → stopBackend still fires.
  ipcMain.handle('update:install', () => controller.install())

  controller.start()
  return controller
}

/** The Downloads folder, or undefined when the OS cannot say (the dialog then picks). */
function downloadsDir() {
  try {
    return app.getPath('downloads')
  } catch {
    return undefined
  }
}

async function startup() {
  try {
    applyAppMenu()
    // Trigger-only recovery-key export (Phase 5, decision C): the whole flow runs
    // here in main — the key never crosses into the renderer, which only invokes
    // this channel and receives a {ok|reason} result. mainWindow is read at invoke
    // time (the Settings button fires long after it exists).
    ipcMain.handle('encryption:saveRecoveryKey', () =>
      saveRecoveryKeyToFile({
        safeStorage,
        keyFilePath: path.join(app.getPath('userData'), KEY_FILE_NAME),
        fs,
        showSaveDialog: (opts) => dialog.showSaveDialog(mainWindow, opts),
        defaultDir: downloadsDir(),
      }),
    )
    // Page zoom (#697). ONE verb, and main is the only place `setZoomFactor` is
    // called — the renderer owns the preference (localStorage `mm-zoom`, like the
    // theme) and asks main to apply it. Everything arriving here is untrusted, so it
    // is clamped; see zoom.js for why the state does not live in main and why CSS
    // zoom was rejected. Returns the APPLIED factor so a clamped request does not
    // leave the Settings control showing a value the window is not at.
    ipcMain.handle('zoom:set', (_event, factor) => {
      const applied = clampZoomFactor(factor)
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.setZoomFactor(applied)
      }
      return applied
    })
    // Stable across launches (an internal audit): origin-keyed localStorage (theme,
    // panel/workbench prefs) would otherwise silently reset every launch.
    const port = await resolveAppPort({
      portFilePath: path.join(app.getPath('userData'), PORT_FILE_NAME),
      fs,
    })
    // Per-launch loopback token (an internal audit): the backend requires it on every
    // /api request, and we inject it as a header on every renderer request below — so
    // another local process or OS account that finds the port can't pull decrypted
    // data. Minted fresh each launch; never persisted.
    const loopbackToken = randomBytes(32).toString('hex')
    const appOrigin = `http://127.0.0.1:${port}/`
    session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
      // Scope to our own loopback origin so the token never travels to any other host.
      if (details.url.startsWith(appOrigin)) {
        details.requestHeaders['X-MM-Loopback-Token'] = loopbackToken
      }
      callback({ requestHeaders: details.requestHeaders })
    })
    // #1051 — every export's Save dialog was titled "blob:http://127.0.0.1:<port>/<uuid>",
    // naming the loopback port: Electron titles a download's dialog with its URL when
    // none is set (`electron_download_manager_delegate.cc`, 44-x-y: `if
    // (settings.title.empty()) settings.title = item->GetURL().spec()`). Only the TITLE
    // is set — an empty `defaultPath` keeps Chromium's own, the suggested name in this
    // run's last-used folder or else Downloads (the same file, two lines down), which
    // pinning a folder would lose. A macOS save dialog is a sheet with no title bar.
    // Scoped to this app's own origin, as the loopback token above is.
    session.defaultSession.on('will-download', (_event, item) => {
      if (`${item.getInitiatorOrigin()}/` !== appOrigin) return
      item.setSaveDialogOptions({ title: `Save “${item.getFilename()}”` })
    })
    const encryptionKeyHex = await resolveEncryptionKeyOrImport(port)
    if (encryptionKeyHex === QUIT_FROM_IMPORT) {
      // The researcher read the error and chose Quit in the import's own dialog, which is
      // this failure's report (#724's one dialog): latch it, so nothing reports it again.
      crashReported = true
      app.quit()
      return
    }
    launch = { port, encryptionKeyHex, loopbackToken }
  } catch (err) {
    reportCrash({ error: err })
    return
  }
  await startEngine()
}

/**
 * Start the engine, wait for it, and open the window — the first start, and the one after
 * the crash dialog's restore or import (#1742), from `launch`. Its own generation: a
 * failure that belongs to an earlier start is not reported here.
 */
async function startEngine() {
  const generation = ++engineGeneration
  const { port, encryptionKeyHex, loopbackToken } = launch
  try {
    startupDeadline = createStartupDeadline()
    backend = startBackend(port, encryptionKeyHex, loopbackToken, generation)
    createSplash()
    // #1743: the token lets the probe check the PROOF only our engine can give; it is never sent.
    await waitForHealth(port, { token: loopbackToken, isExited: () => backendExited, deadline: startupDeadline })
    if (generation !== engineGeneration) return
    await createMainWindow(port)
    updater = setupUpdater()
  } catch (err) {
    if (generation !== engineGeneration) return
    // #724: route through the ONE reporter. When the backend died on its way up it has
    // usually already told us why (MM-FATAL), and `waitForHealth` only ever reports the
    // symptom — "Backend process exited before it became healthy". Ranking lives in
    // crashDialogText, so the cause wins over the symptom no matter which arrives first.
    // #1742: and when the engine EXITED, its own 'close' (or the fallback timer 250 ms
    // after 'exit') reports — with the fatal line and its kind in hand, which a report
    // from here could beat to the dialog and so lose the restore it offers.
    if (err && err.exited) return
    if (err && err.phase === 'migrating') {
      // #1362: an update that outlasted its own deadline. Stop it BEFORE the dialog, so
      // what the dialog says (it was undone) is already true while it is on screen.
      stopBackend(backend, { platform: process.platform, spawnSync, hard: true, log: (msg) => console.log(msg) })
      reportCrash({ error: new Error(migrationTimeoutMessage(MIGRATION_TIMEOUT_MS / 60_000)) })
      return
    }
    reportCrash({ error: err })
  }
}

/**
 * Everything this process does as THE running app (#1141).
 *
 * 🔴 Runs only in the instance holding the single-instance lock. Every app listener
 * and `whenReady` belongs in here: one registered at module scope runs in a refused
 * second launch too — which is how a second launch used to start a second backend on
 * the same database that nothing ever stopped. `single-instance.test.js` fails the
 * suite for an `app.on(...)` / `app.whenReady()` outside this function.
 */
function registerPrimaryInstance() {
  app.on('second-instance', () => {
    // During startup there is only the splash; focusing it says the app is already
    // on its way, where focusing nothing looked like the launch had been ignored.
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : splashWindow
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.on('before-quit', () => {
    isQuitting = true
    // Also reached via autoUpdater.quitAndInstall() and the autoInstallOnAppQuit
    // path, so the backend always gets its stop signal before an update is applied.
    if (updater) updater.stop()
    // #554a: spawnSync — the Windows kill must COMPLETE before the app exe exits,
    // or the auto-updater's already-running NSIS installer can start overwriting the
    // install dir while mm-backend.exe still holds locks in it. before-quit is our
    // last synchronous moment.
    stopBackend(backend, {
      platform: process.platform,
      spawnSync,
      log: (msg) => console.log(msg),
      // #1362: a quit during an update stops it hard everywhere — it is undone, not
      // left running unseen (POSIX ignores SIGTERM until the migration ends).
      hard: Boolean(startupDeadline && startupDeadline.phase() === 'migrating'),
    })
  })

  // Single-window desktop app: closing the window quits (incl. macOS) — except while the
  // crash dialog is up, which quits by itself once the researcher has chosen Quit.
  app.on('window-all-closed', () => {
    if (!crashDialogShowing) app.quit()
  })

  app.whenReady().then(startup)
}

// A second launch is refused here and registers NOTHING — the first instance's
// 'second-instance' handler focuses its window instead.
runAsPrimaryInstance({ app, register: registerPrimaryInstance })
