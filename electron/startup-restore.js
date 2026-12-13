// *Restore the newest backup* from the crash dialog (#1742, its second half, 2026-12-10).
//
// Pure (Electron-free), like key-import.js and fatal-error.js: the dialogs, the clipboard,
// the engine's two restore steps and the recovery-key import are injected, so every path
// is tested headlessly (`startup-restore.test.js`). main.js does the wiring.
//
// When a startup is refused because the database will not read, the engine names the
// failure's KIND on its own marked line (`fatal-error.js`, `MM-FATAL-KIND:`):
// - `database_damaged`     — the dialog offers *Restore the newest backup*;
// - `database_not_opened`  — SQLite's "file is not a database": damaged at its start, made
//   by another installation, or not a database. The restore, and — on an encrypted install
//   with a keyring — *Import recovery key* too, for the other installation's key.
//
// The decisions it carries (the developer, 2026-12-10, *"Yes build it as designed"*):
// - the backup is the newest Automatic, On quit or Downloaded one that passes its own
//   preview — never a "Before a restore" or "Before a withdrawal" one (the engine decides,
//   `services/startup_restore.py`); the confirmation names it as Backup history does,
//   lists its projects, says a newer one that could not be used, and says a withdrawal
//   made after it comes back with it;
// - the current data is KEPT (the restore's own "Before a restore" backup — of a damaged
//   database, its file as it was, #1741);
// - after a restore (or an import) the engine starts as usual — no restart; a refusal goes
//   back to this dialog with the restore's own sentence.

const { IMPORT_BUTTON_NAME } = require('./key-manager')
const { crashDialogClipboardText, COPIED_NOTE, COPY_FAILED_NOTE } = require('./fatal-error')

const RESTORE_BUTTON = 'Restore the newest backup…'
const IMPORT_BUTTON = `${IMPORT_BUTTON_NAME}…`

/**
 * Backup history's names for the three kinds this door restores — must match
 * `frontend/src/lib/backup-history.ts::BACKUP_TYPE_LABELS` (`startup-restore.test.js`
 * reads that file and holds the two equal), so the confirmation names a backup as the
 * list the researcher will meet in Settings names it.
 */
const BACKUP_LABELS = {
  auto: 'Automatic',
  shutdown: 'On quit',
  manual: 'Downloaded',
}

/** How many project names the confirmation lists before "and N more". */
const MAX_NAMES = 5

const QUIT_LINE = 'Quit closes Mixed Measures and changes nothing.'
const KEPT_LINE = 'Your current data is kept, as a “Before a restore” backup, so nothing is thrown away.'

/** To the second, in this computer's own words — as Backup history shows a backup. */
function defaultFormatTakenAt(iso) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso)
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(date)
}

function labelOf(backupType) {
  return BACKUP_LABELS[backupType] || 'Backup'
}

/** "the Automatic backup from 10 Dec 2026, 14:02:11" */
function backupWords(backup, formatTakenAt) {
  return `the ${labelOf(backup.backup_type)} backup from ${formatTakenAt(backup.taken_at)}`
}

/** What the crash dialog says about its buttons, under the engine's own guidance. */
function offerDetail(kind, importOffered) {
  const restore = 'Restore the newest backup puts your most recent backup back in place, '
    + 'after showing you which one. Your current data is kept, so nothing is thrown away.'
  if (kind === 'database_not_opened' && importOffered) {
    return 'If you copied this data from another computer or installation, choose '
      + `${IMPORT_BUTTON_NAME} and pick that installation's saved recovery key. Otherwise, ${restore}`
  }
  return restore
}

/** The crash dialog with its way out. `text` is `crashDialogText`'s. */
function offerDialogOptions(text, kind, importOffered, note) {
  const buttons = importOffered
    ? [RESTORE_BUTTON, IMPORT_BUTTON, 'Copy details', 'Quit']
    : [RESTORE_BUTTON, 'Copy details', 'Quit']
  const detail = `${offerDetail(kind, importOffered)}\n\n${QUIT_LINE}`
  return {
    type: 'error',
    title: text.title,
    message: text.message,
    detail: note ? `${note}\n\n${detail}` : detail,
    buttons,
    defaultId: 0,
    cancelId: buttons.length - 1,
    noLink: true,
  }
}

function projectsLine(found) {
  if (found.projects_unavailable) return 'Its list of projects could not be read when it was made.'
  const names = found.projects || []
  if (names.length === 0) return 'It holds no projects.'
  const shown = names.slice(0, MAX_NAMES).join(', ')
  const more = names.length > MAX_NAMES ? `, and ${names.length - MAX_NAMES} more` : ''
  return `It holds ${names.length} project${names.length === 1 ? '' : 's'}: ${shown}${more}.`
}

function skippedLine(skipped, formatTakenAt) {
  if (!skipped || skipped.length === 0) return null
  const [first, ...rest] = skipped
  const others = rest.length
    ? ` ${rest.length} more ${rest.length === 1 ? 'backup' : 'backups'} could not be used either.`
    : ''
  return `A newer backup could not be used: ${backupWords(first, formatTakenAt)} (${first.reason}).${others}`
}

/** The confirmation, naming the backup the engine found. */
function confirmDialogOptions(found, formatTakenAt) {
  const lines = [projectsLine(found)]
  const skipped = skippedLine(found.skipped, formatTakenAt)
  if (skipped) lines.push(skipped)
  if (found.withdrawal_after) {
    lines.push(
      'A participant’s data was withdrawn after this backup was taken (a “Before a withdrawal” '
      + `backup is from ${formatTakenAt(found.withdrawal_after)}). Restoring brings that data `
      + 'back: withdraw it again once Mixed Measures opens.',
    )
  }
  for (const warning of found.warnings || []) lines.push(warning)
  lines.push(KEPT_LINE)
  return {
    type: 'question',
    title: 'Restore this backup?',
    message: `Restore ${backupWords(found.backup, formatTakenAt)}?`,
    detail: lines.join('\n\n'),
    buttons: ['Restore', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  }
}

/** Why there is nothing to restore (`find` answered `none`). */
function noneDialogOptions(none, formatTakenAt) {
  const message = none.reason === 'no_backups'
    ? 'There is no backup to restore: the backups folder holds no Automatic, On quit or '
      + 'Downloaded backup. Nothing was changed.'
    : 'None of the backups in the backups folder can be restored. Nothing was changed.'
  const lines = (none.skipped || []).slice(0, MAX_NAMES).map(
    (s) => `${backupWords(s, formatTakenAt).replace(/^the /, 'The ')}: ${s.reason}.`,
  )
  const more = (none.skipped || []).length - MAX_NAMES
  if (more > 0) lines.push(`${more} more could not be used either.`)
  return {
    type: 'warning',
    title: 'No backup to restore',
    message,
    detail: lines.join('\n'),
    buttons: ['OK'],
    defaultId: 0,
    noLink: true,
  }
}

/** A step that did not end in a restore, in the engine's words or the shell's. */
function notRestoredDialogOptions(step, answer) {
  let message
  if (answer.message) message = answer.message
  else if (step === 'find') {
    message = `Mixed Measures could not look for a backup: ${answer.reason}. Nothing was changed.`
  } else {
    message = `Mixed Measures could not finish the restore: ${answer.reason}. If it had begun `
      + 'replacing your data, a “Before a restore” backup of it is in the backups folder.'
  }
  return {
    type: 'warning',
    title: answer.result === 'partway' ? 'The restore did not finish' : 'The backup was not restored',
    message,
    buttons: ['OK'],
    defaultId: 0,
    noLink: true,
  }
}

/**
 * The crash dialog with its way out, from the first offer to a restored (or re-keyed)
 * database. Resolves:
 *  - `{ restored: answer }` — the engine restored the backup; the caller starts it;
 *  - `{ imported: { keyHex, setAside } }` — a recovery key was stored; the caller starts
 *    the engine with it;
 *  - `{ quit: true }` — the researcher chose Quit (or closed the dialog).
 * Injected: `dialog` (`showMessageBox`, promise-returning), `clipboard`, `findCandidate(unusable)`
 * (`unusable`: `{ filename: reason }`, the backups a restore here refused as unrestorable —
 * #1958) and `restoreBackup(filename)` (`backend-process.js::runStartupRestoreStep`'s answers),
 * `importKey()` (`key-import.js::importKeyFromFile`, only when `importOffered`),
 * `onWorking(phase)` / `onDone()` around each engine step (main.js shows the splash), and
 * `formatTakenAt` (the tests pin a format).
 */
async function runStartupRestore({
  text,
  kind,
  importOffered = false,
  dialog,
  clipboard,
  findCandidate,
  restoreBackup,
  importKey = async () => ({ back: true }),
  onWorking = () => {},
  onDone = () => {},
  formatTakenAt = defaultFormatTakenAt,
  log = () => {},
}) {
  const offerImport = importOffered && kind === 'database_not_opened'
  const engineStep = async (phase, call) => {
    onWorking(phase)
    try {
      return await call()
    } finally {
      onDone()
    }
  }
  let note = null
  // #1958: the backups a restore refused as unrestorable in this dialog, by name, with
  // the engine's reason — `find` skips them. The preview reads no document or recording
  // member, so a damaged one passes it; without this every try chose it again, each
  // writing a full "Before a restore" backup, and an older good one was never reached.
  const unusable = {}
  for (;;) {
    const options = offerDialogOptions(text, kind, offerImport, note)
    note = null
    const { response } = await dialog.showMessageBox(options)
    const choice = options.buttons[response]

    if (choice === 'Copy details') {
      try {
        await clipboard.writeText(crashDialogClipboardText(text))
        note = COPIED_NOTE
      } catch (err) {
        log(`crash dialog: copy failed (${(err && err.message) || err})`)
        note = COPY_FAILED_NOTE
      }
      continue
    }

    if (choice === IMPORT_BUTTON) {
      const outcome = await importKey()
      if (outcome && outcome.keyHex) return { imported: outcome }
      continue
    }

    if (choice !== RESTORE_BUTTON) return { quit: true }

    const found = await engineStep('finding', () => findCandidate({ ...unusable }))
    if (!found || found.result === 'none') {
      await dialog.showMessageBox(noneDialogOptions(found || { reason: 'none_usable' }, formatTakenAt))
      continue
    }
    if (found.result !== 'found') {
      log(`restore: no candidate (${found.result}${found.reason ? `: ${found.reason}` : ''})`)
      await dialog.showMessageBox(notRestoredDialogOptions('find', found))
      continue
    }

    const confirmed = await dialog.showMessageBox(confirmDialogOptions(found, formatTakenAt))
    if (confirmed.response !== 0) continue

    const answer = await engineStep('restoring', () => restoreBackup(found.backup.filename))
    if (answer && answer.result === 'restored') return { restored: answer }
    log(`restore: not restored (${answer && answer.result})`)
    if (answer && answer.result === 'not_started' && answer.backup_unusable) {
      unusable[found.backup.filename] = answer.unusable_reason || 'it could not be restored'
    }
    await dialog.showMessageBox(notRestoredDialogOptions('run', answer || { result: 'failed', reason: 'no answer' }))
  }
}

module.exports = {
  RESTORE_BUTTON,
  IMPORT_BUTTON,
  BACKUP_LABELS,
  KEPT_LINE,
  offerDetail,
  offerDialogOptions,
  confirmDialogOptions,
  noneDialogOptions,
  notRestoredDialogOptions,
  runStartupRestore,
}
